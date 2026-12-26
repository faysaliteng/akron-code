//! How long nobody has touched the keyboard or the mouse, on Wayland desktops that speak `ext-idle-notify-v1` (KDE Plasma,
//! Sway, Hyprland, COSMIC and others). They tell nobody the time itself, only that it is a second since the last input and
//! that there is input again; so one connection of its own listens to that. Wayland's messages are simple enough for it to
//! need no library: a number for the object, one for the length and the kind, then the values, four bytes each.

use std::io::{self, Read, Write};
use std::os::unix::net::UnixStream;
use std::path::PathBuf;
use std::sync::{mpsc, Mutex, OnceLock};
use std::time::{Duration, Instant};

const AFTER: Duration = Duration::from_secs(1);
const PATIENCE: Duration = Duration::from_secs(2);
const DISPLAY: u32 = 1;
const REGISTRY: u32 = 2;
const ANSWERED: u32 = 3;
const NOTIFIER: u32 = 4;
const SEAT: u32 = 5;
const NOTICE: u32 = 6;

/// Since when; `None`: in use.
static SINCE: Mutex<Option<Instant>> = Mutex::new(None);

pub fn seconds() -> Result<f64, String> {
    static ON: OnceLock<Mutex<Option<Result<(), String>>>> = OnceLock::new();
    let mut on = ON.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner());
    if on.is_none() {
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let r = place().ok_or_else(|| "no Wayland desktop".to_string()).and_then(|p| UnixStream::connect(p).map_err(|e| e.to_string())).and_then(|s| listen(s, &SINCE, &tx));
            *SINCE.lock().unwrap_or_else(|e| e.into_inner()) = None;
            let _ = tx.send(r);
        });
        *on = Some(rx.recv_timeout(PATIENCE).unwrap_or_else(|_| Err("the desktop does not answer".into())));
    }
    on.clone().unwrap_or(Ok(()))?;
    Ok(SINCE.lock().unwrap_or_else(|e| e.into_inner()).map_or(0.0, |t| t.elapsed().as_secs_f64()))
}

fn place() -> Option<PathBuf> {
    let name = PathBuf::from(std::env::var_os("WAYLAND_DISPLAY").filter(|n| !n.is_empty())?);
    if name.is_absolute() { Some(name) } else { Some(PathBuf::from(std::env::var_os("XDG_RUNTIME_DIR")?).join(name)) }
}

/// Says `Ok` through `ready` as soon as the desktop has taken the wish, and then stays until the connection ends.
fn listen(mut s: UnixStream, since: &Mutex<Option<Instant>>, ready: &mpsc::Sender<Result<(), String>>) -> Result<(), String> {
    let io = |e: io::Error| e.to_string();
    say(&mut s, DISPLAY, 1, &[Value::Number(REGISTRY)]).map_err(io)?; // get_registry
    say(&mut s, DISPLAY, 0, &[Value::Number(ANSWERED)]).map_err(io)?; // sync: "done" comes after everything there is
    let (mut notifier, mut seat) = (None, None);
    loop {
        let (who, kind, body) = hear(&mut s).map_err(io)?;
        match (who, kind) {
            (DISPLAY, 0) => return Err("the desktop refused it".into()),
            (REGISTRY, 0) => {
                let (name, what, version) = global(&body).ok_or("the desktop said something else")?;
                match what.as_str() {
                    "ext_idle_notifier_v1" => notifier = Some((name, version.min(2))),
                    "wl_seat" if seat.is_none() => seat = Some(name),
                    _ => {}
                }
            }
            (ANSWERED, 0) => {
                let (Some((notifier, version)), Some(seat)) = (notifier, seat) else { return Err("this desktop does not say it".into()) };
                for (name, what, version, id) in [(notifier, "ext_idle_notifier_v1", version, NOTIFIER), (seat, "wl_seat", 1, SEAT)] {
                    say(&mut s, REGISTRY, 0, &[Value::Number(name), Value::Text(what), Value::Number(version), Value::Number(id)]).map_err(io)?;
                }
                // From version 2 on there is a wish that a running film does not hold up, as X11 counts.
                say(&mut s, NOTIFIER, if version > 1 { 2 } else { 1 }, &[Value::Number(NOTICE), Value::Number(AFTER.as_millis() as u32), Value::Number(SEAT)]).map_err(io)?;
                let _ = ready.send(Ok(()));
            }
            (NOTICE, 0) => *since.lock().unwrap_or_else(|e| e.into_inner()) = Instant::now().checked_sub(AFTER),
            (NOTICE, 1) => *since.lock().unwrap_or_else(|e| e.into_inner()) = None,
            _ => {}
        }
    }
}

enum Value<'a> {
    Number(u32),
    Text(&'a str),
}
fn say(s: &mut impl Write, who: u32, kind: u32, values: &[Value]) -> io::Result<()> {
    let mut b = vec![];
    for v in values {
        match v {
            Value::Number(n) => b.extend(n.to_ne_bytes()),
            Value::Text(t) => {
                b.extend((t.len() as u32 + 1).to_ne_bytes()); // with the zero at its end, filled up to four
                b.extend(t.as_bytes());
                b.resize((b.len() + 1).next_multiple_of(4), 0);
            }
        }
    }
    let mut all = who.to_ne_bytes().to_vec();
    all.extend((((b.len() as u32 + 8) << 16) | kind).to_ne_bytes());
    all.extend(b);
    s.write_all(&all)
}
fn hear(s: &mut impl Read) -> io::Result<(u32, u32, Vec<u8>)> {
    let mut head = [0; 8];
    s.read_exact(&mut head)?;
    let (who, rest) = (word(&head, 0).unwrap_or(0), word(&head, 4).unwrap_or(0));
    let mut body = vec![0; ((rest >> 16) as usize).saturating_sub(8)];
    s.read_exact(&mut body)?;
    Ok((who, rest & 0xffff, body))
}
fn word(b: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_ne_bytes(b.get(at..at.checked_add(4)?)?.try_into().ok()?))
}
/// What the desktop has: its number, its name and its version.
fn global(b: &[u8]) -> Option<(u32, String, u32)> {
    let long = word(b, 4)? as usize;
    let text = b.get(8..8usize.checked_add(long.checked_sub(1)?)?)?;
    Some((word(b, 0)?, String::from_utf8_lossy(text).into_owned(), word(b, 8 + long.next_multiple_of(4))?))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A desktop as far as this one needs it: tells what it has, takes the wish, and says what the test wants.
    fn desktop(mut s: UnixStream, has: &[(u32, &str, u32)], then: impl FnOnce(&mut UnixStream, Vec<(u32, u32, Vec<u8>)>)) {
        assert_eq!(hear(&mut s).unwrap(), (1, 1, REGISTRY.to_ne_bytes().to_vec()));
        assert_eq!(hear(&mut s).unwrap(), (1, 0, ANSWERED.to_ne_bytes().to_vec()));
        for (name, what, version) in has {
            say(&mut s, REGISTRY, 0, &[Value::Number(*name), Value::Text(what), Value::Number(*version)]).unwrap();
        }
        say(&mut s, ANSWERED, 0, &[Value::Number(0)]).unwrap();
        let asked = (0..3).map_while(|_| hear(&mut s).ok()).collect();
        then(&mut s, asked);
    }

    #[test]
    fn a_second_of_rest_is_told_and_input_ends_it() {
        let (here, there) = UnixStream::pair().unwrap();
        let since: &'static Mutex<Option<Instant>> = Box::leak(Box::default());
        let (tx, rx) = mpsc::channel();
        let own = std::thread::spawn(move || listen(here, since, &tx));
        let is = |rest: bool| (0..200).any(|_| { std::thread::sleep(Duration::from_millis(5)); since.lock().unwrap().is_some() == rest });
        desktop(there, &[(7, "wl_compositor", 6), (11, "wl_seat", 9), (12, "wl_seat", 9), (30, "ext_idle_notifier_v1", 2)], |s, asked| {
            assert_eq!(global(&asked[0].2[..]).map(|g| (g.0, g.1, g.2)), Some((30, "ext_idle_notifier_v1".into(), 2)));
            assert_eq!(global(&asked[1].2[..]).map(|g| (g.0, g.1, g.2)), Some((11, "wl_seat".into(), 1)));
            assert_eq!((asked[2].0, asked[2].1), (NOTIFIER, 2));
            assert_eq!([0, 4, 8].map(|i| word(&asked[2].2, i).unwrap()), [NOTICE, 1000, SEAT]);
            assert_eq!(rx.recv_timeout(PATIENCE).unwrap(), Ok(()));
            say(s, NOTICE, 0, &[]).unwrap();
            assert!(is(true));
            assert!(since.lock().unwrap().unwrap().elapsed() >= AFTER);
            say(s, NOTICE, 1, &[]).unwrap();
            assert!(is(false));
        });
        assert!(own.join().unwrap().is_err(), "it ends with the connection");
    }

    #[test]
    fn a_desktop_that_does_not_say_it_is_told_apart() {
        for has in [&[(11, "wl_seat", 9)][..], &[(30, "ext_idle_notifier_v1", 1)][..], &[][..]] {
            let (here, there) = UnixStream::pair().unwrap();
            let (tx, _rx) = mpsc::channel();
            let own = std::thread::spawn(move || listen(here, Box::leak(Box::default()), &tx));
            desktop(there, has, |_, asked| assert!(asked.is_empty()));
            assert_eq!(own.join().unwrap(), Err("this desktop does not say it".into()));
        }
    }

    #[test]
    fn nonsense_breaks_nothing() {
        for b in [&[][..], &[1, 2, 3][..], &[0; 8][..], &[255; 16][..]] {
            assert_eq!(global(b), None);
        }
    }
}
