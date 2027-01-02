package main

import (
	"encoding/base64"
	"math"
	"os"
	"runtime"
	"slices"
	"strings"
	"sync"
	"time"
	"unsafe"
)

// The screen as a stream. The newest picture is taken when it is asked for; between the questions a clock of changes goes on.

// Screen is everything this helper knows about an X display.
type Screen struct {
	x     *X
	wc    winCache
	top   map[uint32]topAt
	tops  sync.Mutex
	own   map[uint32]bool // windows that no picture shows: SwoopDive's pointer, its sign, its floating box
	ownMu sync.Mutex
	comp  bool // somebody draws the windows together (a compositor)
	draws bool // or this helper has asked the server to keep each window's picture
	keys  keymap
	hand  hand
	clip  *clipboard
}

func newScreen() (*Screen, error) {
	x, err := dialX(displayName())
	if err != nil {
		return nil, err
	}
	s := &Screen{x: x, top: map[uint32]topAt{}, own: map[uint32]bool{}}
	s.wc.dirty.Store(true)
	x.OnEvent = s.event
	x.Do(rq(2, 0).u32(x.Root, 1<<11, 1<<19|1<<22)) // what happens to the windows on the root, and its properties
	if e := x.Ext("MIT-SHM"); e.ok {
		x.Call(rq(e.op, 0))
	}
	if e := x.Ext("Composite"); e.ok {
		x.Call(rq(e.op, 0).u32(0, 4))
	}
	if e := x.Ext("XFIXES"); e.ok {
		x.Call(rq(e.op, 0).u32(5, 0))
	}
	if e := x.Ext("RANDR"); e.ok {
		x.Call(rq(e.op, 0).u32(1, 5))
	}
	if e := x.Ext("X-Resource"); e.ok {
		x.Call(rq(e.op, 0).u8(1, 2))
	}
	if e := x.Ext("BIG-REQUESTS"); e.ok {
		x.Call(rq(e.op, 0))
	}
	x.Flush()
	return s, nil
}

func (s *Screen) event(b []byte) {
	switch kind := b[0] & 0x7f; {
	case kind >= 16 && kind <= 26:
		s.wc.dirty.Store(true)
	case kind == 34:
		s.keys.stale.Store(true)
	case kind == 35:
		s.hand.raw(s, b)
	case kind >= 28 && kind <= 31:
		if c := s.clip; c != nil {
			c.event(b)
		}
	}
}

// ---- monitors

var monCache struct {
	sync.Mutex
	at    int64
	all   []Rect
	names []string // the output each of them hangs on, as "HDMI-1"
}

func (s *Screen) monitors() []Rect {
	monCache.Lock()
	defer monCache.Unlock()
	if monCache.all != nil && ms()-monCache.at < 2000 {
		return monCache.all
	}
	x := s.x
	var res []Rect
	var names []string
	if e := x.Ext("RANDR"); e.ok {
		if b, err := x.Call(rq(e.op, 42).u32(x.Root).u8(1)); err == nil {
			n, p := int(le.Uint32(b[12:])), 32
			for i := 0; i < n && p+24 <= len(b); i++ {
				r := Rect{int(int16(le.Uint16(b[p+8:]))), int(int16(le.Uint16(b[p+10:]))), int(le.Uint16(b[p+12:])), int(le.Uint16(b[p+14:]))}
				name := x.AtomName(le.Uint32(b[p:]))
				if b[p+4] == 1 {
					res, names = append([]Rect{r}, res...), append([]string{name}, names...)
				} else {
					res, names = append(res, r), append(names, name)
				}
				p += 24 + int(le.Uint16(b[p+6:]))*4
			}
		}
	}
	if len(res) == 0 {
		w, h := x.W, x.H
		if r, ok := s.x.Rect(x.Root); ok {
			w, h = r.W, r.H
		}
		res, names = []Rect{{0, 0, w, h}}, []string{""}
	}
	monCache.all, monCache.names, monCache.at = res, names, ms()
	return res
}
func (s *Screen) monitorAt(px, py int) Rect {
	all := s.monitors()
	for _, m := range all {
		if m.Has(px, py) {
			return m
		}
	}
	return all[0]
}

// ---- dark: a locked screen

var dark struct {
	sync.Mutex
	at   int64
	was  string
	busy bool
}

// darkNow is "locked" while the session is locked, else "". Asked at most four times a second, and nobody waits long for the answer.
func darkNow() string {
	dark.Lock()
	if ms()-dark.at < 250 && dark.at > 0 || dark.busy {
		defer dark.Unlock()
		return dark.was
	}
	dark.busy = true
	dark.Unlock()
	done := make(chan bool, 1)
	go func() {
		s := ""
		if locked() {
			s = "locked"
		}
		dark.Lock()
		dark.was, dark.at, dark.busy = s, ms(), false
		dark.Unlock()
		done <- true
	}()
	select {
	case <-done:
	case <-time.After(150 * time.Millisecond):
	}
	dark.Lock()
	defer dark.Unlock()
	return dark.was
}

// ---- SwoopDive's own windows are in no picture

const ownMark = "_SWOOPDIVE_OVERLAY"

var ownPids = map[int]bool{} // the app's own floating box, named by `watch_start`

type overlay struct {
	id  uint32
	box Rect
}

var ownAsked = map[uint32]bool{}

// overlays finds them. Which windows are ours is asked once for each window.
func (s *Screen) overlays(all []Pane) []overlay {
	s.ownMu.Lock()
	defer s.ownMu.Unlock()
	x := s.x
	// The server gives the number of a window that is gone to the next one that is made, often in another program: what was known of the number goes with the window.
	there := make(map[uint32]bool, len(all))
	for _, p := range all {
		there[p.ID] = true
	}
	for id := range ownAsked {
		if !there[id] {
			delete(ownAsked, id)
			delete(s.own, id)
		}
	}
	var fresh []Pane
	var ask []chan xReply
	for _, p := range all {
		if p.Seen && !ownAsked[p.ID] && !p.Hollow {
			fresh = append(fresh, p)
			ask = append(ask, x.AskProp(p.ID, ownMark, 4))
		}
	}
	if len(fresh) > 0 {
		x.Flush()
		ids := make([]uint32, len(fresh))
		for i, p := range fresh {
			ids[i] = p.ID
		}
		var pids []int
		if len(ownPids) > 0 {
			pids = s.pidsOf(ids)
		}
		for i, p := range fresh {
			mark := readProp(<-ask[i])
			mine := mark.format != 0
			if v := mark.u32s(); showDrawing && len(v) > 0 && v[0] == drawingMark {
				mine = false
			}
			if pids != nil && ownPids[pids[i]] && p.Override {
				mine = true
			}
			if len(ownAsked) > 5000 {
				ownAsked = map[uint32]bool{}
			}
			ownAsked[p.ID] = true
			if mine {
				s.own[p.ID] = true
			}
		}
	}
	if len(ownPids) > 0 { // the floating box is an ordinary window to the window manager: it lies in a frame, or not
		for _, w := range s.floating() {
			s.own[w] = true
		}
	}
	var res []overlay
	for _, p := range all {
		if p.Seen && s.own[p.ID] {
			res = append(res, overlay{p.ID, p.Box})
		}
	}
	return res
}

var floatCache struct {
	at  int64
	ids []uint32
}

func (s *Screen) floating() []uint32 {
	if floatCache.at > 0 && ms()-floatCache.at < 500 {
		return floatCache.ids
	}
	var res []uint32
	ids := s.x.Prop(s.x.Root, "_NET_CLIENT_LIST").u32s()
	pids := s.pidsOf(ids)
	for i, id := range ids {
		if ownPids[pids[i]] && strings.HasPrefix(text8(s.x.Prop(id, "_NET_WM_NAME")), "SwoopDive bar") {
			res = append(res, s.topOf(id))
		}
	}
	floatCache.ids, floatCache.at = res, ms()
	return res
}

// layered makes sure that the server keeps a picture of each window by itself, so that what lies under SwoopDive's pointer can be seen.
func (s *Screen) layered() {
	x := s.x
	e := x.Ext("Composite")
	if !e.ok {
		return
	}
	s.comp = composited(x)
	if !s.comp && !s.draws {
		s.draws = x.Try(rq(e.op, 2).u32(x.Root).u8(0, 0, 0, 0)) == nil
	}
}

// shapeOf gives the parts of a window that are drawn at all.
func (s *Screen) shapeOf(id uint32, box Rect) []Rect {
	e := s.x.Ext("SHAPE")
	if !e.ok {
		return []Rect{box}
	}
	b, err := s.x.Call(rq(e.op, 8).u32(id).u8(0, 0, 0, 0))
	if err != nil {
		return nil
	}
	n := int(le.Uint32(b[8:]))
	res := make([]Rect, 0, n)
	for i := 0; i < n; i++ {
		p := 32 + i*8
		res = append(res, Rect{box.X + int(int16(le.Uint16(b[p:]))), box.Y + int(int16(le.Uint16(b[p+2:]))), int(le.Uint16(b[p+4:])), int(le.Uint16(b[p+6:]))}.Cut(box))
	}
	return res
}

// otherEdge: does what stands around a spot look different now than in the old picture? Then the old one says nothing about the spot either.
func otherEdge(px, last []byte, a, q Rect) bool {
	n, off := 0, 0
	at := func(x, y int) {
		if x < a.X || y < a.Y || x >= a.R() || y >= a.B() {
			return
		}
		o := ((y-a.Y)*a.W + x - a.X) * 4
		n++
		if abs(int(px[o])-int(last[o]))+abs(int(px[o+1])-int(last[o+1]))+abs(int(px[o+2])-int(last[o+2])) > 40 {
			off++
		}
	}
	for x := q.X; x < q.R(); x++ {
		at(x, q.Y-1)
		at(x, q.B())
	}
	for y := q.Y; y < q.B(); y++ {
		at(q.X-1, y)
		at(q.R(), y)
	}
	return off*4 > n
}

// fillIn paints a spot in the colors around it, when nobody knows what lies there.
func fillIn(px []byte, w, h int, q Rect) {
	q = q.Cut(Rect{0, 0, w, h})
	get := func(x, y int) ([3]float64, bool) {
		if x < 0 || y < 0 || x >= w || y >= h {
			return [3]float64{}, false
		}
		o := (y*w + x) * 4
		return [3]float64{float64(px[o]), float64(px[o+1]), float64(px[o+2])}, true
	}
	for y := q.Y; y < q.B(); y++ {
		l, okL := get(q.X-1, y)
		r, okR := get(q.R(), y)
		for x := q.X; x < q.R(); x++ {
			t, okT := get(x, q.Y-1)
			b, okB := get(x, q.B())
			var sum [3]float64
			all := 0.0
			add := func(c [3]float64, ok bool, far int) {
				if ok {
					k := 1 / float64(far)
					all += k
					for j := range sum {
						sum[j] += c[j] * k
					}
				}
			}
			add(l, okL, x-q.X+1)
			add(r, okR, q.R()-x)
			add(t, okT, y-q.Y+1)
			add(b, okB, q.B()-y)
			if all > 0 {
				o := (y*w + x) * 4
				for j := range sum {
					px[o+j] = byte(sum[j] / all)
				}
			}
		}
	}
}

type trace struct {
	until int64
	box   Rect
}

// under draws what lies below SwoopDive's own windows into the picture, window by window; where no window lies, what stood there last stays.
func (s *Screen) under(px []byte, a Rect, spots []Rect, all []Pane, last []byte) {
	x := s.x
	e := x.Ext("Composite")
	for _, spot := range spots {
		q := spot.Cut(a)
		if q.Empty() {
			continue
		}
		// the lowest one that covers it whole is enough to begin with
		from, whole := 0, false
		if e.ok && (s.comp || s.draws) {
			for i, p := range all {
				if p.Seen && !p.Hollow && !s.own[p.ID] && p.Depth == 24 && p.Box.Cut(q) == q {
					from, whole = i, true
				}
			}
		}
		if !whole { // the desktop itself shows here
			if last != nil && !otherEdge(px, last, a, q) {
				for y := q.Y; y < q.B(); y++ {
					o := ((y-a.Y)*a.W + q.X - a.X) * 4
					copy(px[o:o+q.W*4], last[o:o+q.W*4])
				}
			} else {
				fillIn(px, a.W, a.H, Rect{q.X - a.X, q.Y - a.Y, q.W, q.H})
			}
		}
		if !e.ok || !(s.comp || s.draws) {
			continue
		}
		for i := from; i < len(all); i++ {
			p := all[i]
			if !p.Seen || p.Hollow || s.own[p.ID] {
				continue
			}
			c := p.Box.Cut(q)
			if c.Empty() {
				continue
			}
			pix := x.NewID()
			x.Do(rq(e.op, 6).u32(p.ID, pix))
			b, err := x.Call(rq(73, 2).u32(pix).u16(c.X-p.Box.X, c.Y-p.Box.Y, c.W, c.H).u32(0xffffffff))
			x.Do(rq(54, 0).u32(pix))
			if err != nil || len(b)-32 < c.W*c.H*4 {
				continue
			}
			src := b[32:]
			for y := 0; y < c.H; y++ {
				d := ((c.Y+y-a.Y)*a.W + c.X - a.X) * 4
				t := y * c.W * 4
				if p.Depth != 32 {
					copy(px[d:d+c.W*4], src[t:t+c.W*4])
					continue
				}
				for k := 0; k < c.W*4; k += 4 {
					al := int(src[t+k+3])
					if al == 255 {
						copy(px[d+k:d+k+4], src[t+k:t+k+4])
					} else if al > 0 && whole { // else its shadow is in the old picture already
						for j := 0; j < 3; j++ {
							px[d+k+j] = byte(min(255, int(src[t+k+j])+int(px[d+k+j])*(255-al)/255))
						}
					}
				}
			}
		}
	}
}

// ---- the stream

type watchState struct {
	sync.Mutex
	on                                    bool
	run                                   int
	fps, scale, maxSide                   float64
	hasCrop                               bool
	crop, area                            Rect
	shot                                  *Shot
	hash                                  uint64
	luma                                  []byte
	frames, changeFrame                   int64
	changeAt, frameAt, takenAt, goodUntil int64
	keptAt                                int64
	cells                                 int
	err                                   string
	soon                                  chan bool
	display                               string // the display the person has chosen (displays.go); "": the one with the window in front
	last                                  []byte // the picture before, for what lies under our own windows
	trail                                 []trace
	src                                   source
}

// source is where pictures come from: the X server, or a stream of a Wayland desktop.
type source interface {
	take(w *watchState) (Rect, error) // fills w.px
}

var watch = &watchState{soon: make(chan bool, 1), fps: 15, scale: 1}

func (w *watchState) px() []byte { return w.shot.Px[:w.area.W*w.area.H*4] }

func (s *Screen) whereNow() Rect {
	w := watch
	if w.hasCrop {
		m := w.crop.Cut(s.monitorAt(w.crop.X+w.crop.W/2, w.crop.Y+w.crop.H/2))
		if m.W >= 40 && m.H >= 40 {
			return m
		}
		return w.crop
	}
	all := s.monitors()
	if len(all) == 1 {
		return all[0]
	}
	if m, ok := s.displayOf(w.display); ok {
		return m
	}
	if f, ok := s.front(); ok && !f.Hidden && proper(f) {
		return s.monitorAt(f.Box.X+f.Box.W/2, f.Box.Y+f.Box.H/2)
	}
	return all[0]
}

func (w *watchState) blind(why string) {
	w.err, w.hash, w.luma, w.goodUntil = why, 0, nil, 0
	looks, given = nil, nil
	diary.forget(ms())
	reactEnd("the picture of the screen ended")
}

func hash64(b []byte, stride int) uint64 {
	n := runtime.NumCPU()
	if n > 4 {
		n = 4
	}
	h := len(b) / stride
	part := (h + n - 1) / n
	sums := make([]uint64, n)
	var g sync.WaitGroup
	for k := 0; k < n; k++ {
		lo, hi := k*part*stride, min(h, (k+1)*part)*stride
		if lo >= hi {
			continue
		}
		g.Add(1)
		go func() {
			defer g.Done()
			q := unsafe.Slice((*uint64)(unsafe.Pointer(&b[lo])), (hi-lo)/8)
			a, c, d, e := uint64(14695981039346656037), uint64(k+1), uint64(7), uint64(11)
			i := 0
			for ; i+4 <= len(q); i += 4 {
				a = (a ^ q[i]) * 1099511628211
				c = (c ^ q[i+1]) * 1099511628211
				d = (d ^ q[i+2]) * 1099511628211
				e = (e ^ q[i+3]) * 1099511628211
			}
			for ; i < len(q); i++ {
				a = (a ^ q[i]) * 1099511628211
			}
			sums[k] = a ^ c<<7 ^ c>>57 ^ d<<17 ^ d>>47 ^ e<<31 ^ e>>33
		}()
	}
	g.Wait()
	r := uint64(14695981039346656037)
	for _, v := range sums {
		r = (r ^ v) * 1099511628211
	}
	return r
}

// grab takes a picture (at most every `minAge` ms) and notes whether anything is different. Under the lock of `watch`.
func (s *Screen) grab(minAge int64) {
	w := watch
	now := ms()
	if w.takenAt > 0 && now-w.takenAt < minAge {
		return
	}
	a := s.whereNow()
	x := s.x
	if w.shot == nil || a.W != w.area.W || a.H != w.area.H {
		w.shot.Free()
		w.shot = x.NewShot(a.W, a.H)
		w.luma, w.hash, w.last = nil, 0, nil
	}
	elsewhere := a.X != w.area.X || a.Y != w.area.Y
	if elsewhere {
		w.last = nil
	}
	w.area = a
	if d := darkNow(); d != "" {
		w.takenAt = now
		if w.err == "" || w.luma != nil {
			w.blind("the screen is locked")
		}
		return
	}
	panes := s.panes()
	veil.look(s, now, panes)
	before := veil.places
	ours := s.overlays(panes)
	px := w.px()
	seen := w.last != nil
	if seen && len(ours)+len(w.trail) > 0 { // only where one of our windows is or was a moment ago
		for _, r := range w.spots(s, ours) {
			q := r.Grow(1, 1).Cut(a)
			for y := q.Y; y < q.B(); y++ {
				o := ((y-a.Y)*a.W + q.X - a.X) * 4
				copy(w.last[o:o+q.W*4], px[o:o+q.W*4])
			}
		}
	}
	err := w.shot.Take(x.Root, a.X, a.Y, a.W, a.H)
	w.takenAt = now
	if err != nil {
		w.blind("the X server gives no picture of the screen right now")
		return
	}
	after := s.panes()
	if o2 := s.overlays(after); len(ours)+len(o2)+len(w.trail) > 0 {
		spots := w.spots(s, ours)
		for _, o := range o2 {
			same := false
			for _, p := range ours {
				same = same || p == o
			}
			if !same {
				spots = append(spots, s.shapeOf(o.id, o.box)...)
			}
		}
		if len(spots) > 0 {
			var last []byte
			if seen {
				last = w.last
			}
			s.under(px, a, merge(spots), after, last)
		}
		for _, p := range ours { // a compositor shows a window where it was for one more picture
			still := false
			for _, o := range o2 {
				still = still || p == o
			}
			if !still {
				w.trail = append(w.trail, trace{now + 60, p.box})
			}
		}
	}
	if w.last == nil {
		w.last = append([]byte(nil), px...)
	}
	w.err = ""
	veil.look(s, ms(), after)
	for _, q := range before {
		veil.places = addRect(veil.places, q)
	}
	w.note(s, px, a, now, elsewhere)
}

func addRect(l []Rect, r Rect) []Rect {
	for _, q := range l {
		if q == r {
			return l
		}
	}
	return append(l, r)
}

// spots are the places our own windows take up now, and took up a moment ago.
func (w *watchState) spots(s *Screen, ours []overlay) []Rect {
	var res []Rect
	for _, o := range ours {
		if o.box.Hits(w.area) {
			res = append(res, s.shapeOf(o.id, o.box)...)
		}
	}
	t := ms()
	keep := w.trail[:0]
	for _, k := range w.trail {
		if k.until > t {
			keep = append(keep, k)
			res = append(res, k.box)
		}
	}
	w.trail = keep
	return merge(res)
}

// merge puts many small strips that lie one above the other into fewer boxes.
func merge(l []Rect) []Rect {
	for i := 0; i < len(l); i++ {
		for j := i + 1; j < len(l); j++ {
			u := l[i].Join(l[j])
			if u.W*u.H <= (l[i].W*l[i].H+l[j].W*l[j].H)*2 || u.W*u.H < 12000 {
				l[i] = u
				l = append(l[:j], l[j+1:]...)
				j = i
			}
		}
	}
	return l
}

// note compares the new picture with the one before.
func (w *watchState) note(s *Screen, px []byte, a Rect, now int64, elsewhere bool) {
	h := hash64(px, a.W*4)
	if h == w.hash && w.luma != nil && !elsewhere {
		return
	}
	w.hash = h
	w.frames++
	w.frameAt, w.keptAt = now, nowMs()
	if diary.on {
		diary.see(px, a.W, a.H, now)
	}
	if movers.wanted() {
		movers.see(px, a, now)
	}
	// A coarse look says how much of the screen moved: a blinking text cursor is a new picture, not a change.
	const GW, GH = 32, 18
	var sum, cnt [GW * GH]int
	step := max(1, min(a.W/GW, a.H/GH)/6)
	for y := 0; y < a.H; y += step {
		row := px[y*a.W*4:]
		gy := min(GH-1, y*GH/a.H) * GW
		for x := 0; x < a.W; x += step {
			g := gy + min(GW-1, x*GW/a.W)
			sum[g] += (114*int(row[x*4]) + 587*int(row[x*4+1]) + 299*int(row[x*4+2])) / 1000
			cnt[g]++
		}
	}
	l := make([]byte, GW*GH)
	changed := 0
	for i := range l {
		if cnt[i] > 0 {
			l[i] = byte(sum[i] / cnt[i])
		}
		if w.luma == nil || abs(int(l[i])-int(w.luma[i])) > 10 {
			changed++
		}
	}
	w.luma, w.cells = l, changed
	if changed > 0 {
		w.changeAt, w.changeFrame = now, w.frames
	}
}

func (s *Screen) watchStart(r D) D {
	w := watch
	w.Lock()
	defer w.Unlock()
	w.fps, w.scale, w.maxSide = clamp(num(r, "fps", 4), 1, 30), clamp(num(r, "scale", 1), 0.1, 1), num(r, "maxSide", 0)
	if !w.on {
		c := obj(r["crop"])
		w.hasCrop = c != nil && num(c, "w", 0) >= 40 && num(c, "h", 0) >= 40
		if w.hasCrop {
			w.crop = rectOf(c)
		}
		w.display = str(r, "display")
		ownPids[os.Getppid()] = true // SwoopDive's app has started this helper: its floating box is not for the AI
		for _, p := range list(r["own"]) {
			if n := int(numOf(p, 0)); n > 0 {
				ownPids[n] = true
			}
		}
		w.frames, w.changeFrame, w.takenAt, w.cells, w.luma, w.hash, w.err, w.last, w.trail = 0, 0, 0, 0, nil, 0, "", nil, nil
		veil.begin(r)
		s.layered()
		s.ownMu.Lock()
		ownAsked = map[uint32]bool{}
		s.ownMu.Unlock()
		w.changeAt = ms()
		w.on = true
		w.run++
		run := w.run
		s.grab(0)
		if w.frames == 0 {
			w.on = false
			code := "capture"
			if darkNow() != "" {
				code = "locked"
			}
			fail(code, w.err)
		}
		go func() {
			for {
				wait := time.Duration(1000/math.Min(w.fps, 8)) * time.Millisecond
				age := int64(60)
				select {
				case <-w.soon:
					age = 16
				case <-time.After(wait):
				}
				w.Lock()
				if !w.on || run != w.run {
					w.Unlock()
					return
				}
				func() {
					defer func() {
						if p := recover(); p != nil {
							w.err = errOf(p)["error"].(string)
						}
					}()
					s.grab(age)
				}()
				w.Unlock()
			}
		}()
	}
	scope := "display"
	if w.hasCrop {
		scope = "window"
	}
	return D{"ok": true, "fps": w.fps, "width": w.area.W, "height": w.area.H, "pointsWidth": w.area.W, "pointsHeight": w.area.H, "originX": w.area.X, "originY": w.area.Y, "scope": scope}
}

func (s *Screen) watchStop() {
	reactEnd("the job ended")
	w := watch
	w.Lock()
	defer w.Unlock()
	w.on, w.goodUntil, w.takenAt = false, 0, 0
	w.run++
	w.shot.Free()
	w.shot, w.last = nil, nil
	looks, given = nil, nil
	diary.off()
}

func (w *watchState) wantSoon() {
	select {
	case w.soon <- true:
	default:
	}
}

func (s *Screen) watchStatus(age int64) D {
	w := watch
	asks := s.askOpen()
	w.Lock()
	defer w.Unlock()
	if w.on {
		s.grab(age)
	}
	res := w.status()
	res["asks"] = asks
	return res
}

func (w *watchState) status() D {
	now := ms()
	fa := int64(-1)
	if w.frames > 0 {
		fa = now - w.frameAt
	}
	d := ""
	id := w.frames
	if w.on {
		if d = darkNow(); d == "" && w.err != "" {
			d = "broken"
		}
	}
	if w.err != "" {
		id = 0
	}
	return D{"ok": true, "watching": w.on, "frames": w.frames, "changedCells": w.cells, "stillMs": now - w.changeAt, "frameAgeMs": fa, "fps": w.fps, "width": w.area.W, "height": w.area.H,
		"pointsWidth": w.area.W, "pointsHeight": w.area.H, "originX": w.area.X, "originY": w.area.Y, "error": w.err, "dark": d, "changeId": w.changeFrame, "frameId": id, "capturedAt": w.keptAt}
}

// ready takes a picture for a question about it. Under the lock of `watch`.
func (s *Screen) ready(age int64) {
	w := watch
	if !w.on {
		fail("no_frame", "no frame yet")
	}
	s.grab(age)
	if w.frames == 0 || w.err != "" {
		if w.err != "" {
			fail("no_frame", w.err)
		}
		fail("no_frame", "no frame yet")
	}
}

// ---- what was handed out

type seenPic struct {
	id   int64
	grey []byte
	area Rect
}
type givenPic struct {
	id   int64
	px   []byte
	area Rect
}

var looks []seenPic
var given []givenPic

func grey(p []byte) int { return (int(p[0])*29 + int(p[1])*150 + int(p[2])*77) >> 8 }

func (w *watchState) remember() {
	if len(looks) > 0 && looks[len(looks)-1].id == w.frames {
		return
	}
	px := w.px()
	gw, gh, stride := w.area.W/2, w.area.H/2, w.area.W*4
	g := make([]byte, gw*gh)
	for y := 0; y < gh; y++ {
		row := px[y*2*stride:]
		for x := 0; x < gw; x++ {
			g[y*gw+x] = byte(grey(row[x*8 : x*8+3]))
		}
	}
	looks = append(looks, seenPic{w.frames, g, w.area})
	if len(looks) > 6 {
		looks = looks[1:]
	}
	var buf []byte
	if len(given) >= 2 { // the older one's memory is used again
		buf = given[0].px
		given = given[1:]
	}
	if len(buf) != len(px) {
		buf = make([]byte, len(px))
	}
	copy(buf, px)
	given = append(given, givenPic{w.frames, buf, w.area})
}

// patch tells how much of a spot looks different now than in the picture with that id, 0 to 1.
func (s *Screen) patch(r D) D {
	w := watch
	w.Lock()
	defer w.Unlock()
	if !w.on {
		return D{"ok": true, "known": false}
	}
	s.grab(40)
	id := int64(num(r, "frame", -1))
	if w.err != "" {
		return D{"ok": true, "known": false}
	}
	if id == w.frames {
		return D{"ok": true, "known": true, "diff": 0.0, "frameId": id}
	}
	for _, k := range looks {
		if k.id != id || k.area != w.area {
			continue
		}
		gw, gh := w.area.W/2, w.area.H/2
		x0, y0 := int(clamp((num(r, "x", 0)-float64(w.area.X))/2, 0, float64(gw))), int(clamp((num(r, "y", 0)-float64(w.area.Y))/2, 0, float64(gh)))
		x1, y1 := min(gw, x0+int(math.Max(2, num(r, "w", 0)/2))), min(gh, y0+int(math.Max(2, num(r, "h", 0)/2)))
		px, n, off := w.px(), 0, 0
		for y := y0; y < y1; y++ {
			for x := x0; x < x1; x++ {
				n++
				o := (y*2*w.area.W + x*2) * 4
				if abs(grey(px[o:o+3])-int(k.grey[y*gw+x])) > 28 {
					off++
				}
			}
		}
		if n == 0 {
			break
		}
		return D{"ok": true, "known": true, "diff": float64(off) / float64(n), "frameId": w.frames}
	}
	return D{"ok": true, "known": false}
}

// settle waits, from picture to picture, until something is different from picture `since` and has been at rest for `quietMs`;
// nothing different within `firstMs` ends it too. Meanwhile the controls are read, so that they are there with the picture.
func (s *Screen) settle(r D) D {
	w := watch
	since := int64(num(r, "since", -1))
	quiet, first, budget := int64(clamp(num(r, "quietMs", 60), 0, 2000)), int64(clamp(num(r, "firstMs", 150), 0, 2000)), int64(clamp(num(r, "budgetMs", 500), 0, 4000))
	ask := obj(r["tree"])
	t0 := ms()
	t, began, readAt, polls := t0, int64(-1), int64(-1), 0
	var id, still int64
	var got D
	var reader chan D
	settled := false
	for {
		w.Lock()
		if !w.on {
			w.Unlock()
			fail("no_frame", "no picture is being watched")
		}
		s.grab(0)
		t = ms()
		id, still = w.frames, t-w.changeAt
		w.Unlock()
		polls++
		if began < 0 && id != since {
			began = t
		}
		if reader != nil {
			select {
			case got = <-reader:
				reader = nil
			default:
			}
		}
		if ask != nil && began >= 0 && readAt != id && reader == nil {
			readAt, got = id, nil
			ch := make(chan D, 1)
			reader = ch
			go func() {
				defer func() {
					if recover() != nil {
						ch <- nil
					}
				}()
				ch <- s.tree(ask)
			}()
		}
		if (began >= 0 && t-began >= quiet && still >= quiet) || (began < 0 && t-t0 >= first) {
			settled = true
			break
		}
		if t-t0 >= budget {
			break
		}
		nap(6)
	}
	if reader != nil {
		select {
		case got = <-reader:
		case <-time.After(3 * time.Second):
		}
	}
	asks := s.askOpen()
	w.Lock()
	defer w.Unlock()
	res := w.status()
	res["asks"] = asks
	res["settled"], res["changed"], res["waitedMs"], res["polls"] = settled, began >= 0, t-t0, polls
	if got != nil && readAt == id {
		res["tree"] = got
		w.goodUntil = ms() + 80
	}
	return res
}

func (w *watchState) rects(v any) []Rect {
	var l []Rect
	for _, o := range list(v) {
		d := obj(o)
		rw, rh := num(d, "w", 0), num(d, "h", 0)
		if d == nil || rw <= 0 || rh <= 0 {
			continue
		}
		x, y := num(d, "x", 0)-float64(w.area.X), num(d, "y", 0)-float64(w.area.Y)
		x0, y0 := int(math.Floor(x))-1, int(math.Floor(y))-1
		l = append(l, Rect{x0, y0, int(math.Ceil(x+rw)) + 1 - x0, int(math.Ceil(y+rh)) + 1 - y0})
	}
	return l
}

func black(px []byte, w, h int, r Rect) {
	r = r.Cut(Rect{0, 0, w, h})
	for y := r.Y; y < r.B(); y++ {
		clear(px[(y*w+r.X)*4 : (y*w+r.R())*4])
	}
}

func (s *Screen) frame(r D) D {
	w := watch
	w.Lock()
	defer w.Unlock()
	if !w.on {
		fail("no_frame", "no frame yet")
	}
	if ms() >= w.goodUntil {
		s.grab(8)
	}
	w.goodUntil = 0
	if w.frames == 0 || w.err != "" {
		if w.err != "" {
			fail("no_frame", w.err)
		}
		fail("no_frame", "no frame yet")
	}
	w.remember()
	a := w.area
	whole := given[len(given)-1].px
	// Password fields are blacked out here, before any pixel leaves (`keep`: everything but these rectangles).
	keep, mask := w.rects(r["keep"]), w.rects(r["mask"])
	for _, v := range veil.places {
		mask = append(mask, Rect{v.X - a.X, v.Y - a.Y, v.W, v.H}.Grow(1, 1)) // and the windows that stay hidden
	}
	src := Rect{0, 0, a.W, a.H}
	f := w.scale
	if w.maxSide > 0 {
		f = w.maxSide / float64(max(a.W, a.H))
	}
	f = math.Min(1, f)
	if q := obj(r["region"]); q != nil && num(q, "w", 0) >= 8 && num(q, "h", 0) >= 8 {
		x0, y0 := int(clamp(num(q, "x", 0)-float64(a.X), 0, float64(a.W-8))), int(clamp(num(q, "y", 0)-float64(a.Y), 0, float64(a.H-8)))
		src = Rect{x0, y0, min(a.W-x0, int(num(q, "w", 0))), min(a.H-y0, int(num(q, "h", 0)))}
		f = 1
	}
	if short := num(r, "shortSide", 0); short >= 200 {
		f = math.Min(short/float64(min(src.W, src.H)), 2048/float64(max(src.W, src.H)))
	}
	part := make([]byte, src.W*src.H*4)
	for y := 0; y < src.H; y++ {
		o := ((src.Y+y)*a.W + src.X) * 4
		copy(part[y*src.W*4:], whole[o:o+src.W*4])
	}
	if len(keep) > 0 {
		open := make([]byte, len(part))
		for _, k := range keep {
			q := Rect{k.X - src.X, k.Y - src.Y, k.W, k.H}.Cut(Rect{0, 0, src.W, src.H})
			for y := q.Y; y < q.B(); y++ {
				o := (y*src.W + q.X) * 4
				copy(open[o:o+q.W*4], part[o:o+q.W*4])
			}
		}
		part = open
	}
	for _, m := range mask {
		black(part, src.W, src.H, Rect{m.X - src.X, m.Y - src.Y, m.W, m.H})
	}
	pw, ph := max(1, round(float64(src.W)*f)), max(1, round(float64(src.H)*f))
	pic := scaled(part, src.W, src.H, pw, ph)
	if g := num(r, "grid", 0); g >= 20 {
		drawGrid(pic, pw, ph, int(g), str(r, "gridUnit") == "k1000")
	}
	jpg := encodeJPEG(pic, pw, ph, round(clamp(num(r, "quality", 0.6), 0.3, 0.95)*100))
	res := D{"ok": true, "jpeg": base64.StdEncoding.EncodeToString(jpg), "width": pw, "height": ph, "pointsWidth": src.W, "pointsHeight": src.H, "originX": a.X + src.X, "originY": a.Y + src.Y,
		"scale": float64(pw) / float64(src.W), "frameId": w.frames, "capturedAt": w.keptAt}
	if len(veil.names) > 0 {
		res["hidden"] = veil.names
	}
	return res
}

// ---- windows that stay hidden
//
// `hide` of `watch_start` names programs by their file name: password managers. Where a window of theirs can be seen in the picture
// is black in it and left out of its shapes and of the diary. It is found out before and after each picture is taken, because by the
// time somebody asks for it the window can have moved or gone. Everything here is under the lock of `watch`.

type veilState struct {
	starts []string
	kinds  map[uint32]string // a child of the root -> the program's name when it stays hidden
	again  map[uint32]*recheck
	boxes  map[uint32]Rect
	trail  []trace
	places []Rect
	names  []string
}

// recheck: "nobody's" is not believed at first sight. A window can be there before its program has said whose it is, and a frame before the window that it holds.
type recheck struct {
	since, due int64
	n          int
}

var recheckAt = []int64{100, 300, 800, 2500} // ms after it was first seen; whoever is still unknown then is asked every second

// next says when to ask once more; false: enough.
func (r *recheck) next(t int64, known bool) bool {
	if r.n++; r.n <= len(recheckAt) {
		r.due = max(t+50, r.since+recheckAt[r.n-1])
		return true
	}
	r.due = t + 1000
	return !known
}

var veil = &veilState{}

func (v *veilState) begin(r D) {
	*v = veilState{kinds: map[uint32]string{}, again: map[uint32]*recheck{}, boxes: map[uint32]Rect{}}
	for _, o := range list(r["hide"]) {
		if s, _ := o.(string); s != "" {
			v.starts = append(v.starts, strings.ToLower(s))
		}
	}
}

func letter(c byte) bool { return c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= 0x80 }

// belongs: "keepass" is meant with everything that goes on with a dot, a line or a number, not "keepassxc".
func belongs(file string, starts []string) bool {
	for _, s := range starts {
		if file == s || (strings.HasPrefix(file, s) && !letter(file[len(s)])) {
			return true
		}
	}
	return false
}

func (v *veilState) kindOf(s *Screen, t int64, fresh []uint32, free map[uint32]bool) {
	pids := s.pidsOf(fresh)
	for i, id := range fresh {
		pid := pids[i]
		w := Win{ID: id, Pid: pid}
		if pid == 0 || procOf(pid).file == "" {
			if d := s.describe([]uint32{id}); len(d) == 1 {
				w = d[0]
			}
		}
		file := procOf(w.Pid).file
		empty := false
		if kids := s.clientIn(id); kids != 0 { // a frame of the window manager: what counts is the window in it
			if d := s.describe([]uint32{kids}); len(d) == 1 {
				w = d[0]
				file = procOf(w.Pid).file
			}
		} else {
			if d := s.describe([]uint32{id}); len(d) == 1 {
				w = d[0]
			}
			empty = !free[id] && s.x.Prop(id, "WM_STATE").format == 0 // a frame without its window, or a window that nobody manages yet
		}
		name := ""
		if belongs(file, v.starts) || belongs(strings.ToLower(w.Class), v.starts) || belongs(strings.ToLower(w.Instance), v.starts) {
			if name, _ = s.appOf(w)["name"].(string); name == "" {
				name = "a password manager"
			}
		}
		if len(v.kinds) > 4000 {
			v.kinds, v.again = map[uint32]string{}, map[uint32]*recheck{}
		}
		v.kinds[id] = name
		a := v.again[id]
		if a == nil {
			a = &recheck{since: t}
			v.again[id] = a
		}
		if name != "" || !a.next(t, !empty && (file != "" || w.Class != "")) {
			delete(v.again, id)
		}
	}
}

// clientIn finds the window that a frame of the window manager holds. A frame can be made of many small windows (Openbox: more than twenty), so a whole level is asked at once.
func (s *Screen) clientIn(id uint32) uint32 {
	x := s.x
	if x.Prop(id, "WM_STATE").format != 0 {
		return 0
	}
	level := []uint32{id}
	for deep := 0; deep < 3 && len(level) > 0; deep++ {
		var trees []chan xReply
		for _, w := range level {
			trees = append(trees, x.Ask(rq(15, 0).u32(w)))
		}
		x.Flush()
		var next []uint32
		for _, ch := range trees {
			r := <-ch
			if r.err != nil {
				continue
			}
			for i := 0; i < int(le.Uint16(r.b[16:])) && len(next) < 400; i++ {
				next = append(next, le.Uint32(r.b[32+i*4:]))
			}
		}
		var asks []chan xReply
		for _, w := range next {
			asks = append(asks, x.AskProp(w, "WM_STATE", 4))
		}
		x.Flush()
		var found uint32
		for i, ch := range asks {
			if readProp(<-ch).format != 0 && found == 0 {
				found = next[i]
			}
		}
		if found != 0 {
			return found
		}
		level = next
	}
	return 0
}

// uncovered is what of `box` can be seen with the windows `over` it. Their round corners let through what lies behind.
func uncovered(box Rect, over []Rect, unit float64) []Rect {
	left := []Rect{box}
	a, b := int(math.Ceil(12*unit)), int(math.Ceil(4*unit))
	for _, o := range over {
		if !o.Hits(box) {
			continue
		}
		for pass := 0; pass < 3; pass++ {
			cut := o.Grow(0, -a)
			if pass == 1 {
				cut = o.Grow(-a, 0)
			} else if pass == 2 {
				cut = o.Grow(-b, -b)
			}
			if cut.Empty() {
				continue
			}
			var next []Rect
			for _, q := range left {
				i := q.Cut(cut)
				if i.Empty() {
					next = append(next, q)
					continue
				}
				add := func(x0, y0, x1, y1 int) {
					if x1 > x0 && y1 > y0 {
						next = append(next, Rect{x0, y0, x1 - x0, y1 - y0})
					}
				}
				add(q.X, q.Y, q.R(), i.Y)
				add(q.X, i.B(), q.R(), q.B())
				add(q.X, i.Y, i.X, i.B())
				add(i.R(), i.Y, q.R(), i.B())
			}
			left = next
		}
		if len(left) > 300 {
			return []Rect{box}
		}
	}
	return left
}

// solid gives the parts of a window that nothing shines through: all of it, or what the program says of itself.
func (s *Screen) solid(p Pane) []Rect {
	if p.Depth != 32 {
		return []Rect{p.Box}
	}
	id := p.ID
	if c := s.clientIn(id); c != 0 {
		id = c
	}
	g, err := s.x.Call(rq(14, 0).u32(id))
	box, ok := s.x.Rect(id)
	if err != nil || !ok {
		return nil
	}
	if g[1] != 32 {
		return []Rect{box}
	}
	var res []Rect
	v := s.x.Prop(id, "_NET_WM_OPAQUE_REGION").u32s()
	for i := 0; i+4 <= len(v) && i < 80; i += 4 {
		res = append(res, Rect{box.X + int(int32(v[i])), box.Y + int(int32(v[i+1])), int(v[i+2]), int(v[i+3])}.Cut(box))
	}
	return res
}

// look finds where they are just now. Nothing but the list of windows is asked for as long as there is none of them.
func (v *veilState) look(s *Screen, t int64, all []Pane) {
	if len(v.starts) == 0 {
		return
	}
	var fresh []uint32
	free := map[uint32]bool{} // menus and the like, which no window manager puts into a frame
	for _, p := range all {
		if p.Seen && !p.Hollow {
			_, ok := v.kinds[p.ID]
			if a := v.again[p.ID]; !ok || a != nil && t >= a.due {
				fresh = append(fresh, p.ID)
				free[p.ID] = p.Override
			}
		}
	}
	if len(fresh) > 0 {
		v.kindOf(s, t, fresh, free)
	}
	var found []Rect
	var said []string
	next := map[uint32]Rect{}
	for i, p := range all {
		name := v.kinds[p.ID]
		if !p.Seen || p.Hollow || name == "" || p.Box.Empty() {
			continue
		}
		next[p.ID] = p.Box
		var over []Rect
		for _, o := range all[i+1:] { // the windows over it that are certainly in the picture and not clear
			if o.Seen && !o.Hollow && v.kinds[o.ID] == "" && !s.own[o.ID] && o.Box.W > 40 && o.Box.H > 40 && o.Box.Hits(p.Box) {
				over = append(over, s.solid(o)...)
			}
		}
		for _, q := range uncovered(p.Box, over, s.unit()) {
			found = append(found, q)
			if float64(min(q.W, q.H)) >= 30*s.unit() && !slices.Contains(said, name) {
				said = append(said, name)
			}
		}
	}
	keep := v.trail[:0]
	for _, k := range v.trail {
		if k.until >= t {
			keep = append(keep, k)
		}
	}
	v.trail = keep
	for id, was := range v.boxes {
		if is, ok := next[id]; !ok {
			v.trail = append(v.trail, trace{t + 400, was})
		} else if is != was {
			v.trail = append(v.trail, trace{t + 400, is.Join(was).Grow(20, 20)})
		}
	}
	v.boxes = next
	for _, k := range v.trail {
		found = append(found, k.box)
	}
	v.places, v.names = found, said
}
func (v *veilState) touches(r Rect) bool {
	for _, p := range v.places {
		if p.Hits(r) {
			return true
		}
	}
	return false
}

// holds: does most of it lie in a window that stays hidden?
func (v *veilState) holds(r Rect) bool {
	a := 0
	for _, p := range v.places {
		i := p.Cut(r)
		a += i.W * i.H
	}
	return a*2 > r.W*r.H
}

var unitWas float64

// unit is how many points of the screen make one point at 100 %, by the size of letters the desktop has chosen.
func (s *Screen) unit() float64 {
	if unitWas > 0 {
		return unitWas
	}
	unitWas = 1
	for _, l := range strings.Split(text8(s.x.Prop(s.x.Root, "RESOURCE_MANAGER")), "\n") {
		if k, v, ok := strings.Cut(l, ":"); ok && strings.TrimSpace(k) == "Xft.dpi" {
			if d := numOf(strings.TrimSpace(v), 96); d >= 60 && d <= 500 {
				unitWas = math.Max(1, d/96)
			}
		}
	}
	if v := numOf(os.Getenv("GDK_SCALE"), 0); v >= 1 && v <= 4 && v > unitWas {
		unitWas = v
	}
	return unitWas
}
