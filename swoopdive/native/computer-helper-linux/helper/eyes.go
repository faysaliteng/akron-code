package main

import (
	"math"
	"sort"
)

// The live eyes (src/live-things.js), as on the Mac and on Windows: `eyes` tells where the areas of a color are in the newest picture and
// when it was taken; `moving` tells what moves, where to and how fast. In memory only; everything here is under the lock of `watch`.

type eyesState struct {
	frame, at, taken int64
	mask             []byte
}

var eyesNow = &eyesState{taken: -1000}

func (s *Screen) eyes(r D) D {
	w, e := watch, eyesNow
	next := r["after"] != nil && int64(num(r, "after", -1)) >= e.frame
	if next { // the X server does not say when a picture is new: not more often than a screen shows one
		if d := 14 - (ms() - e.taken); d > 0 {
			nap(int(d))
		}
	}
	w.Lock()
	defer w.Unlock()
	if !w.on {
		fail("no_frame", "no frame yet")
	}
	if next || e.frame == 0 || ms()-e.taken > int64(clamp(num(r, "old", 6), 6, 40)) {
		t := nowMs()
		s.grab(4)
		e.frame++
		e.taken, e.at = ms(), (t+nowMs())/2
	}
	if w.err != "" || w.shot == nil {
		fail("no_frame", "there is no picture of the screen right now")
	}
	px, all, hid, dots := w.px(), Rect{0, 0, w.area.W, w.area.H}, w.hidden(r), s.unit()
	saw := []any{}
	for i, o := range list(r["ask"]) {
		if i >= 12 {
			break
		}
		q := obj(o)
		if c := list(q["color"]); len(c) >= 3 {
			a := all
			if g := obj(q["within"]); g != nil {
				x0, y0 := math.Floor(num(g, "x", 0))-float64(w.area.X), math.Floor(num(g, "y", 0))-float64(w.area.Y)
				a = Rect{int(x0), int(y0), int(math.Ceil(num(g, "w", 0))) + 1, int(math.Ceil(num(g, "h", 0))) + 1}.Cut(all)
			}
			saw = append(saw, e.areas(px, w.area, a, [3]int{int(numOf(c[0], 0)), int(numOf(c[1], 0)), int(numOf(c[2], 0))}, num(q, "wide", 0), dots, hid))
			continue
		}
		x, y := int(math.Floor(num(q, "x", -1)))-w.area.X, int(math.Floor(num(q, "y", -1)))-w.area.Y
		if q == nil || q["x"] == nil || !all.Has(x, y) || inAny(hid, x, y) {
			saw = append(saw, nil)
			continue
		}
		saw = append(saw, meanOf(px, w.area.W, w.area.H, x, y, 2))
	}
	return D{"ok": true, "frame": e.frame, "at": e.at, "now": nowMs(), "saw": saw}
}

// hidden is what must not be told, in points of the picture.
func (w *watchState) hidden(r D) []Rect {
	l := w.rects(r["mask"])
	for _, q := range veil.places {
		l = append(l, Rect{q.X - w.area.X, q.Y - w.area.Y, q.W, q.H})
	}
	return l
}
func inAny(l []Rect, x, y int) bool {
	for _, q := range l {
		if q.Has(x, y) {
			return true
		}
	}
	return false
}
func meanOf(px []byte, w, h, x, y, by int) []int {
	var c [3]int
	n := 0
	for v := max(0, y-by); v <= min(h-1, y+by); v++ {
		for u := max(0, x-by); u <= min(w-1, x+by); u++ {
			o := (v*w + u) * 4
			c[0], c[1], c[2], n = c[0]+int(px[o+2]), c[1]+int(px[o+1]), c[2]+int(px[o]), n+1
		}
	}
	return []int{c[0] / n, c[1] / n, c[2] / n}
}
func hue(r, g, b int) (h float64, d, most int) {
	most = max(r, g, b)
	d = most - min(r, g, b)
	if d == 0 {
		return 0, 0, most
	}
	k := float64(d)
	switch most {
	case r:
		h = float64(g-b) / k
	case g:
		h = float64(b-r)/k + 2
	default:
		h = float64(r-g)/k + 4
	}
	if h < 0 {
		h += 6
	}
	return h * 60, d, most
}

// areas are those of one color in the part `a`, the largest first: the middle, left, top, right, bottom and size, in points of the screen.
func (e *eyesState) areas(px []byte, area, a Rect, want [3]int, wide, dots float64, hid []Rect) []any {
	size, s := a.W*a.H, 1
	if size > 6000000 {
		s = 3
	} else if float64(size) > 90000*dots*dots {
		s = 2
	}
	gw, gh := a.W/s, a.H/s
	res := []any{}
	if gw < 1 || gh < 1 {
		return res
	}
	n := gw * gh
	if len(e.mask) < n {
		e.mask = make([]byte, n)
	} else {
		clear(e.mask[:n])
	}
	m := e.mask
	h2, _, m2 := hue(want[0], want[1], want[2])
	for y := 0; y < gh; y++ {
		o := ((a.Y+y*s)*area.W + a.X) * 4
		for x := 0; x < gw; x, o = x+1, o+s*4 {
			r, g, b := int(px[o+2]), int(px[o+1]), int(px[o])
			if abs(r-want[0])+abs(g-want[1])+abs(b-want[2]) <= 90 {
				m[y*gw+x] = 1
			} else if wide > 0 && max(r, g, b)-min(r, g, b) >= 40 {
				h1, _, m1 := hue(r, g, b)
				if off := math.Abs(h1 - h2); m1 >= m2-40 && math.Min(off, 360-off) <= wide {
					m[y*gw+x] = 1
				}
			}
		}
	}
	type spot struct{ x, y, x0, y0, x1, y1, n float64 }
	var found []spot
	var todo []int
	for k := 0; k < n; k++ {
		if m[k] != 1 {
			continue
		}
		many, sx, sy, x0, x1, y0, y1 := 0, 0, 0, gw, 0, gh, 0
		m[k] = 2
		todo = append(todo[:0], k)
		for len(todo) > 0 {
			q := todo[len(todo)-1]
			todo = todo[:len(todo)-1]
			x, y := q%gw, q/gw
			many, sx, sy = many+1, sx+x, sy+y
			x0, x1, y0, y1 = min(x0, x), max(x1, x), min(y0, y), max(y1, y)
			for v := max(0, y-1); v <= min(gh-1, y+1); v++ {
				for u := max(0, x-1); u <= min(gw-1, x+1); u++ {
					if o := v*gw + u; m[o] == 1 {
						m[o] = 2
						todo = append(todo, o)
					}
				}
			}
		}
		if many < 3 {
			continue
		}
		fs, ox, oy := float64(s), float64(area.X+a.X), float64(area.Y+a.Y)
		f := spot{math.Round((ox+(float64(sx)/float64(many)+0.5)*fs)*10) / 10, math.Round((oy+(float64(sy)/float64(many)+0.5)*fs)*10) / 10, ox + float64(x0*s), oy + float64(y0*s), ox + float64((x1+1)*s), oy + float64((y1+1)*s), float64(many * s * s)}
		if !inAny(hid, int(f.x)-area.X, int(f.y)-area.Y) {
			found = append(found, f)
		}
	}
	sort.SliceStable(found, func(i, j int) bool { return found[i].n > found[j].n })
	for i, f := range found {
		if i >= 40 {
			break
		}
		res = append(res, []float64{f.x, f.y, f.x0, f.y0, f.x1, f.y1, f.n})
	}
	return res
}

// What moves: a few pictures of the last second are kept, small, while somebody asks, and the areas of one color in them are compared.
type small struct {
	at   int64
	area Rect
	w, h int
	px   []int32
}
type blobOf struct {
	x, y    float64
	w, h, n int
	r, g, b int
	edge    bool
}
type moversState struct {
	kept    []*small
	askedAt int64
}

var movers = &moversState{askedAt: -100000}

func (m *moversState) wanted() bool { return ms()-m.askedAt < 3000 }

func shrunk(px []byte, a Rect, t int64) *small {
	s := &small{at: t, area: a, w: a.W / 2, h: a.H / 2}
	s.px = make([]int32, s.w*s.h)
	for y := 0; y < s.h; y++ {
		o, q := y*2*a.W*4, (y*2+1)*a.W*4
		for x := 0; x < s.w; x, o, q = x+1, o+8, q+8 {
			r := (int32(px[o+2]) + int32(px[o+6]) + int32(px[q+2]) + int32(px[q+6])) / 4
			g := (int32(px[o+1]) + int32(px[o+5]) + int32(px[q+1]) + int32(px[q+5])) / 4
			b := (int32(px[o]) + int32(px[o+4]) + int32(px[q]) + int32(px[q+4])) / 4
			s.px[y*s.w+x] = r<<16 | g<<8 | b
		}
	}
	return s
}
func (m *moversState) see(px []byte, a Rect, t int64) {
	if n := len(m.kept); n > 0 {
		if m.kept[n-1].area != a {
			m.kept = nil
		} else if t-m.kept[n-1].at < 190 {
			return
		}
	}
	m.kept = append(m.kept, shrunk(px, a, t))
	for len(m.kept) > 7 || (len(m.kept) > 1 && t-m.kept[0].at > 1400) {
		m.kept = m.kept[1:]
	}
}

// blobs are the areas of about one color, but for the large ones that things stand on.
func (s *small) blobs() []blobOf {
	w, h, m := s.w, s.h, append([]int32(nil), s.px...)
	var res []blobOf
	var todo []int
	for k := range m {
		if m[k] < 0 {
			continue
		}
		c := m[k]
		r, g, b := int(c>>16), int(c>>8&255), int(c&255)
		n, sx, sy, x0, x1, y0, y1 := 0, 0, 0, w, 0, h, 0
		m[k] = -1
		todo = append(todo[:0], k)
		for len(todo) > 0 {
			q := todo[len(todo)-1]
			todo = todo[:len(todo)-1]
			x, y := q%w, q/w
			n, sx, sy = n+1, sx+x, sy+y
			x0, x1, y0, y1 = min(x0, x), max(x1, x), min(y0, y), max(y1, y)
			for side := 0; side < 4; side++ {
				o := -1
				switch {
				case side == 0 && x > 0:
					o = q - 1
				case side == 1 && x+1 < w:
					o = q + 1
				case side == 2 && y > 0:
					o = q - w
				case side == 3 && y+1 < h:
					o = q + w
				}
				if o < 0 {
					continue
				}
				if v := m[o]; v >= 0 && abs(int(v>>16)-r)+abs(int(v>>8&255)-g)+abs(int(v&255)-b) <= 60 {
					m[o] = -1
					todo = append(todo, o)
				}
			}
		}
		bw, bh := x1-x0+1, y1-y0+1
		if n < 20 || bw < 4 || bh < 4 || bw > w/3 || bh > h/2 || float64(n) < 0.35*float64(bw*bh) {
			continue
		}
		res = append(res, blobOf{float64(sx) / float64(n), float64(sy) / float64(n), bw, bh, n, r, g, b, x0 == 0 || y0 == 0 || x1 == w-1 || y1 == h-1})
	}
	return res
}
func (a blobOf) like(b blobOf) bool {
	return abs(a.r-b.r)+abs(a.g-b.g)+abs(a.b-b.b) <= 70 && abs(a.w-b.w) <= max(2, b.w/4) && abs(a.h-b.h) <= max(2, b.h/4) && a.n*10 <= b.n*14 && b.n*10 <= a.n*14
}
func (a blobOf) far(x, y float64) float64 { return math.Hypot(a.x-x, a.y-y) }
func oneAt(l []blobOf, like blobOf, x, y, within float64) bool {
	for _, o := range l {
		if o.like(like) && o.far(x, y) < within {
			return true
		}
	}
	return false
}

// tell: what was a little further back in each of the last pictures, in points of the screen and points a second; the largest first.
func (m *moversState) tell(last *small, hid []Rect) D {
	none := D{"ok": true, "moves": []any{}}
	var first, mid *small
	for _, k := range m.kept {
		if d := last.at - k.at; first == nil && d >= 350 && d <= 1400 && k.area == last.area {
			first = k
		}
	}
	if first == nil {
		return none
	}
	span := float64(last.at - first.at)
	for _, k := range m.kept {
		d := float64(last.at - k.at)
		if k.at > first.at && k.area == last.area && d >= span/4 && (mid == nil || math.Abs(d-span/2) < math.Abs(float64(last.at-mid.at)-span/2)) {
			mid = k
		}
	}
	a, b := first.blobs(), last.blobs()
	var c []blobOf
	if mid != nil {
		c = mid.blobs()
	}
	type found struct {
		n int
		d D
	}
	var l []found
	for _, q := range b {
		if q.edge || oneAt(a, q, q.x, q.y, 1.2) { // it stands there as before
			continue
		}
		var from []blobOf
		for _, p := range a {
			if p.like(q) && p.far(q.x, q.y) <= float64(last.w)*0.5 && !oneAt(b, p, p.x, p.y, 1.2) {
				from = append(from, p)
			}
		}
		sort.SliceStable(from, func(i, j int) bool { return from[i].far(q.x, q.y) < from[j].far(q.x, q.y) })
		// Of several of one kind each is the one that was halfway there in between.
		for _, p := range from {
			way, ok := p.far(q.x, q.y), false
			if mid == nil {
				ok = way < float64(q.w+q.h)
			} else {
				f := float64(mid.at-first.at) / span
				ok = oneAt(c, q, p.x+(q.x-p.x)*f, p.y+(q.y-p.y)*f, 2+0.2*way)
			}
			if !ok {
				continue
			}
			x, y := (q.x+0.5)*2, (q.y+0.5)*2
			if !inAny(hid, int(x), int(y)) {
				l = append(l, found{q.n, D{"x": math.Round(x) + float64(last.area.X), "y": math.Round(y) + float64(last.area.Y), "w": q.w * 2, "h": q.h * 2, "vx": math.Round((q.x - p.x) * 2000 / span), "vy": math.Round((q.y - p.y) * 2000 / span), "color": []int{q.r, q.g, q.b}}})
			}
			break
		}
	}
	sort.SliceStable(l, func(i, j int) bool { return l[i].n > l[j].n })
	moves := []any{}
	for i, f := range l {
		if i >= 16 {
			break
		}
		moves = append(moves, f.d)
	}
	return D{"ok": true, "moves": moves, "span": int(span)}
}

func (s *Screen) moving(r D) D {
	w := watch
	w.Lock()
	if !w.on {
		w.Unlock()
		fail("no_frame", "no frame yet")
	}
	movers.askedAt = ms()
	s.grab(16)
	if w.err != "" || w.shot == nil || ms()-w.changeAt > 2000 && ms()-w.frameAt > 1500 { // a screen that rests
		w.Unlock()
		return D{"ok": true, "moves": []any{}}
	}
	last, hid := shrunk(w.px(), w.area, ms()), w.hidden(r)
	m := &moversState{kept: append([]*small(nil), movers.kept...)}
	w.Unlock()
	return m.tell(last, hid)
}
