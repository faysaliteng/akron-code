#!/usr/bin/env python3
"""akron-drive.py - the Linux hands and eyes of the Akron end-to-end robot.

Same commands and the same one-line JSON answers as akron-drive.swift (macOS) and
akron-drive.ps1 (Windows). Finds controls through AT-SPI (python3-gi + gir1.2-atspi-2.0; the
whole tree of the app, Chromium's web content included when the app runs with
--force-renderer-accessibility) and drives them with real X11 input through xdotool, falling back
to AT-SPI's own synthesized events. e2e/robot/platform.mjs maps the scenarios' macOS roles to the
AT-SPI role names used here, and cmd+ to ctrl+.

  akron-drive.py trusted
  akron-drive.py front
  akron-drive.py activate <process>
  akron-drive.py find  <process> [--role R[,R2]] [--title T] [--contains C] [--all]
  akron-drive.py click <process> [same filters] [--nth N]
  akron-drive.py clickxy <x> <y>
  akron-drive.py type  <process> <text>    refuses when another app is in front (keystrokes are global)
  akron-drive.py key   <process> <combo>   e.g. return, escape, ctrl+a, shift+tab, f5
  akron-drive.py texts <process> [--limit N]
  akron-drive.py setvalue <process> [filters]   value from AKRON_DRIVE_VALUE (never on the command line)
  akron-drive.py windows <process>
  akron-drive.py screenshot <file.png> [x y w h]
  akron-drive.py closewindow <window id>
  akron-drive.py keyspec <combo>            the xdotool key name (no screen use; for tests)

Needs an X11 session (a desktop or Xvfb) with the AT-SPI bus running. Wayland does not give
screen coordinates to AT-SPI clients, so run the robot on X11.
"""
import json
import os
import shutil
import subprocess
import sys
import time

ATSPI = None
ATSPI_ERROR = ''
try:  # imported lazily-safe: keyspec and the help text work without it
    import gi
    gi.require_version('Atspi', '2.0')
    from gi.repository import Atspi as ATSPI  # noqa: N812
except Exception as e:  # pragma: no cover - depends on the machine
    ATSPI_ERROR = str(e)


def emit(obj):
    sys.stdout.write(json.dumps(obj, sort_keys=True) + '\n')
    sys.stdout.flush()
    sys.exit(1 if obj.get('ok') is False else 0)


def fail(msg):
    emit({'ok': False, 'error': msg})


# ---------------------------------------------------------------- keys (pure)

NAMED = {
    'return': 'Return', 'enter': 'Return', 'tab': 'Tab', 'space': 'space', 'delete': 'BackSpace',
    'backspace': 'BackSpace', 'escape': 'Escape', 'esc': 'Escape', 'left': 'Left', 'right': 'Right',
    'up': 'Up', 'down': 'Down', 'home': 'Home', 'end': 'End', 'pageup': 'Page_Up', 'pagedown': 'Page_Down',
    'forwarddelete': 'Delete', ',': 'comma', '.': 'period', '/': 'slash', '-': 'minus', '=': 'equal',
    ';': 'semicolon', "'": 'apostrophe', '[': 'bracketleft', ']': 'bracketright', '\\': 'backslash', '`': 'grave',
}
MODS = {'cmd': 'ctrl', 'command': 'ctrl', 'ctrl': 'ctrl', 'control': 'ctrl', 'shift': 'shift',
        'alt': 'alt', 'option': 'alt', 'super': 'super', 'win': 'super', 'meta': 'super'}


def keyspec(combo):
    """'cmd+a' -> 'ctrl+a', 'return' -> 'Return': the name xdotool key understands."""
    mods, main = [], None
    for part in str(combo).lower().split('+'):
        if part in MODS:
            mods.append(MODS[part])
        elif part:
            main = part
    if main is None:
        raise ValueError('no key in combo: %s' % combo)
    if main in NAMED:
        main = NAMED[main]
    elif len(main) > 1 and not (main.startswith('f') and main[1:].isdigit()):
        raise ValueError('unknown key: %s' % main)
    elif main.startswith('f') and main[1:].isdigit():
        main = main.upper()
    return '+'.join(mods + [main])


# ---------------------------------------------------------------- filters (pure)

def parse_filter(args):
    f = {'roles': [], 'title': None, 'contains': None, 'nth': 0, 'all': False, 'limit': 400, 'subrole': None}
    i = 0
    while i < len(args):
        a = args[i]
        v = args[i + 1] if i + 1 < len(args) else ''
        if a == '--role':
            f['roles'] = [r.strip().lower() for r in v.split(',') if r.strip()]
            i += 2
        elif a == '--subrole':
            f['subrole'] = v
            i += 2
        elif a == '--title':
            f['title'] = v
            i += 2
        elif a == '--contains':
            f['contains'] = v
            i += 2
        elif a == '--nth':
            f['nth'] = int(v or 0)
            i += 2
        elif a == '--limit':
            f['limit'] = int(v or 400)
            i += 2
        elif a == '--all':
            f['all'] = True
            i += 1
        else:
            i += 1
    return f


def matches(n, f):
    if f['roles'] and n['role'].lower() not in f['roles']:
        return False
    if f['title'] is not None:
        if not any(p.lower() == f['title'].lower() for p in n['label'].split(' | ')):
            return False
    if f['contains'] is not None and f['contains'].lower() not in n['label'].lower():
        return False
    fr = n['frame']
    return bool(fr and fr['w'] > 0 and fr['h'] > 0)


def describe(n):
    fr = n['frame'] or {'x': 0, 'y': 0, 'w': 0, 'h': 0}
    return {'role': n['role'], 'label': n['label'][:200], 'x': fr['x'], 'y': fr['y'], 'w': fr['w'], 'h': fr['h']}


# ---------------------------------------------------------------- AT-SPI

def need_atspi():
    if ATSPI is None:
        fail('AT-SPI is not available (%s): install python3-gi and gir1.2-atspi-2.0' % ATSPI_ERROR)


def proc_names(pid):
    names = set()
    try:
        with open('/proc/%d/comm' % pid) as fh:
            names.add(fh.read().strip().lower())
    except OSError:
        pass
    try:
        names.add(os.path.basename(os.readlink('/proc/%d/exe' % pid)).lower())
    except OSError:
        pass
    return names


def app_pids(target):
    t = target.lower()
    pids = []
    for d in os.listdir('/proc'):
        if d.isdigit() and t in proc_names(int(d)):
            pids.append(int(d))
    return pids


def find_apps(target):
    need_atspi()
    t = target.lower()
    desktop = ATSPI.get_desktop(0)
    out = []
    for i in range(desktop.get_child_count()):
        app = desktop.get_child_at_index(i)
        if app is None:
            continue
        try:
            name = (app.get_name() or '').lower()
            pid = app.get_process_id()
        except Exception:
            continue
        if name == t or t in proc_names(pid):
            out.append(app)
    if not out:
        fail('app not running (or not on the accessibility bus): %s' % target)
    return out


def safe(fn, default=''):
    try:
        v = fn()
        return default if v is None else v
    except Exception:
        return default


CHECKABLE = {'radio button', 'check box', 'toggle button', 'radio menu item', 'check menu item'}


def node_of(acc):
    role = safe(acc.get_role_name)
    parts = []
    for s in (safe(acc.get_name), safe(acc.get_description)):
        if s and s not in parts:
            parts.append(s)
    count = safe(lambda: ATSPI.Text.get_character_count(acc), 0)
    if count:
        txt = safe(lambda: ATSPI.Text.get_text(acc, 0, min(count, 4000)))
        if txt and txt not in parts:
            parts.append(txt)
    attrs = safe(acc.get_attributes, {}) or {}
    ph = attrs.get('placeholder-text') if hasattr(attrs, 'get') else None
    if ph and ph not in parts:
        parts.append(ph)
    if role in CHECKABLE:
        st = safe(acc.get_state_set, None)
        on = bool(st and (st.contains(ATSPI.StateType.CHECKED) or st.contains(ATSPI.StateType.PRESSED) or st.contains(ATSPI.StateType.SELECTED)))
        parts.append('1' if on else '0')
    fr = None
    ext = safe(lambda: acc.get_extents(ATSPI.CoordType.SCREEN), None)
    if ext is not None:
        fr = {'x': int(ext.x), 'y': int(ext.y), 'w': int(ext.width), 'h': int(ext.height)}
    return {'acc': acc, 'role': role, 'label': ' | '.join(parts), 'frame': fr}


def walk(target, limit=8000):
    out = []
    queue = []
    for app in find_apps(target):
        queue.extend(safe(lambda a=app: [a.get_child_at_index(i) for i in range(a.get_child_count())], []))
    while queue and len(out) < limit:
        acc = queue.pop(0)
        if acc is None:
            continue
        out.append(node_of(acc))
        n = safe(acc.get_child_count, 0)
        for i in range(min(n, 2000)):
            c = safe(lambda i=i: acc.get_child_at_index(i), None)
            if c is not None:
                queue.append(c)
    return out


def hits_of(nodes, f):
    seen = set()
    out = []
    for n in nodes:
        if not matches(n, f):
            continue
        fr = n['frame']
        k = (n['role'], n['label'], fr['x'], fr['y'], fr['w'], fr['h'])
        if k in seen:
            continue
        seen.add(k)
        out.append(n)
    return out


# ---------------------------------------------------------------- input (human pace)

def xdotool(*args):
    exe = shutil.which('xdotool')
    if not exe:
        return None
    return subprocess.run([exe] + [str(a) for a in args], capture_output=True, text=True, timeout=60)


def physical_click(x, y):
    r = xdotool('mousemove', '--sync', int(x), int(y))
    if r is not None and r.returncode == 0:
        time.sleep(0.04)
        xdotool('mousedown', 1)
        time.sleep(0.06)
        xdotool('mouseup', 1)
        time.sleep(0.08)
        return
    need_atspi()
    ATSPI.generate_mouse_event(int(x), int(y), 'b1c')
    time.sleep(0.08)


def type_text(s):
    r = xdotool('type', '--delay', 35, '--', s)
    if r is not None and r.returncode == 0:
        return
    need_atspi()
    ATSPI.generate_keyboard_event(0, s, ATSPI.KeySynthType.STRING)


def press_combo(combo):
    spec = keyspec(combo)
    r = xdotool('key', '--delay', 40, spec)
    if r is not None and r.returncode == 0:
        return
    fail('pressing %s needs xdotool (apt install xdotool)' % spec)


def pid_windows(pids):
    """Visible top-level X windows of these processes: [{id, x, y, w, h}]."""
    out = []
    for pid in pids:
        r = xdotool('search', '--onlyvisible', '--pid', pid)
        if r is None or r.returncode != 0:
            continue
        for wid in r.stdout.split():
            g = xdotool('getwindowgeometry', '--shell', wid)
            if g is None or g.returncode != 0:
                continue
            kv = dict(line.split('=', 1) for line in g.stdout.splitlines() if '=' in line)
            try:
                w, h = int(kv.get('WIDTH', 0)), int(kv.get('HEIGHT', 0))
                if w > 1 and h > 1:
                    out.append({'id': int(wid), 'x': int(kv.get('X', 0)), 'y': int(kv.get('Y', 0)), 'w': w, 'h': h})
            except ValueError:
                continue
    return out


def atspi_windows(target):
    out = []
    for app in find_apps(target):
        for i in range(safe(app.get_child_count, 0)):
            fr = safe(lambda i=i: app.get_child_at_index(i), None)
            if fr is None:
                continue
            st = safe(fr.get_state_set, None)
            if st is not None and not st.contains(ATSPI.StateType.SHOWING):
                continue
            n = node_of(fr)
            if n['frame'] and n['frame']['w'] > 0:
                out.append(dict(n['frame'], id=i))
    return out


def activate(target):
    pids = app_pids(target)
    for w in pid_windows(pids):
        r = xdotool('windowactivate', '--sync', w['id'])
        if r is not None and r.returncode == 0:
            time.sleep(0.4)
            return True
    wm = shutil.which('wmctrl')
    if wm:
        for w in pid_windows(pids):
            subprocess.run([wm, '-ia', hex(w['id'])], capture_output=True, timeout=10)
            time.sleep(0.4)
            return True
    return False


def front_pid():
    """The pid that owns the active X window, or None when it cannot be told (no xdotool, no window)."""
    r = xdotool('getactivewindow', 'getwindowpid')
    if r is None or r.returncode != 0:
        return None
    try:
        return int(r.stdout.strip())
    except ValueError:
        return None


def front_name():
    pid = front_pid()
    if pid is None:
        return ''
    names = proc_names(pid)
    return sorted(names)[0] if names else ''


def require_front(target):
    """Item 5: xdotool types into whatever window is active, so type and key refuse unless the target app is."""
    pids = app_pids(target)
    if not pids:
        fail('app not running: %s' % target)
    fp = front_pid()
    if fp is None:
        fail('cannot tell which app is in front (xdotool getactivewindow failed); nothing was typed')
    if fp not in pids:
        fail('another app is in front: %s (wanted %s); nothing was typed' % (front_name() or fp, target))


def inside_app_window(target, x, y):
    """Item 12: a click lands only inside one of the app's own windows."""
    wins = pid_windows(app_pids(target)) if shutil.which('xdotool') else atspi_windows(target)
    return any(w['x'] <= x < w['x'] + w['w'] and w['y'] <= y < w['y'] + w['h'] for w in wins)


def screenshot(path, rect):
    try:
        gi.require_version('Gdk', '3.0')
        from gi.repository import Gdk
        root = Gdk.get_default_root_window()
        if rect is None:
            rect = (0, 0, root.get_width(), root.get_height())
        pb = Gdk.pixbuf_get_from_window(root, *rect)
        if pb is not None:
            pb.savev(path, 'png', [], [])
            return True
    except Exception:
        pass
    imp = shutil.which('import')  # ImageMagick
    if imp:
        args = [imp, '-window', 'root']
        if rect is not None:
            args += ['-crop', '%dx%d+%d+%d' % (rect[2], rect[3], rect[0], rect[1])]
        return subprocess.run(args + [path], capture_output=True, timeout=30).returncode == 0
    return False


# ---------------------------------------------------------------- commands

def main(argv):
    if len(argv) < 2:
        fail('usage: akron-drive.py <command> ...')
    cmd, rest = argv[1], argv[2:]

    if cmd == 'keyspec':
        try:
            emit({'ok': True, 'key': keyspec(rest[0] if rest else '')})
        except ValueError as e:
            fail(str(e))
    if cmd == 'trusted':
        if ATSPI is None:
            emit({'ok': True, 'trusted': False, 'error': ATSPI_ERROR})
        apps = safe(lambda: ATSPI.get_desktop(0).get_child_count(), -1)
        ok = bool(os.environ.get('DISPLAY')) and apps >= 0
        emit({'ok': True, 'trusted': ok, 'apps': apps, 'display': os.environ.get('DISPLAY', ''),
              'xdotool': bool(shutil.which('xdotool')), 'session': os.environ.get('XDG_SESSION_TYPE', '')})
    if cmd == 'front':
        emit({'ok': True, 'bundleId': front_name()})
    if cmd == 'activate':
        if not rest:
            fail('activate needs a process name')
        activate(rest[0])
        emit({'ok': True, 'front': front_name()})
    if cmd in ('find', 'click', 'texts'):
        if not rest:
            fail('%s needs a process name' % cmd)
        f = parse_filter(rest[1:])
        nodes = walk(rest[0])
        if cmd == 'texts':
            texts = [n['label'] for n in nodes if n['role'] in ('static', 'label', 'text', 'heading', 'entry', 'paragraph') and n['label']]
            emit({'ok': True, 'count': len(texts), 'texts': texts[-f['limit']:]})
        hits = hits_of(nodes, f)
        if cmd == 'find':
            emit({'ok': True, 'count': len(hits), 'matches': [describe(n) for n in (hits if f['all'] else hits[:25])]})
        if f['nth'] >= len(hits):
            fail('no element matches %s' % rest[1:])
        n = hits[f['nth']]
        if front_name() not in proc_names(next(iter(app_pids(rest[0])), -1)):
            activate(rest[0])
        fr = n['frame']
        cx, cy = fr['x'] + fr['w'] / 2, fr['y'] + fr['h'] / 2
        if not inside_app_window(rest[0], cx, cy):
            fail('element centre (%d, %d) is outside every window of %s: not clicked' % (cx, cy, rest[0]))
        physical_click(cx, cy)
        emit({'ok': True, 'clicked': describe(n)})
    if cmd == 'setvalue':
        if not rest:
            fail('setvalue needs a process name')
        value = os.environ.get('AKRON_DRIVE_VALUE', '')
        f = parse_filter(rest[1:])
        hits = hits_of(walk(rest[0]), f)
        if f['nth'] >= len(hits):
            fail('no element matches %s' % rest[1:])
        acc = hits[f['nth']]['acc']
        safe(lambda: ATSPI.Component.grab_focus(acc), False)
        if not safe(lambda: ATSPI.EditableText.set_text_contents(acc, value), False):
            fail('could not set value (the element is not editable through AT-SPI)')
        emit({'ok': True})
    if cmd == 'windows':
        if not rest:
            fail('windows needs a process name')
        wins = pid_windows(app_pids(rest[0])) if shutil.which('xdotool') else atspi_windows(rest[0])
        emit({'ok': True, 'windows': wins})
    if cmd == 'clickxy':
        if len(rest) < 2:
            fail('clickxy needs x y')
        physical_click(float(rest[0]), float(rest[1]))
        emit({'ok': True})
    if cmd == 'type':
        if not rest:
            fail('type needs a process name and the text')
        require_front(rest[0])
        type_text(' '.join(rest[1:]))
        emit({'ok': True})
    if cmd == 'key':
        if len(rest) < 2:
            fail('key needs a process name and a combo')
        require_front(rest[0])
        try:
            press_combo(rest[1])
        except ValueError as e:
            fail(str(e))
        emit({'ok': True})
    if cmd == 'screenshot':
        if not rest:
            fail('screenshot needs a file')
        rect = tuple(int(float(v)) for v in rest[1:5]) if len(rest) >= 5 else None
        if not screenshot(rest[0], rect):
            fail('screenshot failed: needs python3-gi with Gdk 3, or ImageMagick (import)')
        emit({'ok': True, 'file': rest[0]})
    if cmd == 'closewindow':
        if not rest:
            fail('closewindow needs a window id')
        wm = shutil.which('wmctrl')
        if wm and subprocess.run([wm, '-ic', hex(int(rest[0]))], capture_output=True, timeout=10).returncode == 0:
            emit({'ok': True})
        r = xdotool('windowclose', rest[0])
        if r is not None and r.returncode == 0:
            emit({'ok': True})
        fail('closing a window needs wmctrl or a recent xdotool')
    fail('unknown command %s' % cmd)


if __name__ == '__main__':
    main(sys.argv)
