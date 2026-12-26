//! Terminals and the programs in them. Node side: electron/native/pty.js, used by electron/ide/pty.js, pty-host.js and
//! the sign-in of the CLIs (ipc-oauth-models.js).
//!
//! `open` gives a number; output comes as `data {id}` with bytes that never cut a character in two, the end of the
//! program as `exit {id,code,signal}`, and `gone {id}` when nothing it had started is left either. Nothing is lost and
//! nothing piles up: at most `WINDOW` bytes are on their way to JavaScript, which gives them back with `ack`; until then
//! the terminal is not read and the program in it waits, as it does for a slow terminal.
//!
//! portable-pty opens the terminal and sets its size. On macOS and Linux the program is started here and not with its
//! `spawn_command`: that one closes every descriptor between fork and exec, also the one on which a failed exec is
//! reported (a program that cannot be run then ends the copy of Node with SIGABRT and a crash report), it allocates
//! there, and it adds SHELL to the environment. Its writer types a newline and Ctrl-D into the program when it is
//! dropped. It also gives a signal only as a text, where the callers need the number.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use portable_pty::{native_pty_system, MasterPty, PtySize};
use serde_json::{json, Value};

use crate::call::{In, Op, Out, Reply};

pub const OPS: &[Op] = &[
    ("open", open),       // {file, args, env, cwd, cols, rows} -> {id, pid}
    ("write", write),     // {id} + bytes
    ("resize", resize),   // {id, cols, rows}
    ("ack", ack),         // {id, n}: n bytes of `data` have been dealt with
    ("signal", signal),   // {id, signal}: only to the program itself
    ("end", end),         // {id, force}: the program and everything it started; true when it was still running
    ("end_all", end_all), // {ids, force, ms}: the same for several, and waits; gives how many are left
    ("list", list),
];

/// The largest piece of output sent at once, and how much may be on its way.
const BLOCK: usize = 64 * 1024;
const WINDOW: usize = 4 * BLOCK;
/// Output that follows other output waits this long for more; the first after a silence goes at once.
#[cfg(unix)]
const HOLD: Duration = Duration::from_millis(4);
/// From the polite signals to SIGKILL, as electron/ide/pty.js and pty-host.js have it.
const GRACE: Duration = Duration::from_millis(300);

struct Term {
    id: u64,
    pid: i32,
    out: Out,
    st: Mutex<State>,
    /// Notified when `status`, `ending`, `unacked` or `gone` changes.
    news: Condvar,
    sys: sys::Side,
}

#[derive(Default)]
struct State {
    /// None once the terminal is closed.
    master: Option<Box<dyn MasterPty + Send>>,
    input: Vec<u8>,
    unacked: usize,
    /// Exit code and signal (0: none).
    status: Option<(i32, i32)>,
    ending: Option<Ending>,
    gone: bool,
}

/// The app asked for the end of the terminal.
struct Ending {
    /// What the program had started when it was asked to end; later its parent is gone and the way to it is lost.
    family: Vec<sys::Proc>,
    /// SIGKILL to what is left then.
    force_at: Instant,
}

static OPEN: Mutex<Option<HashMap<u64, Arc<Term>>>> = Mutex::new(None);
static NEXT: AtomicU64 = AtomicU64::new(1);

/// A thread that panicked while it held a lock has left nothing half done here: every change is one assignment.
fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn find(i: &In) -> Result<Option<Arc<Term>>, String> {
    let id = i.u64("id")?;
    Ok(lock(&OPEN).as_ref().and_then(|m| m.get(&id).cloned()))
}

fn side(i: &In, key: &str, or: u16) -> u16 {
    i.args.get(key).and_then(Value::as_u64).map_or(or, |v| v.clamp(1, u16::MAX as u64) as u16)
}

/// What `open` was asked to start.
struct Start {
    file: String,
    args: Vec<String>,
    env: Vec<(String, String)>,
    cwd: String,
    size: PtySize,
}

fn open(i: &In, out: &Out) -> Reply {
    let start = Start {
        file: i.str("file")?.to_string(),
        args: i.args["args"].as_array().map(|a| a.iter().filter_map(|v| v.as_str().map(String::from)).collect()).unwrap_or_default(),
        env: i.args["env"].as_object().ok_or("'env' must be an object")?.iter().filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_string()))).collect(),
        cwd: i.str("cwd")?.to_string(),
        size: PtySize { cols: side(i, "cols", 100), rows: side(i, "rows", 28), pixel_width: 0, pixel_height: 0 },
    };
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    let t = sys::open(id, &start, out.clone())?;
    Ok(json!({ "id": id, "pid": t.pid }).into())
}

fn write(i: &In, _: &Out) -> Reply {
    let Some(t) = find(i)? else { return Ok(json!(false).into()) };
    let mut st = lock(&t.st);
    let on = st.master.is_some() && st.ending.is_none();
    if on {
        st.input.extend_from_slice(&i.bytes);
    }
    drop(st);
    t.wake();
    Ok(json!(on).into())
}

fn resize(i: &In, _: &Out) -> Reply {
    let Some(t) = find(i)? else { return Ok(json!(false).into()) };
    let st = lock(&t.st);
    let size = PtySize { cols: side(i, "cols", 100), rows: side(i, "rows", 28), pixel_width: 0, pixel_height: 0 };
    Ok(json!(st.master.as_ref().is_some_and(|m| m.resize(size).is_ok())).into())
}

fn ack(i: &In, _: &Out) -> Reply {
    let Some(t) = find(i)? else { return Ok(json!(false).into()) };
    let n = i.u64("n")? as usize;
    let mut st = lock(&t.st);
    st.unacked = st.unacked.saturating_sub(n);
    drop(st);
    t.wake();
    Ok(json!(true).into())
}

fn signal(i: &In, _: &Out) -> Reply {
    let Some(t) = find(i)? else { return Ok(json!(false).into()) };
    let n = i.u64("signal")? as i32;
    let st = lock(&t.st); // held, so that the number cannot be given to another process meanwhile
    Ok(json!(st.status.is_none() && sys::signal(t.pid, n)).into())
}

fn end(i: &In, _: &Out) -> Reply {
    let Some(t) = find(i)? else { return Ok(json!(false).into()) };
    Ok(json!(t.end(i.flag("force"))).into())
}

fn end_all(i: &In, _: &Out) -> Reply {
    let ids: Vec<u64> = i.args["ids"].as_array().ok_or("'ids' must be a list")?.iter().filter_map(Value::as_u64).collect();
    let until = Instant::now() + Duration::from_millis(i.u64("ms")?);
    let terms: Vec<Arc<Term>> = lock(&OPEN).as_ref().map(|m| ids.iter().filter_map(|id| m.get(id).cloned()).collect()).unwrap_or_default();
    for t in &terms {
        t.end(i.flag("force"));
    }
    let left = terms.iter().filter(|t| !t.wait_until(until, |st| st.gone)).count();
    Ok(json!(left).into())
}

fn list(_: &In, _: &Out) -> Reply {
    let terms: Vec<Arc<Term>> = lock(&OPEN).as_ref().map(|m| m.values().cloned().collect()).unwrap_or_default();
    let all: Vec<Value> = terms.iter().map(|t| { let st = lock(&t.st); json!({ "id": t.id, "pid": t.pid, "unacked": st.unacked, "input": st.input.len(), "ending": st.ending.is_some() }) }).collect();
    Ok(Value::Array(all).into())
}

impl Term {
    fn wake(&self) {
        self.news.notify_all();
        self.sys.wake();
    }

    /// Waits for `is` until `until`; tells whether it became true.
    fn wait_until(&self, until: Instant, is: impl Fn(&State) -> bool) -> bool {
        let mut st = lock(&self.st);
        while !is(&st) {
            let now = Instant::now();
            if now >= until {
                return false;
            }
            st = self.news.wait_timeout(st, until - now).unwrap_or_else(|e| e.into_inner()).0;
        }
        true
    }

    /// Asks the program and everything it started to end, and has the rest killed after `GRACE` (at once with `force`).
    /// False when the program had ended by itself: its own exit code then counts.
    fn end(&self, force: bool) -> bool {
        let mut st = lock(&self.st);
        let running = st.status.is_none() && !sys::has_ended(self.pid);
        let force_at = Instant::now() + if force { Duration::ZERO } else { GRACE };
        match &mut st.ending {
            Some(e) => e.force_at = e.force_at.min(force_at),
            None if running => {
                let family = sys::family(self.pid);
                sys::ask_to_end(self.pid, &family);
                st.ending = Some(Ending { family, force_at });
            }
            None => {}
        }
        drop(st);
        self.wake();
        running
    }

    /// Sends what `buf` has, without an unfinished character at its end (that stays in `buf`) unless this is the `last`.
    fn send(&self, buf: &mut Vec<u8>, last: bool) {
        let n = buf.len() - if last { 0 } else { unfinished(buf) };
        if n == 0 {
            return;
        }
        let block = buf[..n].to_vec(); // its own size: JavaScript may keep a single typed letter for long
        buf.drain(..n);
        lock(&self.st).unacked += block.len();
        self.out.event_bytes("data", json!({ "id": self.id }), block);
    }

    /// The program is over (or asked to end) and its output sent: close the terminal, tell the exit, clear up.
    fn finish(&self) {
        // Closing the terminal is the hang-up that ends whatever still sits in it.
        let master = lock(&self.st).master.take();
        drop(master);
        // Nobody holds the terminal any more, but the program runs on: it had a second, and is asked to end.
        if !self.wait_until(Instant::now() + Duration::from_secs(1), |st| st.status.is_some() || st.ending.is_some()) {
            self.end(false);
        }
        loop {
            let force_at = match &lock(&self.st).ending { Some(e) => e.force_at, None => Instant::now() };
            if self.wait_until(force_at, |st| st.status.is_some() || st.ending.as_ref().is_some_and(|e| e.force_at < force_at)) {
                if lock(&self.st).status.is_some() { break; }
                continue; // now to be forced earlier
            }
            sys::signal(self.pid, sys::KILL);
            self.wait_until(Instant::now() + Duration::from_secs(2), |st| st.status.is_some()); // not even that ends one that hangs in the kernel
            break;
        }
        let (code, sig) = lock(&self.st).status.unwrap_or((0, sys::KILL));
        self.out.event("exit", json!({ "id": self.id, "code": code, "signal": sig }));
        self.sweep();
        if let Some(m) = lock(&OPEN).as_mut() {
            m.remove(&self.id);
        }
        lock(&self.st).gone = true;
        self.news.notify_all();
        self.out.event("gone", json!({ "id": self.id }));
    }

    /// After an end that the app asked for: whatever the program had started has until `force_at`, then it is killed.
    fn sweep(&self) {
        let Some(mut left) = lock(&self.st).ending.as_mut().map(|e| std::mem::take(&mut e.family)) else { return };
        for _ in 0..4 {
            loop {
                left.retain(sys::Proc::lives);
                let force_at = lock(&self.st).ending.as_ref().map_or_else(Instant::now, |e| e.force_at);
                if left.is_empty() || Instant::now() >= force_at {
                    break;
                }
                std::thread::sleep(Duration::from_millis(5));
            }
            // Also what was started after the first look, by those that are left or in this terminal's session.
            left = sys::rest_of_family(self.pid, left);
            if left.is_empty() {
                return;
            }
            for p in &left {
                sys::signal(p.pid, sys::KILL);
            }
            let until = Instant::now() + Duration::from_millis(100);
            while left.iter().any(sys::Proc::lives) && Instant::now() < until {
                std::thread::sleep(Duration::from_millis(2));
            }
        }
    }
}

/// How many bytes at the end of `b` begin a character of which the rest has not come yet (0 to 3).
fn unfinished(b: &[u8]) -> usize {
    for n in 1..=b.len().min(3) {
        let at = b.len() - n;
        if b[at] & 0xC0 == 0x80 {
            continue; // the middle of a character: look for its beginning
        }
        return match std::str::from_utf8(&b[at..]) {
            Err(e) if e.valid_up_to() == 0 && e.error_len().is_none() => n,
            _ => 0,
        };
    }
    0
}

#[cfg(unix)]
mod sys {
    use std::fs::OpenOptions;
    use std::io::{ErrorKind, PipeReader, PipeWriter, Read, Write};
    use std::os::fd::{AsRawFd, RawFd};
    use std::os::unix::fs::OpenOptionsExt;
    #[cfg(target_os = "macos")]
    use std::os::unix::{ffi::OsStrExt, fs::PermissionsExt};
    #[cfg(any(not(target_os = "macos"), test))]
    use std::os::unix::process::CommandExt;
    use std::os::unix::process::ExitStatusExt;
    use std::path::Path;
    #[cfg(target_os = "macos")]
    use std::{ffi::CString, path::PathBuf};
    #[cfg(any(not(target_os = "macos"), test))]
    use std::process::{Command, Stdio};

    use super::*;

    pub const KILL: i32 = libc::SIGKILL;

    /// Wakes the thread that waits for the terminal.
    pub struct Side {
        wake: PipeWriter,
    }
    impl Side {
        pub fn wake(&self) {
            let _ = (&self.wake).write(&[1]); // full: it is awake already
        }
    }

    /// One at a time: the descriptors of a new terminal are marked "not for children" only after they are opened.
    static OPENING: Mutex<()> = Mutex::new(());

    pub fn open(id: u64, start: &Start, out: Out) -> Result<Arc<Term>, String> {
        let one = lock(&OPENING);
        let pair = native_pty_system().openpty(start.size).map_err(|e| format!("no terminal: {e}"))?;
        let fd = pair.master.as_raw_fd().ok_or("no terminal: no descriptor")?;
        let tty = pair.master.tty_name().ok_or("no terminal: no name")?;
        whole_characters(&tty)?;
        let pid = spawn(start, &tty).map_err(|e| format!("{} could not be started: {e}", start.file))?;
        drop(pair.slave); // from here only the program holds it, so its end is seen
        drop(one);
        let (wake_r, wake_w) = std::io::pipe().map_err(|e| e.to_string())?;
        for f in [fd, wake_r.as_raw_fd(), wake_w.as_raw_fd()] {
            no_wait(f)?;
        }
        let st = State { master: Some(pair.master), ..Default::default() };
        let t = Arc::new(Term { id, pid, out, st: Mutex::new(st), news: Condvar::new(), sys: Side { wake: wake_w } });
        lock(&OPEN).get_or_insert_default().insert(id, t.clone());
        let threads = [
            thread("akron-pty-exit", { let t = t.clone(); move || await_exit(&t) }),
            thread("akron-pty", { let t = t.clone(); move || attend(&t, fd, wake_r) }),
        ];
        if let Some(e) = threads.into_iter().find_map(Result::err) {
            // No more threads to be had. Whoever waits for the exit still takes it; without a reader nobody else closes it.
            t.end(true);
            signal(pid, KILL);
            lock(&t.st).master = None;
            lock(&OPEN).as_mut().map(|m| m.remove(&id));
            return Err(format!("no thread for the terminal: {e}"));
        }
        Ok(t)
    }

    fn thread(name: &str, run: impl FnOnce() + Send + 'static) -> std::io::Result<()> {
        std::thread::Builder::new().name(name.into()).stack_size(256 * 1024).spawn(run).map(|_| ())
    }

    fn no_wait(fd: RawFd) -> Result<(), String> {
        // SAFETY: plain calls on a descriptor that is open here.
        let ok = unsafe { libc::fcntl(fd, libc::F_SETFL, libc::fcntl(fd, libc::F_GETFL) | libc::O_NONBLOCK) } != -1;
        if ok { Ok(()) } else { Err(std::io::Error::last_os_error().to_string()) }
    }

    /// Backspace in a line that the system itself edits (`cat`, `read`) takes a whole character, as in Terminal.
    fn whole_characters(tty: &Path) -> Result<(), String> {
        let tty = OpenOptions::new().read(true).write(true).custom_flags(libc::O_NOCTTY).open(tty).map_err(|e| format!("no terminal: {e}"))?;
        // SAFETY: `tio` is filled by tcgetattr before it is read; the descriptor is open.
        unsafe {
            let mut tio: libc::termios = std::mem::zeroed();
            if libc::tcgetattr(tty.as_raw_fd(), &mut tio) == 0 {
                tio.c_iflag |= libc::IUTF8;
                libc::tcsetattr(tty.as_raw_fd(), libc::TCSANOW, &tio);
            }
        }
        Ok(())
    }

    /// Starts the program as the leader of a new session with this terminal as its own, with no other descriptor of
    /// this process and with every signal as a program expects it. The Mac does it in one call, without the copy of
    /// this whole process that a fork makes first (8 ms with Node in it, on the thread that draws nothing meanwhile).
    #[cfg(target_os = "macos")]
    pub fn spawn(start: &Start, tty: &Path) -> std::io::Result<i32> {
        let text = |b: &[u8]| CString::new(b).map_err(|_| std::io::Error::from(ErrorKind::InvalidInput));
        let file = text(program(start).as_os_str().as_bytes())?;
        let (tty, cwd) = (text(tty.as_os_str().as_bytes())?, text(start.cwd.as_bytes())?);
        let args = std::iter::once(&start.file).chain(&start.args).map(|a| text(a.as_bytes())).collect::<std::io::Result<Vec<_>>>()?;
        let env = start.env.iter().map(|(k, v)| text(format!("{k}={v}").as_bytes())).collect::<std::io::Result<Vec<_>>>()?;
        let list = |of: &[CString]| of.iter().map(|c| c.as_ptr().cast_mut()).chain([std::ptr::null_mut()]).collect::<Vec<_>>();
        let (args_p, env_p) = (list(&args), list(&env));
        let ok = |n: i32| if n == 0 { Ok(()) } else { Err(std::io::Error::from_raw_os_error(n)) };
        let (mut attr, mut acts): (libc::posix_spawnattr_t, libc::posix_spawn_file_actions_t) = (std::ptr::null_mut(), std::ptr::null_mut());
        let mut pid = 0;
        // SAFETY: every pointer is to a value of this function that lives until its end; `attr` and `acts` are set up
        // before use and freed once. All signals but the two that cannot be set go back to their default.
        unsafe {
            ok(libc::posix_spawnattr_init(&mut attr))?;
            ok(libc::posix_spawn_file_actions_init(&mut acts))?;
            let (mut all, mut none): (libc::sigset_t, libc::sigset_t) = std::mem::zeroed();
            libc::sigfillset(&mut all);
            libc::sigemptyset(&mut none);
            const SETSID: i32 = 0x0400; // POSIX_SPAWN_SETSID of spawn.h, not in libc
            let how = SETSID | libc::POSIX_SPAWN_CLOEXEC_DEFAULT | libc::POSIX_SPAWN_SETSIGDEF | libc::POSIX_SPAWN_SETSIGMASK;
            let started = ok(libc::posix_spawnattr_setsigdefault(&mut attr, &all))
                .and_then(|()| ok(libc::posix_spawnattr_setsigmask(&mut attr, &none)))
                .and_then(|()| ok(libc::posix_spawnattr_setflags(&mut attr, how as _)))
                // The first terminal that the leader of a session opens becomes its own.
                .and_then(|()| ok(libc::posix_spawn_file_actions_addopen(&mut acts, 0, tty.as_ptr(), libc::O_RDWR, 0)))
                .and_then(|()| ok(libc::posix_spawn_file_actions_adddup2(&mut acts, 0, 1)))
                .and_then(|()| ok(libc::posix_spawn_file_actions_adddup2(&mut acts, 0, 2)))
                .and_then(|()| ok(libc::posix_spawn_file_actions_addchdir_np(&mut acts, cwd.as_ptr())))
                .and_then(|()| ok(libc::posix_spawnp(&mut pid, file.as_ptr(), &acts, &attr, args_p.as_ptr(), env_p.as_ptr())));
            libc::posix_spawn_file_actions_destroy(&mut acts);
            libc::posix_spawnattr_destroy(&mut attr);
            started.map(|()| pid)
        }
    }

    /// A name without a folder is looked for in the PATH that the program gets.
    #[cfg(target_os = "macos")]
    fn program(start: &Start) -> PathBuf {
        let path = start.env.iter().find(|(k, _)| k == "PATH").map_or("/usr/bin:/bin", |(_, v)| v);
        let found = || std::env::split_paths(path).map(|d| d.join(&start.file)).find(|f| f.metadata().is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0));
        if start.file.contains('/') { None } else { found() }.unwrap_or_else(|| Path::new("/").join(&start.file))
    }

    /// The same by fork and exec, where one call cannot do it. (The tests run it on the Mac too.)
    #[cfg(any(not(target_os = "macos"), test))]
    pub fn spawn_by_fork(start: &Start, tty: &Path) -> std::io::Result<i32> {
        let tty = OpenOptions::new().read(true).write(true).custom_flags(libc::O_NOCTTY).open(tty)?;
        let same = || tty.try_clone().map(Stdio::from);
        let mut cmd = Command::new(&start.file);
        cmd.args(&start.args).env_clear().envs(start.env.iter().map(|(k, v)| (k, v))).current_dir(&start.cwd);
        cmd.stdin(same()?).stdout(same()?).stderr(same()?);
        let open_to_children = leaking();
        // SAFETY: runs in the child between fork and exec, where only calls that need no lock and no memory are allowed:
        // these are system calls, on a list made before.
        unsafe {
            cmd.pre_exec(move || {
                for s in 1..32 {
                    libc::signal(s, libc::SIG_DFL); // Node ignores SIGPIPE; `yes | head` in a shell must not
                }
                let mut none: libc::sigset_t = std::mem::zeroed();
                libc::sigemptyset(&mut none);
                libc::sigprocmask(libc::SIG_SETMASK, &none, std::ptr::null_mut());
                if libc::setsid() == -1 || libc::ioctl(0, libc::TIOCSCTTY as _, 0) == -1 {
                    return Err(std::io::Error::last_os_error());
                }
                for fd in &open_to_children {
                    libc::fcntl(*fd, libc::F_SETFD, libc::FD_CLOEXEC);
                }
                Ok(())
            });
        }
        Ok(cmd.spawn()?.id() as i32) // `await_exit` waits for it, by its number
    }
    #[cfg(not(target_os = "macos"))]
    use spawn_by_fork as spawn;

    /// Descriptors of this process that a started program would inherit by mistake (libraries of the system open some).
    #[cfg(any(not(target_os = "macos"), test))]
    fn leaking() -> Vec<RawFd> {
        let all = std::fs::read_dir("/dev/fd").into_iter().flatten().flatten();
        all.filter_map(|e| e.file_name().to_str()?.parse::<RawFd>().ok())
            // SAFETY: only asks for the flags; -1 for a number that is not open.
            .filter(|fd| *fd > 2 && matches!(unsafe { libc::fcntl(*fd, libc::F_GETFD) }, f if f != -1 && f & libc::FD_CLOEXEC == 0))
            .collect()
    }

    /// Waits for the program and notes how it ended.
    fn await_exit(t: &Term) {
        // First without taking the exit away: until `status` is set under the lock, the number still belongs to it.
        // SAFETY: `info` is only written to.
        unsafe {
            let mut info: libc::siginfo_t = std::mem::zeroed();
            while libc::waitid(libc::P_PID, t.pid as libc::id_t, &mut info, libc::WEXITED | libc::WNOWAIT) == -1
                && std::io::Error::last_os_error().kind() == ErrorKind::Interrupted {}
        }
        let mut st = lock(&t.st);
        let mut how = 0;
        // SAFETY: `how` is only written to; this is the only place that takes the exit of this child.
        while unsafe { libc::waitpid(t.pid, &mut how, 0) } == -1 && std::io::Error::last_os_error().kind() == ErrorKind::Interrupted {}
        let how = std::process::ExitStatus::from_raw(how);
        st.status = Some((how.code().unwrap_or(0), how.signal().unwrap_or(0)));
        drop(st);
        t.wake();
    }

    pub fn has_ended(pid: i32) -> bool {
        // SAFETY: as above; `si_pid` stays 0 when it still runs.
        unsafe {
            let mut info: libc::siginfo_t = std::mem::zeroed();
            libc::waitid(libc::P_PID, pid as libc::id_t, &mut info, libc::WEXITED | libc::WNOWAIT | libc::WNOHANG) == -1 || info.si_pid() != 0
        }
    }

    /// The thread of one terminal, from its first byte to `gone`.
    fn attend(t: &Term, fd: RawFd, wake: PipeReader) {
        let run = std::panic::AssertUnwindSafe(|| {
            let mut buf = Vec::with_capacity(BLOCK);
            pump(t, fd, wake, &mut buf);
            t.wait_until(Instant::now() + Duration::from_secs(1), |st| st.status.is_some() || st.ending.is_some());
            if lock(&t.st).ending.is_none() {
                last_output(t, fd, &mut buf);
            }
            t.send(&mut buf, true);
        });
        if std::panic::catch_unwind(run).is_err() {
            t.end(true);
        }
        t.finish();
    }

    /// Carries input and output until the program has ended, is asked to end, or has let go of the terminal.
    fn pump(t: &Term, fd: RawFd, mut wake: PipeReader, buf: &mut Vec<u8>) {
        let mut sent = Instant::now() - HOLD;
        let mut hung_up = false; // seen while there was no room to read the rest
        loop {
            let (room, input) = {
                let st = lock(&t.st);
                if st.status.is_some() || st.ending.is_some() {
                    return;
                }
                (st.unacked + buf.len() < WINDOW, !st.input.is_empty())
            };
            let due = sent + HOLD;
            if buf.len() >= BLOCK || (buf.len() > unfinished(buf) && (!room || Instant::now() >= due)) {
                t.send(buf, false);
                sent = Instant::now();
                continue;
            }
            let mut want = if room { libc::POLLIN } else { 0 };
            if input && !hung_up {
                want |= libc::POLLOUT;
            }
            let wait = if buf.len() > unfinished(buf) { due.saturating_duration_since(Instant::now()).as_millis() as i32 + 1 } else { -1 };
            let mut fds = [
                libc::pollfd { fd: if want == 0 { -1 } else { fd }, events: want, revents: 0 }, // -1: a hang-up would be told without end
                libc::pollfd { fd: wake.as_raw_fd(), events: libc::POLLIN, revents: 0 },
            ];
            // SAFETY: two entries, both descriptors open for as long as this thread runs (`finish` closes the terminal).
            let n = unsafe { libc::poll(fds.as_mut_ptr(), 2, wait) };
            if n == -1 {
                if std::io::Error::last_os_error().kind() == ErrorKind::Interrupted { continue; }
                return;
            }
            if fds[1].revents != 0 {
                let _ = wake.read(&mut [0u8; 256]);
            }
            let got = fds[0].revents;
            if got & libc::POLLOUT != 0 {
                give_input(t, fd);
            }
            if got & (libc::POLLIN | libc::POLLHUP | libc::POLLERR | libc::POLLNVAL) != 0 {
                if !room {
                    hung_up = true;
                } else if read_some(fd, buf) == Read_::End {
                    return;
                }
            }
        }
    }

    /// Typed text goes in as fast as the program takes it: a big paste must not stop the reading of its output.
    fn give_input(t: &Term, fd: RawFd) {
        let mut st = lock(&t.st);
        let mut done = 0;
        while done < st.input.len() {
            let part = &st.input[done..(done + 4096).min(st.input.len())];
            // SAFETY: the pointer and the length are those of `part`.
            let n = unsafe { libc::write(fd, part.as_ptr().cast(), part.len()) };
            if n > 0 {
                done += n as usize;
            } else if n == -1 && std::io::Error::last_os_error().kind() == ErrorKind::Interrupted {
                continue;
            } else {
                break;
            }
        }
        st.input.drain(..done);
    }

    #[derive(PartialEq)]
    enum Read_ { Some, Nothing, End }

    /// Reads what is there, up to a full block. A read gives a kilobyte or so at a time.
    fn read_some(fd: RawFd, buf: &mut Vec<u8>) -> Read_ {
        let before = buf.len();
        while buf.len() < BLOCK {
            let (at, room) = (buf.len(), BLOCK - buf.len());
            buf.reserve(room);
            // SAFETY: `reserve` made place for `room` bytes behind the `at` that are filled; `set_len` counts only what read wrote.
            let n = unsafe { libc::read(fd, buf.as_mut_ptr().add(at).cast(), room) };
            if n > 0 {
                unsafe { buf.set_len(at + n as usize) };
                continue;
            }
            match if n == 0 { ErrorKind::UnexpectedEof } else { std::io::Error::last_os_error().kind() } {
                ErrorKind::Interrupted => continue,
                ErrorKind::WouldBlock => break,
                _ if buf.len() > before => break, // the end comes again with the next read
                _ => return Read_::End,           // closed by all (EIO on Linux)
            }
        }
        if buf.len() > before { Read_::Some } else { Read_::Nothing }
    }

    /// What the program wrote just before it ended is still in the terminal. Something it left running may go on
    /// writing: half a second and a megabyte are enough.
    fn last_output(t: &Term, fd: RawFd, buf: &mut Vec<u8>) {
        let until = Instant::now() + Duration::from_millis(500);
        let mut total = 0;
        while Instant::now() < until && total < 1024 * 1024 {
            let before = buf.len();
            let r = read_some(fd, buf);
            total += buf.len() - before;
            if buf.len() >= BLOCK {
                t.send(buf, false);
            }
            match r {
                Read_::Some => {}
                Read_::End => return,
                Read_::Nothing => {
                    let mut p = libc::pollfd { fd, events: libc::POLLIN, revents: 0 };
                    // SAFETY: one entry, open descriptor.
                    if unsafe { libc::poll(&mut p, 1, 20) } <= 0 {
                        return;
                    }
                }
            }
        }
    }

    pub fn signal(pid: i32, n: i32) -> bool {
        // SAFETY: sends a signal to one process; 0 and negative numbers would mean groups and are never passed.
        pid > 1 && unsafe { libc::kill(pid, n) } == 0
    }

    /// The hang-up is what a shell saves its history on (interactive shells ignore SIGTERM); the others get SIGTERM. One
    /// that was stopped with Ctrl-Z has to go on to hear it.
    pub fn ask_to_end(pid: i32, family: &[Proc]) {
        for p in family {
            signal(p.pid, libc::SIGTERM);
            signal(p.pid, libc::SIGCONT);
        }
        signal(pid, libc::SIGHUP);
        signal(pid, libc::SIGTERM);
        signal(pid, libc::SIGCONT);
    }

    /// A process and when it began: with that, a number that was given to another one since is told apart.
    #[derive(Debug, Clone, PartialEq)]
    pub struct Proc {
        pub pid: i32,
        pub parent: i32,
        pub began: u64,
    }
    impl Proc {
        pub fn lives(&self) -> bool {
            look(self.pid).is_some_and(|p| p.began == self.began)
        }
    }

    /// Everything that `root` started, directly or not, and everything in its session: a child whose own parent has
    /// ended belongs to process 1 and is found only by the session.
    pub fn family(root: i32) -> Vec<Proc> {
        grow(vec![root], root)
    }
    pub fn rest_of_family(root: i32, left: Vec<Proc>) -> Vec<Proc> {
        let mut all = grow(left.iter().map(|p| p.pid).collect(), root);
        all.extend(left.into_iter().filter(Proc::lives));
        all
    }
    fn grow(mut roots: Vec<i32>, session: i32) -> Vec<Proc> {
        let me = std::process::id() as i32;
        let mut all = every();
        all.retain(|p| p.pid > 1 && p.pid != me && p.pid != session);
        // SAFETY: only asks. The number of a session is not given to a process as long as the session has members.
        let (mut found, mut others): (Vec<Proc>, Vec<Proc>) = all.into_iter().partition(|p| unsafe { libc::getsid(p.pid) } == session);
        roots.extend(found.iter().map(|p| p.pid));
        while let Some(root) = roots.pop() {
            let (children, rest): (Vec<Proc>, Vec<Proc>) = others.into_iter().partition(|p| p.parent == root);
            roots.extend(children.iter().map(|p| p.pid));
            found.extend(children);
            others = rest;
        }
        found
    }

    #[cfg(target_os = "macos")]
    fn every() -> Vec<Proc> {
        // SAFETY: the first call only counts; the second gets the size of the list it writes to.
        let pids = unsafe {
            let mut pids = vec![0i32; libc::proc_listallpids(std::ptr::null_mut(), 0).max(0) as usize + 64];
            let n = libc::proc_listallpids(pids.as_mut_ptr().cast(), (pids.len() * 4) as i32);
            pids.truncate(n.max(0) as usize);
            pids
        };
        pids.into_iter().filter_map(look).collect()
    }
    /// None when there is no such process, or only its exit code is left.
    #[cfg(target_os = "macos")]
    fn look(pid: i32) -> Option<Proc> {
        // SAFETY: both are plain structures of numbers, and the call gets their size; it says how much it wrote.
        unsafe {
            let mut b: libc::proc_bsdinfo = std::mem::zeroed();
            let size = std::mem::size_of_val(&b) as i32;
            if libc::proc_pidinfo(pid, libc::PROC_PIDTBSDINFO, 0, (&raw mut b).cast(), size) == size {
                return Some(Proc { pid, parent: b.pbi_ppid as i32, began: b.pbi_start_tvsec * 1_000_000 + b.pbi_start_tvusec });
            }
            // Another user's (sudo): only the short form may be read, which does not say when it began.
            let mut s: libc::proc_bsdshortinfo = std::mem::zeroed();
            let size = std::mem::size_of_val(&s) as i32;
            (libc::proc_pidinfo(pid, libc::PROC_PIDT_SHORTBSDINFO, 0, (&raw mut s).cast(), size) == size)
                .then(|| Proc { pid, parent: s.pbsi_ppid as i32, began: 0 })
        }
    }

    #[cfg(not(target_os = "macos"))]
    fn every() -> Vec<Proc> {
        let all = std::fs::read_dir("/proc").into_iter().flatten().flatten();
        all.filter_map(|e| look(e.file_name().to_str()?.parse().ok()?)).collect()
    }
    #[cfg(not(target_os = "macos"))]
    fn look(pid: i32) -> Option<Proc> {
        parse_stat(&std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?)
    }
    /// `/proc/<pid>/stat`: `pid (name) state parent … began(22)`; the name may have spaces and brackets.
    #[cfg(any(not(target_os = "macos"), test))]
    pub fn parse_stat(line: &str) -> Option<Proc> {
        let pid = line.split(' ').next()?.parse().ok()?;
        let rest: Vec<&str> = line[line.rfind(')')? + 1..].split_whitespace().collect();
        if matches!(*rest.first()?, "Z" | "X") {
            return None;
        }
        Some(Proc { pid, parent: rest.get(1)?.parse().ok()?, began: rest.get(19)?.parse().ok()? })
    }
}

/// ConPTY through portable-pty. Written and checked by the compiler, never run: electron/native/pty.js does not use it
/// on Windows until it has been (node-pty stays there).
#[cfg(windows)]
mod sys {
    use std::io::{Read, Write};
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};

    use portable_pty::{Child, CommandBuilder};

    use super::*;

    pub const KILL: i32 = 9;

    /// The writing thread waits for `news`; there is nothing else to wake.
    pub struct Side;
    impl Side {
        pub fn wake(&self) {}
    }

    pub fn open(id: u64, start: &Start, out: Out) -> Result<Arc<Term>, String> {
        let pair = native_pty_system().openpty(start.size).map_err(|e| format!("no terminal: {e}"))?;
        let mut cmd = CommandBuilder::new(&start.file);
        cmd.args(&start.args);
        cmd.env_clear();
        for (k, v) in &start.env {
            cmd.env(k, v);
        }
        cmd.cwd(&start.cwd);
        let child = pair.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
        drop(pair.slave);
        let pid = child.process_id().unwrap_or(0) as i32;
        let reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
        let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
        let st = State { master: Some(pair.master), ..Default::default() };
        let t = Arc::new(Term { id, pid, out, st: Mutex::new(st), news: Condvar::new(), sys: Side });
        lock(&OPEN).get_or_insert_default().insert(id, t.clone());
        thread({ let t = t.clone(); move || type_in(&t, writer) })?;
        thread({ let t = t.clone(); move || attend(&t, reader) })?;
        thread({ let t = t.clone(); move || await_exit(&t, child) })?;
        Ok(t)
    }

    fn thread(run: impl FnOnce() + Send + 'static) -> Result<(), String> {
        std::thread::Builder::new().name("akron-pty".into()).spawn(run).map(|_| ()).map_err(|e| e.to_string())
    }

    fn await_exit(t: &Term, mut child: Box<dyn Child + Send + Sync>) {
        let code = child.wait().map_or(0, |s| s.exit_code() as i32);
        lock(&t.st).status = Some((code, 0));
        t.wake();
        // The last output is still being drawn. Closing the console sends it and then ends the reading thread's pipe.
        std::thread::sleep(Duration::from_millis(50));
        let master = lock(&t.st).master.take();
        drop(master);
    }

    fn type_in(t: &Term, mut writer: Box<dyn Write + Send>) {
        loop {
            t.wait_until(Instant::now() + Duration::from_secs(60), |st| !st.input.is_empty() || st.status.is_some());
            let input = { let mut st = lock(&t.st); if st.status.is_some() { return; } std::mem::take(&mut st.input) };
            if !input.is_empty() && writer.write_all(&input).and_then(|_| writer.flush()).is_err() {
                return;
            }
        }
    }

    fn attend(t: &Term, mut reader: Box<dyn Read + Send>) {
        let (mut buf, mut block, mut begun) = (Vec::with_capacity(BLOCK), vec![0u8; BLOCK], false);
        while let Ok(n @ 1..) = reader.read(&mut block) {
            buf.extend_from_slice(&block[..n]);
            if !begun {
                // portable-pty has the console ask where the cursor is and wait for the answer; there may be no window yet.
                begun = true;
                if let Some(at) = buf.windows(4).position(|w| w == b"\x1b[6n") {
                    buf.drain(at..at + 4);
                    lock(&t.st).input.splice(0..0, *b"\x1b[1;1R");
                    t.wake();
                }
            }
            t.send(&mut buf, false);
            while !t.wait_until(Instant::now() + Duration::from_secs(3600), |st| st.unacked < WINDOW || st.status.is_some() || st.ending.is_some()) {}
        }
        t.send(&mut buf, true);
        t.finish();
    }

    pub fn has_ended(_: i32) -> bool {
        false
    }
    pub fn signal(pid: i32, _: i32) -> bool {
        pid > 0 && Command::new("taskkill").args(["/PID", &pid.to_string(), "/T", "/F"]).creation_flags(0x0800_0000).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().is_ok()
    }
    /// Windows has no polite way; `taskkill /T` takes the children too, as in electron/lifecycle.js.
    pub fn ask_to_end(pid: i32, _: &[Proc]) {
        signal(pid, KILL);
    }
    pub struct Proc {
        pub pid: i32,
    }
    impl Proc {
        pub fn lives(&self) -> bool {
            false
        }
    }
    pub fn family(_: i32) -> Vec<Proc> {
        vec![]
    }
    pub fn rest_of_family(_: i32, left: Vec<Proc>) -> Vec<Proc> {
        left
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::call::call;
    use crate::Sink;
    use std::sync::mpsc::{channel, Receiver};

    type Event = (String, Value, Vec<u8>);

    /// A terminal as JavaScript has it: a number, and events.
    struct Pty {
        id: u64,
        pid: i32,
        events: Receiver<Event>,
        sink: Sink,
    }
    impl Pty {
        fn new(file: &str, args: &[&str]) -> Result<Pty, String> {
            let (tx, events) = channel();
            let tx = Mutex::new(tx);
            let sink: Sink = Arc::new(move |_, name, value, bytes| {
                let _ = tx.lock().unwrap().send((name.to_string(), value, bytes.unwrap_or_default()));
            });
            let env = json!({ "PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "TERM": "xterm-256color", "LC_ALL": "en_US.UTF-8" });
            let a = call("pty", "open", In { args: json!({ "file": file, "args": args, "env": env, "cwd": "/", "cols": 80, "rows": 24 }), bytes: vec![] }, sink.clone())?;
            Ok(Pty { id: a.value["id"].as_u64().unwrap(), pid: a.value["pid"].as_i64().unwrap() as i32, events, sink })
        }
        fn sh(script: &str) -> Pty {
            Pty::new("/bin/sh", &["-c", script]).unwrap()
        }
        fn op(&self, op: &str, mut args: Value, bytes: &[u8]) -> Value {
            args["id"] = json!(self.id);
            call("pty", op, In { args, bytes: bytes.to_vec() }, self.sink.clone()).unwrap().value
        }
        fn next(&self) -> Event {
            self.events.recv_timeout(Duration::from_secs(20)).expect("an event")
        }
        /// Output until `mark` is in it.
        fn until(&self, mark: &str) -> String {
            let mut all = String::new();
            while !all.contains(mark) {
                let (name, _, bytes) = self.next();
                assert_eq!(name, "data", "ended before {mark:?}: {all:?}");
                all += std::str::from_utf8(&bytes).unwrap();
                self.op("ack", json!({ "n": bytes.len() }), &[]);
            }
            all
        }
        /// Everything up to the end: output, exit code, signal.
        fn rest(&self) -> (Vec<u8>, i64, i64) {
            let (mut all, mut how) = (vec![], None);
            loop {
                match self.next() {
                    (n, _, b) if n == "data" => {
                        assert!(how.is_none(), "output after the exit");
                        self.op("ack", json!({ "n": b.len() }), &[]);
                        all.extend(b);
                    }
                    (n, v, _) if n == "exit" => how = Some((v["code"].as_i64().unwrap(), v["signal"].as_i64().unwrap())),
                    _ => {
                        let (code, signal) = how.expect("gone after exit");
                        assert!(!self.op("write", json!({}), b"x").as_bool().unwrap(), "closed is closed");
                        return (all, code, signal);
                    }
                }
            }
        }
    }
    /// A test that fails leaves nothing running either.
    impl Drop for Pty {
        fn drop(&mut self) {
            let _ = call("pty", "end_all", In { args: json!({ "ids": [self.id], "force": true, "ms": 2000 }), bytes: vec![] }, self.sink.clone());
        }
    }
    fn lives(pid: i32) -> bool {
        unsafe { libc::kill(pid, 0) == 0 }
    }
    fn number_after(text: &str, mark: &str) -> i32 {
        text.split(mark).nth(1).unwrap().split_whitespace().next().unwrap().parse().unwrap()
    }

    #[test]
    fn a_program_runs_in_a_terminal_and_its_exit_is_told() {
        let (out, code, signal) = Pty::sh("test -t 0 && test -t 1 && test -t 2 && printf 'tty '; stty size; ps -o tpgid= -p $$ | grep -q $$ && echo own; exit 3").rest();
        assert_eq!(String::from_utf8(out).unwrap(), "tty 24 80\r\nown\r\n");
        assert_eq!((code, signal), (3, 0));
        let (_, code, signal) = Pty::sh("kill -9 $$").rest();
        assert_eq!((code, signal), (0, 9));
        // a closed pipe ends the writer by its signal, although Node (and cargo's test runner) ignore SIGPIPE
        let (out, ..) = Pty::new("/bin/bash", &["-c", "yes | head -1; echo ${PIPESTATUS[0]}"]).unwrap().rest();
        assert_eq!(String::from_utf8(out).unwrap(), "y\r\n141\r\n");
    }

    #[test]
    fn what_cannot_be_started_is_an_error_and_leaves_nothing() {
        assert!(Pty::new("/nowhere/sh", &[]).err().unwrap().contains("could not be started"));
        assert!(Pty::new("/etc/hosts", &[]).err().unwrap().contains("could not be started"));
        assert!(Pty::new("no-such-program", &[]).err().unwrap().contains("could not be started"));
        assert_eq!(Pty::new("true", &[]).unwrap().rest().1, 0); // found in PATH
    }

    /// The two ways to start a program (one call on the Mac, fork and exec elsewhere) give it the same surroundings.
    #[test]
    fn both_ways_to_start_are_equal() {
        let script = "ps -o sess=,tpgid=,pgid= -p $$ | awk '{ print ($2 == $3) }'; ls /dev/fd | wc -l; tty | sed 's/[0-9]*$//'; : >/dev/tty && echo own; stty -a; pwd; env | sort; trap; yes | head -1 >/dev/null; echo ${PIPESTATUS[0]}";
        let start = Start { file: "bash".into(), args: vec!["-c".into(), script.into()], env: vec![("PATH".into(), "/usr/bin:/bin".into()), ("A".into(), "আ b=c".into())], cwd: "/usr".into(), size: PtySize { rows: 24, cols: 80, pixel_width: 0, pixel_height: 0 } };
        let told: Vec<String> = [sys::spawn, sys::spawn_by_fork].iter().map(|spawn| {
            let pair = native_pty_system().openpty(start.size).unwrap();
            spawn(&start, &pair.master.tty_name().unwrap()).unwrap();
            let mut from = pair.master.try_clone_reader().unwrap();
            drop(pair.slave);
            let mut all = vec![];
            let _ = from.read_to_end(&mut all);
            String::from_utf8(all).unwrap()
        }).collect();
        assert_eq!(told[0], told[1]);
        assert!(told[0].starts_with("1\r\n") && told[0].contains("own") && told[0].contains("/usr\r\n") && told[0].contains("A=আ b=c") && told[0].trim_end().ends_with("141"), "{}", told[0]);
    }

    #[test]
    fn typing_and_size() {
        let p = Pty::sh("read a; echo got $a; stty size; read b; stty size");
        p.op("write", json!({}), b"abc\n");
        p.until("24 80");
        assert_eq!(p.op("resize", json!({ "cols": 132, "rows": 43 }), &[]), json!(true));
        p.op("write", json!({}), b"\n");
        p.until("43 132");
        assert_eq!(p.rest().1, 0);
    }

    #[test]
    fn output_is_whole_and_waits_when_nobody_takes_it() {
        let p = Pty::sh("i=0; while [ $i -lt 60000 ]; do echo line$i; i=$((i+1)); done");
        std::thread::sleep(Duration::from_millis(800)); // nothing is given back: it must stop by itself
        let waiting = |p: &Pty| call("pty", "list", In { args: json!({}), bytes: vec![] }, p.sink.clone()).unwrap().value.as_array().unwrap().iter().find(|t| t["id"] == json!(p.id)).unwrap()["unacked"].as_u64().unwrap() as usize;
        assert!(waiting(&p) >= WINDOW - BLOCK && waiting(&p) <= WINDOW + BLOCK, "{}", waiting(&p));
        assert!(lives(p.pid));
        let (out, code, _) = p.rest();
        let want: String = (0..60000).map(|i| format!("line{i}\r\n")).collect();
        assert!(out == want.as_bytes(), "{} of {} bytes", out.len(), want.len());
        assert_eq!(code, 0);
    }

    #[test]
    fn a_character_is_never_cut() {
        for (text, n) in [("a", 0), ("আ", 0), ("\u{1F600}", 0), ("", 0)] {
            assert_eq!(unfinished(text.as_bytes()), n);
        }
        let word = "বাংলা 😀".as_bytes();
        for cut in 0..word.len() {
            let left = unfinished(&word[..cut]);
            assert!(std::str::from_utf8(&word[..cut - left]).is_ok(), "cut at {cut}");
        }
        assert_eq!((unfinished(b"\xff"), unfinished(b"\x80\x80\x80\x80"), unfinished(b"\xc0"), unfinished(b"\xe0\x80")), (0, 0, 0, 0)); // never valid: goes at once
        assert_eq!((unfinished(b"a\xf0\x9f\x98"), unfinished(b"\xe0\xa6"), unfinished(b"\xc3")), (3, 2, 1));
        // slowly, byte by byte, each on its own
        let p = Pty::sh("for b in 340 246 254 360 237 230 200; do printf \"\\\\$b\"; sleep 0.03; done; printf '\\303'");
        let mut got = vec![];
        loop {
            let (name, _, b) = p.next();
            if name != "data" { break; }
            got.push(b);
        }
        assert_eq!(got, ["ব".as_bytes(), "😀".as_bytes(), b"\xc3"], "whole characters; the last one stays broken");
    }

    #[test]
    fn a_big_paste_does_not_stop_the_output() {
        let p = Pty::new("/bin/cat", &["-u"]).unwrap();
        let line = "x".repeat(99) + "\n";
        p.op("write", json!({}), (line.repeat(3000) + "END-OF-PASTE\n").as_bytes());
        p.until("END-OF-PASTE");
        p.op("write", json!({}), b"\x04");
        assert_eq!(p.rest().1, 0);
    }

    #[test]
    fn the_end_takes_everything_with_it() {
        // one that ignores every request, a child of a child whose parent is gone, and one stopped with Ctrl-Z
        let p = Pty::sh("trap '' HUP TERM INT; (sh -c 'trap \"\" HUP TERM; sleep 300 & echo first=$! ; wait' &) ; sleep 301 & echo second=$!; kill -STOP $!; echo READY; while :; do sleep 0.1; done");
        let mut text = p.until("READY");
        while !(text.contains("first=") && text.contains("second=")) { text += &p.until("\n"); }
        let kids = [number_after(&text, "first="), number_after(&text, "second=")];
        assert!(kids.iter().all(|k| lives(*k)));
        let at = Instant::now();
        assert_eq!(p.op("end", json!({}), &[]), json!(true));
        let (_, _, signal) = p.rest();
        assert_eq!(signal, 9);
        assert!(at.elapsed() >= GRACE && at.elapsed() < GRACE * 4, "{:?}", at.elapsed());
        assert!(!lives(p.pid) && !kids.iter().any(|k| lives(*k)), "{kids:?}");
        assert_eq!(p.op("end", json!({}), &[]), json!(false));
    }

    #[test]
    fn one_that_ended_by_itself_keeps_its_exit_code() {
        let p = Pty::sh("exit 7");
        while !sys::has_ended(p.pid) { std::thread::sleep(Duration::from_millis(1)); }
        assert_eq!(p.op("end", json!({}), &[]), json!(false));
        assert_eq!(p.rest().1, 7);
        // what a shell leaves running on purpose goes on, and does not hold up the exit
        let p = Pty::sh("trap '' HUP; sleep 302 & echo job=$!; exit 5");
        let text = p.until("\n");
        let at = Instant::now();
        assert_eq!(p.rest().1, 5);
        assert!(at.elapsed() < Duration::from_secs(1));
        assert!(lives(number_after(&text, "job=")));
        sys::signal(number_after(&text, "job="), libc::SIGKILL);
    }

    #[test]
    fn all_at_once_and_at_once() {
        let all: Vec<Pty> = (0..50).map(|_| Pty::sh("trap '' HUP TERM; echo UP; while :; do sleep 1; done")).collect();
        for p in &all { p.until("UP"); }
        let ids: Vec<u64> = all.iter().map(|p| p.id).collect();
        let at = Instant::now();
        let left = call("pty", "end_all", In { args: json!({ "ids": ids, "force": true, "ms": 5000 }), bytes: vec![] }, all[0].sink.clone()).unwrap().value;
        assert_eq!(left, json!(0));
        assert!(at.elapsed() < Duration::from_secs(3), "{:?}", at.elapsed());
        assert!(!all.iter().any(|p| lives(p.pid)));
        assert!(sys::family(all[0].pid).is_empty());
    }

    #[test]
    fn linux_process_line() {
        let p = sys::parse_stat("4242 (a) b (c) S 17 4242 4242 34816 4242 4194304 1 0 0 0 0 0 0 0 20 0 1 0 987654 1 2 3").unwrap();
        assert_eq!((p.pid, p.parent, p.began), (4242, 17, 987654));
        assert!(sys::parse_stat("1 (x) Z 0 1").is_none());
    }
}
