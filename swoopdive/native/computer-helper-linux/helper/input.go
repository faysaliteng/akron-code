package main

import (
	"errors"
	"math"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf16"
)

// Mouse and keyboard, through the XTEST extension: every program takes these events as if they came from the devices themselves.
// What the person does is told apart by the device it comes from (XInput 2).

type pt struct{ X, Y int }

type device struct{ test, absolute bool }

type hand struct {
	lock sync.Mutex // one hand on the mouse
	// the person's
	in                             sync.Mutex
	devices                        map[uint16]device
	listening                      bool
	keyAt, clickAt, moveAt, rollAt int64
	wake                           chan bool
	abs                            atomic.Bool
	// ours
	lastPost             atomic.Int64
	posted               atomic.Bool
	last                 pt
	beside, lent         bool
	theirs, seen         pt
	movedAt              int64
	run                  int
	held                 map[byte]bool // keys and buttons that are down because of us
	fakeOp               byte
	heldButton, heldLock sync.Mutex
}

const longAgo = -1 << 40

// listen begins to hear what the devices do.
func (s *Screen) listen() (err error) {
	h := &s.hand
	x := s.x
	idle := int64(longAgo)
	if e := x.Ext("MIT-SCREEN-SAVER"); e.ok {
		if b, err := x.Call(rq(e.op, 1).u32(x.Root)); err == nil {
			idle = ms() - int64(le.Uint32(b[16:]))
		}
	}
	h.in.Lock()
	if h.listening {
		h.in.Unlock()
		return nil
	}
	h.listening = true
	h.devices = map[uint16]device{}
	h.wake = make(chan bool, 1)
	h.keyAt, h.clickAt, h.moveAt, h.rollAt = idle, idle, idle, idle
	h.in.Unlock()
	e := x.Ext("XInputExtension")
	if !e.ok {
		return errors.New("this X server does not tell what its devices do (its XInput extension is missing)")
	}
	if _, err := x.Call(rq(e.op, 47).u16(2, 2)); err != nil {
		return err
	}
	s.askDevices()
	x.Do(rq(e.op, 46).u32(x.Root).u16(1, 0).u16(0, 1).u32(1 << 11))                       // devices that come and go: only to be had for all of them at once
	return x.Try(rq(e.op, 46).u32(x.Root).u16(1, 0).u16(1, 1).u32(1<<13 | 1<<15 | 1<<17)) // keys, buttons, moves
}

func (s *Screen) askDevices() {
	e := s.x.Ext("XInputExtension")
	b, err := s.x.Call(rq(e.op, 48).u16(0, 0))
	if err != nil {
		return
	}
	res := map[uint16]device{}
	n, p := int(le.Uint16(b[8:])), 32
	for i := 0; i < n && p+12 <= len(b); i++ {
		id, classes, nl := le.Uint16(b[p:]), int(le.Uint16(b[p+6:])), int(le.Uint16(b[p+8:]))
		p += 12
		name := string(b[p : p+nl])
		p += (nl + 3) / 4 * 4
		d := device{test: strings.Contains(name, "XTEST")}
		for c := 0; c < classes && p+8 <= len(b); c++ {
			if le.Uint16(b[p:]) == 2 && le.Uint16(b[p+6:]) == 0 && p+43 <= len(b) && b[p+40] == 1 { // the first axis tells a place, not a way: a touch screen, a tablet
				d.absolute = true
			}
			p += int(le.Uint16(b[p+2:])) * 4
		}
		res[id] = d
	}
	s.hand.in.Lock()
	s.hand.devices = res
	s.hand.in.Unlock()
}

// raw takes one event of a device. It must not wait for anything.
func (h *hand) raw(s *Screen, b []byte) {
	kind := le.Uint16(b[8:])
	if kind == 11 {
		go s.askDevices()
		return
	}
	if kind < 13 || kind > 17 || len(b) < 32 {
		return
	}
	t := ms()
	h.in.Lock()
	d, known := h.devices[le.Uint16(b[20:])]
	// A remote desktop puts its person's input in the way this helper does; what comes when nothing was sent from here is theirs.
	ours := (d.test || !known) && h.posted.Load() && t-h.lastPost.Load() < 300
	if d.test && !h.posted.Load() {
		ours = false
	}
	if ours {
		h.in.Unlock()
		return
	}
	switch kind {
	case 13:
		h.keyAt = t
	case 15:
		if n := le.Uint32(b[16:]); n >= 4 && n <= 7 {
			h.rollAt = t
		} else {
			h.clickAt = t
		}
	case 17:
		n := int(le.Uint16(b[22:]))
		if n > 0 && len(b) >= 36 && le.Uint32(b[32:])&3 == 0 {
			h.rollAt = t
			h.in.Unlock()
			return
		}
		h.moveAt = t
		h.abs.Store(d.absolute)
	}
	w := h.wake
	h.in.Unlock()
	if kind == 17 && w != nil {
		select {
		case w <- true:
		default:
		}
	}
}

func (h *hand) idle() (key, mouse, click, roll int64) {
	h.in.Lock()
	defer h.in.Unlock()
	t := ms()
	f := func(at int64) int64 { return min(t-at, math.MaxInt32) }
	return f(h.keyAt), f(h.moveAt), f(h.clickAt), f(h.rollAt)
}

func (s *Screen) fake(kind, detail byte, x, y int) {
	s.bars(kind, detail)
	h := &s.hand
	if h.fakeOp == 0 {
		e := s.x.Ext("XTEST")
		if !e.ok {
			fail("no_input", "this X server does not let programs use the mouse and the keyboard (its XTEST extension is missing)")
		}
		h.fakeOp = e.op
	}
	h.lastPost.Store(ms())
	h.posted.Store(true)
	root := uint32(0)
	if kind == 6 && detail == 0 {
		root = s.x.Root
	}
	s.x.Do(rq(h.fakeOp, 2).u8(kind, detail).u16(0).u32(0, root, 0, 0).u16(x, y).u32(0, 0))
}
func (s *Screen) pressKey(c byte, down bool) {
	if c == 0 {
		return
	}
	k := byte(3)
	if down {
		k = 2
	}
	s.fake(k, c, 0, 0)
	s.hold(c, down)
}
func (s *Screen) button(n byte, down bool) {
	k := byte(5)
	if down {
		k = 4
	}
	s.fake(k, n, 0, 0)
	s.hold(n, down) // the numbers of buttons lie below those of the keys
}

// hold remembers what is down, so that nothing stays down when this helper ends.
func (s *Screen) hold(c byte, down bool) {
	h := &s.hand
	h.heldLock.Lock()
	if h.held == nil {
		h.held = map[byte]bool{}
	}
	if down {
		h.held[c] = true
	} else {
		delete(h.held, c)
	}
	h.heldLock.Unlock()
}
func (s *Screen) letAllGo() {
	h := &s.hand
	h.heldLock.Lock()
	var l []byte
	for c := range h.held {
		l = append(l, c)
	}
	h.heldLock.Unlock()
	for _, c := range l {
		if c < 8 {
			s.button(c, false)
		} else {
			s.pressKey(c, false)
		}
	}
	s.x.Sync()
}

func (s *Screen) pointer() pt { x, y, _ := s.x.Pointer(); return pt{x, y} }

// moveTo puts the mouse somewhere; when it returns, it is there.
func (s *Screen) moveTo(x, y int) {
	s.fake(6, 0, x, y)
	if p := s.pointer(); p.X != x || p.Y != y {
		s.warp(x, y)
	}
}

// warp moves the pointer without a device: nothing a game or the person's own settings could change.
func (s *Screen) warp(x, y int) {
	s.x.Do(rq(41, 0).u32(0, s.x.Root).u16(0, 0, 0, 0, x, y))
	s.x.Flush()
}

func (h *hand) mark(s *Screen) {
	h.lastPost.Store(ms())
	h.posted.Store(true)
	p := s.pointer() // before the lock: the reader of the X connection takes it for each event, and an answer comes through the reader
	h.in.Lock()
	h.last = p
	h.in.Unlock()
}

// The mouse is the person's. It is borrowed for the moment of a click, and it is back where they left it as soon as they need it:
// at once while they are using it, otherwise at their first move, or when the job is over.

func (s *Screen) besideMode(on bool) D {
	h := &s.hand
	h.lock.Lock()
	defer h.lock.Unlock()
	if on == h.beside {
		return D{"ok": true}
	}
	h.beside = on
	h.run++
	h.movedAt = longAgo
	if !on {
		s.giveBack(0, 0)
		return D{"ok": true}
	}
	h.lent = false
	h.seen = s.pointer()
	run := h.run
	go func() {
		for {
			select {
			case <-h.wake:
			case <-time.After(500 * time.Millisecond):
			}
			h.lock.Lock()
			if run != h.run {
				h.lock.Unlock()
				return
			}
			s.follow()
			h.lock.Unlock()
		}
	}()
	return D{"ok": true}
}

// follow looks what the person's hand has done with the mouse. Under the lock of the hand.
func (s *Screen) follow() {
	h := &s.hand
	p := s.pointer()
	dx, dy := p.X-h.seen.X, p.Y-h.seen.Y
	if dx == 0 && dy == 0 {
		return
	}
	h.movedAt = ms()
	if h.lent {
		s.giveBack(dx, dy)
	} else {
		h.seen = p
	}
}
func (s *Screen) borrow() {
	h := &s.hand
	if h.beside && !h.lent {
		h.theirs = s.pointer()
		h.lent = true
	}
}
func (s *Screen) giveBack(dx, dy int) {
	h := &s.hand
	if !h.lent {
		return
	}
	h.lent = false
	if (dx != 0 || dy != 0) && h.abs.Load() { // a pen or a touch screen: where the hand is, there it is
		h.seen = s.pointer()
		return
	}
	s.warp(h.theirs.X+dx, h.theirs.Y+dy)
	h.seen = s.pointer()
}

// used: after a click, a drag or the wheel the program has a moment to take it, then the mouse goes back to a hand that is on it.
func (s *Screen) used() {
	h := &s.hand
	h.seen = s.pointer()
	if !h.beside || ms()-h.movedAt > 4000 {
		return
	}
	nap(15)
	p := s.pointer()
	s.giveBack(p.X-h.seen.X, p.Y-h.seen.Y)
}

// keep puts the mouse back to its place when the person's hand is moving it this very moment.
func (s *Screen) keep(x, y int) {
	h := &s.hand
	if !h.beside {
		return
	}
	if p := s.pointer(); p.X != x || p.Y != y {
		h.movedAt = ms()
		s.moveTo(x, y)
	}
}

// called: something came in (the job was stopped), or the program that started this one is gone.
var pending atomic.Int32

func called() bool { return pending.Load() > 0 }

// stay is the wait of a long press or a rest: the mouse stays where it is, and it ends early when it is called off.
func (s *Screen) stay(x, y, wait int, hold bool) {
	for end := ms() + int64(wait); ms() < end && !called(); {
		nap(int(min(12, end-ms())))
		if hold {
			s.keep(x, y)
		}
	}
}

func (s *Screen) holdKeys(v string) []byte {
	var res []byte
	for _, p := range strings.Split(strings.ToLower(v), "+") {
		if p == "ctrl" || p == "shift" || p == "alt" {
			_, k := s.combo(p)
			res = append(res, k)
		}
	}
	return res
}
func (s *Screen) holdAll(keys []byte, down bool) {
	if len(keys) == 0 {
		return
	}
	for i := range keys {
		if down {
			s.pressKey(keys[i], true)
		} else {
			s.pressKey(keys[len(keys)-1-i], false)
		}
	}
	s.x.Sync()
	nap(15)
}

func buttonOf(v string) byte {
	switch v {
	case "right":
		return 3
	case "middle":
		return 2
	}
	return 1
}

func (s *Screen) backgroundOnly(r D) {
	if num(r, "pid", 0) > 0 {
		fail("not_target", "a click cannot be sent to a window in the background on Linux")
	}
}

func (s *Screen) click(r D) D {
	s.backgroundOnly(r)
	x, y, clicks, press := round(num(r, "x", 0)), round(num(r, "y", 0)), int(clamp(num(r, "clicks", 1), 1, 3)), int(clamp(num(r, "pressMs", 0), 0, 10000))
	b := buttonOf(str(r, "button"))
	keys := s.holdKeys(str(r, "hold"))
	h := &s.hand
	h.lock.Lock()
	defer h.lock.Unlock()
	t0 := ms()
	took := []int64{0}
	s.borrow()
	s.moveTo(x, y)
	took = append(took, ms()-t0)
	nap(8) // what is under the pointer has a moment to notice it
	s.holdAll(keys, true)
	if len(keys) > 0 {
		nap(25)
	}
	func() {
		defer s.holdAll(keys, false)
		for k := 0; k < clicks; k++ {
			if k > 0 {
				nap(50)
			}
			s.keep(x, y)
			s.button(b, true)
			s.x.Flush()
			took = append(took, ms()-t0)
			func() {
				defer func() { s.button(b, false); s.x.Sync() }()
				if k == clicks-1 && press > 12 {
					s.stay(x, y, press, true)
				} else {
					nap(12)
				}
			}()
			took = append(took, ms()-t0)
		}
		if len(keys) > 0 {
			nap(40)
		}
	}()
	s.used()
	h.mark(s)
	return D{"ok": true, "via": "xtest", "took": took}
}

func (s *Screen) drag(r D) D {
	s.backgroundOnly(r)
	x, y, x2, y2 := num(r, "x", 0), num(r, "y", 0), num(r, "x2", 0), num(r, "y2", 0)
	b := buttonOf(str(r, "button"))
	// `through`: the points of a line that is drawn, in order; without them it is one straight pull.
	way := [][2]float64{{x, y}}
	for _, o := range list(r["through"]) {
		if q := list(o); len(q) >= 2 && len(way) < 81 {
			way = append(way, [2]float64{numOf(q[0], 0), numOf(q[1], 0)})
		}
	}
	way = append(way, [2]float64{x2, y2})
	length := 0.0
	for i := 1; i < len(way); i++ {
		length += hypot(way[i][0]-way[i-1][0], way[i][1]-way[i-1][1])
	}
	pace := math.Max(10, length/300)
	if t := clamp(num(r, "ms", 0), 0, 10000); t > 0 {
		pace = math.Max(0.5, length/(t/10))
	}
	rest := int(clamp(num(r, "restMs", 0), 0, 10000))
	keys := s.holdKeys(str(r, "hold"))
	h := &s.hand
	h.lock.Lock()
	defer h.lock.Unlock()
	s.borrow()
	s.moveTo(round(x), round(y))
	nap(20)
	s.holdAll(keys, true)
	if len(keys) > 0 {
		nap(25)
	}
	func() {
		defer func() { s.holdAll(keys, false); s.used(); h.mark(s) }()
		s.button(b, true)
		s.x.Flush()
		nap(40)
		defer func() {
			s.button(b, false)
			s.x.Sync()
			if len(keys) > 0 {
				nap(40)
			}
		}()
		if len(way) == 2 {
			n := int(clamp(length/12, 8, 24))
			for k := 1; k <= n; k++ {
				f := float64(k) / float64(n)
				s.moveTo(round(x+(x2-x)*f), round(y+(y2-y)*f))
				nap(10)
			}
		} else {
			for i := 1; i < len(way) && !called(); i++ { // called off, the line ends where it is
				a, c := way[i-1], way[i]
				m := max(1, int(math.Ceil(hypot(c[0]-a[0], c[1]-a[1])/pace)))
				for k := 1; k <= m && !called(); k++ {
					f := float64(k) / float64(m)
					s.moveTo(round(a[0]+(c[0]-a[0])*f), round(a[1]+(c[1]-a[1])*f))
					nap(8)
				}
				nap(10) // a browser tells a page one move for each of its pictures: so the corners of the line are among them
			}
		}
		if rest > 40 {
			s.stay(round(x2), round(y2), rest, true)
		} else {
			nap(40)
		}
	}()
	return D{"ok": true, "via": "xtest"}
}

func (s *Screen) scroll(r D) D {
	s.backgroundOnly(r)
	notches := func(v float64) int { // one step is one line of the wheel, and a notch scrolls three
		n := round(math.Abs(v) / 3)
		if v != 0 && n == 0 {
			n = 1
		}
		return min(n, 200)
	}
	dx, dy := num(r, "dx", 0), num(r, "dy", 0)
	h := &s.hand
	h.lock.Lock()
	defer h.lock.Unlock()
	_, a := r["x"]
	_, b := r["y"]
	if a && b {
		s.borrow()
		s.moveTo(round(num(r, "x", 0)), round(num(r, "y", 0)))
		nap(8)
	}
	roll := func(n int, b byte) {
		for i := 0; i < n; i++ {
			s.button(b, true)
			s.button(b, false)
			if i%5 == 4 {
				s.x.Sync()
				nap(1)
			}
		}
	}
	if dy > 0 {
		roll(notches(dy), 4)
	} else {
		roll(notches(dy), 5)
	}
	if dx > 0 {
		roll(notches(dx), 7)
	} else {
		roll(notches(dx), 6)
	}
	s.x.Sync()
	if a && b {
		s.used()
	}
	h.mark(s)
	return D{"ok": true, "via": "xtest"}
}

// turn moves the mouse without a place, as a 3D game wants it that holds the pointer.
func (s *Screen) turn(r D) D {
	dx, dy, t := num(r, "dx", 0), num(r, "dy", 0), clamp(num(r, "ms", 0), 0, 5000)
	n := int(clamp(math.Ceil(math.Max(t/8, math.Max(math.Abs(dx), math.Abs(dy))/30)), 1, 400))
	h := &s.hand
	h.lock.Lock()
	defer h.lock.Unlock()
	h.lent = false // a game that holds the pointer leaves no place to bring it back to
	ax, ay := 0, 0
	for i := 1; i <= n && (i == 1 || !called()); i++ {
		x, y := round(dx*float64(i)/float64(n)), round(dy*float64(i)/float64(n))
		s.fake(6, 1, x-ax, y-ay)
		s.x.Flush()
		ax, ay = x, y
		if i < n {
			nap(8)
		}
	}
	h.seen = s.pointer()
	h.mark(s)
	return D{"ok": true}
}

// focusWindow is the window that gets the keys; ok is false while there is none.
func (s *Screen) focusWindow() (uint32, bool) {
	b, err := s.x.Call(rq(43, 0))
	if err != nil {
		return 0, false
	}
	w := le.Uint32(b[8:])
	return w, w > 1 && w != s.x.Root
}

// ready: is there a window that takes keys? soon: it is only just coming.
func (s *Screen) takesKeys() (ready, soon bool) {
	if s.menuOpen() {
		return true, false
	}
	w, ok := s.focusWindow()
	if !ok {
		return false, true
	}
	f := s.activeID()
	if f == 0 {
		return true, false // a desktop without a window manager
	}
	if w == f || s.topOf(w) == s.topOf(f) {
		return true, false
	}
	a, b := s.pidsOf([]uint32{w, f}), 0
	if len(a) == 2 && a[0] != 0 && a[0] == a[1] {
		return true, false
	}
	_ = b
	return false, true
}

// menuOpen: an open menu holds the keyboard, whatever window has the focus.
func (s *Screen) menuOpen() bool {
	for _, p := range s.panes() {
		if p.Seen && p.Override && !p.Hollow && !s.own[p.ID] {
			if d := s.describe([]uint32{p.ID}); len(d) == 1 && hangs(d[0].Kind) {
				return true
			}
		}
	}
	return false
}

func (s *Screen) keysReady() D {
	ready, soon := s.takesKeys()
	w, _ := s.front()
	return D{"ok": true, "ready": ready, "soon": soon, "window": w.ID, "app": s.appOf(w)}
}

// awake waits a moment for a window that is only just coming to the front.
func (s *Screen) awake() {
	for t := ms(); ms()-t < 1500; nap(10) {
		if ready, _ := s.takesKeys(); ready {
			return
		}
	}
	if w, ok := s.front(); ok {
		if _, has := s.focusWindow(); !has {
			name := w.Title
			if name == "" {
				name = "The app in front"
			}
			fail("not_ready", name+" is open but does not take any keys yet, so nothing was typed")
		}
	}
}

// stay watches over a text while it is typed: before every letter it is asked whether the letters still go to the window the first one went to, and whether
// the job was stopped. With the first doubt nothing more is sent; windows that change places for a moment get a short while to come back.
type stay struct {
	win  uint32            // the window that got the first letter
	left string            // why it ended: stop, window
	at   func() uint32     // the window that has the keyboard now; 0: none
	same func(uint32) bool // is this still the one?
	off  func() bool       // the job was stopped
	rest func(int)
}

func (s *Screen) stayHere(into string) *stay {
	t := &stay{off: called, rest: nap}
	t.at = func() uint32 { w, _ := s.focusWindow(); return w }
	t.same = func(w uint32) bool { return w == t.win || (w > 1 && s.topOf(w) == s.topOf(t.win)) } // a program may give the keyboard to another part of the same window
	t.win = t.at()
	if n, err := strconv.ParseUint(into, 10, 32); err == nil && n > 1 {
		t.win = uint32(n)
	}
	return t
}

// goesOn: `now` is the window that had the keyboard a moment ago, as the server said it together with the last letter.
func (t *stay) goesOn(now uint32) bool {
	if t.left != "" {
		return false
	}
	for k := 0; ; k++ {
		if t.off() {
			t.left = "stop"
			return false
		}
		if t.win <= 1 || t.same(now) { // a desktop where no window ever has the keyboard: nothing can be told
			return true
		}
		if k == 45 {
			t.left = "window"
			return false
		}
		t.rest(4)
		now = t.at()
	}
}

// goBack brings the window that was typed into to the front again.
func (s *Screen) goBack(into string) {
	n, err := strconv.ParseUint(into, 10, 32)
	if err != nil || n <= 1 {
		return
	}
	if w, _ := s.focusWindow(); w == uint32(n) || s.topOf(w) == s.topOf(uint32(n)) {
		return
	}
	for w, k := uint32(n), 0; w > 1 && w != s.x.Root && k < 12; k++ { // the keyboard may have been in a part of the window
		if d := s.describe([]uint32{w}); len(d) == 1 && (d[0].Class != "" || d[0].Title != "") {
			s.raise(d[0])
			break
		}
		b, err := s.x.Call(rq(15, 0).u32(w))
		if err != nil {
			break
		}
		w = le.Uint32(b[12:])
	}
	for k := 0; k < 40; k++ {
		if w, _ := s.focusWindow(); w == uint32(n) || s.topOf(w) == s.topOf(uint32(n)) {
			break
		}
		nap(10)
	}
}

// units counts the letters that went out the way the request counts them: in UTF-16, and a line end of two signs as two.
func units(asked string, sent int) int {
	n, k, was := 0, 0, rune(0)
	for _, c := range asked {
		if !(c == '\n' && was == '\r') {
			if k == sent {
				break
			}
			k++
		}
		n += max(1, utf16.RuneLen(c))
		was = c
	}
	return n
}

func (s *Screen) typeText(r D) D {
	s.backgroundOnly(r)
	text := []rune(strings.ReplaceAll(strings.ReplaceAll(str(r, "text"), "\r\n", "\n"), "\r", "\n"))
	delay, hold := int(clamp(num(r, "keyDelayMs", 8), 0, 200)), int(clamp(num(r, "holdMs", 0), 0, 200))
	fast := yes(r, "chunks")
	into := str(r, "into")
	if yes(r, "back") {
		s.goBack(into)
	}
	s.awake()
	missing, sent := 0, 0
	_, shift := s.combo("shift")
	t := s.stayHere(into)
	now := t.at()
	if len(text) == 0 {
		t.goesOn(now)
	}
typing:
	for from := 0; from < len(text); { // as many different letters at once as there are free keys for them
		to := from
		odd := map[rune]bool{}
		for to < len(text) && len(odd) < 8 && to-from < 400 {
			if text[to] > 0x7e {
				odd[text[to]] = true
			}
			to++
		}
		for i, k := range s.strokes(text[from:to]) {
			if !t.goesOn(now) {
				break typing
			}
			if k.code == 0 {
				missing++
				sent++
				continue
			}
			// An input method (IBus, Fcitx) hands letters that are not ASCII to the app on another way than the rest, and that one can be quicker: a space before one of them would come after it.
			rare := text[from+i] > 0x7e
			if rare && i > 0 && delay < 14 && text[from+i-1] <= 0x7e {
				nap(14 - delay)
			}
			var mods []byte
			if k.shift {
				mods = append(mods, shift)
			}
			if k.altgr {
				mods = append(mods, s.keys.level3)
			}
			for _, m := range mods {
				s.pressKey(m, true)
			}
			s.pressKey(k.code, true)
			if hold > 0 {
				s.x.Flush()
				nap(hold)
			}
			s.pressKey(k.code, false)
			for j := len(mods) - 1; j >= 0; j-- {
				s.pressKey(mods[j], false)
			}
			now = t.at() // the same question to the server as Sync, so it costs nothing more: when it answers, the letter is through
			sent++
			if rare && delay < 14 {
				nap(14)
			} else if fast {
				napUs(1500)
				if (from+i)%32 == 31 {
					nap(4)
				}
			} else if delay > 0 {
				nap(delay)
			}
		}
		from = to
		if from < len(text) && len(odd) >= 8 {
			nap(80)
		}
	}
	s.hand.mark(s)
	res := D{"ok": true, "via": "xtest", "chars": sent, "sent": units(str(r, "text"), sent), "into": strconv.FormatUint(uint64(t.win), 10)}
	if t.left != "" {
		res["left"] = t.left
		if w, ok := s.front(); ok && t.left == "window" {
			res["by"] = w.Title
		}
	}
	if fast {
		res["chunks"] = true
	}
	if missing > 0 {
		res["missing"] = missing
	}
	return res
}

func (s *Screen) key(r D) D {
	s.backgroundOnly(r)
	combo := str(r, "combo")
	mods, key := s.combo(combo)
	c := strings.ToLower(combo)
	if !strings.Contains(c, "win") && !strings.Contains(c, "super") && !strings.Contains(c, "meta") && !strings.Contains(c, "alt+tab") && !strings.Contains(c, "alt+f") { // those of the desktop itself need no app
		s.awake()
	}
	hold := int(clamp(num(r, "holdMs", 0), 0, 10000))
	defer func() {
		s.pressKey(key, false)
		for i := len(mods) - 1; i >= 0; i-- {
			s.pressKey(mods[i], false)
		}
		s.x.Sync()
		s.hand.mark(s)
	}()
	for _, m := range mods {
		s.pressKey(m, true)
	}
	if len(mods) > 0 {
		s.x.Sync()
		nap(2)
	}
	s.pressKey(key, true)
	s.x.Flush()
	if hold > 30 {
		s.stay(0, 0, hold, false)
	} else {
		nap(max(8, hold))
	}
	return D{"ok": true, "via": "xtest"}
}

func (s *Screen) activity(r D) D {
	h := &s.hand
	if yes(r, "rebaseline") {
		h.posted.Store(false)
	}
	key, mouse, click, roll := h.idle()
	since := int64(math.MaxInt32)
	if h.posted.Load() {
		since = ms() - h.lastPost.Load()
	}
	p := s.pointer()
	h.in.Lock()
	moved := h.posted.Load() && hypot(float64(p.X-h.last.X), float64(p.Y-h.last.Y)) > 8
	h.in.Unlock()
	least := min(key, mouse, click, roll)
	user := float64(least) < clamp(num(r, "windowMs", 1200), 200, 120000)
	return D{"ok": true, "sincePostMs": since, "mouseIdleMs": mouse, "keyIdleMs": key, "clickIdleMs": click, "scrollIdleMs": roll, "cursor": D{"x": p.X, "y": p.Y}, "pointerMoved": moved, "userInput": user || (moved && since > 80 && mouse < since)}
}
