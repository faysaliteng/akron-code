#!/usr/bin/env python3
"""SwoopDive: Linux native helper (AT-SPI2 over GObject introspection).

The same JSON-lines protocol as the macOS helper (native/computer-helper): one request per line on
stdin, one answer per line on stdout. Commands: ping, front, ax_tree, ax_node, click, move, type, key,
scroll, activity, activate. Input goes through AT-SPI's own device-event generation (XTest under X11,
the compositor's portal under Wayland where the session allows it). A `pid` on an input command is
honoured for the target check only: Linux has no per-process event posting, so the loop's Background
mode is the same as Drive mode here and the adapter says so.

Needs: python3-gi and gir1.2-atspi-2.0 (Debian/Ubuntu), python3-gobject + at-spi2-core (Fedora).
"""
import json
import os
import shutil
import subprocess
import sys
import time

HELPER_VERSION = '1.0.0'

try:
    import gi  # type: ignore
    gi.require_version('Atspi', '2.0')
    from gi.repository import Atspi  # type: ignore
    ATSPI = True
except Exception as e:  # pragma: no cover - depends on the machine
    ATSPI = False
    ATSPI_ERR = str(e)

snaps = {}
snap_order = []
snap_seq = 0
last_post = 0.0
base_cursor = None


def out(o):
    sys.stdout.write(json.dumps(o, ensure_ascii=False) + '\n')
    sys.stdout.flush()


def fail(code, msg):
    return {'ok': False, 'code': code, 'error': msg}


def num(v, d):
    try:
        return float(v) if v is not None and v != '' else d
    except Exception:
        return d


def desktop():
    return Atspi.get_desktop(0)


def app_info(app):
    try:
        return {'name': app.get_name() or '', 'bundleId': '', 'pid': int(app.get_process_id() or 0), 'kind': 'native'}
    except Exception:
        return {'name': '', 'bundleId': '', 'pid': 0, 'kind': 'native'}


def active_window(app):
    try:
        for k in range(app.get_child_count()):
            w = app.get_child_at_index(k)
            st = w.get_state_set()
            if st.contains(Atspi.StateType.ACTIVE):
                return w
    except Exception:
        pass
    return None


def front_app():
    d = desktop()
    for k in range(d.get_child_count()):
        a = d.get_child_at_index(k)
        if a and active_window(a) is not None:
            return a
    return None


def find_app(name):
    n = str(name or '').strip().lower()
    if not n:
        return None
    d = desktop()
    best = None
    for k in range(d.get_child_count()):
        a = d.get_child_at_index(k)
        if not a:
            continue
        an = (a.get_name() or '').lower()
        if an == n:
            return a
        if n in an and best is None:
            best = a
    return best


def target_app(req):
    name = str(req.get('app') or '')
    if name:
        a = find_app(name)
        if a is None:
            raise RuntimeError('no_app|No running app named "%s"' % name)
        return a
    a = front_app()
    if a is None:
        raise RuntimeError('no_front|no active window')
    return a


def rect_of(node):
    try:
        comp = node.get_component_iface()
        if comp is None:
            return None
        r = comp.get_extents(Atspi.CoordType.SCREEN)
        if r.width > 0 and r.height > 0:
            return (int(r.x), int(r.y), int(r.width), int(r.height))
    except Exception:
        pass
    return None


def actions_of(node):
    acts = []
    try:
        act = node.get_action_iface()
        if act:
            for k in range(act.get_n_actions()):
                nm = (act.get_action_name(k) or '').lower()
                if nm in ('click', 'press', 'activate', 'jump', 'open'):
                    acts.append('Press')
                elif nm == 'toggle':
                    acts += ['Press', 'Toggle']
                elif nm in ('expand', 'expand or contract'):
                    acts.append('ShowMenu')
                elif nm:
                    acts.append(nm[:1].upper() + nm[1:])
    except Exception:
        pass
    try:
        if node.get_text_iface() is not None and node.get_editable_text_iface() is not None:
            acts.append('SetValue')
    except Exception:
        pass
    seen = []
    for a in acts:
        if a not in seen:
            seen.append(a)
    return seen


def node_dict(node, i, p, d):
    n = {'i': i, 'p': p, 'd': d, 'role': node.get_role_name() or ''}
    r = rect_of(node)
    if r:
        n['x'], n['y'], n['w'], n['h'] = r
    t = node.get_name() or ''
    if t:
        n['title'] = t[:120]
    desc = node.get_description() or ''
    if desc:
        n['desc'] = desc[:120]
    st = node.get_state_set()
    if n['role'] == 'password text':
        n['subrole'] = 'AXSecureTextField'
    elif r:
        try:
            tx = node.get_text_iface()
            if tx is not None:
                # A text that is being written is told whole; of a very long one its beginning and its end, for what is added to it comes at the end.
                size = tx.get_character_count()
                if not st.contains(Atspi.StateType.EDITABLE):
                    v = tx.get_text(0, min(120, size))
                elif size <= 920:
                    v = tx.get_text(0, size)
                else:
                    v = tx.get_text(0, 300) + ' […] ' + tx.get_text(size - 600, size)
                if v:
                    n['value'] = v
        except Exception:
            pass
    if not st.contains(Atspi.StateType.ENABLED) and not st.contains(Atspi.StateType.SENSITIVE):
        n['enabled'] = False
    if st.contains(Atspi.StateType.FOCUSED):
        n['focused'] = True
    if r:
        a = actions_of(node)
        if a:
            n['actions'] = a
    return n


def ax_tree(req):
    global snap_seq
    started = time.time()
    app = target_app(req)
    budget = min(15000, max(200, num(req.get('budgetMs'), 2500))) / 1000.0
    max_nodes = int(min(20000, max(50, num(req.get('maxNodes'), 3000))))
    roots = []
    try:
        for k in range(app.get_child_count()):
            w = app.get_child_at_index(k)
            if w is not None:
                roots.append(w)
    except Exception:
        pass
    els, parents, depths = [], [], []
    for r in roots:
        els.append(r); parents.append(-1); depths.append(0)
    nodes, secure = [], []
    head, timed_out, truncated, focus = 0, False, False, None
    while head < len(els):
        if time.time() - started > budget:
            timed_out = True; break
        if head >= max_nodes:
            truncated = True; break
        el = els[head]
        try:
            n = node_dict(el, head, parents[head], depths[head])
            if n.get('focused'):
                focus = n
            if n.get('subrole') == 'AXSecureTextField' and 'x' in n:
                secure.append({'x': n['x'], 'y': n['y'], 'w': n['w'], 'h': n['h']})
            nodes.append(n)
            if depths[head] < 60:
                for k in range(min(el.get_child_count(), 2000)):
                    ch = el.get_child_at_index(k)
                    if ch is not None:
                        els.append(ch); parents.append(head); depths.append(depths[head] + 1)
        except Exception:
            pass
        head += 1
    snap_seq += 1
    snap = 'l%d' % snap_seq
    snaps[snap] = els
    snap_order.append(snap)
    while len(snap_order) > 6:
        snaps.pop(snap_order.pop(0), None)
    res = {'ok': True, 'snap': snap, 'nodes': nodes, 'inspected': head, 'timedOut': timed_out, 'truncated': truncated,
           'elapsedMs': int((time.time() - started) * 1000), 'app': app_info(app), 'secureFrames': secure, 'focusKnown': focus is not None}
    if focus is not None:
        res['focus'] = {'role': focus['role'], 'subrole': focus.get('subrole', ''), 'inTree': True, 'secure': focus.get('subrole') == 'AXSecureTextField',
                        'title': focus.get('title', ''), 'x': focus.get('x'), 'y': focus.get('y'), 'w': focus.get('w'), 'h': focus.get('h')}
    w = active_window(app)
    if w is not None:
        res['focusedWindow'] = w.get_name() or ''
    return res


def ax_node(req):
    snap = str(req.get('snap') or '')
    if snap not in snaps:
        return fail('snap_gone', 'snapshot %s is no longer held (take a new one)' % snap)
    els = snaps[snap]
    idx = int(num(req.get('index'), -1))
    if idx < 0 or idx >= len(els):
        return fail('bad_index', 'no element %d in snapshot %s' % (idx, snap))
    el = els[idx]
    try:
        node = node_dict(el, idx, -1, 0)
    except Exception:
        return fail('stale', 'element %d of %s is gone' % (idx, snap))
    if not node.get('role') and 'x' not in node:
        return fail('stale', 'element %d of %s is gone' % (idx, snap))
    action = str(req.get('action') or 'press')
    res = {'ok': True, 'snap': snap, 'index': idx, 'node': node}
    if action == 'refresh':
        return res
    if action == 'focus':
        comp = el.get_component_iface()
        if comp is not None and comp.grab_focus():
            res['via'] = 'atspi-focus'
            return res
        return fail('ax_error', 'could not focus the element')
    if action == 'setValue':
        et = el.get_editable_text_iface()
        if et is None:
            return fail('no_action', 'the element offers no SetValue')
        v = str(req.get('value') or '')
        et.set_text_contents(v)
        res['via'] = 'atspi-set-text'
        res['valueLen'] = len(v)
        return res
    act = el.get_action_iface()
    if act is None:
        return fail('no_action', 'the element offers no %s' % action)
    names = [(act.get_action_name(k) or '').lower() for k in range(act.get_n_actions())]
    wanted = {'press': ('click', 'press', 'activate', 'jump', 'open', 'toggle'), 'showMenu': ('expand', 'expand or contract', 'menu'), 'pick': ('click', 'activate', 'select'), 'confirm': ('activate', 'click'), 'open': ('open', 'activate', 'click')}.get(action, (action.lower(),))
    for wname in wanted:
        if wname in names:
            if act.do_action(names.index(wname)):
                res['via'] = 'atspi-action'
                res['action'] = wname
                return res
            return fail('ax_error', '%s failed' % wname)
    return fail('no_action', 'the element offers no %s (actions: %s)' % (action, ', '.join(names)))


def mark():
    global last_post, base_cursor
    last_post = time.time()
    base_cursor = cursor_pos()


def cursor_pos():
    if shutil.which('xdotool'):
        try:
            o = subprocess.run(['xdotool', 'getmouselocation', '--shell'], capture_output=True, text=True, timeout=2).stdout
            d = dict(l.split('=', 1) for l in o.split() if '=' in l)
            return {'x': int(d.get('X', 0)), 'y': int(d.get('Y', 0))}
        except Exception:
            pass
    return None


def idle_ms():
    if shutil.which('xprintidle'):
        try:
            return int(subprocess.run(['xprintidle'], capture_output=True, text=True, timeout=2).stdout.strip() or 0)
        except Exception:
            pass
    return None


def do_click(req):
    x, y = int(num(req.get('x'), 0)), int(num(req.get('y'), 0))
    button = str(req.get('button') or 'left')
    clicks = int(max(1, min(3, num(req.get('clicks'), 1))))
    b = '3' if button == 'right' else '1'
    for k in range(clicks):
        Atspi.generate_mouse_event(x, y, 'b%sc' % b)
        if k < clicks - 1:
            time.sleep(0.06)
    mark()
    return {'ok': True, 'via': 'atspi-mouse', 'backgroundPosting': False}


def do_move(req):
    Atspi.generate_mouse_event(int(num(req.get('x'), 0)), int(num(req.get('y'), 0)), 'abs')
    mark()
    return {'ok': True}


def do_type(req):
    text = str(req.get('text') or '')
    delay = max(0, min(200, num(req.get('keyDelayMs'), 8))) / 1000.0
    for ch in text:
        if ch == '\n':
            Atspi.generate_keyboard_event(0xff0d, None, Atspi.KeySynthType.SYM)
        elif ch != '\r':
            Atspi.generate_keyboard_event(0, ch, Atspi.KeySynthType.STRING)
        if delay:
            time.sleep(delay)
    mark()
    return {'ok': True, 'via': 'atspi-keyboard', 'chars': len(text), 'backgroundPosting': False}


KEYSYMS = {'return': 0xff0d, 'enter': 0xff0d, 'tab': 0xff09, 'escape': 0xff1b, 'esc': 0xff1b, 'space': 0x020, 'backspace': 0xff08, 'delete': 0xffff, 'forwarddelete': 0xffff,
           'up': 0xff52, 'down': 0xff54, 'left': 0xff51, 'right': 0xff53, 'home': 0xff50, 'end': 0xff57, 'pageup': 0xff55, 'pagedown': 0xff56}
MODSYMS = {'cmd': 0xffe3, 'command': 0xffe3, 'ctrl': 0xffe3, 'control': 0xffe3, 'alt': 0xffe9, 'option': 0xffe9, 'shift': 0xffe1, 'win': 0xffeb, 'super': 0xffeb, 'meta': 0xffeb}
for _i in range(1, 13):
    KEYSYMS['f%d' % _i] = 0xffbd + _i


def do_key(req):
    parts = [p for p in str(req.get('combo') or '').lower().replace('-', '+').split('+') if p]
    mods, key = [], None
    for p in parts:
        if p in MODSYMS:
            mods.append(MODSYMS[p])
        elif p in KEYSYMS:
            key = KEYSYMS[p]
        elif len(p) == 1:
            key = ord(p)
        else:
            raise RuntimeError('bad_key|unknown key "%s"' % p)
    if key is None:
        raise RuntimeError('bad_key|no key in the combo')
    hold = max(0, min(2000, num(req.get('holdMs'), 0))) / 1000.0
    for m in mods:
        Atspi.generate_keyboard_event(m, None, Atspi.KeySynthType.PRESS)
    Atspi.generate_keyboard_event(key, None, Atspi.KeySynthType.PRESS)
    if hold:
        time.sleep(hold)
    Atspi.generate_keyboard_event(key, None, Atspi.KeySynthType.RELEASE)
    for m in reversed(mods):
        Atspi.generate_keyboard_event(m, None, Atspi.KeySynthType.RELEASE)
    mark()
    return {'ok': True, 'via': 'atspi-keyboard', 'backgroundPosting': False}


def do_scroll(req):
    dx, dy = int(num(req.get('dx'), 0)), int(num(req.get('dy'), 0))
    pos = cursor_pos() or {'x': 0, 'y': 0}
    for _ in range(min(20, abs(dy))):
        Atspi.generate_mouse_event(pos['x'], pos['y'], 'b%dc' % (5 if dy > 0 else 4))
    for _ in range(min(20, abs(dx))):
        Atspi.generate_mouse_event(pos['x'], pos['y'], 'b%dc' % (7 if dx > 0 else 6))
    mark()
    return {'ok': True, 'via': 'atspi-mouse', 'backgroundPosting': False}


def do_activity(req):
    global base_cursor
    now = time.time()
    since_post = int((now - last_post) * 1000) if last_post else 10 ** 9
    idle = idle_ms()
    cur = cursor_pos()
    if req.get('rebaseline') or base_cursor is None:
        base_cursor = cur
    moved = bool(cur and base_cursor and (abs(cur['x'] - base_cursor['x']) > 2 or abs(cur['y'] - base_cursor['y']) > 2))
    window = int(num(req.get('windowMs'), 1200))
    user = (idle is not None and idle < window and since_post > 300) or (moved and since_post > 300)
    return {'ok': True, 'sincePostMs': since_post, 'mouseIdleMs': idle, 'keyIdleMs': idle, 'clickIdleMs': idle, 'scrollIdleMs': idle, 'cursor': cur, 'pointerMoved': moved, 'userInput': bool(user), 'idleKnown': idle is not None}


def do_activate(req):
    a = find_app(req.get('app'))
    if a is None:
        return fail('no_app', 'No running app named "%s"' % req.get('app'))
    for k in range(a.get_child_count()):
        w = a.get_child_at_index(k)
        comp = w.get_component_iface() if w is not None else None
        if comp is not None and comp.grab_focus():
            break
    time.sleep(0.15)
    return {'ok': True, 'app': app_info(a)}


def main():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except Exception:
            out(fail('bad_json', 'not JSON'))
            continue
        cmd = str(req.get('cmd') or '')
        try:
            if cmd == 'ping':
                res = {'ok': True, 'version': HELPER_VERSION, 'trusted': ATSPI, 'platform': 'linux', 'layout': 'atspi', 'wayland': bool(os.environ.get('WAYLAND_DISPLAY')), 'error': None if ATSPI else ATSPI_ERR}
            elif not ATSPI:
                res = fail('no_atspi', 'AT-SPI is not available: install python3-gi and gir1.2-atspi-2.0 (' + ATSPI_ERR + ')')
            elif cmd == 'front':
                a = front_app()
                res = {'ok': True, 'app': app_info(a)} if a is not None else fail('no_front', 'no active window')
            elif cmd == 'ax_tree':
                res = ax_tree(req)
            elif cmd == 'ax_node':
                res = ax_node(req)
            elif cmd == 'click':
                res = do_click(req)
            elif cmd == 'move':
                res = do_move(req)
            elif cmd == 'type':
                res = do_type(req)
            elif cmd == 'key':
                res = do_key(req)
            elif cmd == 'scroll':
                res = do_scroll(req)
            elif cmd == 'activity':
                res = do_activity(req)
            elif cmd == 'activate':
                res = do_activate(req)
            elif cmd == 'signal':
                res = {'ok': True}
            else:
                res = fail('bad_cmd', 'unknown command %s' % cmd)
        except RuntimeError as e:
            m = str(e)
            res = fail(*m.split('|', 1)) if '|' in m else fail('error', m)
        except Exception as e:
            res = fail('error', str(e)[:300])
        if 'id' in req:
            res['id'] = req['id']
        out(res)


if __name__ == '__main__':
    main()
