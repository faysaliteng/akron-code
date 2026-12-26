package main

import "sort"

// Between two looks of the AI the screen goes on: a light goes on and off, a color stands there for a second. Each small cell of the
// screen remembers when it changed last, so when something changes it is known how long that which stood there had stood. `diary` tells
// what came and went since the last screen that was told, oldest first, with the words that stood there (names.go). In memory only, for a
// moment only; everything here is under the lock of `watch`.

type came struct {
	x0, y0, x1, y1 int
	began, ended   int64
	color          []int
	told           bool
}
type diaryState struct {
	on             bool
	cells, old     []byte
	last           []int64
	gw, gh, pw, ph int
	since          int64
	events         []came
	home           Rect // the window it is about, in points of the picture
}

var diary = &diaryState{}

const short = 120 // what stands for less than that is a movement, nothing that came and went

func (d *diaryState) forget(t int64) {
	if d.on {
		d.cells, d.old = nil, nil
		d.clear(t)
	}
}
func (d *diaryState) clear(t int64) {
	d.events, d.since = nil, t
	names.forget()
	for i := range d.last {
		d.last[i] = t
	}
}
func (d *diaryState) off() { *d = diaryState{}; names.forget() }

// groundOf is what most of a box looks like.
func groundOf(px []byte, stride, x0, y0, x1, y1 int) []int {
	many := map[int]*[4]int{}
	sx, sy := max(1, (x1-x0)/24), max(1, (y1-y0)/16)
	var top *[4]int
	for y := y0; y <= y1; y += sy {
		for x := x0; x <= x1; x += sx {
			c := px[y*stride+x*4:]
			k := int(c[2]>>5)<<6 | int(c[1]>>5)<<3 | int(c[0]>>5)
			m := many[k]
			if m == nil {
				m = &[4]int{}
				many[k] = m
			}
			m[0]++
			m[1] += int(c[2])
			m[2] += int(c[1])
			m[3] += int(c[0])
			if top == nil || m[0] > top[0] {
				top = m
			}
		}
	}
	if top == nil {
		return []int{0, 0, 0}
	}
	return []int{top[1] / top[0], top[2] / top[0], top[3] / top[0]}
}

// see is called for each picture that is different from the one before.
func (d *diaryState) see(px []byte, w, h int, t int64) {
	c := max(8, w/120)
	nw, nh, stride, q := w/c, h/c, w*4, max(1, c/4)
	if nw < 4 || nh < 4 {
		return
	}
	now := make([]byte, nw*nh*3)
	for gy := 0; gy < nh; gy++ {
		for gx := 0; gx < nw; gx++ {
			r, g, b, n := 0, 0, 0, 0
			for y := gy*c + q/2; y < (gy+1)*c; y += q {
				for x := gx*c + q/2; x < (gx+1)*c; x += q {
					o := y*stride + x*4
					b += int(px[o])
					g += int(px[o+1])
					r += int(px[o+2])
					n++
				}
			}
			k := (gy*nw + gx) * 3
			now[k], now[k+1], now[k+2] = byte(r/n), byte(g/n), byte(b/n)
		}
	}
	same := d.cells != nil && d.pw == w && d.ph == h && len(d.old) == stride*h
	was := d.cells
	d.cells, d.gw, d.gh, d.pw, d.ph = now, nw, nh, w, h
	if !same {
		d.last = make([]int64, nw*nh)
		d.clear(t)
	} else {
		d.compare(px, was, now, w, h, c, t)
	}
	if len(d.old) != stride*h {
		d.old = make([]byte, stride*h)
	}
	copy(d.old, px)
}

func (d *diaryState) compare(px, was, now []byte, w, h, c int, t int64) {
	gw, gh := d.gw, d.gh
	mark := make([]bool, gw*gh)
	some := 0
	for k := range mark {
		j := k * 3
		if abs(int(was[j])-int(now[j]))+abs(int(was[j+1])-int(now[j+1]))+abs(int(was[j+2])-int(now[j+2])) > 24 {
			mark[k] = true
			some++
		}
	}
	if some == 0 {
		return
	}
	there, room := 0, 0
	for y := max(0, d.home.Y/c); y < min(gh, d.home.B()/c); y++ {
		for x := max(0, d.home.X/c); x < min(gw, d.home.R()/c); x++ {
			room++
			if mark[y*gw+x] {
				there++
			}
		}
	}
	if some*3 > len(mark) || (room > 0 && there*5 > room*2) { // another page: what was before belongs to that one
		d.clear(t)
		return
	}
	var todo []int
	found := 0
	for k := range mark {
		if !mark[k] {
			continue
		}
		b := &Thing{x0: gw, y0: gh}
		var times []int64
		mark[k] = false
		todo = append(todo, k)
		for len(todo) > 0 {
			i := todo[len(todo)-1]
			todo = todo[:len(todo)-1]
			x, y := i%gw, i/gw
			b.add(x, y)
			times = append(times, d.last[i])
			d.last[i] = t
			for dy := -1; dy <= 1; dy++ {
				for dx := -2; dx <= 2; dx++ {
					if xx, yy := x+dx, y+dy; xx >= 0 && yy >= 0 && xx < gw && yy < gh && mark[yy*gw+xx] {
						mark[yy*gw+xx] = false
						todo = append(todo, yy*gw+xx)
					}
				}
			}
		}
		sort.Slice(times, func(i, j int) bool { return times[i] < times[j] })
		stood := times[len(times)/2]
		found++
		if box := (Rect{b.x0 * c, b.y0 * c, (b.x1 - b.x0 + 1) * c, (b.y1 - b.y0 + 1) * c}); found <= 60 && area(box)*8 < w*h && (d.home.W <= 0 || d.home.Hits(box)) {
			if box.X, box.Y = box.X+watch.area.X, box.Y+watch.area.Y; !veil.touches(box) {
				names.want(box, t)
			}
		}
		if found <= 60 && t-stood >= short {
			d.note(px, w, max(0, b.x0*c-2), max(0, b.y0*c-2), min(w-1, (b.x1+1)*c+1), min(h-1, (b.y1+1)*c+1), stood, t)
		}
	}
}

func (d *diaryState) note(px []byte, w, a0, b0, a1, b1 int, began, t int64) {
	told := began < d.since
	if told && t-began > 5000 { // it stood on the screen that was told: only of use where one light follows the other
		return
	}
	x0, x1, y0, y1, s, stride := a1, a0, b1, b0, 1, w*4
	if (a1-a0)*(b1-b0) > 60000 {
		s = 3
	}
	for y := b0; y <= b1; y += s { // exactly where it changed: the caret that blinks in a field is thinner than any sign
		for x := a0; x <= a1; x += s {
			o := y*stride + x*4
			if abs(int(px[o])-int(d.old[o]))+abs(int(px[o+1])-int(d.old[o+1]))+abs(int(px[o+2])-int(d.old[o+2])) > 60 {
				x0, x1, y0, y1 = min(x0, x), max(x1, x), min(y0, y), max(y1, y)
			}
		}
	}
	if x1-x0 < 5 || y1-y0 < 5 || veil.touches(Rect{watch.area.X + x0 - 4, watch.area.Y + y0 - 4, x1 - x0 + 8, y1 - y0 + 8}) {
		return
	}
	d.events = append(d.events, came{x0, y0, x1, y1, began, t, groundOf(d.old, stride, x0, y0, x1, y1), told})
	if len(d.events) > 200 {
		d.events = d.events[len(d.events)-200:]
	}
}

// tell: `mark`: this screen is told now; what comes and goes from here on belongs to the next one. `ago`: so many ms ago its reading began.
func (d *diaryState) tell(r D) D {
	w := watch
	w.Lock()
	defer w.Unlock()
	res := []D{}
	t := ms()
	if !w.on || w.shot == nil {
		return D{"ok": true, "events": res}
	}
	about := rectOf(r["area"])
	if about.W > 0 {
		d.home = Rect{about.X - w.area.X, about.Y - w.area.Y, about.W, about.H}
	}
	if !d.on {
		d.on, d.cells = true, nil
		if w.err == "" {
			d.see(w.px(), w.area.W, w.area.H, t)
		}
		return D{"ok": true, "events": res}
	}
	var masks []Rect
	for _, m := range list(r["mask"]) {
		masks = append(masks, rectOf(m))
	}
	if d.old != nil {
	next:
		for _, e := range d.events {
			b := Rect{w.area.X + e.x0, w.area.Y + e.y0, e.x1 - e.x0, e.y1 - e.y0}
			for _, m := range masks {
				if m.Hits(b) {
					continue next
				}
			}
			if about.W > 0 && !about.Has(b.X+b.W/2, b.Y+b.H/2) {
				continue
			}
			o := D{"x": b.X, "y": b.Y, "w": b.W, "h": b.H, "ms": e.ended - e.began, "ago": t - e.ended, "color": e.color, "now": groundOf(d.old, d.pw*4, e.x0, e.y0, min(d.pw-1, e.x1), min(d.ph-1, e.y1))}
			if e.told {
				o["told"] = true
			}
			res = append(res, o)
		}
	}
	now := int64(0)
	if yes(r, "mark") {
		now = t - int64(clamp(num(r, "ago", 0), 0, 3000))
	}
	if d.old != nil {
	words:
		for _, e := range names.gone(d.since, now) {
			b, q := e.at, e.at.Cut(w.area)
			for _, m := range masks {
				if m.Hits(b) {
					continue words
				}
			}
			if q.W < 1 || q.H < 1 || about.W > 0 && !about.over(b) {
				continue
			}
			ground := groundOf(d.old, d.pw*4, q.X-w.area.X, q.Y-w.area.Y, min(d.pw, q.R()-w.area.X)-1, min(d.ph, q.B()-w.area.Y)-1)
			o := D{"x": b.X, "y": b.Y, "w": b.W, "h": b.H, "ms": e.over - e.first, "ago": max(0, t-e.over), "color": ground, "now": ground, "text": e.said}
			if e.told {
				o["told"] = true
			}
			res = append(res, o)
		}
	}
	if len(res) > 80 {
		res = res[len(res)-80:]
	}
	if now > 0 {
		d.events, d.since = nil, now
	}
	return D{"ok": true, "events": res}
}
