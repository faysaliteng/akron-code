package main

import (
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode"
)

// Windows and the programs behind them, as the window manager tells it (EWMH) and the kernel (/proc).

// Pane is a child of the root window, bottom to top: everything that can cover something else.
type Pane struct {
	ID       uint32
	Box      Rect // with its border
	Seen     bool // mapped
	Override bool // the window manager has no say in it: menus, lists, hints
	Depth    byte
	Hollow   bool // takes input and draws nothing
}

// Win is a window a person would call one.
type Win struct {
	ID       uint32
	Top      uint32 // the child of the root it lies in
	Box      Rect   // as it is seen: with its title bar, without its shadow
	Client   Rect
	Title    string
	Class    string
	Instance string
	Pid      int
	Kind     string // normal, dialog, menu, popup_menu, desktop, dock, ...
	Hidden   bool   // put away or on another desktop
	Skip     bool   // not in the bar of windows
	For      uint32 // the window it belongs to
	Pass     bool   // clicks go through it
	Shadow   [4]int // left, right, top, bottom: what GTK draws around its window
}

type winCache struct {
	lock  sync.Mutex
	dirty atomic.Bool // set by the reader of the X connection, which must never wait for `lock`: whoever holds it waits for the reader
	at    int64
	panes []Pane
}

func (s *Screen) panes() []Pane {
	x := s.x
	s.wc.lock.Lock()
	defer s.wc.lock.Unlock()
	x.Sync() // what changed until now has been told by then
	if !s.wc.dirty.Load() && s.wc.panes != nil && ms()-s.wc.at < 2000 {
		return s.wc.panes
	}
	s.wc.dirty.Store(false)
	b, err := x.Call(rq(15, 0).u32(x.Root))
	if err != nil {
		return nil
	}
	n := int(le.Uint16(b[16:]))
	ids := make([]uint32, n)
	at, ge := make([]chan xReply, n), make([]chan xReply, n)
	for i := range ids {
		ids[i] = le.Uint32(b[32+i*4:])
		at[i], ge[i] = x.Ask(rq(3, 0).u32(ids[i])), x.Ask(rq(14, 0).u32(ids[i]))
	}
	x.Flush()
	res := make([]Pane, 0, n)
	for i, id := range ids {
		a, g := <-at[i], <-ge[i]
		if a.err != nil || g.err != nil {
			continue
		}
		bw := int(le.Uint16(g.b[20:]))
		res = append(res, Pane{ID: id, Depth: g.b[1], Box: Rect{int(int16(le.Uint16(g.b[12:]))), int(int16(le.Uint16(g.b[14:]))), int(le.Uint16(g.b[16:])) + 2*bw, int(le.Uint16(g.b[18:])) + 2*bw},
			Seen: a.b[26] == 2, Override: a.b[27] == 1, Hollow: le.Uint16(a.b[12:]) == 2})
	}
	s.wc.panes, s.wc.at = res, ms()
	return res
}

// topOf climbs from a window to the child of the root it lies in.
func (s *Screen) topOf(id uint32) uint32 {
	s.tops.Lock()
	if t, ok := s.top[id]; ok && ms()-t.at < 3000 {
		s.tops.Unlock()
		return t.id
	}
	s.tops.Unlock()
	w := id
	for k := 0; k < 12; k++ {
		b, err := s.x.Call(rq(15, 0).u32(w))
		if err != nil {
			return 0
		}
		up := le.Uint32(b[12:])
		if up == 0 || up == s.x.Root {
			break
		}
		w = up
	}
	s.tops.Lock()
	if len(s.top) > 500 {
		s.top = map[uint32]topAt{}
	}
	s.top[id] = topAt{w, ms()}
	s.tops.Unlock()
	return w
}

type topAt struct {
	id uint32
	at int64
}

func text8(p prop) string {
	s := string(p.b)
	if i := strings.IndexByte(s, 0); i >= 0 {
		s = s[:i]
	}
	return strings.ToValidUTF8(s, "")
}

// describe reads what is known about some windows, all in one go.
func (s *Screen) describe(ids []uint32) []Win {
	x := s.x
	names := []string{"_NET_WM_NAME", "WM_NAME", "WM_CLASS", "_NET_WM_WINDOW_TYPE", "_NET_WM_STATE", "WM_STATE", "WM_TRANSIENT_FOR", "_GTK_FRAME_EXTENTS", "_NET_FRAME_EXTENTS", "_NET_WM_DESKTOP", "_NET_WM_PID"}
	type row struct {
		p    []chan xReply
		g, t chan xReply
	}
	rows := make([]row, len(ids))
	now := x.AskProp(x.Root, "_NET_CURRENT_DESKTOP", 4)
	for i, id := range ids {
		r := row{g: x.Ask(rq(14, 0).u32(id)), t: x.Ask(rq(40, 0).u32(id, x.Root, 0))}
		for _, n := range names {
			r.p = append(r.p, x.AskProp(id, n, 2048))
		}
		rows[i] = r
	}
	x.Flush()
	desk := readProp(<-now)
	pids := s.pidsOf(ids)
	out := make([]Win, 0, len(ids))
	for i, id := range ids {
		r := rows[i]
		v := make([]prop, len(names))
		for k := range names {
			v[k] = readProp(<-r.p[k])
		}
		g, t := <-r.g, <-r.t
		if g.err != nil || t.err != nil {
			continue
		}
		w := Win{ID: id, Kind: "normal", Pid: pids[i]}
		w.Client = Rect{int(int16(le.Uint16(t.b[12:]))), int(int16(le.Uint16(t.b[14:]))), int(le.Uint16(g.b[16:])), int(le.Uint16(g.b[18:]))}
		if w.Title = text8(v[0]); w.Title == "" {
			w.Title = text8(v[1])
		}
		if c := strings.Split(strings.ToValidUTF8(string(v[2].b), ""), "\x00"); len(c) >= 2 {
			w.Instance, w.Class = c[0], c[1]
		} else {
			w.Instance = c[0]
		}
		if a := v[3].one(); a != 0 {
			w.Kind = strings.ToLower(strings.TrimPrefix(x.AtomName(a), "_NET_WM_WINDOW_TYPE_"))
		}
		for _, a := range v[4].u32s() {
			switch x.AtomName(a) {
			case "_NET_WM_STATE_HIDDEN":
				w.Hidden = true
			case "_NET_WM_STATE_SKIP_TASKBAR":
				w.Skip = true
			}
		}
		if st := v[5].u32s(); len(st) > 0 && st[0] == 3 {
			w.Hidden = true
		}
		w.For = v[6].one()
		if d := v[9].u32s(); len(d) > 0 && d[0] != 0xffffffff && desk.format == 32 && d[0] != desk.one() {
			w.Hidden = true
		}
		if w.Pid == 0 {
			w.Pid = int(v[10].one())
		}
		w.Box = w.Client
		if e := v[7].u32s(); len(e) >= 4 {
			w.Shadow = [4]int{int(e[0]), int(e[1]), int(e[2]), int(e[3])}
			w.Box = Rect{w.Client.X + w.Shadow[0], w.Client.Y + w.Shadow[2], w.Client.W - w.Shadow[0] - w.Shadow[1], w.Client.H - w.Shadow[2] - w.Shadow[3]}
		} else if e := v[8].u32s(); len(e) >= 4 {
			w.Box = Rect{w.Client.X - int(e[0]), w.Client.Y - int(e[2]), w.Client.W + int(e[0]+e[1]), w.Client.H + int(e[2]+e[3])}
		}
		out = append(out, w)
	}
	return out
}

// pidsOf asks the server itself which process each window comes from: what a program in a sandbox says of itself is a number that means nothing outside.
func (s *Screen) pidsOf(ids []uint32) []int {
	res := make([]int, len(ids))
	e := s.x.Ext("X-Resource")
	if !e.ok || len(ids) == 0 {
		return res
	}
	q := rq(e.op, 4).u32(uint32(len(ids)))
	for _, id := range ids {
		q.u32(id, 2)
	}
	b, err := s.x.Call(q)
	if err != nil {
		return res
	}
	n, p := int(le.Uint32(b[8:])), 32
	found := map[uint32]int{}
	for k := 0; k < n && p+12 <= len(b); k++ {
		c, l := le.Uint32(b[p:]), int(le.Uint32(b[p+8:]))
		if l >= 4 && p+16 <= len(b) {
			found[c] = int(le.Uint32(b[p+12:]))
		}
		p += 12 + (l+3)/4*4
	}
	for i, id := range ids {
		if v, ok := found[id]; ok {
			res[i] = v
			continue
		}
		for c, v := range found { // the answer names the program, not the window
			if c != 0 && id&^s.x.mask == c&^s.x.mask {
				res[i] = v
				break
			}
		}
	}
	return res
}

// windows lists what the window manager knows, the topmost first.
func (s *Screen) windows() []Win {
	ids := s.x.Prop(s.x.Root, "_NET_CLIENT_LIST_STACKING").u32s()
	if len(ids) == 0 {
		ids = s.x.Prop(s.x.Root, "_NET_CLIENT_LIST").u32s()
	}
	if len(ids) == 0 { // no window manager, or a very simple one
		for _, p := range s.panes() {
			if p.Seen && !p.Override && !p.Hollow && p.Box.W > 8 && p.Box.H > 8 {
				ids = append(ids, p.ID)
			}
		}
	}
	all := s.describe(ids)
	for i, j := 0, len(all)-1; i < j; i, j = i+1, j-1 {
		all[i], all[j] = all[j], all[i]
	}
	return all
}

// proper leaves out bars, the desktop and SwoopDive's own signs.
func proper(w Win) bool {
	switch w.Kind {
	case "desktop", "dock", "splash", "notification", "tooltip", "menu", "popup_menu", "dropdown_menu", "combo", "dnd":
		return false
	}
	return w.Box.W >= 8 && w.Box.H >= 8 && !(w.Skip && w.Title == "")
}
func (s *Screen) appWindows() []Win {
	var l []Win
	for _, w := range s.windows() {
		if proper(w) && !asksPid(w.Pid) {
			l = append(l, w)
		}
	}
	return l
}

func (s *Screen) activeID() uint32 {
	if id := s.x.Prop(s.x.Root, "_NET_ACTIVE_WINDOW").one(); id != 0 {
		return id
	}
	b, err := s.x.Call(rq(43, 0))
	if err != nil {
		return 0
	}
	id := le.Uint32(b[8:])
	if id <= 1 || id == s.x.Root {
		return 0
	}
	for w, k := id, 0; k < 12; k++ { // the keyboard may be in a part of the window
		if d := s.describe([]uint32{w}); len(d) == 1 && (d[0].Class != "" || d[0].Title != "") {
			return w
		}
		b, err := s.x.Call(rq(15, 0).u32(w))
		if err != nil {
			break
		}
		up := le.Uint32(b[12:])
		if up == 0 || up == s.x.Root {
			break
		}
		w = up
	}
	return id
}
func (s *Screen) front() (Win, bool) {
	id := s.activeID()
	if id == 0 {
		return Win{}, false
	}
	d := s.describe([]uint32{id})
	if len(d) == 0 {
		return Win{}, false
	}
	if asksPid(d[0].Pid) { // a question of the system lies there: the app in front is the one below it
		for _, w := range s.appWindows() {
			if !w.Hidden {
				return w, true
			}
		}
		return Win{}, false
	}
	return d[0], true
}

// at names the child of the root that a click at this point would go to; what lets the mouse through is passed over by the server itself.
func (s *Screen) at(px, py int) uint32 {
	b, err := s.x.Call(rq(40, 0).u32(s.x.Root, s.x.Root).u16(px, py))
	if err != nil {
		return 0
	}
	return le.Uint32(b[8:])
}

// winAt is the window at a point; ok is false over the empty desktop.
func (s *Screen) winAt(px, py int) (Win, bool) {
	top := s.at(px, py)
	if top == 0 {
		return Win{}, false
	}
	for _, w := range s.windows() {
		if s.topOf(w.ID) == top {
			w.Top = top
			return w, true
		}
	}
	d := s.describe([]uint32{top})
	if len(d) == 0 {
		return Win{}, false
	}
	d[0].Top = top
	return d[0], true
}

// ---- programs

type proc struct{ name, file string }

var procLock sync.Mutex
var procs = map[string]proc{}
var runners = regexp.MustCompile(`^(python[0-9.]*|perl[0-9.]*|ruby[0-9.]*|node|nodejs|gjs(-console)?|java|bash|sh|dash|electron[0-9]*|wine(64)?-preloader|bwrap|snap|flatpak)$`)

// procOf gives the program's file name and a name to call it by.
func procOf(pid int) proc {
	if pid <= 0 {
		return proc{}
	}
	dir := "/proc/" + strconv.Itoa(pid)
	key := strconv.Itoa(pid)
	if st, err := os.Stat(dir); err == nil {
		key += "/" + strconv.FormatInt(st.ModTime().UnixNano(), 36)
	}
	exe, _ := os.Readlink(dir + "/exe")
	key += exe // a start script becomes the program it starts, with the same number
	procLock.Lock()
	p, ok := procs[key]
	procLock.Unlock()
	if ok {
		return p
	}
	exe = strings.TrimSuffix(exe, " (deleted)")
	file := strings.ToLower(filepath.Base(exe))
	cmd, _ := os.ReadFile(dir + "/cmdline")
	args := strings.Split(strings.TrimRight(string(cmd), "\x00"), "\x00")
	if exe == "" { // of another user
		c, _ := os.ReadFile(dir + "/comm")
		file = strings.ToLower(strings.TrimSpace(string(c)))
	}
	if runners.MatchString(file) {
		for _, a := range args[min(1, len(args)):] {
			if a == "" || strings.HasPrefix(a, "-") {
				continue
			}
			if b := strings.ToLower(filepath.Base(a)); b != "" && b != "." && b != "/" {
				for _, end := range []string{".py", ".js", ".jar", ".pl", ".sh", ".asar"} {
					b = strings.TrimSuffix(b, end)
				}
				if b == "app" || b == "main" || b == "resources" {
					b = strings.ToLower(filepath.Base(filepath.Dir(a)))
				}
				file = b
			}
			break
		}
	}
	p = proc{file: file, name: file}
	if file == "" { // nobody said anything: that is not kept
		return p
	}
	procLock.Lock()
	if len(procs) > 400 {
		procs = map[string]proc{}
	}
	procs[key] = p
	procLock.Unlock()
	return p
}

// Entry is an app as its .desktop file describes it.
type Entry struct {
	ID, Name, Generic, Exec, Try, Class, Fresh, Path string
	Names, Kinds, Mimes, Words                       []string
	Hidden, Shell                                    bool
}

var apps struct {
	sync.Mutex
	all []Entry
	at  time.Time
}

func dataDirs() []string {
	home := os.Getenv("HOME")
	own := os.Getenv("XDG_DATA_HOME")
	if own == "" {
		own = filepath.Join(home, ".local/share")
	}
	all := os.Getenv("XDG_DATA_DIRS")
	if all == "" {
		all = "/usr/local/share:/usr/share"
	}
	res := []string{own}
	for _, d := range append(strings.Split(all, ":"), filepath.Join(own, "flatpak/exports/share"), "/var/lib/flatpak/exports/share", "/var/lib/snapd/desktop", "/usr/share") {
		d = strings.TrimRight(d, "/")
		dup := d == ""
		for _, r := range res {
			dup = dup || r == d
		}
		if !dup {
			res = append(res, d)
		}
	}
	return res
}

func readEntry(file, id string) (Entry, bool) {
	b, err := os.ReadFile(file)
	if err != nil || len(b) > 1<<20 {
		return Entry{}, false
	}
	e := Entry{ID: strings.TrimSuffix(id, ".desktop"), Path: file}
	group, kind := "", ""
	seen := map[string]bool{}
	name := func(v string) {
		if v = strings.TrimSpace(v); v != "" && !seen[strings.ToLower(v)] {
			seen[strings.ToLower(v)] = true
			e.Names = append(e.Names, v)
		}
	}
	semi := func(v string) []string {
		var l []string
		for _, p := range strings.Split(v, ";") {
			if p = strings.TrimSpace(p); p != "" {
				l = append(l, p)
			}
		}
		return l
	}
	for _, l := range strings.Split(string(b), "\n") {
		l = strings.TrimSpace(l)
		if l == "" || l[0] == '#' {
			continue
		}
		if l[0] == '[' {
			group = strings.Trim(l, "[]")
			continue
		}
		k, v, ok := strings.Cut(l, "=")
		if !ok {
			continue
		}
		k, v = strings.TrimSpace(k), strings.TrimSpace(v)
		if group == "Desktop Action new-window" || group == "Desktop Action NewWindow" || group == "Desktop Action window-new" {
			if k == "Exec" {
				e.Fresh = v
			}
			continue
		}
		if group != "Desktop Entry" {
			continue
		}
		switch {
		case k == "Type":
			kind = v
		case k == "Name":
			e.Name = v
			name(v)
		case strings.HasPrefix(k, "Name["):
			name(v)
		case k == "GenericName":
			e.Generic = v
		case k == "Exec":
			e.Exec = v
		case k == "TryExec":
			e.Try = v
		case k == "StartupWMClass":
			e.Class = v
		case k == "NoDisplay" || k == "Hidden":
			e.Hidden = e.Hidden || strings.EqualFold(v, "true")
		case k == "Terminal":
			e.Shell = strings.EqualFold(v, "true")
		case k == "Categories":
			e.Kinds = semi(v)
		case k == "MimeType":
			e.Mimes = semi(v)
		case k == "Keywords":
			e.Words = semi(v)
		case k == "OnlyShowIn" || k == "NotShowIn":
			in := false
			for _, d := range strings.Split(os.Getenv("XDG_CURRENT_DESKTOP"), ":") {
				for _, o := range semi(v) {
					in = in || strings.EqualFold(d, o)
				}
			}
			if in == (k == "NotShowIn") {
				e.Hidden = true
			}
		}
	}
	return e, kind == "Application" && e.Exec != "" && e.Name != ""
}

func inPath(prog string) string {
	if strings.HasPrefix(prog, "/") {
		if st, err := os.Stat(prog); err == nil && !st.IsDir() && st.Mode()&0o111 != 0 {
			return prog
		}
		return ""
	}
	for _, d := range filepath.SplitList(os.Getenv("PATH") + ":/usr/local/bin:/usr/bin:/bin:/snap/bin:/usr/games") {
		if d == "" {
			continue
		}
		f := filepath.Join(d, prog)
		if st, err := os.Stat(f); err == nil && !st.IsDir() && st.Mode()&0o111 != 0 {
			return f
		}
	}
	return ""
}

func entries() []Entry {
	apps.Lock()
	defer apps.Unlock()
	if apps.all != nil && time.Since(apps.at) < 20*time.Second {
		return apps.all
	}
	var res []Entry
	have := map[string]bool{}
	for _, d := range dataDirs() {
		root := filepath.Join(d, "applications")
		filepath.WalkDir(root, func(p string, i os.DirEntry, err error) error {
			if err != nil || i.IsDir() || !strings.HasSuffix(p, ".desktop") {
				return nil
			}
			rel, _ := filepath.Rel(root, p)
			id := strings.ReplaceAll(rel, "/", "-")
			if have[id] {
				return nil
			}
			have[id] = true
			if e, ok := readEntry(p, id); ok && (e.Try == "" || inPath(e.Try) != "") {
				res = append(res, e)
			}
			return nil
		})
	}
	if res == nil {
		res = []Entry{}
	}
	apps.all, apps.at = res, time.Now()
	return res
}

func progOf(exec string) string {
	for _, a := range split(exec) {
		if a == "env" || strings.Contains(a, "=") {
			continue
		}
		return strings.ToLower(filepath.Base(a))
	}
	return ""
}

// entryOf finds the description that belongs to a window.
func entryOf(w Win, file string) *Entry {
	all := entries()
	cl, in := strings.ToLower(w.Class), strings.ToLower(w.Instance)
	short := func(id string) string {
		id = strings.ToLower(id)
		if i := strings.LastIndex(id, "."); i >= 0 {
			return id[i+1:]
		}
		return id
	}
	for pass := 0; pass < 5; pass++ {
		var best *Entry
		for i := range all {
			e := &all[i]
			id, c := strings.ToLower(e.ID), strings.ToLower(e.Class)
			ok := false
			switch pass {
			case 0:
				ok = c != "" && (c == cl || c == in)
			case 1:
				ok = id != "" && (id == cl || id == in)
			case 2:
				ok = cl != "" && (short(id) == cl || short(id) == in)
			case 3:
				ok = file != "" && progOf(e.Exec) == file && !e.Shell
			case 4:
				ok = file != "" && (id == file || short(id) == file)
			}
			if ok && (best == nil || (best.Hidden && !e.Hidden)) {
				best = e
			}
		}
		if best != nil {
			return best
		}
	}
	return nil
}

// appOf says which app a window belongs to.
func (s *Screen) appOf(w Win) D {
	if w.ID == 0 {
		return D{"name": "", "bundleId": "", "pid": 0}
	}
	p := procOf(w.Pid)
	name := p.name
	if e := entryOf(w, p.file); e != nil {
		name = e.Name
	} else if w.Class != "" {
		name = w.Class
	}
	if name == "" {
		name = w.Title
	}
	if w.Kind == "desktop" { // the icons on the wallpaper belong to some program nobody has heard of
		name = "Desktop"
	}
	file := p.file
	if file == "" {
		file = strings.ToLower(w.Class)
	}
	return D{"name": name, "bundleId": file, "pid": w.Pid, "kind": "native", "title": clip(w.Title, 200)}
}

func plainTitle(t string) string {
	return strings.Map(func(r rune) rune {
		if unicode.Is(unicode.Cf, r) {
			return -1
		}
		return r
	}, t)
}

// Other systems call the same thing by another name, and so do people.
var also = map[string]string{"notepad": "text/plain", "notes": "text/plain", "textedit": "text/plain", "text edit": "text/plain", "text editor": "text/plain", "editor": "text/plain",
	"file explorer": "inode/directory", "explorer": "inode/directory", "finder": "inode/directory", "files": "inode/directory", "file manager": "inode/directory",
	"terminal": "terminal", "console": "terminal", "command prompt": "terminal", "cmd": "terminal", "powershell": "terminal", "shell": "terminal", "xterm": "terminal", "konsole": "terminal", "gnome-terminal": "terminal",
	"calculator": "Calculator", "calc": "Calculator", "settings": "settings", "system settings": "settings", "system preferences": "settings", "control panel": "settings"}

var terminals = []string{"org.gnome.Terminal", "gnome-terminal", "org.gnome.Ptyxis", "org.gnome.Console", "org.kde.konsole", "xfce4-terminal", "mate-terminal", "lxterminal", "qterminal", "io.elementary.terminal", "deepin-terminal", "tilix", "com.gexperts.Tilix", "terminator", "kitty", "Alacritty", "alacritty", "foot", "org.wezfurlong.wezterm", "debian-xterm", "xterm", "debian-uxterm"}

func byID(id string) *Entry {
	id = strings.ToLower(strings.TrimSuffix(id, ".desktop"))
	all := entries()
	for i := range all {
		if strings.ToLower(all[i].ID) == id {
			return &all[i]
		}
	}
	return nil
}
func hasKind(e *Entry, kind string) bool {
	for _, k := range e.Kinds {
		if strings.EqualFold(k, kind) {
			return true
		}
	}
	return false
}

// usual is the app that this desktop uses for a kind of thing.
func usual(kind string) *Entry {
	all := entries()
	switch kind {
	case "terminal":
		if l, err := os.Readlink("/etc/alternatives/x-terminal-emulator"); err == nil {
			f := strings.TrimSuffix(strings.ToLower(filepath.Base(l)), ".wrapper")
			for i := range all {
				if progOf(all[i].Exec) == f && !all[i].Hidden {
					return &all[i]
				}
			}
		}
		for _, id := range terminals {
			if e := byID(id); e != nil && inPath(split(e.Exec)[0]) != "" {
				return e
			}
		}
		for i := range all {
			if hasKind(&all[i], "TerminalEmulator") && !all[i].Hidden {
				return &all[i]
			}
		}
		return nil
	case "settings":
		for _, id := range []string{"org.gnome.Settings", "gnome-control-center", "systemsettings", "kdesystemsettings", "xfce-settings-manager", "cinnamon-settings", "matecc", "lxqt-config"} {
			if e := byID(id); e != nil {
				return e
			}
		}
		return nil
	case "Calculator":
		for i := range all {
			if hasKind(&all[i], kind) && !all[i].Hidden {
				return &all[i]
			}
		}
		return nil
	}
	for _, id := range defaultsFor(kind) {
		if e := byID(id); e != nil {
			return e
		}
	}
	for i := range all {
		if !all[i].Hidden {
			for _, m := range all[i].Mimes {
				if m == kind && (kind != "text/plain" || hasKind(&all[i], "TextEditor")) {
					return &all[i]
				}
			}
		}
	}
	return nil
}

// defaultsFor reads which app opens a kind of file or address, the person's own choice first.
func defaultsFor(mime string) []string {
	conf := os.Getenv("XDG_CONFIG_HOME")
	if conf == "" {
		conf = filepath.Join(os.Getenv("HOME"), ".config")
	}
	dirs := []string{conf}
	sys := os.Getenv("XDG_CONFIG_DIRS")
	if sys == "" {
		sys = "/etc/xdg"
	}
	dirs = append(dirs, strings.Split(sys, ":")...)
	for _, d := range dataDirs() {
		dirs = append(dirs, filepath.Join(d, "applications"))
	}
	var files []string
	for _, d := range dirs {
		for _, k := range strings.Split(strings.ToLower(os.Getenv("XDG_CURRENT_DESKTOP")), ":") {
			if k != "" {
				files = append(files, filepath.Join(d, k+"-mimeapps.list"))
			}
		}
		files = append(files, filepath.Join(d, "mimeapps.list"), filepath.Join(d, "defaults.list"))
	}
	var res []string
	for _, f := range files {
		b, err := os.ReadFile(f)
		if err != nil {
			continue
		}
		group := ""
		for _, l := range strings.Split(string(b), "\n") {
			l = strings.TrimSpace(l)
			if strings.HasPrefix(l, "[") {
				group = l
			}
			if k, v, ok := strings.Cut(l, "="); ok && group == "[Default Applications]" && strings.TrimSpace(k) == mime {
				for _, id := range strings.Split(v, ";") {
					if id = strings.TrimSpace(id); id != "" {
						res = append(res, id)
					}
				}
			}
		}
	}
	return res
}

// findApp looks a name up among the installed apps, as a person would in the menu of apps.
func findApp(low string) *Entry {
	all := entries()
	alias := also[low]
	if alias == "terminal" || alias == "settings" || alias == "inode/directory" {
		if e := usual(alias); e != nil {
			return e
		}
	}
	bare := func(id string) string {
		id = strings.ToLower(id)
		if i := strings.LastIndex(id, "."); i >= 0 {
			id = id[i+1:]
		}
		return id
	}
	for pass := 0; pass < 6; pass++ {
		if pass == 3 && alias != "" {
			if e := usual(alias); e != nil {
				return e
			}
		}
		var best *Entry
		for i := range all {
			e := &all[i]
			ok := false
			for _, n := range e.Names {
				n = strings.ToLower(n)
				ok = ok || (pass == 0 && n == low) || (pass == 3 && strings.HasPrefix(n, low+" ")) || (pass == 4 && len(low) > 2 && strings.Contains(" "+n+" ", " "+low+" ")) || (pass == 5 && len(low) > 3 && strings.Contains(n, low))
			}
			ok = ok || (pass == 1 && (strings.ToLower(e.ID) == low || bare(e.ID) == low || progOf(e.Exec) == low)) || (pass == 2 && strings.ToLower(e.Generic) == low)
			if !ok || (e.Hidden && pass > 1) {
				continue
			}
			if best == nil || (best.Hidden && !e.Hidden) || (best.Hidden == e.Hidden && pass > 2 && len(e.Name) < len(best.Name)) {
				best = e
			}
		}
		if best != nil {
			return best
		}
	}
	// "Google Chrome" where only Chromium is there says nothing; "Mozilla Firefox" is Firefox.
	for i := range all {
		if n := strings.ToLower(all[i].Name); !all[i].Hidden && len(n) > 3 && strings.Contains(" "+low+" ", " "+n+" ") {
			return &all[i]
		}
	}
	return nil
}

// split takes a command line apart as the description of .desktop files says; the places for files stay empty.
func split(s string) []string {
	var res []string
	var cur strings.Builder
	in, quote := false, false
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch {
		case c == '\\' && i+1 < len(s):
			i++
			cur.WriteByte(s[i])
			in = true
		case c == '"':
			quote = !quote
			in = true
		case (c == ' ' || c == '\t') && !quote:
			if in {
				res = append(res, cur.String())
				cur.Reset()
				in = false
			}
		case c == '%' && i+1 < len(s):
			i++
			if s[i] == '%' {
				cur.WriteByte('%')
				in = true
			}
		default:
			cur.WriteByte(c)
			in = true
		}
	}
	if in && cur.Len() > 0 {
		res = append(res, cur.String())
	}
	if len(res) == 0 {
		res = []string{""}
	}
	return res
}
