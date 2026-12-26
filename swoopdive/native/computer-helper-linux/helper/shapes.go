package main

import (
	"encoding/base64"
	"math"
	"sort"
)

// What stands on the picture as an area of one color, for a model that cannot see; and the small drawings that stand alone.

// Thing is a box of points that belong together; n counts them.
type Thing struct {
	x0, y0, x1, y1, n int
	at                float64
}

func (b *Thing) X() int              { return (b.x0 + b.x1) / 2 }
func (b *Thing) Y() int              { return (b.y0 + b.y1) / 2 }
func (b *Thing) holds(x, y int) bool { return x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1 }
func (b *Thing) add(x, y int) {
	b.n++
	b.x0, b.x1, b.y0, b.y1 = min(b.x0, x), max(b.x1, x), min(b.y0, y), max(b.y1, y)
}

func offBy(a, b []int) int { return abs(a[0]-b[0]) + abs(a[1]-b[1]) + abs(a[2]-b[2]) }

func mean(px []byte, w, h, x, y, r int) []int {
	a, b, c, n := 0, 0, 0, 0
	for yy := max(0, y-r); yy <= min(h-1, y+r); yy++ {
		for xx := max(0, x-r); xx <= min(w-1, x+r); xx++ {
			o := (yy*w + xx) * 4
			a += int(px[o+2])
			b += int(px[o+1])
			c += int(px[o])
			n++
		}
	}
	n = max(1, n)
	return []int{a / n, b / n, c / n}
}

// things finds the things of one color in a part `a` of a picture that is `w` wide; every `s`th point is looked at, `n`: how many of those they have.
func things(px []byte, w, s int, c []int, a Rect, mask *[]byte) []*Thing {
	gw, gh := a.W/s, a.H/s
	size := gw * gh
	var res []*Thing
	if gw < 1 || gh < 1 {
		return res
	}
	if len(*mask) < size {
		*mask = make([]byte, size)
	} else {
		clear((*mask)[:size])
	}
	m := (*mask)[:size]
	c0, c1, c2 := c[0], c[1], c[2]
	for gy := 0; gy < gh; gy++ {
		o := ((a.Y+gy*s)*w + a.X) * 4
		row := m[gy*gw : (gy+1)*gw]
		for gx := range row {
			if abs(int(px[o+2])-c0)+abs(int(px[o+1])-c1)+abs(int(px[o])-c2) <= 66 {
				row[gx] = 1
			}
			o += s * 4
		}
	}
	var todo []int
	for k := range m {
		if m[k] != 1 {
			continue
		}
		b := &Thing{x0: k % gw, x1: k % gw, y0: k / gw, y1: k / gw}
		m[k] = 2
		todo = append(todo, k)
		for len(todo) > 0 {
			q := todo[len(todo)-1]
			todo = todo[:len(todo)-1]
			x, y := q%gw, q/gw
			b.add(x, y)
			if x > 0 && m[q-1] == 1 {
				m[q-1] = 2
				todo = append(todo, q-1)
			}
			if x+1 < gw && m[q+1] == 1 {
				m[q+1] = 2
				todo = append(todo, q+1)
			}
			if y > 0 && m[q-gw] == 1 {
				m[q-gw] = 2
				todo = append(todo, q-gw)
			}
			if y+1 < gh && m[q+gw] == 1 {
				m[q+gw] = 2
				todo = append(todo, q+gw)
			}
		}
		if b.n >= 4 {
			b.x0, b.x1, b.y0, b.y1 = a.X+b.x0*s, a.X+b.x1*s, a.Y+b.y0*s, a.Y+b.y1*s
			res = append(res, b)
		}
	}
	return res
}

// inks: the colors the words in these places are painted in, when they are colors. The ground is what most of a place looks like, the
// ink what differs from it most. Black, white and gray words say nothing.
func (s *Screen) inks(boxes []any) D {
	w := watch
	w.Lock()
	defer w.Unlock()
	s.ready(16)
	px, aw, ah := w.px(), w.area.W, w.area.H
	res := []any{}
	for _, o := range boxes {
		d := rectOf(o)
		q := Rect{d.X - w.area.X, d.Y - w.area.Y, d.W, d.H}.Cut(Rect{0, 0, aw, ah})
		if obj(o) == nil || q.W < 6 || q.H < 6 {
			res = append(res, nil)
			continue
		}
		sx, sy, top, most := max(1, q.W/90), max(1, q.H/24), 0, 0
		var dots [][3]int
		many := map[int]int{}
		for y := q.Y; y < q.B(); y += sy {
			for x := q.X; x < q.R(); x += sx {
				i := (y*aw + x) * 4
				c := [3]int{int(px[i+2]), int(px[i+1]), int(px[i])}
				k := c[0]>>4<<8 | c[1]>>4<<4 | c[2]>>4
				many[k]++
				if many[k] > most {
					most, top = many[k], k
				}
				dots = append(dots, c)
			}
		}
		g := []int{(top>>8)*16 + 8, (top>>4&15)*16 + 8, (top&15)*16 + 8}
		far := 0
		for i := range dots {
			far = max(far, offBy(dots[i][:], g))
		}
		if far <= 90 {
			res = append(res, nil)
			continue
		}
		var r [3]int
		m := 0
		for i := range dots {
			if offBy(dots[i][:], g)*5 >= far*4 {
				for j := range r {
					r[j] += dots[i][j]
				}
				m++
			}
		}
		for j := range r {
			r[j] /= m
		}
		if max(r[0], r[1], r[2])-min(r[0], r[1], r[2]) >= 60 {
			res = append(res, r)
		} else {
			res = append(res, nil)
		}
	}
	return D{"ok": true, "inks": res}
}

type sized struct {
	n int
	d D
	r Rect
}

func (s *Screen) shapes(all, marks bool, part D) D { // all: also the ground that things stand on; marks: also small drawings that stand alone; part: only what lies in this part of the screen
	w := watch
	// Only the copy is made under the lock: while it is gone through new pictures come, and what changes meanwhile is noticed.
	w.Lock()
	locked := true
	defer func() {
		if locked {
			w.Unlock()
		}
	}()
	s.ready(16)
	px, line, aw, ah, ax, ay := w.px(), w.area.W, w.area.W, w.area.H, w.area.X, w.area.Y
	if part != nil {
		x0, y0 := max(ax, int(num(part, "x", 0))), max(ay, int(num(part, "y", 0)))
		x1, y1 := min(ax+aw, int(num(part, "x", 0)+num(part, "w", 0))), min(ay+ah, int(num(part, "y", 0)+num(part, "h", 0)))
		if x1-x0 >= 40 && y1-y0 >= 40 {
			px, aw, ah, ax, ay = px[((y0-ay)*line+x0-ax)*4:], x1-x0, y1-y0, x0, y0
		}
	}
	st := max(1, aw/1100)
	gw, gh := aw/st, ah/st
	m := make([]int32, gw*gh)
	for y := 0; y < gh; y++ {
		for x := 0; x < gw; x++ {
			o := (y*st*line + x*st) * 4
			m[y*gw+x] = int32(px[o+2])<<16 | int32(px[o+1])<<8 | int32(px[o])
		}
	}
	frame, unit := w.frames, s.unit()/float64(st)
	hid := &veilState{places: append([]Rect(nil), veil.places...)} // the windows that stay hidden, as they stood in this very picture
	w.Unlock()
	locked = false
	var bent []band
	var found []sized
	var sizes []int // how large each area is; what was seen carries the number of its area, below zero
	todo := make([]int32, 0, 4096)
	ab := func(v int32) int32 {
		if v < 0 {
			return -v
		}
		return v
	}
	for k := range m {
		if m[k] < 0 {
			continue
		}
		r, g, b := m[k]>>16, (m[k]>>8)&255, m[k]&255
		x0, y0 := k%gw, k/gw
		x1, y1, n, part := x0, y0, 0, int32(-1-len(sizes))
		m[k] = part
		todo = append(todo, int32(k))
		for len(todo) > 0 {
			q := int(todo[len(todo)-1])
			todo = todo[:len(todo)-1]
			x, y := q%gw, q/gw
			n++
			x0, x1, y0, y1 = min(x0, x), max(x1, x), min(y0, y), max(y1, y)
			try := func(o int) {
				if v := m[o]; v >= 0 && ab(v>>16-r)+ab((v>>8)&255-g)+ab(v&255-b) <= 48 {
					m[o] = part
					todo = append(todo, int32(o))
				}
			}
			if x > 0 {
				try(q - 1)
			}
			if x+1 < gw {
				try(q + 1)
			}
			if y > 0 {
				try(q - gw)
			}
			if y+1 < gh {
				try(q + gw)
			}
		}
		sizes = append(sizes, n)
		bw, bh := (x1-x0+1)*st, (y1-y0+1)*st
		fill := float64(n) / float64((x1-x0+1)*(y1-y0+1))
		if marks && fill < 0.72 && float64(n) >= 1200*unit*unit && n <= len(m)/5 && float64(max(x1-x0, y1-y0)) >= 90*unit {
			bent = append(bent, band{part, n, x0, y0, x1, y1, []int32{r, g, b}})
		}
		if n < 24 || bw < 9 || bh < 9 || fill < 0.4 || (!all && n > len(m)/5) {
			continue
		}
		q := Rect{ax + x0*st, ay + y0*st, bw, bh}
		found = append(found, sized{n, D{"x": q.X, "y": q.Y, "w": q.W, "h": q.H, "fill": math.Round(fill*100) / 100, "color": []int32{r, g, b}}, q})
	}
	sort.SliceStable(found, func(i, j int) bool { return found[i].n > found[j].n })
	res := []D{}
	for i, f := range found {
		if i < 700 && !(len(hid.places) > 0 && hid.holds(f.r)) {
			res = append(res, f.d)
		}
	}
	said := D{"ok": true, "frameId": frame, "shapes": res}
	if !marks {
		return said
	}
	bands := []D{}
	for _, d := range rowsOf(m, gw, bent, Rect{ax, ay, aw, ah}, st, unit) {
		if !(len(hid.places) > 0 && hid.holds(Rect{d["x"].(int), d["y"].(int), d["w"].(int), d["h"].(int)})) {
			bands = append(bands, d)
		}
	}
	if len(bands) > 0 {
		said["bands"] = bands
	}
	alone := []D{}
	for _, b := range marksOn(m, sizes, gw, gh, unit) {
		q := Rect{ax + b.x0*st, ay + b.y0*st, (b.x1 - b.x0 + 1) * st, (b.y1 - b.y0 + 1) * st}
		if !(len(hid.places) > 0 && hid.holds(q)) {
			alone = append(alone, D{"x": q.X, "y": q.Y, "w": q.W, "h": q.H})
		}
	}
	said["marks"] = alone
	return said
}

// band is an area whose box says little about it, because it is long and bends.
type band struct {
	area              int32
	n, x0, y0, x1, y1 int
	color             []int32
}

// rowsOf tells such areas as rows, one for every few points: from, to, from, to. What each is, a way between walls or only the frame of a
// window, is worked out in ways.js, the same for every computer.
func rowsOf(m []int32, gw int, bent []band, at Rect, st int, unit float64) []D {
	sort.SliceStable(bent, func(i, j int) bool { return bent[i].n > bent[j].n })
	step := max(1, int(math.Round(3*unit)))
	res := []D{}
	for i, a := range bent {
		if i >= 6 {
			break
		}
		rows, cuts := [][]int{}, 0
		for y := a.y0; y <= a.y1; y += step {
			row, on := []int{}, false
			for x := a.x0; x <= a.x1+1; x++ {
				if here := x <= a.x1 && m[y*gw+x] == a.area; here != on {
					row = append(row, at.X+x*st)
					on = here
				}
			}
			cuts += len(row)
			rows = append(rows, row)
		}
		if cuts <= len(rows)*12 {
			res = append(res, D{"x": at.X + a.x0*st, "y": at.Y + a.y0*st, "w": (a.x1 - a.x0 + 1) * st, "h": (a.y1 - a.y0 + 1) * st, "color": a.color, "step": step * st, "rows": rows})
		}
	}
	return res
}

// marksOn finds small drawings that stand alone, an icon of thin lines for example. Whatever is no large even ground is drawn on it, and
// what lies close together is one drawing. A word is none: its letters follow each other closely.
// `m`: for each point the number of its area, below zero. `unit`: how many points of this grid make one point of the screen at 100 %.
func marksOn(m []int32, sizes []int, gw, gh int, unit float64) []*Thing {
	ground, r := int(500*unit*unit), max(1, round(1.6*unit))
	var all, res []*Thing
	for k := range m {
		if m[k] < 0 && sizes[-1-m[k]] < ground {
			m[k] = 1
		} else {
			m[k] = 0
		}
	}
	var todo []int
	for k := range m {
		if m[k] != 1 {
			continue
		}
		b := &Thing{x0: k % gw, x1: k % gw, y0: k / gw, y1: k / gw}
		m[k] = 2
		todo = append(todo, k)
		for len(todo) > 0 {
			q := todo[len(todo)-1]
			todo = todo[:len(todo)-1]
			x, y := q%gw, q/gw
			b.add(x, y)
			for yy := max(0, y-r); yy <= min(gh-1, y+r); yy++ {
				for xx := max(0, x-r); xx <= min(gw-1, x+r); xx++ {
					if o := yy*gw + xx; m[o] == 1 {
						m[o] = 2
						todo = append(todo, o)
					}
				}
			}
		}
		if b.n >= 3 {
			all = append(all, b)
		}
	}
	// Sorted from left to right, so that each one is compared only with what can be near it.
	sort.SliceStable(all, func(i, j int) bool {
		if all[i].x0 != all[j].x0 {
			return all[i].x0 < all[j].x0
		}
		return all[i].y0 < all[j].y0
	})
	most := 48 * unit
	var wide, part, free []*Thing
	for _, b := range all {
		if float64(b.x1-b.x0+1) > most {
			wide = append(wide, b)
		} else {
			part = append(part, b)
		}
	}
	first := func(l []*Thing, x float64) int {
		return sort.Search(len(l), func(i int) bool { return float64(l[i].x0) >= x })
	}
	for _, b := range part {
		if float64(b.y1-b.y0+1) > most {
			continue
		}
		word := false
		for _, o := range wide {
			if word = letters(b, o, unit); word {
				break
			}
		}
		for k := first(part, float64(b.x0)-most-5*unit); !word && k < len(part) && float64(part[k].x0) <= float64(b.x1)+5*unit; k++ {
			word = letters(b, part[k], unit)
		}
		if !word {
			free = append(free, b)
		}
	}
	used := map[*Thing]bool{}
	for _, a := range free {
		if used[a] {
			continue
		}
		u := &Thing{x0: a.x0, y0: a.y0, x1: a.x1, y1: a.y1, n: a.n}
		mine := map[*Thing]bool{a: true}
		order := []*Thing{a}
		for more := true; more; {
			more = false
			to := float64(u.x1) + 4*unit
			for k := first(free, float64(u.x0)-most-4*unit); k < len(free) && float64(free[k].x0) <= to; k++ {
				o := free[k]
				if used[o] || mine[o] || float64(max(o.x0-u.x1, u.x0-o.x1)-1) >= 3.5*unit || float64(max(o.y0-u.y1, u.y0-o.y1)-1) >= 3.5*unit {
					continue
				}
				x0, y0, x1, y1 := min(u.x0, o.x0), min(u.y0, o.y0), max(u.x1, o.x1), max(u.y1, o.y1)
				if float64(max(x1-x0, y1-y0)+1) > 32*unit {
					continue
				}
				u.x0, u.y0, u.x1, u.y1 = x0, y0, x1, y1
				u.n += o.n
				mine[o] = true
				order = append(order, o)
				more = true
			}
		}
		if fitsMark(u, unit) {
			res = append(res, u)
			for _, o := range order {
				used[o] = true
			}
		} else {
			for _, o := range order {
				if fitsMark(o, unit) {
					res = append(res, o)
					used[o] = true
				}
			}
		}
	}
	// Three small dots of one size in a row are one drawing as well.
	var tiny []*Thing
	for _, b := range all {
		bw, bh := b.x1-b.x0+1, b.y1-b.y0+1
		if float64(max(bw, bh)) <= 6*unit && abs(bw-bh) <= 2 && !used[b] {
			tiny = append(tiny, b)
		}
	}
	for _, down := range []bool{false, true} {
		for _, a := range tiny {
			if nextTo(tiny, a, down, -1, unit) != nil {
				continue
			}
			b := nextTo(tiny, a, down, 1, unit)
			if b == nil {
				continue
			}
			c := nextTo(tiny, b, down, 1, unit)
			if c == nil || nextTo(tiny, c, down, 1, unit) != nil {
				continue
			}
			gap := c.x0 - 2*b.x0 + a.x0
			if down {
				gap = c.y0 - 2*b.y0 + a.y0
			}
			if abs(gap) > 1 || nextTo(tiny, b, !down, -1, unit) != nil || nextTo(tiny, b, !down, 1, unit) != nil {
				continue // two rows of dots are a handle to drag by, not "more"
			}
			res = append(res, &Thing{x0: min(a.x0, c.x0), y0: min(a.y0, c.y0), x1: max(a.x1, c.x1), y1: max(a.y1, c.y1), n: 3})
		}
	}
	return res[:min(len(res), 200)]
}

func fitsMark(b *Thing, unit float64) bool {
	bw, bh := float64(b.x1-b.x0+1), float64(b.y1-b.y0+1)
	along := math.Max(bw, bh)
	return along >= 9*unit && along <= 48*unit && math.Min(bw, bh) >= along*0.42
}

// letters: do these two follow each other as letters do? What lies one above the other, or one in the other, is no word but one drawing.
func letters(b, o *Thing, unit float64) bool {
	oh, bh := float64(o.y1-o.y0+1), float64(b.y1-b.y0+1)
	return o != b && oh >= bh*0.35 && oh <= bh*2 && math.Max(oh, bh) >= 5*unit && float64(min(o.y1, b.y1)-max(o.y0, b.y0)+1) > math.Min(oh, bh)*0.5 &&
		float64(max(o.x0-b.x1, b.x0-o.x1)-1) < 4.5*unit && float64(min(o.x1, b.x1)-max(o.x0, b.x0)+1) <= float64(min(o.x1-o.x0+1, b.x1-b.x0+1))*0.3
}

// nextTo is the nearest dot of the same size in the same row, or, going down, in the same column.
func nextTo(tiny []*Thing, a *Thing, down bool, way int, unit float64) *Thing {
	var best *Thing
	least := math.MaxInt
	for _, o := range tiny {
		d, side := (o.x0-a.x0)*way, abs(o.y0-a.y0)
		if down {
			d, side = (o.y0-a.y0)*way, abs(o.x0-a.x0)
		}
		if d <= 0 || float64(d) > 9*unit || d >= least || side > 1 || abs((o.x1-o.x0)-(a.x1-a.x0)) > 1 || abs((o.y1-o.y0)-(a.y1-a.y0)) > 1 {
			continue
		}
		least, best = d, o
	}
	return best
}

// cuts: small parts of the picture, each at most 64 points on a side, for the recogniser of icons in SwoopDive's own process on this
// computer. Red, green, blue; with the place that was really cut out.
func (s *Screen) cuts(boxes []any) D {
	w := watch
	w.Lock()
	defer w.Unlock()
	s.ready(300) // the picture the drawings were found on, not a new one
	px, aw, ah := w.px(), w.area.W, w.area.H
	res := []any{}
	for _, one := range boxes {
		if len(res) >= 64 {
			break
		}
		d := rectOf(one)
		q := Rect{d.X - w.area.X, d.Y - w.area.Y, d.W, d.H}.Cut(Rect{0, 0, aw, ah})
		if obj(one) == nil || q.W < 8 || q.H < 8 || veil.touches(Rect{w.area.X + q.X, w.area.Y + q.Y, q.W, q.H}) {
			res = append(res, nil)
			continue
		}
		st := (max(q.W, q.H) + 63) / 64
		cw, ch, n := q.W/st, q.H/st, st*st
		if cw < 4 || ch < 4 {
			res = append(res, nil)
			continue
		}
		out := make([]byte, cw*ch*3)
		for y := 0; y < ch; y++ {
			for x := 0; x < cw; x++ {
				c0, c1, c2 := 0, 0, 0
				for yy := 0; yy < st; yy++ {
					for xx := 0; xx < st; xx++ {
						o := ((q.Y+y*st+yy)*aw + q.X + x*st + xx) * 4
						c0 += int(px[o+2])
						c1 += int(px[o+1])
						c2 += int(px[o])
					}
				}
				i := (y*cw + x) * 3
				out[i], out[i+1], out[i+2] = byte((c0+n/2)/n), byte((c1+n/2)/n), byte((c2+n/2)/n)
			}
		}
		res = append(res, D{"x": w.area.X + q.X, "y": w.area.Y + q.Y, "w": cw * st, "h": ch * st, "pw": cw, "ph": ch, "px": base64.StdEncoding.EncodeToString(out)})
	}
	return D{"ok": true, "cuts": res}
}
