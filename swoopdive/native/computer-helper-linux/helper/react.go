package main

import (
	"github.com/dlclark/regexp2"
	"math"
	"slices"
	"sort"
	"sync"
	"sync/atomic"
	"time"
)

// Reflexes: "when a thing like this one appears, click it" for things that are gone before a model has answered. The rule comes from the
// model; here it is only carried out, picture after picture.

const (
	leadMs = 28  // how far ahead of the picture a moving thing is clicked, on top of the time since the picture was taken
	grains = 700 // about so many points are looked at across a picture
)

type reflexState struct {
	sync.Mutex
	on, change, then, inFront bool
	combo, why                string
	x, y, thenX, thenY        int
	left, done, missed, grain int
	pid                       int
	began, until              int64
	lead, dots                float64
	color                     []int
	like                      *Thing
	area                      Rect
	never                     *regexp2.Regexp
	mask                      []byte
	lags                      []int
	spots                     [][]int
	page                      Ref // the web page it belongs to
	looked                    atomic.Bool
}

var reflexLock sync.Mutex
var reflex *reflexState
var acting sync.Mutex // one hand: a reflex and a command never act at the same time

func (f *reflexState) end(why string) {
	f.Lock()
	if f.on {
		f.on, f.why = false, why
	}
	f.Unlock()
}
func (f *reflexState) runs() bool { f.Lock(); defer f.Unlock(); return f.on }
func newest() *reflexState {
	reflexLock.Lock()
	defer reflexLock.Unlock()
	return reflex
}
func reactEnd(why string) {
	if f := newest(); f != nil {
		f.end(why)
	}
}

// neverOf reads the words that no reflex may click (src/gate.js). They look ahead and behind, which Go's own expressions cannot; this reader is a
// port of the one the helper for Windows uses, so both read them alike.
func neverOf(words string) *regexp2.Regexp {
	e, err := regexp2.Compile(words, regexp2.IgnoreCase)
	if err != nil {
		fail("bad_never", "the words to stay away from could not be read")
	}
	e.MatchTimeout = 200 * time.Millisecond
	return e
}

// isNever: what could not be judged in time counts as one of them.
func isNever(e *regexp2.Regexp, name string) bool {
	ok, err := e.MatchString(name)
	return ok || err != nil
}

func (s *Screen) reactStart(r D) D {
	reactEnd("a new one began")
	f := &reflexState{on: true, change: str(r, "to") == "change", combo: str(r, "combo"), lead: clamp(num(r, "lead", leadMs), -50, 200), dots: s.unit(), grain: 1}
	at, keys := r["x"] != nil && r["y"] != nil, f.combo != ""
	f.x, f.y = round(num(r, "x", 0)), round(num(r, "y", 0))
	f.then = r["x2"] != nil && r["y2"] != nil
	f.thenX, f.thenY = round(num(r, "x2", 0)), round(num(r, "y2", 0))
	if c := list(r["color"]); len(c) >= 3 {
		f.color = []int{int(numOf(c[0], 0)), int(numOf(c[1], 0)), int(numOf(c[2], 0))}
	}
	if !at && (f.change || f.color == nil) {
		fail("bad_request", "a reflex needs a place, or a color")
	}
	if n := str(r, "never"); n != "" {
		f.never = neverOf(n)
	}
	if keys { // a key that this keyboard does not have is told now, not in the moment it is needed
		s.combo(f.combo)
	}
	// The app it is for: the one at the place where it acts, else the one in front.
	var own Win
	var ok bool
	if !keys && f.then {
		own, ok = s.winAt(f.thenX, f.thenY)
	} else if at {
		own, ok = s.winAt(f.x, f.y)
	}
	if !ok {
		own, _ = s.front()
	}
	front := func() int { w, _ := s.front(); return w.Pid }
	if f.pid = int(num(r, "pid", 0)); f.pid <= 0 {
		f.pid = own.Pid
		if keys && f.pid != 0 && front() != f.pid && !s.raise(own) {
			fail("not_front", "the app did not come to the front, and the key would go to another one")
		}
	}
	func() {
		w := watch
		w.Lock()
		defer w.Unlock()
		s.ready(0)
		aw, ah := w.area.W, w.area.H
		g := max(1, aw/grains)
		px, py := int(clamp(float64(f.x-w.area.X), 0, float64(aw-1))), int(clamp(float64(f.y-w.area.Y), 0, float64(ah-1)))
		part := Rect{0, 0, aw, ah}
		if a := obj(r["area"]); a != nil && num(a, "w", 0) >= 20 && num(a, "h", 0) >= 20 {
			q := rectOf(a)
			part = part.Cut(Rect{q.X - w.area.X, q.Y - w.area.Y, q.W, q.H})
		}
		if f.change {
			part = Rect{px - 4, py - 4, 9, 9}.Cut(Rect{0, 0, aw, ah})
		} else if part.W < g || part.H < g {
			fail("no_area", "the window is not on the screen that is being watched")
		}
		f.grain, f.area = g, Rect{w.area.X + part.X, w.area.Y + part.Y, part.W, part.H}
		if !f.change && (f.color == nil || at) {
			// How the thing looks: as in the picture the AI saw, or as it is now.
			pic := w.px()
			for _, q := range given {
				if q.id == int64(num(r, "frame", -1)) && q.area == w.area {
					pic = q.px
				}
			}
			if f.color == nil {
				f.color = mean(pic, aw, ah, px, py, 2)
			}
			for _, b := range things(pic, aw, g, f.color, part, &f.mask) {
				if px >= b.x0-g && px <= b.x1+g && py >= b.y0-g && py <= b.y1+g {
					f.like = b
					break
				}
			}
			if f.like == nil {
				fail("no_thing", "nothing of one color stands at that point")
			}
			if (f.like.x1-f.like.x0)*(f.like.y1-f.like.y0) > part.W*part.H/6 {
				fail("no_thing", "at that point is the background, not a thing of its own")
			}
		}
	}()
	f.left = int(clamp(num(r, "times", 1), 1, 500))
	f.inFront = f.pid != 0 && front() == f.pid
	f.began = ms()
	f.until = f.began + int64(clamp(num(r, "ms", 10000), 200, 120000))
	f.looked.Store(true)
	if home := obj(r["page"]); home != nil {
		f.looked.Store(false)
		go s.guard(f, int(num(home, "x", 0)), int(num(home, "y", 0)))
	}
	reflexLock.Lock()
	reflex = f
	reflexLock.Unlock()
	go func() {
		defer func() {
			if p := recover(); p != nil {
				f.end(errOf(p)["error"].(string))
			}
		}()
		s.react(f)
	}()
	kind, color := "like", f.color
	if f.change {
		kind = "change"
	}
	if color == nil {
		color = []int{0, 0, 0}
	}
	return D{"ok": true, "kind": kind, "color": color}
}

func (f *reflexState) fits(b *Thing) bool {
	bw, bh := float64(b.x1-b.x0), float64(b.y1-b.y0)
	if f.like == nil {
		return bw >= 8*f.dots && bh >= 8*f.dots && bw < 400*f.dots && bh < 400*f.dots
	}
	g := float64(f.grain)
	lw, lh := float64(f.like.x1-f.like.x0)+g, float64(f.like.y1-f.like.y0)+g
	bw += g
	bh += g
	n, m := float64(b.n), float64(f.like.n)
	return n > m*0.3 && n < m*3.2 && bw > lw*0.45 && bw < lw*2.2 && bh > lh*0.45 && bh < lh*2.2
}

func unmoved(a, b []*Thing) bool {
	return slices.EqualFunc(a, b, func(x, y *Thing) bool {
		return x.x0 == y.x0 && x.y0 == y.y0 && x.x1 == y.x1 && x.y1 == y.y1 && x.n == y.n
	})
}
func apart(a, b *Thing) float64 { return hypot(float64(a.X()-b.X()), float64(a.Y()-b.Y())) }
func gap(a *Thing, l []*Thing) float64 { // how far the nearest of them is
	best := math.MaxFloat64
	for _, b := range l {
		best = math.Min(best, apart(a, b))
	}
	return best
}

// react runs until the reflex has ended. What stands there already counts as the first one.
func (s *Screen) react(f *reflexState) {
	x11 := s.x
	look := x11.NewShot(f.area.W, f.area.H)
	defer look.Free()
	var spent, was []*Thing
	var first []int
	var checks, paces []float64 // when the clicks on things that roll went out of which nothing has been seen yet; how fast the things usually go
	wasAt, waits, last := -1000.0, -1.0, -1000.0
	movers, opening := false, true
	struck, again := 0, 0
	for f.runs() {
		if ms() > f.until {
			f.end("time")
			return
		}
		// The way of a thing is measured from picture to picture, so each one is taken at an even pace. A place that only has to look different is simply asked often.
		if f.change {
			nap(3)
		} else if left := 8 - (msf() - last); left > 0 {
			napUs(int(left * 1000))
		}
		shown := msf()
		since, x, y, vx, vy := shown, 0.0, 0.0, 0.0, 0.0
		last = shown
		act := false
		if darkNow() != "" || look.Take(x11.Root, f.area.X, f.area.Y, f.area.W, f.area.H) != nil {
			nap(30)
			continue
		}
		px := look.Px[:f.area.W*f.area.H*4]
		s.withoutOurs(px, f.area)
		if f.change {
			c := mean(px, f.area.W, f.area.H, f.area.W/2, f.area.H/2, 4)
			if first != nil {
				if f.color != nil {
					act = offBy(c, f.color) <= 130 && offBy(first, f.color) > 130
				} else {
					act = offBy(c, first) > 60
				}
			}
			if act || first == nil || f.color != nil {
				first = c
			}
			x, y = float64(f.x), float64(f.y)
			if f.then {
				x, y = float64(f.thenX), float64(f.thenY)
			}
		} else {
			all := things(px, f.area.W, f.grain, f.color, Rect{0, 0, f.area.W, f.area.H}, &f.mask)
			clicked := append([]*Thing(nil), spent...)
			spent = slices.DeleteFunc(spent, func(q *Thing) bool {
				return shown-q.at > 900 || !slices.ContainsFunc(all, func(b *Thing) bool { return q.holds(b.X(), b.Y()) })
			})
			var mine []*Thing
			for _, b := range all {
				if f.fits(b) {
					mine = append(mine, b)
				}
			}
			before, dt, fresh := was, shown-wasAt, !unmoved(mine, was)
			if fresh {
				was, wasAt = mine, shown
			}
			// Whoever hits a rolling ball sees it leave its way: it goes, or stands somewhere else. One that just rolls on was missed. That does
			// not count, and it is clicked once more: as long as others showed that a hit is seen here.
			if fresh && dt > 0 && dt < 500 {
				usual := append([]float64(nil), paces...)
				sort.Float64s(usual)
				pace := 0.6
				if len(usual) > 0 {
					pace = usual[len(usual)/2]
				}
				reach := math.Max(10, pace*dt*1.6+6) * f.dots
				came, went := 0, 0
				for _, b := range mine {
					far := gap(b, before)
					if far > reach {
						came++
					}
					if far/f.dots/dt < 2.5 {
						if paces = append(paces, far/f.dots/dt); len(paces) > 25 {
							paces = paces[1:]
						}
					}
				}
				for _, b := range before {
					if gap(b, mine) > reach {
						went++
					}
				}
				for off, i := max(came, went), 0; i < len(checks) && off > 0; {
					if age := shown - checks[i]; age > 5 && age < 220 {
						checks = slices.Delete(checks, i, i+1)
						off--
						struck++
					} else {
						i++
					}
				}
			}
			checks = slices.DeleteFunc(checks, func(t float64) bool {
				if shown-t < 220 {
					return false
				}
				if movers {
					f.Lock()
					f.missed++
					f.Unlock()
				}
				return true
			})
			f.Lock()
			if f.missed > again && struck > again {
				more := min(f.missed, struck) - again
				again += more
				f.left += more
				f.done -= more
			}
			left := f.left
			f.Unlock()
			if left <= 0 {
				if len(checks) == 0 || !movers {
					f.end("done")
					return
				}
				continue
			}
			var hit *Thing
			for _, b := range mine {
				if !slices.ContainsFunc(spent, func(q *Thing) bool { return q.holds(b.X(), b.Y()) }) {
					hit = b
					break
				}
			}
			if hit == nil {
				waits = -1
			} else {
				// A thing that moves is clicked where it will be: its way since the last picture says how fast it goes.
				known := false
				if fresh && dt >= 4 && dt <= 80 && !f.then {
					var near *Thing
					best := math.MaxFloat64
					for _, o := range before {
						if far := apart(o, hit); far < best {
							best, near = far, o
						}
					}
					// What was just clicked and stands close by now has jumped, it does not roll; and nothing rolls faster than 2500 points in a second.
					if near != nil && !slices.ContainsFunc(clicked, func(q *Thing) bool { return q.holds(near.X(), near.Y()) }) && best < math.Max(40*f.dots, float64(hit.x1-hit.x0)*2.5) && best/f.dots/dt < 2.5 && abs(near.n-hit.n)*3 < hit.n {
						known = true
						if best > float64(f.grain) {
							vx, vy, movers = float64(hit.X()-near.X())/dt, float64(hit.Y()-near.Y())/dt, true
						}
					}
				}
				// Where things move, or nobody knows yet whether they do, a new one is looked at for one picture more, which tells where it is going. When none comes, it stands still.
				act = known || !(movers || opening) || f.then || (waits >= 0 && shown-waits >= 55)
				if !act {
					if waits < 0 {
						waits = shown
					}
				} else {
					opening = false
					if !known && waits >= 0 {
						since = waits
					}
					waits = -1
					hit.at = shown
					spent = append(spent, hit)
					if f.then && f.combo == "" {
						x, y = float64(f.thenX), float64(f.thenY)
					} else {
						x, y = float64(f.area.X+hit.X()), float64(f.area.Y+hit.Y())
					}
				}
			}
		}
		if !act {
			continue
		}
		stop := func() string {
			acting.Lock()
			defer acting.Unlock()
			return s.reflexAct(f, x, y, vx, vy, shown, since)
		}()
		if stop != "" {
			f.end(stop)
			return
		}
		if f.combo == "" && !f.change && !f.then {
			checks = append(checks, msf())
		}
		f.Lock()
		over := f.left <= 0 && (len(checks) == 0 || !movers)
		f.Unlock()
		if over { // the last one is looked after for a moment
			f.end("done")
		}
	}
}

// withoutOurs takes SwoopDive's own pointer and its waves out of a small picture: a wave has a color too.
func (s *Screen) withoutOurs(px []byte, a Rect) {
	all := s.panes()
	var spots []Rect
	for _, o := range s.overlays(all) {
		if o.box.Hits(a) {
			spots = append(spots, s.shapeOf(o.id, o.box)...)
		}
	}
	if len(spots) > 0 {
		s.under(px, a, merge(spots), all, nil)
	}
}

// ahead is where a thing seen at x, y is by the time the click arrives; a moving one never outside the place that is watched.
func (f *reflexState) ahead(x, y, vx, vy, shown float64) (int, int) {
	if vx != 0 || vy != 0 {
		t := msf() - shown + f.lead
		x = clamp(x+vx*t, float64(f.area.X), float64(f.area.R()-1))
		y = clamp(y+vy*t, float64(f.area.Y), float64(f.area.B()-1))
	}
	return round(x), round(y)
}

// reflexAct is the click or the key; it answers what stood in the way, or nothing. Under the lock of `acting`.
func (s *Screen) reflexAct(f *reflexState, x, y, vx, vy, shown, since float64) string {
	if !s.samePage(f) {
		return ""
	}
	keys := f.combo != ""
	px, py := f.ahead(x, y, vx, vy, shown)
	if keys && s.askKeys() || !keys && s.askAt(px, py) {
		return asksWhy
	}
	w, _ := s.front()
	if f.pid != 0 && w.Pid == f.pid {
		f.inFront = true
	} else if f.pid != 0 && w.Pid != 0 && (keys || f.inFront) {
		return "another app came to the front"
	}
	if !keys {
		at, ok := s.winAt(px, py)
		if !ok {
			return "there is no window at that point"
		}
		if f.pid != 0 && at.Pid != f.pid {
			return "another window lies over that place"
		}
		if f.never != nil {
			if n := s.nameAt(px, py); n != "" && isNever(f.never, n) {
				return "there is \"" + clip(n, 60) + "\" at that place now"
			}
		}
	}
	f.Lock()
	if !f.on { // stopped by the person's hand while it was looking
		f.Unlock()
		return ""
	}
	f.done++
	f.left--
	f.Unlock()
	lag := round(math.Max(0, msf()-since))
	func() {
		defer func() {
			if p := recover(); p != nil { // it was not taken: it does not count
				f.Lock()
				f.done--
				f.left++
				f.Unlock()
				panic(p)
			}
		}()
		if keys {
			s.key(D{"combo": f.combo, "holdMs": 17.0})
		} else {
			px, py = f.ahead(x, y, vx, vy, shown)
			s.quickClick(px, py)
		}
	}()
	f.Lock()
	f.lags = append(f.lags, lag)
	f.spots = append(f.spots, []int{px, py, int(ms() - f.began)})
	f.Unlock()
	return ""
}

// quickClick is as short as a page that draws 60 pictures a second still sees.
func (s *Screen) quickClick(x, y int) {
	h := &s.hand
	h.lock.Lock()
	defer h.lock.Unlock()
	s.borrow()
	s.moveTo(x, y)
	nap(2)
	s.keep(x, y)
	s.button(1, true)
	s.x.Flush()
	nap(17)
	s.button(1, false)
	s.x.Sync()
	s.used()
	h.mark(s)
}

// nameAt is the name of the control at a point, quickly or not at all: an app that does not answer must not hold the reflex.
func (s *Screen) nameAt(x, y int) string {
	ch := make(chan string, 1)
	go func() {
		defer func() {
			if recover() != nil {
				ch <- ""
			}
		}()
		n := obj(s.hit(D{"x": float64(x), "y": float64(y)})["node"])
		if n == nil {
			ch <- ""
		} else if n["subrole"] == "AXSecureTextField" {
			ch <- "password"
		} else {
			a, _ := n["title"].(string)
			b, _ := n["desc"].(string)
			ch <- a + " " + b
		}
	}()
	select {
	case n := <-ch:
		return n
	case <-after(80):
		return ""
	}
}

// guard finds the web page a reflex belongs to and asks ten times a second whether it is still there.
func (s *Screen) guard(f *reflexState, x, y int) {
	b, err := a11yBus()
	if err != nil {
		f.looked.Store(true)
		return
	}
	func() {
		defer func() { recover(); f.looked.Store(true) }()
		if p, ok := s.pageAt(b, x, y); ok {
			f.Lock()
			f.page = p
			f.Unlock()
		}
	}()
	for f.runs() && f.page.path != "" {
		nap(100)
		if f.runs() && pageGone(b, f.page) {
			f.end("another page came up")
			return
		}
	}
}

func pageGone(b *Bus, p Ref) bool {
	v, err := b.Call(80*time.Millisecond, p.bus, p.path, aAcc, "GetState", "")
	if err == errSlow {
		return false // busy: that means nothing
	}
	if err != nil || len(v) == 0 {
		return true
	}
	l := list(v[0])
	if len(l) < 2 {
		return true
	}
	st := uint64(asInt(l[0])) | uint64(asInt(l[1]))<<32
	return has(st, sDefunct) || !has(st, sShowing)
}

// pageAt is the web page at a point: the outermost, since a frame in it may change by itself.
func (s *Screen) pageAt(b *Bus, x, y int) (Ref, bool) {
	r := s.hit(D{"x": float64(x), "y": float64(y)})
	snap, _ := r["snap"].(string)
	snapLock.Lock()
	h := snaps[snap]
	snapLock.Unlock()
	if h == nil || len(h.refs) == 0 {
		return Ref{}, false
	}
	at := h.refs[0]
	var page Ref
	for k := 0; k < 60 && at.path != ""; k++ {
		v, err := b.Call(200*time.Millisecond, at.bus, at.path, aAcc, "GetRole", "")
		if err != nil || len(v) == 0 {
			break
		}
		if n := int(asInt(v[0])); n >= 0 && n < len(roleNames) && roleNames[n] == "document web" {
			page = at
		}
		p, err := b.Get(200*time.Millisecond, at.bus, at.path, aAcc, "Parent")
		if err != nil {
			break
		}
		at = refOf(p)
	}
	return page, page.path != "" && !pageGone(b, page)
}

func (s *Screen) samePage(f *reflexState) bool {
	for t := ms(); f.runs() && !f.looked.Load() && ms()-t < 200; {
		nap(2)
	}
	f.Lock()
	p := f.page
	f.Unlock()
	if p.path == "" {
		return f.runs()
	}
	if b, err := a11yBus(); err == nil && pageGone(b, p) {
		f.end("another page came up")
		return false
	}
	return f.runs()
}

func reactStatus() D {
	f := newest()
	if f == nil {
		return D{"ok": true, "on": false, "done": 0, "why": "", "lagMs": 0, "lagMax": 0, "spots": []any{}}
	}
	if ms() > f.until {
		f.end("time")
	}
	f.Lock()
	defer f.Unlock()
	l := append([]int(nil), f.lags...)
	sort.Ints(l)
	lag, most := 0, 0
	if len(l) > 0 {
		lag, most = l[len(l)/2], l[len(l)-1]
	}
	spots := append([][]int{}, f.spots[max(0, len(f.spots)-40):]...)
	return D{"ok": true, "on": f.on, "done": f.done, "why": f.why, "page": f.page.path != "", "missed": f.missed, "lagMs": lag, "lagMax": most, "spots": spots}
}
func reactStop() D { reactEnd("stopped"); return reactStatus() }
