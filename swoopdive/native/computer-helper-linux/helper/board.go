package main

import "math"

// What SwoopDive draws on top of the screen. src/drawing.js makes strokes and words of it; here they become one picture, as large as
// they need, and the place where it lies.

// blot lays one shape on the picture: `at` says how much of each point it covers, only the points near its lines are looked at.
type blot struct {
	c  *canvas
	at []float32
}

func (b *blot) line(p [][2]float64, width float64) {
	for i := 1; i < len(p); i++ {
		u, v := p[i-1], p[i]
		r := width/2 + 1
		for y := max(0, int(math.Min(u[1], v[1])-r)); y <= min(b.c.H-1, int(math.Max(u[1], v[1])+r)); y++ {
			for x := max(0, int(math.Min(u[0], v[0])-r)); x <= min(b.c.W-1, int(math.Max(u[0], v[0])+r)); x++ {
				if k := float32(cover(toLine(float64(x)+0.5, float64(y)+0.5, u, v) - width/2)); k > b.at[y*b.c.W+x] {
					b.at[y*b.c.W+x] = k
				}
			}
		}
	}
}

func (b *blot) lay(k color, a float64) {
	for i, v := range b.at {
		if v > 0 {
			b.c.put(i%b.c.W, i/b.c.W, k, a*float64(v))
			b.at[i] = 0
		}
	}
}

// over lays a small picture on a large one.
func (c *canvas) over(o *canvas, px, py int) {
	for y := 0; y < o.H; y++ {
		for x := 0; x < o.W; x++ {
			if p := o.Px[(y*o.W+x)*4:]; p[3] > 0 && x+px >= 0 && y+py >= 0 && x+px < c.W && y+py < c.H {
				q := c.Px[((y+py)*c.W+x+px)*4:]
				for i := 0; i < 4; i++ {
					q[i] = byte(min(255, int(p[i])+int(q[i])*(255-int(p[3]))/255))
				}
			}
		}
	}
}

// label is a dark plate with words on it and an edge in the color of the drawing.
func label(words []string, middle bool, k color, ui float64) *canvas {
	size, high, wide := 15*ui, 20*ui, 0.0
	for _, w := range words {
		wide = math.Max(wide, widthOf(faceFor(w, size, true), w))
	}
	c := newCanvas(int(math.Ceil(wide+22*ui)), int(math.Ceil(float64(len(words))*high+12*ui)))
	r, w, h := 9*ui, float64(c.W), float64(c.H)
	plate := func(x, y float64) float64 {
		dx, dy := math.Abs(x-w/2)-(w/2-1-r), math.Abs(y-h/2)-(h/2-1-r)
		return math.Hypot(math.Max(dx, 0), math.Max(dy, 0)) + math.Min(math.Max(dx, dy), 0) - r
	}
	c.paint(plate, plain(color{8, 18, 36}), 235.0/255)
	c.paint(func(x, y float64) float64 { return math.Abs(plate(x, y)+0.75*ui) - 0.75*ui }, plain(k), 1)
	for i, t := range words {
		f := faceFor(t, size, true)
		row := newCanvas(c.W, int(math.Ceil(high)))
		x := 11 * ui
		if middle {
			x = (w - widthOf(f, t)) / 2
		}
		row.words(f, t, x, white, 1)
		c.over(row, 0, int(6*ui+float64(i)*high))
	}
	return c
}

func drawingPicture(shapes []any, ui float64, soft bool, screens []Rect) (*canvas, int, int) {
	type piece struct {
		lines   [][][2]float64
		k       color
		w, full float64
		words   *canvas
		x, y    float64
	}
	var all []piece
	x0, y0, x1, y1 := math.MaxFloat64, math.MaxFloat64, -math.MaxFloat64, -math.MaxFloat64
	grow := func(a, b, c, d float64) {
		x0, y0, x1, y1 = math.Min(x0, a), math.Min(y0, b), math.Max(x1, c), math.Max(y1, d)
	}
	for _, v := range shapes {
		s, ok := v.(map[string]any)
		if !ok {
			continue
		}
		p := piece{k: color{255, 59, 48}, w: numOf(s["w"], 4), full: numOf(s["f"], 0)}
		if c := list(s["c"]); len(c) > 2 {
			p.k = color{numOf(c[0], 0), numOf(c[1], 0), numOf(c[2], 0)}
		}
		if t := list(s["t"]); len(t) > 0 {
			var words []string
			for _, w := range t {
				l, _ := w.(string)
				words = append(words, l)
			}
			middle := s["a"] == "c"
			p.words = label(words, middle, p.k, ui)
			p.x, p.y = numOf(s["x"], 0), numOf(s["y"], 0)
			on := screens[0]
			for _, m := range screens {
				if p.x >= float64(m.X) && p.y >= float64(m.Y) && p.x < float64(m.X+m.W) && p.y < float64(m.Y+m.H) {
					on = m
				}
			}
			w, h := float64(p.words.W), float64(p.words.H)
			if middle {
				p.x, p.y = p.x-w/2, p.y-h/2
			}
			p.x = math.Round(math.Max(float64(on.X)+4, math.Min(p.x, float64(on.X+on.W)-w-4)))
			p.y = math.Round(math.Max(float64(on.Y)+4, math.Min(p.y, float64(on.Y+on.H)-h-4)))
			grow(p.x, p.y, p.x+w, p.y+h)
		}
		for _, l := range list(s["l"]) {
			var line [][2]float64
			for _, q := range list(l) {
				if q := list(q); len(q) > 1 {
					x, y, e := numOf(q[0], 0), numOf(q[1], 0), p.w/2+4*ui
					line = append(line, [2]float64{x, y})
					grow(x-e, y-e, x+e, y+e)
				}
			}
			if len(line) > 1 {
				p.lines = append(p.lines, line)
			}
		}
		all = append(all, p)
	}
	left, top, right, bottom := math.MaxInt32, math.MaxInt32, math.MinInt32, math.MinInt32
	for _, m := range screens {
		left, top, right, bottom = min(left, m.X), min(top, m.Y), max(right, m.X+m.W), max(bottom, m.Y+m.H)
	}
	if x0 > x1 {
		return nil, 0, 0
	}
	left, top, right, bottom = max(left, int(math.Floor(x0))), max(top, int(math.Floor(y0))), min(right, int(math.Ceil(x1))), min(bottom, int(math.Ceil(y1)))
	if right-left < 2 || bottom-top < 2 {
		return nil, 0, 0
	}
	c := newCanvas(right-left, bottom-top)
	b := &blot{c, make([]float32, c.W*c.H)}
	for _, p := range all {
		for _, l := range p.lines {
			for i := range l {
				l[i][0], l[i][1] = l[i][0]-float64(left), l[i][1]-float64(top)
			}
		}
		if p.full > 0 && soft {
			for _, l := range p.lines {
				c.paint(polygon(l), plain(p.k), p.full)
			}
		} else if p.full > 0 {
			p.w = 3 * ui // without half-clear points a frame stands for the light mark
		}
		if p.w > 0 {
			if soft {
				for _, l := range p.lines {
					b.line(l, p.w+3*ui)
				}
				b.lay(color{0, 0, 0}, 0.38)
			}
			for _, l := range p.lines {
				b.line(l, p.w)
			}
			b.lay(p.k, 1)
		}
		if p.words != nil {
			c.over(p.words, int(p.x)-left, int(p.y)-top)
		}
	}
	return c, left, top
}
