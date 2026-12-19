'use strict';
// The Python program that opens a real kernel pty for a shell (pty.fork) and relays it over
// stdin/stdout, with resize messages (ESC ] 777 ; resize ; cols,rows BEL) taken out of the input.
// Used by the in-app terminals (pty.js) and by the persistent terminal host (pty-host.js), which
// runs under plain Node outside Electron, so this file has no other dependencies.

const PY_PTY_HELPER = `
import os, sys, pty, fcntl, struct, termios, select, signal, time

shell = sys.argv[1]
cols = int(sys.argv[2])
rows = int(sys.argv[3])
shell_args = sys.argv[4:] or ["-i"]

# The window size is set only from this side, on the master. The child used to set its own
# start size too, and when it ran after the app's first resize it put the old size back: the
# shell (and an agent CLI started in it) stayed at 100x28 while the panel showed 50 columns.
pid, master_fd = pty.fork()
if pid == 0:
    os.environ["TERM"] = "xterm-256color"
    os.execv(shell, [shell] + shell_args)

# Only the shell needs the shell-integration nonce; this relay (and anything it might start) must not carry it.
os.environ.pop("AKRON_SI_NONCE", None)

want = [rows, cols]
started = time.monotonic()

def set_size(r, c):
    want[0], want[1] = r, c
    try:
        fcntl.ioctl(master_fd, termios.TIOCSWINSZ, struct.pack("HHHH", r, c, 0, 0))
    except Exception:
        pass

def keep_size():
    # For the first seconds, put the asked size back if anything changed it.
    try:
        r, c = struct.unpack("HHHH", fcntl.ioctl(master_fd, termios.TIOCGWINSZ, b"\\0" * 8))[:2]
        if (r, c) != (want[0], want[1]):
            set_size(want[0], want[1])
    except Exception:
        pass

set_size(rows, cols)

def on_term(_signum, _frame):
    try:
        os.kill(pid, signal.SIGHUP)
    except Exception:
        pass
    try:
        os.kill(pid, signal.SIGKILL)
    except Exception:
        pass
    try:
        os.close(master_fd)
    except Exception:
        pass
    sys.exit(0)

signal.signal(signal.SIGTERM, on_term)
signal.signal(signal.SIGHUP, on_term)

stdin_fd = 0
MARK = b"\\x1b]777;resize;"
held = b""
# Keystrokes wait here and go to the pty only as fast as it takes them. A blocking write of a big paste
# stopped this loop from reading the program's output, so both sides waited forever (hunt, 12 Dec 2026).
outq = b""
fl = fcntl.fcntl(master_fd, fcntl.F_GETFL)
fcntl.fcntl(master_fd, fcntl.F_SETFL, fl | os.O_NONBLOCK)

def feed(data, more_waiting):
    # Keystrokes go to the shell in order; resize messages are taken out. A message cut at the
    # end of a full read is held until the rest arrives, never typed into the shell.
    global held, outq
    data = held + data
    held = b""
    while data:
        i = data.find(MARK)
        if i < 0:
            k = 0
            if more_waiting:
                for n in range(len(MARK) - 1, 0, -1):
                    if data.endswith(MARK[:n]):
                        k = n
                        break
            if len(data) > k:
                outq += data[:len(data) - k]
            held = data[len(data) - k:]
            return
        if i:
            outq += data[:i]
        j = data.find(b"\\x07", i + len(MARK))
        if j < 0:
            # An unterminated marker is held only while it could still be a resize message (a few bytes).
            # Longer than that it is ordinary input: send it to the shell instead of holding all later input.
            if len(data) - i > 64:
                outq += data[i:i + len(MARK)]
                data = data[i + len(MARK):]
                continue
            held = data[i:]
            return
        dim = data[i + len(MARK):j].decode("utf8", "ignore").split(",")
        if len(dim) == 2:
            try:
                set_size(int(dim[1]), int(dim[0]))
            except Exception:
                pass
        data = data[j + 1:]

exit_status = None  # the raw waitpid status once the shell has been reaped
stdin_closed = False  # our stdin ended (the app closed the terminal) while the shell was still running

def status_to_code(st):
    # Report what the shell really did: its exit code, or 128 + n when signal n ended it.
    try:
        if os.WIFEXITED(st):
            return os.WEXITSTATUS(st)
        if os.WIFSIGNALED(st):
            return 128 + os.WTERMSIG(st)
    except Exception:
        pass
    return 0

def drain_master():
    # Output the shell wrote just before it exited is still in the pty: copy it out before closing.
    deadline = time.monotonic() + 0.5
    while time.monotonic() < deadline:
        try:
            r, _, _ = select.select([master_fd], [], [], 0.02)
        except Exception:
            return
        if master_fd not in r:
            return
        try:
            data = os.read(master_fd, 65536)
        except BlockingIOError:
            return
        except OSError:
            return
        if not data:
            return
        try:
            os.write(1, data)
        except OSError:
            return

def reap(wait_s):
    global exit_status
    if exit_status is not None:
        return
    deadline = time.monotonic() + wait_s
    while True:
        try:
            wpid, st = os.waitpid(pid, os.WNOHANG)
        except ChildProcessError:
            return
        except OSError:
            return
        if wpid == pid:
            exit_status = st
            return
        if time.monotonic() >= deadline:
            return
        time.sleep(0.01)

while True:
    watch = [master_fd] + ([stdin_fd] if len(outq) < (1 << 20) else [])
    try:
        rlist, wlist, _ = select.select(watch, [master_fd] if outq else [], [], 0.05 if time.monotonic() - started < 3 else 0.25)
    except Exception:
        break
    if outq and master_fd in wlist:
        try:
            n = os.write(master_fd, outq[:4096])
            outq = outq[n:]
        except BlockingIOError:
            pass
        except OSError:
            break
    if time.monotonic() - started < 3:
        keep_size()
    if master_fd in rlist:
        try:
            data = os.read(master_fd, 4096)
            if not data:
                break
            os.write(1, data)
        except BlockingIOError:
            pass
        except OSError:
            break
    if stdin_fd in rlist:
        try:
            data = os.read(stdin_fd, 4096)
            if not data:
                stdin_closed = True
                break
            feed(data, len(data) == 4096)
        except OSError:
            stdin_closed = True
            break
    try:
        wpid, status = os.waitpid(pid, os.WNOHANG)
        if wpid == pid:
            exit_status = status
            drain_master()
            break
    except ChildProcessError:
        break

if exit_status is None and not stdin_closed:
    # The pty closed first (EOF/EIO): the shell is exiting; collect its status.
    drain_master()
    reap(1.0)

# Our stdin closed while the shell is still running: close the master FIRST. That hangup is what
# ends the shell, so waiting for the shell before it (the old order) only stalled a full second.
try:
    os.close(master_fd)
except Exception:
    pass

if exit_status is None:
    # The hangup from closing the master ends the shell: collect its status.
    reap(0.5)

try:
    sys.stdout.flush()
except Exception:
    pass
os._exit(status_to_code(exit_status) if exit_status is not None else 0)
`;

module.exports = { PY_PTY_HELPER };
