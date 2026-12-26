package main

import (
	"errors"
	"net/url"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// The controls of the windows, as the programs themselves describe them for screen readers (AT-SPI2).

const (
	aAcc   = "org.a11y.atspi.Accessible"
	aComp  = "org.a11y.atspi.Component"
	aText  = "org.a11y.atspi.Text"
	aValue = "org.a11y.atspi.Value"
	aAct   = "org.a11y.atspi.Action"
	aEdit  = "org.a11y.atspi.EditableText"
	aDoc   = "org.a11y.atspi.Document"
	aSel   = "org.a11y.atspi.Selection"
	aApp   = "org.a11y.atspi.Application"
	aProps = "org.freedesktop.DBus.Properties"
	aRoot  = "/org/a11y/atspi/accessible/root"
	aReg   = "org.a11y.atspi.Registry"
)

var roleNames = strings.Split("invalid|accelerator label|alert|animation|arrow|calendar|canvas|check box|check menu item|color chooser|column header|combo box|date editor|desktop icon|desktop frame|dial|dialog|directory pane|drawing area|file chooser|filler|focus traversable|font chooser|frame|glass pane|html container|icon|image|internal frame|label|layered pane|list|list item|menu|menu bar|menu item|option pane|page tab|page tab list|panel|password text|popup menu|progress bar|push button|radio button|radio menu item|root pane|row header|scroll bar|scroll pane|separator|slider|spin button|split pane|status bar|table|table cell|table column header|table row header|tearoff menu item|terminal|text|toggle button|tool bar|tool tip|tree|tree table|unknown|viewport|window|extended|header|footer|paragraph|ruler|application|autocomplete|editbar|embedded|entry|chart|caption|document frame|heading|page|section|redundant object|form|link|input method window|table row|tree item|document spreadsheet|document presentation|document text|document web|document email|comment|list box|grouping|image map|notification|info bar|level bar|title bar|block quote|audio|video|definition|article|landmark|log|marquee|math|rating|timer|static|math fraction|math root|subscript|superscript|description list|description term|description value|footnote|content deletion|content insertion|mark|suggestion|push button menu|switch", "|")

const (
	stActive = 1 << iota
	_
)

func has(st uint64, n uint) bool { return st>>n&1 == 1 }

const (
	sActive, sBusy, sChecked, sEditable, sEnabled, sExpanded, sFocusable, sFocused, sIconified, sMulti, sPressed, sSelected, sSensitive, sShowing, sVisible = 1, 3, 4, 7, 8, 10, 11, 12, 15, 17, 20, 23, 24, 25, 30
	sIndeterminate, sCheckable, sReadOnly, sDefunct                                                                                                         = 32, 41, 43, 6
)

// Ref is an object of another program: the program's address on the bus, and the object in it.
type Ref struct{ bus, path string }

func refOf(v any) Ref {
	l, _ := v.([]any)
	if len(l) < 2 {
		return Ref{}
	}
	b, _ := l[0].(string)
	p, _ := l[1].(string)
	if strings.HasSuffix(p, "/null") {
		return Ref{}
	}
	return Ref{b, p}
}

type a11yState struct {
	sync.Mutex
	bus     *Bus
	pids    map[string]int
	kits    map[string]string
	mute    map[string]int64 // who did not say what it is made with, and when
	focus   Ref
	focusAt int64
	tried   int64
	err     error
}

var a11y = &a11yState{pids: map[string]int{}, kits: map[string]string{}, mute: map[string]int64{}}

// a11yBus is the bus on which programs describe their controls. It is a bus of its own, and most programs join it only when somebody has said that it is wanted.
func a11yBus() (*Bus, error) {
	a := a11y
	a.Lock()
	defer a.Unlock()
	if a.bus != nil && a.bus.alive() {
		return a.bus, nil
	}
	if a.err != nil && ms()-a.tried < 1500 {
		return nil, a.err
	}
	a.tried = ms()
	b, err := func() (*Bus, error) {
		s, err := sessionBus()
		if err != nil {
			return nil, err
		}
		addr := os.Getenv("AT_SPI_BUS_ADDRESS")
		if addr == "" {
			r, err := s.Call(4*time.Second, "org.a11y.Bus", "/org/a11y/bus", "org.a11y.Bus", "GetAddress", "")
			if err != nil {
				return nil, errors.New("the accessibility service of the desktop (at-spi2-core) does not answer: " + err.Error())
			}
			addr, _ = r[0].(string)
		}
		v, _ := s.Get(2*time.Second, "org.a11y.Bus", "/org/a11y/bus", "org.a11y.Status", "IsEnabled")
		if on, _ := v.(bool); !on { // it is off, or did not say
			s.Call(2*time.Second, "org.a11y.Bus", "/org/a11y/bus", aProps, "Set", "ssv", "org.a11y.Status", "IsEnabled", Variant{"b", true})
		}
		return dialBus(addr, true)
	}()
	a.err = err
	if err != nil {
		return nil, err
	}
	a.bus, a.pids, a.kits, a.mute = b, map[string]int{}, map[string]string{}, map[string]int64{}
	b.OnSignal = func(m *Msg) {
		if m.Member == "StateChanged" {
			if v := m.Args(); len(v) > 1 && v[0] == "focused" && asInt(v[1]) == 1 {
				a.Lock()
				a.focus, a.focusAt = Ref{m.From, m.Path}, ms()
				a.Unlock()
			}
		}
	}
	b.Go("org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "AddMatch", "s", "type='signal',interface='org.a11y.atspi.Event.Object',member='StateChanged',arg0='focused'")
	b.Go(aReg, "/org/a11y/atspi/registry", aReg, "RegisterEvent", "s", "object:state-changed:focused")
	b.Flush()
	return b, nil
}

// kitOf is the toolkit a program is made with: "gtk 4.14.5", "gecko 162.0"; false when it did not say. A program that is just starting can be silent for longer than
// anybody waits. That is no answer and is not kept as one: how places are asked for hangs on it, and asked wrongly, every control of a GTK 4 program lies in the same corner.
func kitOf(b *Bus, bus string) (string, bool) {
	a11y.Lock()
	k, ok := a11y.kits[bus]
	quiet := a11y.mute[bus]
	a11y.Unlock()
	if ok {
		return k, true
	}
	if quiet > 0 && ms()-quiet < 250 {
		return "", false
	}
	n, v := b.Go(bus, aRoot, aProps, "Get", "ss", aApp, "ToolkitName"), b.Go(bus, aRoot, aProps, "Get", "ss", aApp, "Version")
	b.Flush()
	name := within(n, 1000)
	k = textOf(name)
	a11y.Lock()
	defer a11y.Unlock()
	if k == "" { // an error or an empty name: this one does not tell, or not yet
		a11y.mute[bus] = ms()
		return "", name != nil
	}
	delete(a11y.mute, bus)
	k = strings.ToLower(k + " " + textOf(within(v, 400)))
	a11y.kits[bus] = k
	return k, true
}
func within(ch chan *Msg, limit int) *Msg {
	select {
	case m := <-ch:
		return m
	case <-time.After(time.Duration(limit) * time.Millisecond):
		return nil
	}
}
func textOf(m *Msg) string {
	r, err := answer(m)
	if err != nil || len(r) == 0 {
		return ""
	}
	s, _ := r[0].(string)
	return s
}

// programs lists who describes its controls, with the process each one is.
func programs(b *Bus) map[string]int {
	r, err := b.Call(1500*time.Millisecond, aReg, aRoot, aAcc, "GetChildren", "")
	res := map[string]int{}
	if err != nil || len(r) == 0 {
		return res
	}
	l, _ := r[0].([]any)
	asks := map[string]chan *Msg{}
	a11y.Lock()
	for _, v := range l {
		f := refOf(v)
		if f.bus == "" {
			continue
		}
		if p, ok := a11y.pids[f.bus]; ok {
			res[f.bus] = p
		} else {
			asks[f.bus] = b.Go("org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "GetConnectionUnixProcessID", "s", f.bus)
		}
	}
	a11y.Unlock()
	b.Flush()
	for n, ch := range asks {
		if v, err := answer(within(ch, 1000)); err == nil && len(v) > 0 {
			res[n] = int(asInt(v[0]))
			a11y.Lock()
			a11y.pids[n] = res[n]
			a11y.Unlock()
		}
	}
	return res
}

func parentOf(pid int) int {
	b, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/stat")
	if err != nil {
		return 0
	}
	s := string(b)
	f := strings.Fields(s[strings.LastIndexByte(s, ')')+1:])
	if len(f) < 2 {
		return 0
	}
	n, _ := strconv.Atoi(f[1])
	return n
}

// Node is one control while it is read.
type Node struct {
	ref                            Ref
	up                             *Node
	kids                           []*Node
	i, d                           int
	role                           string
	state                          uint64
	name, desc, id, value, hint, u string
	kinds                          []string // what it can do, by the names of the interfaces
	box                            Rect
	has                            bool // it has a place
	filled, ranged, popup          bool
	lo, hi, val                    float64
	count                          int
	got                            bool
	order                          int
}

type reading struct {
	b        *Bus
	deadline time.Time
	limit    int
	lock     sync.Mutex
	n        int
	late     []*Node // out of sight: read afterwards
	timedOut bool
	cut      bool
	wg       sync.WaitGroup
	room     chan bool
	coord    uint32
	second   bool
}

func (q *reading) wait(ch chan *Msg) []any {
	left := time.Until(q.deadline)
	if left < 0 {
		left = 0
	}
	select {
	case m := <-ch:
		r, _ := answer(m)
		return r
	default:
	}
	t := time.NewTimer(left)
	defer t.Stop()
	select {
	case m := <-ch:
		r, _ := answer(m)
		return r
	case <-t.C:
		q.lock.Lock()
		q.timedOut = true
		q.lock.Unlock()
		return nil
	}
}

func boxOf(v []any) (Rect, bool) {
	if len(v) == 0 {
		return Rect{}, false
	}
	l, _ := v[0].([]any)
	if len(l) < 4 {
		return Rect{}, false
	}
	r := Rect{int(asInt(l[0])), int(asInt(l[1])), int(asInt(l[2])), int(asInt(l[3]))}
	return r, r.W > 0 && r.H > 0 && r.X > -30000 && r.Y > -30000 && r.X < 60000 && r.Y < 1<<30
}

var entryLike = regexp.MustCompile(`^(entry|text|password text|spin button|autocomplete|editbar|date editor|document text|document email|terminal|combo box)$`)
var saysText = regexp.MustCompile(`^(paragraph|static|label|text|section|table cell|list item|heading|block quote|caption|comment|footnote)$`)
var never = regexp.MustCompile(`^(menu item|check menu item|radio menu item|menu|popup menu|tooltip|tearoff menu item|tool tip)$`)

// first asks what an object is and whether it is in sight; much of a program never is.
func (q *reading) first(n *Node) {
	st, ro := q.b.Go(n.ref.bus, n.ref.path, aAcc, "GetState", ""), q.b.Go(n.ref.bus, n.ref.path, aAcc, "GetRole", "")
	q.b.Flush()
	if v := q.wait(st); len(v) > 0 {
		if l, _ := v[0].([]any); len(l) >= 2 {
			n.state = uint64(asInt(l[0])) | uint64(asInt(l[1]))<<32
			n.got = true
		}
	}
	if v := q.wait(ro); len(v) > 0 {
		if k := int(asInt(v[0])); k >= 0 && k < len(roleNames) {
			n.role = roleNames[k]
		}
	}
}

// otherTab: the page of a tab that is not in front. Firefox lists them all; nothing in them can be scrolled into sight. A frame inside a page can.
func otherTab(n *Node) bool {
	if n.role != "document web" && n.role != "internal frame" {
		return false
	}
	for u := n.up; u != nil; u = u.up {
		if u.role == "document web" {
			return false
		}
	}
	return true
}

func (q *reading) read(n *Node) {
	defer q.wg.Done()
	q.room <- true
	defer func() { <-q.room }()
	b, bus, p := q.b, n.ref.bus, n.ref.path
	if !n.got {
		q.first(n)
	}
	if !n.got || has(n.state, sDefunct) {
		return
	}
	if n.up != nil && !has(n.state, sShowing) && otherTab(n) {
		n.got = false
		return
	}
	if n.up != nil && !has(n.state, sShowing) && !q.second {
		if never.MatchString(n.role) && !has(n.state, sSelected) { // a closed menu is not out of sight, it is not there
			n.got = false
			return
		}
		q.lock.Lock()
		q.late = append(q.late, n)
		q.lock.Unlock()
		return
	}
	pr, ex, ch := b.Go(bus, p, aProps, "GetAll", "s", aAcc), b.Go(bus, p, aComp, "GetExtents", "u", q.coord), b.Go(bus, p, aAcc, "GetChildren", "")
	var tx, cc, do, at, sel, in chan *Msg
	upTo := func(k int) int { // Firefox answers a range that goes past the end with nothing at all
		if kit, _ := kitOf(b, bus); strings.HasPrefix(kit, "gecko") {
			return -1
		}
		return k
	}
	var va []chan *Msg
	secret := n.role == "password text"
	if entryLike.MatchString(n.role) || has(n.state, sEditable) {
		if secret {
			cc = b.Go(bus, p, aProps, "Get", "ss", aText, "CharacterCount")
		} else {
			tx = b.Go(bus, p, aText, "GetText", "ii", 0, upTo(400))
		}
		at = b.Go(bus, p, aAcc, "GetAttributes", "")
	} else if saysText.MatchString(n.role) {
		tx = b.Go(bus, p, aText, "GetText", "ii", 0, upTo(600))
	}
	if n.role == "slider" || n.role == "spin button" || n.role == "progress bar" || n.role == "level bar" || n.role == "rating" || n.role == "dial" {
		for _, k := range []string{"MinimumValue", "MaximumValue", "CurrentValue"} { // one by one: a Chromium that is asked for all of them at once, where one has no value, ends with a crash
			va = append(va, b.Go(bus, p, aProps, "Get", "ss", aValue, k))
		}
	}
	if n.role == "document web" || n.role == "document frame" {
		do = b.Go(bus, p, aDoc, "GetAttributeValue", "s", "DocURL")
	}
	if n.role == "combo box" {
		sel = b.Go(bus, p, aSel, "GetSelectedChild", "i", 0)
	}
	in = b.Go(bus, p, aAcc, "GetInterfaces", "")
	b.Flush()
	if v := q.wait(pr); len(v) > 0 {
		m, _ := v[0].(map[string]any)
		n.name, _ = m["Name"].(string)
		n.desc, _ = m["Description"].(string)
		if n.id, _ = m["AccessibleId"].(string); n.id == "" {
			n.id, _ = m["AccessibleID"].(string)
		}
	}
	n.box, n.has = boxOf(q.wait(ex))
	if tx != nil {
		if v := q.wait(tx); len(v) > 0 {
			s, _ := v[0].(string)
			s = strings.Trim(strings.ReplaceAll(s, "\ufffc", ""), " \n\t") // where another object stands in the text
			if entryLike.MatchString(n.role) || has(n.state, sEditable) {
				n.value = s
			} else if n.name == "" {
				n.name = s
			}
		}
	}
	if cc != nil {
		if v := q.wait(cc); len(v) > 0 {
			n.filled = asInt(v[0]) > 0
		}
	}
	if at != nil {
		if v := q.wait(at); len(v) > 0 {
			m, _ := v[0].(map[string]any)
			n.hint, _ = m["placeholder-text"].(string)
		}
	}
	if va != nil {
		var is [3]float64
		all := true
		for i, c := range va {
			ok := false
			if v := q.wait(c); len(v) > 0 {
				is[i], ok = v[0].(float64)
			}
			all = all && ok
		}
		if all && is[1] > is[0] {
			n.ranged, n.lo, n.hi, n.val = true, is[0], is[1], is[2]
		}
	}
	if do != nil {
		if s := q.wait(do); len(s) > 0 {
			t, _ := s[0].(string)
			if u, err := url.Parse(t); err == nil && u.Host != "" {
				n.u = u.Scheme + "://" + u.Host
			}
		}
	}
	if sel != nil {
		if v := q.wait(sel); len(v) > 0 {
			if f := refOf(v[0]); f.path != "" {
				one := b.Go(f.bus, f.path, aProps, "Get", "ss", aAcc, "Name")
				b.Flush()
				if v := q.wait(one); len(v) > 0 {
					if s, _ := v[0].(string); s != "" && n.value == "" {
						n.value = s
					}
				}
			}
		}
	}
	if v := q.wait(in); len(v) > 0 {
		for _, x := range list(v[0]) {
			s, _ := x.(string)
			n.kinds = append(n.kinds, s[strings.LastIndexByte(s, '.')+1:])
		}
	}
	v := q.wait(ch)
	if len(v) == 0 {
		return
	}
	l, _ := v[0].([]any)
	if n.role == "combo box" && !has(n.state, sExpanded) && len(l) > 0 { // its list is closed
		return
	}
	if len(l) > 1200 {
		l = l[:1200]
		q.lock.Lock()
		q.cut = true
		q.lock.Unlock()
	}
	for k, c := range l {
		f := refOf(c)
		if f.path == "" {
			continue
		}
		q.lock.Lock()
		q.n++
		over := q.n > q.limit
		if over {
			q.cut = true
		}
		q.lock.Unlock()
		if over || time.Now().After(q.deadline) {
			if !over {
				q.lock.Lock()
				q.timedOut = true
				q.lock.Unlock()
			}
			return
		}
		kid := &Node{ref: f, up: n, d: n.d + 1, order: k}
		n.kids = append(n.kids, kid)
		q.wg.Add(1)
		go q.read(kid)
	}
}

type held struct {
	refs  []Ref
	win   Win
	shift [2]int
	coord uint32
	nodes []*Node
}

var snapLock sync.Mutex
var snaps = map[string]*held{}
var snapOrder []string
var snapSeq int

func keepSnap(h *held) string {
	snapLock.Lock()
	defer snapLock.Unlock()
	snapSeq++
	k := "l" + strconv.Itoa(snapSeq)
	snaps[k] = h
	snapOrder = append(snapOrder, k)
	for len(snapOrder) > 24 {
		delete(snaps, snapOrder[0])
		snapOrder = snapOrder[1:]
	}
	return k
}

type frameOf struct {
	ref   Ref
	name  string
	role  string
	state uint64
	box   Rect
	has   bool
	coord uint32
}

// framesOf lists the windows that a process describes.
func framesOf(b *Bus, w Win) []frameOf {
	ps := programs(b)
	var mine []string
	for n, p := range ps {
		if p == w.Pid {
			mine = append(mine, n)
		}
	}
	if len(mine) == 0 && w.Pid > 0 { // a helper of the program speaks for it (a sandbox, a start script)
		for n, p := range ps {
			for k, up := 0, p; k < 6 && up > 1; k++ {
				if up = parentOf(up); up == w.Pid {
					mine = append(mine, n)
					break
				}
			}
			for k, up := 0, w.Pid; k < 3 && up > 1; k++ {
				if up = parentOf(up); up == p && procOf(p).file != "systemd" && procOf(p).file != "gnome-shell" {
					mine = append(mine, n)
					break
				}
			}
		}
	}
	if len(mine) == 0 {
		want := strings.ToLower(w.Class)
		asks := map[string]chan *Msg{}
		for n := range ps {
			asks[n] = b.Go(n, aRoot, aProps, "Get", "ss", aAcc, "Name")
		}
		b.Flush()
		for n, ch := range asks {
			if s := strings.ToLower(textOf(within(ch, 500))); s != "" && (s == want || s == strings.ToLower(w.Instance) || s == procOf(w.Pid).file) {
				mine = append(mine, n)
			}
		}
	}
	sort.Strings(mine)
	var res []frameOf
	for _, n := range mine {
		r, err := b.Call(1500*time.Millisecond, n, aRoot, aAcc, "GetChildren", "")
		if err != nil || len(r) == 0 {
			continue
		}
		k, said := kitOf(b, n)
		if !said { // better no controls yet than controls at the wrong place
			continue
		}
		coord := uint32(0)
		if strings.HasPrefix(k, "gtk 4") {
			coord = 1 // it does not know where its window is; its places are counted from the window's corner
		}
		l, _ := r[0].([]any)
		type ask struct{ n, r, s, e chan *Msg }
		var as []ask
		var refs []Ref
		for _, v := range l {
			f := refOf(v)
			if f.path == "" || len(refs) >= 40 {
				continue
			}
			refs = append(refs, f)
			as = append(as, ask{b.Go(f.bus, f.path, aProps, "Get", "ss", aAcc, "Name"), b.Go(f.bus, f.path, aAcc, "GetRole", ""), b.Go(f.bus, f.path, aAcc, "GetState", ""), b.Go(f.bus, f.path, aComp, "GetExtents", "u", coord)})
		}
		b.Flush()
		for i, f := range refs {
			o := frameOf{ref: f, coord: coord, name: textOf(within(as[i].n, 700))}
			if v, _ := answer(within(as[i].r, 700)); len(v) > 0 {
				if k := int(asInt(v[0])); k >= 0 && k < len(roleNames) {
					o.role = roleNames[k]
				}
			}
			if v, _ := answer(within(as[i].s, 700)); len(v) > 0 {
				if s, _ := v[0].([]any); len(s) >= 2 {
					o.state = uint64(asInt(s[0])) | uint64(asInt(s[1]))<<32
				}
			}
			v, _ := answer(within(as[i].e, 700))
			o.box, o.has = boxOf(v)
			res = append(res, o)
		}
	}
	return res
}

func like(a, b int) bool { return abs(a-b) <= 3 }

// shiftOf: how far the places a program names are from where its window stands.
func shiftOf(f frameOf, w Win) ([2]int, bool) {
	if !f.has {
		return [2]int{w.Box.X, w.Box.Y}, false
	}
	for _, r := range []Rect{w.Client, w.Box} {
		if like(r.W, f.box.W) && like(r.H, f.box.H) {
			return [2]int{r.X - f.box.X, r.Y - f.box.Y}, true
		}
	}
	if f.coord == 1 {
		return [2]int{w.Box.X, w.Box.Y}, false
	}
	return [2]int{0, 0}, false
}

func hangs(kind string) bool {
	return kind == "menu" || kind == "popup_menu" || kind == "dropdown_menu" || kind == "combo"
}

// tree reads the controls of an app's windows: what is in sight first, then as much of the rest as there is time for.
func (s *Screen) tree(r D) D {
	t0 := ms()
	names.reading.Add(1)
	defer names.reading.Add(-1)
	name := str(r, "app")
	if name == "" && num(r, "pid", 0) > 0 {
		name = strconv.Itoa(int(num(r, "pid", 0)))
	}
	w, ok := s.windowOf(name)
	if !ok {
		if name != "" {
			fail("no_app", "no running app named \""+name+"\"")
		}
		fail("no_app", "no window is in front")
	}
	app := s.appOf(w)
	budget := time.Duration(clamp(num(r, "budgetMs", 2500), 200, 15000)) * time.Millisecond
	limit := int(clamp(num(r, "maxNodes", 3000), 50, 20000))
	// the windows of the same program, the one in front first; lists and menus that hang over it are windows of their own
	wins := []Win{w}
	fg := s.activeID()
	for _, o := range s.windows() {
		if o.ID == w.ID || o.Hidden || (o.Pid != w.Pid || o.Pid == 0) || (!proper(o) && !hangs(o.Kind)) || len(wins) >= 8 {
			continue
		}
		if o.ID == fg {
			wins = append([]Win{o}, wins...)
		} else {
			wins = append(wins, o)
		}
	}
	var loose []Win // menus that the window manager has no say in
	{
		var ids []uint32
		for _, p := range s.panes() {
			if p.Seen && p.Override && !p.Hollow && !s.own[p.ID] && p.Box.W >= 8 && p.Box.H >= 8 {
				ids = append(ids, p.ID)
			}
		}
		if len(ids) > 0 {
			for _, o := range s.describe(ids) {
				if o.Pid == w.Pid && o.Kind != "tooltip" && o.Kind != "notification" && o.Kind != "dnd" {
					loose = append(loose, o)
				}
			}
		}
	}
	res := D{"ok": true, "app": app, "focusedWindow": w.Title, "secureFrames": []D{}, "focusKnown": false, "timedOut": false, "truncated": false, "inspected": 0}
	h := &held{win: w}
	plainNodes := func() []D { // a program that says nothing: its window's name and place, from the window manager
		h.refs = []Ref{{}}
		return []D{{"i": 0, "p": -1, "d": 0, "role": "frame", "title": clip(wins[0].Title, 120), "x": wins[0].Box.X, "y": wins[0].Box.Y, "w": wins[0].Box.W, "h": wins[0].Box.H}}
	}
	done := func(nodes []D) D {
		res["nodes"], res["snap"], res["elapsedMs"] = nodes, keepSnap(h), ms()-t0
		names.seen(h, t0)
		return res
	}
	b, err := a11yBus()
	if err != nil {
		res["note"] = err.Error()
		return done(plainNodes())
	}
	frames := framesOf(b, w)
	if len(frames) == 0 {
		res["note"] = "this program does not say what its controls are"
		return done(plainNodes())
	}
	// Which description belongs to which window: by its name and its size.
	type pair struct {
		f     frameOf
		w     Win
		popup bool
	}
	var pairs []pair
	usedF := map[int]bool{}
	match := func(w Win, popup bool) {
		best, score := -1, 0
		for i, f := range frames {
			if usedF[i] || (popup && !f.has) {
				continue
			}
			sc := 0
			if f.name != "" && plainTitle(f.name) == plainTitle(w.Title) {
				sc += 4
			}
			if f.has && ((like(f.box.W, w.Client.W) && like(f.box.H, w.Client.H)) || (like(f.box.W, w.Box.W) && like(f.box.H, w.Box.H))) {
				sc += 3
				if like(f.box.X, w.Client.X) && like(f.box.Y, w.Client.Y) {
					sc++
				}
			}
			if !popup && has(f.state, sActive) && w.ID == fg {
				sc += 2
			}
			if !popup && sc == 0 && has(f.state, sShowing) && f.role != "window" && f.role != "tool tip" {
				sc = 1
			}
			if sc > score {
				best, score = i, sc
			}
		}
		if best >= 0 {
			usedF[best] = true
			pairs = append(pairs, pair{frames[best], w, popup})
		}
	}
	for _, o := range wins {
		match(o, hangs(o.Kind))
	}
	for _, o := range loose {
		match(o, true)
	}
	if len(pairs) == 0 {
		return done(plainNodes())
	}
	var roots []*Node
	start := time.Now()
	readings := make([]*reading, len(pairs))
	for i, p := range pairs {
		readings[i] = &reading{b: b, deadline: start.Add(budget), limit: limit, room: make(chan bool, 256), coord: p.f.coord}
		n := &Node{ref: p.f.ref, popup: p.popup, order: i}
		roots = append(roots, n)
		readings[i].wg.Add(1)
		go readings[i].read(n)
	}
	for _, q := range readings {
		q.wg.Wait()
	}
	// What is scrolled away comes second, and for a short while only: whoever looks for it by name asks once more, with more time.
	soft := time.Since(start) + 90*time.Millisecond
	if yes(r, "all") || budget > 4*time.Second {
		soft = budget
	}
	if e := start.Add(min(soft, budget)); time.Now().Before(e) {
		for _, q := range readings {
			late := q.late
			q.late, q.second, q.deadline = nil, true, e
			was := q.timedOut
			for _, n := range late {
				q.wg.Add(1)
				go q.read(n)
			}
			q.wg.Wait()
			if !was && q.timedOut {
				q.timedOut = false
				res["more"] = true
			}
		}
	}
	// numbered from the windows down, each before what is in it
	h.coord = pairs[0].f.coord
	var all []*Node
	for i, n := range roots {
		n.i = len(all)
		_ = i
		all = append(all, n)
	}
	shifts := make([][2]int, len(pairs))
	for i, p := range pairs {
		shifts[i], _ = shiftOf(p.f, p.w)
	}
	owner := map[*Node]int{}
	for i, n := range roots {
		owner[n] = i
	}
	for k := 0; k < len(all); k++ {
		n := all[k]
		sort.SliceStable(n.kids, func(i, j int) bool { return n.kids[i].order < n.kids[j].order })
		for _, c := range n.kids {
			if !c.got || (c.role == "" && c.name == "") {
				continue
			}
			c.i = len(all)
			owner[c] = owner[n]
			all = append(all, c)
		}
	}
	nodes := make([]D, 0, len(all))
	secure := []D{}
	inTree := false
	var focus *Node
	for _, n := range all {
		o := owner[n]
		if n.has {
			n.box.X += shifts[o][0]
			n.box.Y += shifts[o][1]
		}
		s.cloak(n, pairs[o].f.coord == 1)
		d := n.d2()
		if n.up == nil {
			p := pairs[o]
			d["role"], d["x"], d["y"], d["w"], d["h"] = "frame", p.w.Box.X, p.w.Box.Y, p.w.Box.W, p.w.Box.H
			if p.popup {
				d["popup"] = true
			}
			if d["title"] == nil && p.w.Title != "" {
				d["title"] = clip(p.w.Title, 120)
			}
			delete(d, "off")
		} else if n.role == "password text" && n.has && has(n.state, sShowing) {
			secure = append(secure, D{"x": n.box.X, "y": n.box.Y, "w": n.box.W, "h": n.box.H})
		}
		if has(n.state, sFocused) && n.up != nil {
			focus, inTree = n, true // the innermost one that says so
		}
		h.refs = append(h.refs, n.ref)
		nodes = append(nodes, d)
	}
	h.nodes, h.shift = all, shifts[0]
	for _, q := range readings {
		if q.timedOut {
			res["timedOut"] = true
		}
		if q.cut {
			res["truncated"] = true
		}
	}
	res["secureFrames"], res["inspected"] = secure, len(all)
	if focus == nil {
		a11y.Lock()
		f, at := a11y.focus, a11y.focusAt
		a11y.Unlock()
		if f.path != "" && at > 0 && f.bus == pairs[0].f.ref.bus { // it said so, but it was not among what was read
			n := &Node{ref: f}
			q := &reading{b: b, deadline: time.Now().Add(200 * time.Millisecond), limit: 1, room: make(chan bool, 4), coord: pairs[0].f.coord}
			q.wg.Add(1)
			q.read(n)
			if n.got && has(n.state, sFocused) {
				if n.has {
					n.box.X += shifts[0][0]
					n.box.Y += shifts[0][1]
				}
				s.cloak(n, pairs[0].f.coord == 1)
				focus = n
			}
		}
	}
	res["focusKnown"] = true
	if focus != nil {
		d := focus.d2()
		d["inTree"], d["secure"] = inTree, focus.role == "password text"
		if inTree {
			nodes[focus.i]["focused"] = true
		}
		for _, k := range []string{"i", "p", "d", "actions", "value", "off", "focused"} {
			delete(d, k)
		}
		if d["subrole"] == nil {
			d["subrole"] = ""
		}
		res["focus"] = d
	}
	return done(nodes)
}

// d2 is a control as it is told.
func (n *Node) d2() D {
	p := -1
	if n.up != nil {
		p = n.up.i
	}
	d := D{"i": n.i, "p": p, "d": n.d, "role": n.role}
	put := func(k, v string, max int) {
		if v = strings.TrimSpace(v); v != "" {
			d[k] = clip(v, max)
		}
	}
	long := 120
	if saysText.MatchString(n.role) || n.role == "link" {
		long = 600 // what a page says is told whole
	}
	put("title", n.name, long)
	put("desc", n.desc, 120)
	put("ident", n.id, 120)
	put("placeholder", n.hint, 120)
	if has(n.state, sMulti) && n.role != "password text" {
		d["multi"] = true // a place for many lines
	}
	if n.role == "combo box" && has(n.state, sEditable) {
		d["edit"] = true // a list that can be written into, such as the address field of Firefox
	}
	if n.has {
		d["x"], d["y"], d["w"], d["h"] = n.box.X, n.box.Y, n.box.W, n.box.H
	}
	if n.up != nil && !has(n.state, sShowing) {
		d["off"] = true
	}
	switch {
	case n.role == "password text":
		d["subrole"] = "AXSecureTextField" // only whether something stands in it: neither the text nor its length leaves here
		if n.filled {
			d["filled"] = true
		}
	case n.value != "":
		put("value", n.value, 120)
	case n.ranged:
		d["value"] = strconv.FormatFloat(n.val, 'f', -1, 64)
	case n.role == "check box" || n.role == "toggle button" || n.role == "radio button" || n.role == "check menu item" || n.role == "radio menu item" || n.role == "switch" || (has(n.state, sCheckable) && n.role != "table cell"):
		d["value"] = "0"
		if has(n.state, sIndeterminate) {
			d["value"] = "mixed"
		} else if has(n.state, sChecked) || (n.role == "toggle button" && has(n.state, sPressed)) {
			d["value"] = "1"
		}
	case n.role == "page tab" && has(n.state, sSelected):
		d["value"] = "1"
	}
	if n.ranged && (n.role == "slider" || n.role == "spin button") {
		d["min"], d["max"] = n.lo, n.hi
	}
	if n.u != "" {
		d["url"] = n.u
	}
	if !has(n.state, sEnabled) && !has(n.state, sSensitive) && clickable(n.role) {
		d["enabled"] = false
	}
	var acts []string
	can := func(k string) bool {
		for _, x := range n.kinds {
			if x == k {
				return true
			}
		}
		return false
	}
	if can("Action") && (clickable(n.role) || has(n.state, sFocusable)) {
		acts = append(acts, "Press")
	}
	if can("EditableText") && has(n.state, sEditable) || can("Value") && (n.role == "slider" || n.role == "spin button") {
		acts = append(acts, "SetValue")
	}
	if n.role == "scroll pane" {
		acts = append(acts, "Scroll")
	}
	if len(acts) > 0 {
		d["actions"] = acts
	}
	return d
}

func clickable(role string) bool {
	switch role {
	case "push button", "toggle button", "check box", "radio button", "menu item", "check menu item", "radio menu item", "menu", "page tab", "link", "combo box", "entry", "password text", "slider", "spin button", "list item", "table cell", "tree item", "icon", "switch", "push button menu", "table row", "column header", "table column header":
		return true
	}
	return false
}

// one reads a single object again.
func (s *Screen) one(h *held, f Ref) (*Node, bool) {
	b, err := a11yBus()
	if err != nil || f.path == "" {
		return nil, false
	}
	n := &Node{ref: f}
	kit, said := kitOf(b, f.bus)
	if !said {
		return nil, false
	}
	coord := uint32(0)
	if strings.HasPrefix(kit, "gtk 4") {
		coord = 1
	}
	q := &reading{b: b, deadline: time.Now().Add(700 * time.Millisecond), limit: 0, room: make(chan bool, 4), coord: coord}
	q.wg.Add(1)
	q.read(n)
	if !n.got || (n.role == "" && !n.has) {
		return nil, false
	}
	return n, true
}

// closedList: the entries of a list that is folded up all stand at the place of its field. What is there is the field.
func (s *Screen) closedList(h *held, n *Node) *Node {
	if n.role != "menu item" && n.role != "menu" && n.role != "list item" && n.role != "list box" {
		return nil
	}
	b, err := a11yBus()
	if err != nil {
		return nil
	}
	for k, at := 0, n.ref; k < 4; k++ {
		v, err := b.Get(300*time.Millisecond, at.bus, at.path, aAcc, "Parent")
		if err != nil {
			return nil
		}
		if at = refOf(v); at.path == "" {
			return nil
		}
		if up, ok := s.one(h, at); !ok {
			return nil
		} else if up.role == "combo box" {
			if has(up.state, sExpanded) {
				return nil
			}
			return up
		}
	}
	return nil
}

// lastSeen is the smallest control at a point in the newest look at this program, asked again whether it is still there. Chromium's open lists
// and all of Firefox's menus are windows of their own that answer no question about a point.
func (s *Screen) lastSeen(w Win, x, y int) (*Node, [2]int) {
	snapLock.Lock()
	var h *held
	for i := len(snapOrder) - 1; i >= 0 && h == nil; i-- {
		if t := snaps[snapOrder[i]]; t != nil && len(t.nodes) > 0 {
			h = t
		}
	}
	snapLock.Unlock()
	if h == nil || h.win.Pid != w.Pid {
		return nil, [2]int{}
	}
	var best *Node
	for _, n := range h.nodes {
		if n.up != nil && n.has && has(n.state, sShowing) && n.box.W > 0 && n.box.Has(x, y) && (best == nil || n.box.W*n.box.H <= best.box.W*best.box.H) {
			best = n
		}
	}
	if best == nil {
		return nil, [2]int{}
	}
	for up := best; up != nil && !clickable(best.role); up = up.up { // the words on an entry are the entry
		if clickable(up.role) && up.has && up.box.W*up.box.H <= best.box.W*best.box.H*8 {
			best = up
		}
	}
	n, ok := s.one(h, best.ref)
	if !ok || !n.has || !has(n.state, sShowing) {
		return nil, [2]int{}
	}
	shift := [2]int{best.box.X - n.box.X, best.box.Y - n.box.Y}
	if h.coord != 1 && (abs(shift[0]-h.shift[0]) > 2 || abs(shift[1]-h.shift[1]) > 2) { // it is somewhere else by now
		return nil, [2]int{}
	}
	return n, shift
}

func (s *Screen) hit(r D) D {
	x, y := int(num(r, "x", 0)), int(num(r, "y", 0))
	w, ok := s.winAt(x, y)
	if asks := ok && asksPid(w.Pid); !ok || asks { // of a question only that it is one, and nothing of what stands in it
		f, _ := s.front()
		app := s.appOf(f)
		res := D{"ok": true, "hit": false, "app": app, "pid": app["pid"]}
		if asks {
			res["asks"] = true
		}
		return res
	}
	app := s.appOf(w)
	h, n, ok := s.pointed(w, x, y)
	if !ok {
		return D{"ok": true, "hit": false, "app": app, "pid": app["pid"]}
	}
	snap := keepSnap(h)
	d := n.d2()
	d["i"], d["snap"] = 0, snap
	return D{"ok": true, "hit": true, "snap": snap, "node": d, "app": app, "pid": app["pid"]}
}

// pointed is what stands at a point of a window, its place in points of the screen.
func (s *Screen) pointed(w Win, x, y int) (*held, *Node, bool) {
	b, err := a11yBus()
	if err != nil {
		return nil, nil, false
	}
	frames := framesOf(b, w)
	var best *frameOf
	score := -1
	var sh [2]int
	for i := range frames {
		f := &frames[i]
		if !has(f.state, sShowing) && !has(f.state, sVisible) {
			continue
		}
		k, fits := shiftOf(*f, w)
		sc := 0
		if fits {
			sc += 3
		}
		if f.name != "" && plainTitle(f.name) == plainTitle(w.Title) {
			sc += 4
		}
		if has(f.state, sActive) {
			sc++
		}
		if f.has && !(Rect{f.box.X + k[0], f.box.Y + k[1], f.box.W, f.box.H}).Has(x, y) {
			sc -= 5
		}
		if sc > score {
			best, score, sh = f, sc, k
		}
	}
	if best == nil {
		return nil, nil, false
	}
	at, seen := best.ref, map[Ref]bool{best.ref: true}
	for k := 0; k < 40; k++ {
		v, err := b.Call(500*time.Millisecond, at.bus, at.path, aComp, "GetAccessibleAtPoint", "iiu", x-sh[0], y-sh[1], best.coord)
		if err != nil || len(v) == 0 {
			break
		}
		f := refOf(v[0])
		if f.path == "" || seen[f] {
			break
		}
		seen[f] = true
		at = f
	}
	h := &held{win: w, shift: sh, coord: best.coord}
	n, ok := s.one(h, at)
	if !ok {
		return nil, nil, false
	}
	for k := 0; k < 4 && !clickable(n.role) && n.role != "text"; k++ { // the words on a button are the button
		v, err := b.Get(300*time.Millisecond, at.bus, at.path, aAcc, "Parent")
		if err != nil {
			break
		}
		f := refOf(v)
		if f.path == "" || seen[f] && f == best.ref {
			break
		}
		up, ok := s.one(h, f)
		if !ok {
			break
		}
		at = f
		if clickable(up.role) && up.role != "table row" {
			n = up
			break
		}
		if up.has && n.has && up.box.W*up.box.H > n.box.W*n.box.H*3 {
			break
		}
	}
	if box := s.closedList(h, n); box != nil {
		n = box
	}
	if !clickable(n.role) && (n.ref == best.ref || !n.has || n.box.W*n.box.H > 40000) { // the program knows no more than its window there: the last look may know
		if m, shift := s.lastSeen(w, x, y); m != nil && (!n.has || m.box.W*m.box.H < n.box.W*n.box.H) {
			n, sh = m, shift
			h.shift = shift
		}
	}
	h.refs = []Ref{n.ref}
	if n.has {
		n.box.X += sh[0]
		n.box.Y += sh[1]
	}
	s.cloak(n, h.coord == 1)
	return h, n, true
}

func (s *Screen) nodeCmd(r D) D {
	snap := str(r, "snap")
	snapLock.Lock()
	h := snaps[snap]
	snapLock.Unlock()
	i := int(num(r, "index", -1))
	if h == nil {
		fail("snap_gone", "snapshot "+snap+" is no longer held (take a new one)")
	}
	if i < 0 || i >= len(h.refs) {
		fail("bad_index", "no element "+itoa(i)+" in snapshot "+snap)
	}
	f := h.refs[i]
	if a := str(r, "action"); a != "refresh" && a != "text" && asksPid(h.win.Pid) {
		fail("system_asks", asksWhy)
	}
	b, err := a11yBus()
	if err != nil {
		fail("no_a11y", err.Error())
	}
	shift := h.shift
	fresh := func() D {
		n, ok := s.one(h, f)
		if !ok {
			fail("stale", "element "+itoa(i)+" of "+snap+" is gone")
		}
		if w := s.describe([]uint32{h.win.ID}); len(w) == 1 { // the window may have been moved since
			if h.win.Client.W == w[0].Client.W && h.win.Client.H == w[0].Client.H && h.coord == 1 {
				shift = [2]int{h.shift[0] + w[0].Client.X - h.win.Client.X, h.shift[1] + w[0].Client.Y - h.win.Client.Y}
			}
		}
		if n.has {
			n.box.X += shift[0]
			n.box.Y += shift[1]
		}
		s.cloak(n, h.coord == 1)
		n.i = i
		d := n.d2()
		d["i"] = i
		return d
	}
	n := fresh()
	res := D{"ok": true, "snap": snap, "index": i, "node": n}
	limit := 1500 * time.Millisecond
	switch action := str(r, "action"); action {
	case "refresh":
		return res
	case "show": // scrolled out of view: its app brings it there. Nothing is pressed.
		v, err := b.Call(limit, f.bus, f.path, aComp, "ScrollTo", "u", 6)
		if err != nil || len(v) == 0 || v[0] != true {
			fail("no_action", "the element cannot be scrolled to")
		}
		nap(60)
		res["node"] = fresh()
		return res
	case "text":
		if n["subrole"] == "AXSecureTextField" {
			fail("secure", "a password field is never read")
		}
		t := s.wholeText(b, f, 0, new(int))
		if t == "" {
			t, _ = n["title"].(string)
		}
		if k := []rune(t); len(k) > 20000 {
			t = string(k[len(k)-20000:])
		}
		res["text"] = strings.TrimRight(t, " \n\t")
		return res
	case "focus":
		if v, err := b.Call(limit, f.bus, f.path, aComp, "GrabFocus", ""); err != nil || len(v) == 0 || v[0] != true {
			fail("no_action", "the element does not take the keyboard")
		}
		res["via"] = "atspi-focus"
		return res
	case "setValue":
		val := str(r, "value")
		if v, err := b.Call(limit, f.bus, f.path, aEdit, "SetTextContents", "s", val); err == nil && len(v) > 0 && v[0] == true {
			res["via"], res["valueLen"] = "atspi-set-text", len([]rune(val))
			return res
		}
		if k, err := strconv.ParseFloat(strings.TrimSpace(val), 64); err == nil {
			if _, err := b.Call(limit, f.bus, f.path, aProps, "Set", "ssv", aValue, "CurrentValue", Variant{"d", k}); err == nil {
				res["via"], res["valueLen"] = "atspi-set-value", len(val)
				for t := 0; t < 10; t++ { // a browser does it a moment later: the answer waits until it can be seen
					if v, err := b.Get(limit, f.bus, f.path, aValue, "CurrentValue"); err != nil || numOf(v, k) == k {
						break
					}
					nap(8)
				}
				return res
			}
		}
		fail("no_action", "the element offers no SetValue")
	}
	// Which of the things it can do is the press?
	k := int32(0)
	if v, err := b.Call(limit, f.bus, f.path, aAct, "GetActions", ""); err == nil && len(v) > 0 {
		for j, a := range list(v[0]) {
			l, _ := a.([]any)
			if len(l) == 0 {
				continue
			}
			switch nm, _ := l[0].(string); strings.ToLower(nm) {
			case "click", "press", "activate", "jump", "toggle", "select", "check", "uncheck", "open", "do default", "dodefault":
				k = int32(j)
				goto found
			}
		}
	}
found:
	if v, err := b.Call(limit, f.bus, f.path, aAct, "DoAction", "i", k); err != nil || len(v) == 0 || v[0] != true {
		fail("no_action", "the element offers no press")
	}
	res["action"], res["via"] = "Press", "atspi-action"
	s.hand.mark(s)
	return res
}

// wholeText puts together what stands in an object and in what it holds, in the order of the page.
func (s *Screen) wholeText(b *Bus, f Ref, depth int, asked *int) string {
	if depth > 12 || *asked > 1500 {
		return ""
	}
	*asked++
	limit := time.Second
	v, err := b.Call(limit, f.bus, f.path, aText, "GetText", "ii", 0, -1)
	t := ""
	if err == nil && len(v) > 0 {
		t, _ = v[0].(string)
	}
	if t != "" && !strings.Contains(t, "\ufffc") {
		return t
	}
	c, err := b.Call(limit, f.bus, f.path, aAcc, "GetChildren", "")
	if err != nil || len(c) == 0 {
		return strings.ReplaceAll(t, "\ufffc", "")
	}
	kids := list(c[0])
	if t == "" {
		var parts []string
		for _, k := range kids {
			if r := refOf(k); r.path != "" {
				p := s.wholeText(b, r, depth+1, asked)
				if p == "" {
					n, _ := b.Get(limit, r.bus, r.path, aAcc, "Name")
					p, _ = n.(string)
				}
				if p != "" {
					parts = append(parts, p)
				}
			}
		}
		return strings.Join(parts, "\n")
	}
	i := 0
	var out strings.Builder
	for _, c := range t {
		if c != '\ufffc' {
			out.WriteRune(c)
			continue
		}
		if i < len(kids) {
			if r := refOf(kids[i]); r.path != "" {
				out.WriteString(s.wholeText(b, r, depth+1, asked))
			}
		}
		i++
	}
	return out.String()
}

// caret is the place where the next letter goes, when the program tells it.
// caret is where the next letter would come. Right after typing or pasting a program may still be busy with its lines: it is asked twice.
func (s *Screen) caret() D {
	r := s.caretNow()
	if r["caret"] == nil && r["text"] != nil {
		nap(40)
		r = s.caretNow()
	}
	delete(r, "text")
	return r
}
func (s *Screen) caretNow() D {
	a11y.Lock()
	f, b := a11y.focus, a11y.bus
	a11y.Unlock()
	w, ok := s.front()
	if b == nil || f.path == "" || !ok {
		return D{"ok": true}
	}
	a11y.Lock()
	pid := a11y.pids[f.bus]
	a11y.Unlock()
	if pid != 0 && pid != w.Pid {
		return D{"ok": true}
	}
	limit := 250 * time.Millisecond
	v, err := b.Get(limit, f.bus, f.path, aText, "CaretOffset")
	if err != nil {
		return D{"ok": true}
	}
	off := int32(asInt(v))
	coord := uint32(0)
	var sh [2]int
	kit, said := kitOf(b, f.bus)
	if !said {
		return D{"ok": true}
	}
	if strings.HasPrefix(kit, "gtk 4") {
		coord, sh = 1, [2]int{w.Box.X, w.Box.Y}
	}
	for _, k := range []int32{off, off - 1} { // after the last letter there is none to measure: the one before it, and its right edge
		if k < 0 {
			continue
		}
		v, err := b.Call(limit, f.bus, f.path, aText, "GetCharacterExtents", "iu", k, coord)
		if err != nil || len(v) < 4 {
			continue
		}
		r := Rect{int(asInt(v[0])) + sh[0], int(asInt(v[1])) + sh[1], int(asInt(v[2])), int(asInt(v[3]))}
		if r.H < 4 || r.H > 400 || !w.Box.Grow(4, 4).Has(r.X, r.Y) {
			continue
		}
		x := r.X
		if k != off {
			x = r.R()
		}
		return D{"ok": true, "caret": true, "x": x, "y": r.Y, "w": 1, "h": r.H}
	}
	if off == 0 { // an empty field has no letter to measure: its left edge
		if v, err := b.Call(limit, f.bus, f.path, aComp, "GetExtents", "u", coord); err == nil {
			if r, ok := boxOf(v); ok && r.W > 8 && r.H > 8 {
				h := min(16, r.H-4)
				y := r.Y + 4
				if r.H < 48 {
					y = r.Y + (r.H-h)/2
				}
				if w.Box.Grow(4, 4).Has(r.X+sh[0]+4, y+sh[1]) {
					return D{"ok": true, "caret": true, "x": r.X + sh[0] + 4, "y": y + sh[1], "w": 1, "h": h}
				}
			}
		}
	}
	return D{"ok": true, "text": true}
}
