package main

import (
	"bufio"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// `--record <pid,pid>`: the person shows a job once by hand. This only listens, sends nothing itself, and says what was done, one line each, in the same words as the Mac's
// helper (Record.swift): start and app (which program is in front), click (with the name of what was clicked), drag, scroll, key, text (what was typed into one field, once it
// is over), secret (something was typed into a field for a password: what, is not read), page (the address the browser went to), end. The programs whose numbers are given,
// SwoopDive's own, are left out.
//
// Three hands pass it on, so that the person's mouse is never slowed: the reader of the X connection only notes, `quick` adds where the pointer is and which letters the key
// gives, which must be asked at once, and `work` asks the programs, one thing after the other, in the order it was done.

type seen struct {
	role, name, of, file, app, title string
	way                              []string
	secure, web, ours, quiet         bool
	on                               *bool
	pid                              int
	win                              Win
	box                              Rect
	ref                              Ref
}

type typing struct {
	s                    seen
	before, now          *string
	keys, rest           string // all that was typed; and what of it the program has not been asked about yet
	loose, typed, secret bool
	win                  uint32 // the window these letters go into
	open, shown          bool   // it can hold no password (it has lines); some of what was typed stands there to be read
}

type rawInput struct {
	kind uint16
	code uint32
}

type deed struct {
	kind    string // press, lift, wheel, key, rest, and jobs for later
	x, y    int
	button  string
	n       int
	name    string // of the key
	letters string
	mods    uint16
	do      func()
}

type recorder struct {
	s              *Screen
	hides          map[int]bool
	works          chan deed
	field          *typing
	frontID        uint32
	frontPid       int
	over, down     *seen
	overAt, downAt pt
	downMs         int64
	clicks         int
	wheelY, wheelX int
	stirred        int
	dock           map[int]bool // the programs behind the bar of the desktop: their menus are the way to a program, and no step
	lastTree       []*Node
	lastTreeOf     uint32
	lastTreeAt     int64
	lastShift      [2]int
	soughtOf       uint32 // the window that was read for its field with the keyboard, and when
	soughtAt       int64
	inKey          bool // a letter is on its way: what a field holds now may have it already, so what it held before is not known, and the letters themselves count
}

func said(n *Node) string {
	switch n.role {
	case "entry", "autocomplete", "editbar", "password text", "spin button", "date editor":
		if has(n.state, sMulti) && n.role == "entry" {
			return "AXTextArea"
		}
		return "AXTextField"
	case "text", "document text", "document email", "terminal":
		return "AXTextArea"
	case "combo box":
		if has(n.state, sEditable) {
			return "AXComboBox"
		}
		return "AXPopUpButton"
	case "push button":
		return "AXButton"
	case "toggle button":
		return "AXButton"
	case "link":
		return "AXLink"
	case "check box", "switch":
		return "AXCheckBox"
	case "radio button":
		return "AXRadioButton"
	case "page tab":
		return "AXTab"
	case "menu item", "check menu item", "radio menu item", "menu":
		return "AXMenuItem"
	case "slider":
		return "AXSlider"
	case "image", "icon":
		return "AXImage"
	case "scroll bar":
		return "AXScrollBar"
	case "frame", "dialog", "window":
		return "AXWindow"
	case "label", "static", "paragraph", "heading", "list item", "table cell", "tree item", "table row":
		return "AXStaticText"
	}
	return "AX" + n.role
}

func oneLine(s string, n int) string { return clip(strings.Join(strings.Fields(s), " "), n) }

// nameFor is what a person would call it: its name, or the words beside a field, or the hint in it.
func nameFor(b *Bus, n *Node) string {
	t := oneLine(n.name, 120)
	field := entryLike.MatchString(n.role) || has(n.state, sEditable)
	if t == "" && field {
		if v, err := b.Call(200*time.Millisecond, n.ref.bus, n.ref.path, aAcc, "GetRelationSet", ""); err == nil && len(v) > 0 {
			for _, r := range list(v[0]) {
				l := list(r)
				if len(l) < 2 || asInt(l[0]) != 2 { // 2: labelled by
					continue
				}
				for _, o := range list(l[1]) {
					if f := refOf(o); f.path != "" && t == "" {
						if w, err := b.Get(200*time.Millisecond, f.bus, f.path, aAcc, "Name"); err == nil {
							s, _ := w.(string)
							t = oneLine(s, 120)
						}
					}
				}
			}
		}
	}
	if t == "" && n.hint != "" {
		t = oneLine(n.hint, 120)
	}
	if t == "" && !field {
		t = oneLine(n.desc, 120)
	}
	switch n.role {
	case "text", "panel", "filler", "frame", "window", "section", "document web", "document frame", "document text", "scroll pane", "terminal":
		if n.role != "text" || !field {
			return ""
		}
	}
	return t
}

func (c *recorder) parent(b *Bus, f Ref) Ref {
	v, err := b.Get(200*time.Millisecond, f.bus, f.path, aAcc, "Parent")
	if err != nil {
		return Ref{}
	}
	return refOf(v)
}

// look says what lies at a point.
func (c *recorder) look(x, y int) (o *seen) {
	o = &seen{}
	defer func() { recover() }()
	w, ok := c.s.winAt(x, y)
	if !ok {
		return
	}
	o.win, o.pid, o.title = w, w.Pid, w.Title
	if c.hides[w.Pid] {
		o.ours = true
		return
	}
	if asksPid(w.Pid) { // a question of the system: nothing of it is told
		o.quiet = true
		return
	}
	o.app = str(c.s.appOf(w), "name")
	r := c.s.hit(D{"x": float64(x), "y": float64(y)})
	snap, _ := r["snap"].(string)
	snapLock.Lock()
	h := snaps[snap]
	snapLock.Unlock()
	b, err := a11yBus()
	if h != nil && len(h.refs) > 0 && err == nil {
		if n, ok := c.s.one(h, h.refs[0]); ok {
			c.fill(b, o, n, h.shift)
		}
	}
	if w.Kind == "dock" || c.dock[w.Pid] { // the bar of the desktop: a program of that name is opened; everything else in it is only the way to one
		c.dock[w.Pid] = true
		o.role = "taskbar"
		if e := findApp(strings.ToLower(o.name)); o.name == "" || e == nil || !strings.EqualFold(e.Name, o.name) {
			o.quiet = true
		}
		return
	}
	if w.Kind == "desktop" && o.name != "" {
		if dir := desktopDir(); dir != "" {
			o.file = onDisk(dir, o.name)
		}
	}
	return
}

func (c *recorder) fill(b *Bus, o *seen, n *Node, shift [2]int) {
	o.ref, o.role, o.name = n.ref, said(n), nameFor(b, n)
	o.secure = n.role == "password text"
	if n.has {
		o.box = Rect{n.box.X + shift[0], n.box.Y + shift[1], n.box.W, n.box.H}
	}
	if n.role == "check box" || n.role == "switch" || n.role == "check menu item" {
		if !has(n.state, sIndeterminate) {
			on := has(n.state, sChecked)
			if n.role != "check menu item" {
				o.on = &on
			}
		}
	}
	switch n.role {
	case "menu item", "check menu item", "radio menu item", "menu": // the way to it: File > Save as
		o.way = []string{o.name}
		at := n.ref
		for k := 0; k < 12; k++ {
			if at = c.parent(b, at); at.path == "" {
				break
			}
			v, err := b.Call(200*time.Millisecond, at.bus, at.path, aAcc, "GetRole", "")
			if err != nil || len(v) == 0 {
				break
			}
			role := ""
			if i := int(asInt(v[0])); i >= 0 && i < len(roleNames) {
				role = roleNames[i]
			}
			if role == "menu" {
				if m, err := b.Get(200*time.Millisecond, at.bus, at.path, aAcc, "Name"); err == nil {
					if s, _ := m.(string); strings.TrimSpace(s) != "" {
						o.way = append([]string{oneLine(s, 120)}, o.way...)
					}
				}
			} else if role == "menu bar" {
				if len(o.way) == 1 {
					o.role = "AXMenuBarItem"
				}
				break
			} else if role == "combo box" { // an entry of an open list: the field it belongs to
				if h, ok := c.s.one(&held{}, at); ok {
					o.of = nameFor(b, h)
				}
				o.way = []string{o.name}
				break
			} else if role == "frame" || role == "window" || role == "application" || role == "dialog" {
				break
			}
		}
	case "list item":
		at := n.ref
		for k := 0; k < 5; k++ {
			if at = c.parent(b, at); at.path == "" {
				break
			}
			if h, ok := c.s.one(&held{}, at); ok && h.role == "combo box" {
				o.of, o.role, o.way = nameFor(b, h), "AXMenuItem", []string{o.name}
				break
			}
		}
	}
}

func desktopDir() string {
	home, _ := os.UserHomeDir()
	if b, err := os.ReadFile(filepath.Join(home, ".config", "user-dirs.dirs")); err == nil {
		for _, l := range strings.Split(string(b), "\n") {
			if v, ok := strings.CutPrefix(l, "XDG_DESKTOP_DIR="); ok {
				return strings.Replace(strings.Trim(v, "\"\r "), "$HOME", home, 1)
			}
		}
	}
	return filepath.Join(home, "Desktop")
}

func onDisk(dir, name string) string {
	p := filepath.Join(dir, filepath.Base(name))
	if i, err := os.Stat(p); err == nil {
		if i.IsDir() {
			return p + "/"
		}
		return p
	}
	return ""
}

// nodes reads the window in front once more, when the last reading is older than a second.
func (c *recorder) nodes(w Win, budget int) []*Node {
	if c.lastTreeOf == w.ID && ms()-c.lastTreeAt < 1000 {
		return c.lastTree
	}
	defer func() { recover() }()
	r := c.s.tree(D{"pid": float64(w.Pid), "budgetMs": float64(budget), "maxNodes": float64(1500)})
	snap, _ := r["snap"].(string)
	snapLock.Lock()
	h := snaps[snap]
	snapLock.Unlock()
	if h == nil {
		return nil
	}
	c.lastTree, c.lastTreeOf, c.lastTreeAt, c.lastShift = h.nodes, w.ID, ms(), h.shift
	return h.nodes
}

// nth: which one of several with the same name, counted as one reads; 0: there is only one, or it takes too long to know.
func (c *recorder) nth(o *seen) int {
	if o.name == "" || o.box.W <= 0 || o.win.ID == 0 || strings.HasPrefix(o.role, "AXMenu") || o.role == "taskbar" {
		return 0
	}
	var l []*Node
	for _, n := range c.nodes(o.win, 350) {
		if n.has && has(n.state, sShowing) && n.box.W > 0 && n.box.H > 0 && oneLine(n.name, 120) == o.name {
			if n.up != nil && n.up.has && oneLine(n.up.name, 120) == o.name { // the words on a button and the button are one
				continue
			}
			l = append(l, n)
		}
	}
	if len(l) < 2 || onlyControl(l, o.ref) {
		return 0
	}
	return placeAmong(l, o.ref, Rect{o.box.X - c.lastShift[0], o.box.Y - c.lastShift[1], o.box.W, o.box.H})
}

// onlyControl: the only control among mere words is the only one: a display shows "7" as soon as the key "7" is pressed.
func onlyControl(l []*Node, f Ref) bool {
	n, it := 0, false
	for _, x := range l {
		if clickable(x.role) || entryLike.MatchString(x.role) {
			n, it = n+1, it || x.ref == f
		}
	}
	return n == 1 && it
}

func placeAmong(l []*Node, f Ref, box Rect) int {
	sort.SliceStable(l, func(i, j int) bool {
		a, b := l[i].box, l[j].box
		if over := min(a.Y+a.H, b.Y+b.H) - max(a.Y, b.Y); over*2 >= min(a.H, b.H) {
			return a.X < b.X
		}
		return a.Y < b.Y
	})
	for i, n := range l {
		if n.ref == f && f.path != "" {
			return i + 1
		}
	}
	for i, n := range l {
		if n.box.Has(box.X+box.W/2, box.Y+box.H/2) {
			return i + 1
		}
	}
	return 0
}

// address is that of the page in a browser.
func (c *recorder) address(w Win) string {
	e := entryOf(w, procOf(w.Pid).file)
	if e == nil || !hasKind(e, "WebBrowser") {
		return ""
	}
	c.lastTreeOf = 0
	b, err := a11yBus()
	if err != nil {
		return ""
	}
	for _, n := range c.nodes(w, 700) {
		if n.role != "document web" && n.role != "document frame" || !has(n.state, sShowing) {
			continue
		}
		if v, err := b.Call(300*time.Millisecond, n.ref.bus, n.ref.path, aDoc, "GetAttributeValue", "s", "DocURL"); err == nil && len(v) > 0 {
			t, _ := v[0].(string)
			if u, err := url.Parse(t); err == nil && (u.Scheme == "http" || u.Scheme == "https" || u.Scheme == "file") {
				u.User = nil
				return clip(u.String(), 2000)
			}
		}
	}
	return ""
}

func (c *recorder) came(w Win, evt string) {
	if w.ID == 0 || w.ID == c.frontID && evt == "app" {
		return
	}
	c.frontID = w.ID
	if c.hides[w.Pid] || w.Pid == c.frontPid && evt == "app" || w.Kind == "dock" || c.dock[w.Pid] || asksPid(w.Pid) {
		return
	}
	c.endText("left")
	c.frontPid = w.Pid
	a := c.s.appOf(w)
	send(D{"evt": evt, "app": str(a, "name"), "bundle": str(a, "bundleId"), "title": oneLine(w.Title, 120), "url": c.address(w)})
}

func (c *recorder) press(d deed) {
	c.endWheel()
	c.endText("click")
	o := c.look(d.x, d.y)
	if v := c.over; v != nil && abs(c.overAt.X-d.x) < 6 && abs(c.overAt.Y-d.y) < 6 { // what was there while the pointer still rested: a click can have changed it already
		if o.name == "" && !o.ours || v.role == "AXMenuItem" && o.role != "AXMenuItem" {
			o = v
		} else if o.role == v.role && o.name == v.name && o.on != nil && v.on != nil {
			o.on = v.on
		}
	}
	t := ms()
	if d.button == "left" && t-c.downMs < 400 && abs(c.downAt.X-d.x) < 5 && abs(c.downAt.Y-d.y) < 5 {
		c.clicks++
	} else {
		c.clicks = 1
	}
	c.downMs, c.downAt, c.down = t, pt{d.x, d.y}, o
	if o.ours || o.quiet {
		return
	}
	if o.win.ID != 0 && o.role != "taskbar" {
		w := o.win
		if hangs(w.Kind) || !proper(w) { // a menu or a list of the window that is in front
			if f, ok := c.s.front(); ok {
				w = f
			}
		}
		c.came(w, "app")
	}
	e := D{"evt": "click", "button": d.button, "count": c.clicks, "app": o.app, "title": oneLine(o.title, 120), "role": o.role, "name": o.name}
	if len(o.way) > 0 && strings.HasPrefix(o.role, "AXMenu") {
		e["path"] = o.way
	}
	if o.of != "" {
		e["of"] = o.of
	}
	if o.on != nil {
		e["on"] = *o.on
	}
	if o.secure {
		e["secure"] = true
	}
	if o.file != "" && c.clicks > 1 {
		e["file"] = o.file
	}
	if c.clicks == 1 {
		if n := c.nth(o); n > 0 {
			e["nth"] = n
		}
	}
	if o.win.ID != 0 {
		e["x"], e["y"] = d.x-o.win.Box.X, d.y-o.win.Box.Y
	}
	send(e)
}

func (c *recorder) lift(d deed) {
	o := c.down
	c.down = nil
	if o == nil || o.ours || o.quiet {
		return
	}
	if abs(c.downAt.X-d.x)+abs(c.downAt.Y-d.y) > 14 {
		to := c.look(d.x, d.y)
		send(D{"evt": "drag", "from": o.name, "role": o.role, "to": to.name, "toRole": to.role, "app": o.app})
	}
	nap(60)
	c.watch()
}

func (c *recorder) endWheel() {
	if (c.wheelX != 0 || c.wheelY != 0) && !c.hides[c.frontPid] {
		send(D{"evt": "scroll", "dy": c.wheelY, "dx": c.wheelX})
	}
	c.wheelX, c.wheelY = 0, 0
}

// valueOf is the whole text of a field; nil when the program does not tell it.
func valueOf(f Ref) *string {
	b, err := a11yBus()
	if err != nil || f.path == "" {
		return nil
	}
	v, err := b.Call(400*time.Millisecond, f.bus, f.path, aText, "GetText", "ii", 0, -1)
	if err != nil || len(v) == 0 {
		return nil
	}
	t, ok := v[0].(string)
	if !ok || strings.Contains(t, "\ufffc") {
		return nil
	}
	t = clip(t, 200000)
	return &t
}

// watch: which field has the keyboard. What stands in it is read before the first key, never in a field for a password.
func (c *recorder) watch() {
	defer func() { recover() }()
	w, ok := c.s.front()
	if !ok {
		return
	}
	c.came(w, "app")
	if c.hides[w.Pid] || asksPid(w.Pid) {
		return
	}
	b, err := a11yBus()
	if err != nil {
		return
	}
	a11y.Lock()
	f := a11y.focus
	pid := a11y.pids[f.bus]
	a11y.Unlock()
	if f.path == "" || pid != 0 && pid != w.Pid {
		if c.field == nil || c.field.blind() {
			c.seek(w)
		}
		return
	}
	c.take(b, w, f)
}

// seek finds the field with the keyboard by reading the window. Not every program tells when a field gets it, above all one that has only just opened.
func (c *recorder) seek(w Win) {
	defer func() { recover() }() // a window that is gone, or a program that says nothing
	if c.soughtOf == w.ID && ms()-c.soughtAt < 400 {
		return
	}
	c.soughtOf, c.soughtAt = w.ID, ms()
	b, err := a11yBus()
	if err != nil {
		return
	}
	c.lastTreeOf = 0 // what was read before may be older than the field
	var at *Node
	for _, n := range c.nodes(w, 500) {
		if has(n.state, sFocused) && n.up != nil {
			at = n // the innermost one that says so
		}
	}
	if at != nil {
		a11y.Lock()
		a11y.focus, a11y.focusAt = at.ref, ms()
		a11y.pids[at.ref.bus] = w.Pid
		a11y.Unlock()
		c.take(b, w, at.ref)
	}
}

// take makes the control f the one that is typed into.
func (c *recorder) take(b *Bus, w Win, f Ref) {
	if c.field != nil && c.field.s.ref == f {
		if c.field.typed && !c.field.secret {
			c.readNow(c.field)
		}
		return
	}
	n, ok := c.s.one(&held{}, f)
	if !ok || !has(n.state, sFocused) {
		return
	}
	early := c.field // letters that came before the field was known, as in a window that has only just opened: they belong to this field
	if early != nil && !(early.blind() && early.win == w.ID) {
		c.endText("left")
		early = nil
	}
	t := &typing{win: w.ID}
	c.fill(b, &t.s, n, [2]int{})
	t.s.app, t.s.title, t.s.pid, t.s.win = str(c.s.appOf(w), "name"), w.Title, w.Pid, w
	t.secret, t.open = t.s.secure || c.inSecret(b, f), holdsNoPassword(n)
	if !t.secret && !c.inKey && (has(n.state, sEditable) || n.role == "entry") {
		t.before = valueOf(f)
		t.now = t.before
	}
	t.takes(early)
	c.field = t
}

// blind: nobody has said yet which control these letters go into.
func (t *typing) blind() bool { return t.s.ref.path == "" }

// takes adds the letters that came before the field was known. Those of a password are dropped here; what the field held before them is not known, so only the letters themselves count.
func (t *typing) takes(early *typing) {
	if early == nil || !early.typed {
		return
	}
	t.typed = true
	if t.secret {
		return
	}
	t.keys, t.loose = early.keys+t.keys, t.loose || early.loose
	t.before, t.now, t.rest = nil, nil, ""
}

// unseen: letters whose field nobody named, up to the end. A program that tells nothing about its controls may have asked for a password, and then nothing on the screen says so either.
// They are handled like one: the step asks the person to type, and the letters are not kept.
//
// The same goes for a field that does not show what is typed: not every program calls its field for a password by that name (GTK 4 does not), and a terminal asks for one in the middle of its text.
func (t *typing) unseen() bool { return t.typed && !t.open && !t.shown }

// holdsNoPassword: a text of several lines, a page or a part of one.
func holdsNoPassword(n *Node) bool {
	switch n.role {
	case "section", "paragraph", "heading", "spin button":
		return true
	}
	return has(n.state, sMulti) || strings.HasPrefix(n.role, "document")
}

// standsIn: is what was typed to be read in the field? Dots and stars in its place are none of it.
func standsIn(text, typed string) bool {
	last := []rune(typed)
	if len(last) > 3 {
		last = last[len(last)-3:]
	}
	if len(last) == 0 || strings.Trim(string(last), "*\u2022\u25cf\u2219\u00b7\u25e6\u26ab\u2731 ") == "" {
		return false
	}
	return strings.Contains(strings.ToLower(text), strings.ToLower(string(last)))
}

// proof asks the field for its text, to see whether it shows what is typed.
func (c *recorder) proof(t *typing) {
	if t.secret || t.open || t.shown || t.blind() || !t.typed {
		return
	}
	b, err := a11yBus()
	if err != nil {
		return
	}
	n := 0
	if v, err := b.Get(200*time.Millisecond, t.s.ref.bus, t.s.ref.path, aText, "CharacterCount"); err == nil {
		n = int(asInt(v))
	}
	v, err := b.Call(300*time.Millisecond, t.s.ref.bus, t.s.ref.path, aText, "GetText", "ii", max(0, n-4000), -1)
	if err != nil || len(v) == 0 {
		return
	}
	if text, ok := v[0].(string); ok {
		t.shown = standsIn(text, strings.TrimSuffix(t.keys, t.rest)) || standsIn(text, t.keys)
	}
}

// inSecret: a field may stand inside of the one that is called a password.
func (c *recorder) inSecret(b *Bus, f Ref) bool {
	for i := 0; i < 2; i++ {
		p := c.parent(b, f)
		if p.path == "" {
			return false
		}
		r, err := b.Call(200*time.Millisecond, p.bus, p.path, aAcc, "GetRole", "")
		if err != nil || len(r) == 0 {
			return false
		}
		if k := int(asInt(r[0])); k >= 0 && k < len(roleNames) && roleNames[k] == "password text" {
			return true
		}
		f = p
	}
	return false
}

func (c *recorder) readNow(t *typing) {
	c.proof(t)
	if t.before == nil {
		return
	}
	if v := valueOf(t.s.ref); v != nil {
		t.now, t.rest = v, ""
	}
}

func (c *recorder) later(t *typing) {
	c.stirred++
	me := c.stirred
	c.after(70, func() {
		if me == c.stirred && c.field == t {
			c.readNow(t)
		} else if c.field == t {
			c.proof(t)
		}
	})
}

func (c *recorder) after(n int, f func()) {
	go func() {
		nap(n)
		c.works <- deed{kind: "later", do: f}
	}()
}

// differs is what came into a text.
func differs(a, b string) string {
	x, y := []rune(a), []rune(b)
	i := 0
	for i < len(x) && i < len(y) && x[i] == y[i] {
		i++
	}
	j := 0
	for j < len(x)-i && j < len(y)-i && x[len(x)-1-j] == y[len(y)-1-j] {
		j++
	}
	return string(y[i : len(y)-j])
}

func shorter(s string) string {
	if _, n := utf8.DecodeLastRuneInString(s); n > 0 {
		return s[:len(s)-n]
	}
	return s
}

func (c *recorder) key(d deed) {
	c.endWheel()
	if w, ok := c.s.front(); ok && (c.hides[w.Pid] || asksPid(w.Pid)) {
		return
	}
	if c.field == nil || c.field.blind() {
		c.inKey = d.letters != "" && d.mods&(4|8|64) == 0
		c.watch()
		c.inKey = false
	}
	if c.field == nil {
		c.field = &typing{}
		if w, ok := c.s.front(); ok {
			c.field.win, c.field.s.app, c.field.s.title = w.ID, str(c.s.appOf(w), "name"), w.Title
		}
	}
	f := c.field
	ctrl, alt, shift, super := d.mods&4 != 0, d.mods&8 != 0, d.mods&1 != 0, d.mods&64 != 0
	hard := ctrl || alt || super
	if f.secret {
		if d.name == "return" || d.name == "tab" {
			c.endText("key")
			send(D{"evt": "key", "combo": d.name})
		} else if !hard {
			f.typed = true
		}
		return
	}
	named := len([]rune(d.name)) > 1 && d.name != "space"
	if !hard && !named {
		if d.letters == "" { // an accent that waits for its letter: only the field itself knows what comes of it
			f.loose = true
			return
		}
		f.typed = true
		f.keys += d.letters
		f.rest += d.letters
		c.later(f)
		return
	}
	if d.name == "backspace" && f.typed && !hard && f.keys != "" {
		f.keys, f.rest = shorter(f.keys), shorter(f.rest)
		c.later(f)
		return
	}
	if f.typed && !hard {
		switch d.name {
		case "left", "right", "up", "down", "home", "end", "pageup", "pagedown", "insert", "delete": // inside of what is typed
			f.loose = true
			c.later(f)
			return
		}
	}
	if d.name == "" {
		return
	}
	combo := ""
	for _, m := range []struct {
		on bool
		is string
	}{{super, "win+"}, {ctrl, "ctrl+"}, {alt, "alt+"}, {shift, "shift+"}} {
		if m.on {
			combo += m.is
		}
	}
	combo += d.name
	if f.typed && f.before != nil && (combo == "ctrl+v" || combo == "ctrl+z" || combo == "ctrl+shift+z") {
		f.loose = true
		c.later(f)
		return
	}
	if combo == "ctrl+v" && f.before != nil {
		nap(220)
		put := ""
		if v := valueOf(f.s.ref); v != nil && *v != *f.before {
			put = differs(*f.before, *v)
			f.before, f.now = v, v
		}
		send(D{"evt": "key", "combo": combo, "put": clip(put, 4000), "name": f.s.name, "role": f.s.role})
		return
	}
	field := f.s.role
	c.endText("key")
	send(D{"evt": "key", "combo": combo})
	if d.name == "return" && (field == "AXTextField" || field == "AXComboBox") {
		id := c.s.activeID()
		c.after(1200, func() {
			if w, ok := c.s.front(); ok && w.ID == id {
				if u := c.address(w); u != "" {
					send(D{"evt": "page", "url": u})
				}
			}
		})
	}
	c.after(150, c.watch)
}

func (c *recorder) endText(how string) {
	f := c.field
	if f == nil {
		return
	}
	c.field = nil
	if !f.typed {
		return
	}
	c.proof(f)
	if f.secret || f.unseen() {
		e := D{"evt": "secret", "name": f.s.name, "app": f.s.app, "by": how, "title": oneLine(f.s.title, 120)}
		if !f.secret {
			e["unseen"] = true
		}
		send(e)
		return
	}
	e := D{"evt": "text", "name": f.s.name, "role": f.s.role, "app": f.s.app, "title": oneLine(f.s.title, 120), "by": how, "keys": clip(f.keys, 20000)}
	if f.before != nil && f.now != nil {
		put := differs(*f.before, *f.now)
		e["put"] = clip(put+f.rest, 20000)
		e["cut"] = utf8.RuneCountInString(*f.before) - (utf8.RuneCountInString(*f.now) - utf8.RuneCountInString(put))
		e["whole"] = clip(*f.now+f.rest, 20000)
		if strings.TrimSpace(*f.before) == "" {
			e["empty"] = true
		}
	}
	if f.loose {
		e["loose"] = true
	}
	send(e)
}

// ---- keys

var symNames = map[uint32]string{0xff0d: "return", 0xff8d: "return", 0xff09: "tab", 0xfe20: "tab", 0xff1b: "escape", 0x20: "space", 0xff08: "backspace", 0xffff: "delete", 0xff52: "up", 0xff54: "down", 0xff51: "left",
	0xff53: "right", 0xff50: "home", 0xff57: "end", 0xff55: "pageup", 0xff56: "pagedown", 0xff63: "insert"}

// modsHeld follows Shift and its like by their own presses. Whoever asks the X server how they stand gets the answer of a moment later: with quick typing the Shift of a capital is up again by then.
type modsHeld struct{ held, alone, latched uint16 }

func modOf(sym uint32) uint16 {
	switch sym {
	case 0xffe1, 0xffe2:
		return 1
	case 0xffe3, 0xffe4:
		return 4
	case 0xffe7, 0xffe8, 0xffe9, 0xffea:
		return 8
	case 0xffeb, 0xffec:
		return 64
	case 0xfe03:
		return 128
	}
	return 0
}

func (m *modsHeld) down(sym uint32) { b := modOf(sym); m.held |= b; m.alone |= b }

func (m *modsHeld) up(sym uint32) {
	b := modOf(sym)
	m.held &^= b
	m.latched |= b & m.alone // pressed and let go without another key: with sticky keys it counts for the next one
	m.alone &^= b
}

// with gives the modifiers for a key that went down; now is how the X server says they stand (Caps Lock and sticky keys come from there).
func (m *modsHeld) with(now uint16) uint16 {
	m.alone = 0
	m.latched &= now
	return m.held | m.latched | now&^(1|4|8|64|128)
}

// keyOf gives the name of a key and what it writes, as the keyboard stands now.
func (k *keymap) keyOf(code byte, group int, mods uint16) (name, letters string) {
	i := int(code) - k.first
	if k.per == 0 || i < 0 || (i+1)*k.per > len(k.syms) {
		return
	}
	get := func(g, level int) uint32 {
		if s := k.at(i, g, level); s != 0 {
			return s
		}
		return k.at(i, 0, level)
	}
	base := k.at(i, 0, 0)
	if n, ok := symNames[base]; ok {
		name = n
	} else if base >= 0xffbe && base <= 0xffd5 {
		name = "f" + strconv.Itoa(int(base-0xffbd))
	}
	if name != "" && name != "space" {
		return
	}
	shift, caps, level3 := mods&1 != 0, mods&2 != 0, mods&128 != 0
	level := 0
	if level3 {
		level = 2
	}
	s := get(group, level)
	if s >= 0xff80 && s <= 0xffbd { // the block of numbers beside the letters
		if up := k.at(i, 0, 1); up >= 0xffaa && up <= 0xffb9 {
			s = up
		}
		if s >= 0xffaa && s <= 0xffb9 {
			r := string(rune(s - 0xffb0 + '0'))
			if s < 0xffb0 {
				r = string(rune(s - 0xffaa + '*'))
			}
			return r, r
		}
		return
	}
	r := runeOf(s)
	if shift != (caps && turnsWithCaps(r)) {
		if up := get(group, level+1); up != 0 {
			r = runeOf(up)
		}
	}
	if name == "" {
		if b := runeOf(base); b != 0 {
			name = strings.ToLower(string(b))
		} else if r != 0 {
			name = strings.ToLower(string(r))
		}
	}
	if r != 0 {
		letters = string(r)
	}
	return
}

var ofOlder map[uint32]rune

func runeOf(s uint32) rune {
	switch {
	case s >= 0x20 && s <= 0x7e || s >= 0xa0 && s <= 0xff:
		return rune(s)
	case s > 0x1000000 && s < 0x1110000:
		return rune(s - 0x1000000)
	}
	if ofOlder == nil {
		ofOlder = map[uint32]rune{}
		for r, k := range older {
			ofOlder[k] = r
		}
	}
	return ofOlder[s]
}

func isModifier(s uint32) bool {
	return s >= 0xffe1 && s <= 0xffee || s >= 0xfe01 && s <= 0xfe0f || s == 0xff7e || s == 0xff7f || s == 0xff14
}

// ---- the whole

func recordMode(own string) int {
	s, err := newScreen()
	if err != nil {
		send(D{"evt": "error", "code": "no_display", "error": err.Error()})
		return 2
	}
	x := s.x
	e := x.Ext("XInputExtension")
	if !e.ok {
		send(D{"evt": "error", "code": "no_hook", "error": "this X server does not tell what its devices do (its XInput extension is missing)"})
		return 2
	}
	c := &recorder{s: s, hides: map[int]bool{os.Getpid(): true}, works: make(chan deed, 4000), dock: map[int]bool{}}
	for _, p := range strings.Split(own, ",") {
		if n, err := strconv.Atoi(strings.TrimSpace(p)); err == nil {
			c.hides[n] = true
		}
	}
	raws := make(chan rawInput, 4000)
	stirs := make(chan bool, 1)
	x.OnEvent = func(b []byte) {
		if b[0]&0x7f != 35 || len(b) < 32 {
			s.event(b) // the windows and the letters on the keys
			return
		}
		k := le.Uint16(b[8:])
		if k == 17 {
			select {
			case stirs <- true:
			default:
			}
			return
		}
		if k >= 13 && k <= 16 {
			select {
			case raws <- rawInput{k, le.Uint32(b[16:])}:
			default:
			}
		}
	}
	if err := s.listen(); err != nil {
		send(D{"evt": "error", "code": "no_hook", "error": err.Error()})
		return 2
	}
	if err := x.Try(rq(e.op, 46).u32(x.Root).u16(1, 0).u16(1, 1).u32(1<<13 | 1<<14 | 1<<15 | 1<<16 | 1<<17)); err != nil { // and when they are let go
		send(D{"evt": "error", "code": "no_hook", "error": err.Error()})
		return 2
	}
	over := make(chan bool)
	go func() {
		r := bufio.NewReader(os.Stdin)
		for {
			if _, err := r.ReadString('\n'); err != nil {
				break
			}
		}
		close(over)
	}()
	go c.quick(raws, stirs)
	send(D{"evt": "ready", "version": version, "pid": os.Getpid(), "browser": browser()})
	func() {
		defer func() { recover() }()
		a11yBus()
		if w, ok := s.front(); ok {
			c.came(w, "start")
		}
	}()
	c.watch()
	return c.work(over)
}

// quick asks what must be asked at once.
func (c *recorder) quick(raws chan rawInput, stirs chan bool) {
	s := c.s
	mod := modsHeld{}
	super := false
	for {
		select {
		case <-stirs:
			nap(90)
			for { // once the pointer rests
				select {
				case <-stirs:
					nap(90)
					continue
				default:
				}
				break
			}
			if len(raws) == 0 {
				p := s.pointer()
				c.works <- deed{kind: "rest", x: p.X, y: p.Y}
			}
		case r := <-raws:
			switch r.kind {
			case 15, 16:
				super = false
				if r.code >= 4 && r.code <= 7 {
					if r.kind == 15 {
						c.works <- deed{kind: "wheel", n: int(r.code)}
					}
					continue
				}
				b := map[uint32]string{1: "left", 2: "middle", 3: "right"}[r.code]
				if b == "" {
					continue
				}
				p := s.pointer()
				if r.kind == 15 {
					c.works <- deed{kind: "press", x: p.X, y: p.Y, button: b}
				} else if b == "left" {
					c.works <- deed{kind: "lift", x: p.X, y: p.Y}
				}
			case 13, 14:
				s.keys.lock.Lock()
				s.keys.load(s.x)
				sym := uint32(0)
				if i := int(r.code) - s.keys.first; i >= 0 && s.keys.per > 0 && (i+1)*s.keys.per <= len(s.keys.syms) {
					sym = s.keys.at(i, 0, 0)
				}
				if r.kind == 14 {
					s.keys.lock.Unlock()
					mod.up(sym)
					if super && (sym == 0xffeb || sym == 0xffec) { // pressed and let go alone: the overview or the menu of programs
						super = false
						c.works <- deed{kind: "super"}
					}
					continue
				}
				if isModifier(sym) {
					s.keys.lock.Unlock()
					mod.down(sym)
					super = sym == 0xffeb || sym == 0xffec
					continue
				}
				super = false
				group, _ := s.keys.state(s.x)
				_, _, now := s.x.Pointer()
				mods := mod.with(now)
				name, letters := s.keys.keyOf(byte(r.code), group, mods)
				s.keys.lock.Unlock()
				c.works <- deed{kind: "key", name: name, letters: letters, mods: mods}
			}
		}
	}
}

func (c *recorder) work(over chan bool) int {
	one := func(d deed) {
		defer func() { recover() }()
		switch d.kind {
		case "press":
			c.press(d)
		case "lift":
			c.lift(d)
		case "wheel":
			c.wheelY += map[int]int{4: 120, 5: -120}[d.n]
			c.wheelX += map[int]int{6: 120, 7: -120}[d.n]
		case "key":
			c.key(d)
		case "super":
			c.endText("key")
			send(D{"evt": "key", "combo": "win"})
		case "rest":
			if c.down == nil {
				if o := c.look(d.x, d.y); !o.ours {
					c.over, c.overAt = o, pt{d.x, d.y}
				}
			}
		case "later":
			d.do()
		}
	}
	for {
		select {
		case d := <-c.works:
			one(d)
		case <-over:
			for len(c.works) > 0 {
				one(<-c.works)
			}
			c.endWheel()
			c.endText("stop")
			send(D{"evt": "end"})
			return 0
		case <-time.After(250 * time.Millisecond):
			c.watch()
			if c.s.x.dead() {
				return 0
			}
		}
	}
}
