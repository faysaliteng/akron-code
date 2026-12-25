package main

import (
	"image"
	"math"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"time"

	"golang.org/x/image/font"
	"golang.org/x/image/font/gofont/gomedium"
	"golang.org/x/image/font/gofont/goregular"
	"golang.org/x/image/font/opentype"
	"golang.org/x/image/font/sfnt"
	"golang.org/x/image/math/fixed"
)

// The few shapes SwoopDive draws on the screen by itself: its sign, its pointer, the wave of a click. Every edge is smooth because each
// point knows how far it is from the line.

type color struct{ r, g, b float64 }

var teal, deep, white = color{0x1a, 0xcc, 0xb8}, color{0x08, 0x2e, 0x6b}, color{255, 255, 255}

// canvas is a picture with a clear ground: blue, green, red, how much covers; the colors already multiplied by that.
type canvas struct {
	W, H int
	Px   []byte
}

func newCanvas(w, h int) *canvas { return &canvas{w, h, make([]byte, w*h*4)} }

func (c *canvas) put(x, y int, k color, a float64) {
	if a <= 0 || x < 0 || y < 0 || x >= c.W || y >= c.H {
		return
	}
	a = math.Min(1, a)
	p := c.Px[(y*c.W+x)*4:]
	p[0] = byte(math.Min(255, k.b*a+float64(p[0])*(1-a)+0.5))
	p[1] = byte(math.Min(255, k.g*a+float64(p[1])*(1-a)+0.5))
	p[2] = byte(math.Min(255, k.r*a+float64(p[2])*(1-a)+0.5))
	p[3] = byte(math.Min(255, 255*a+float64(p[3])*(1-a)+0.5))
}

func cover(d float64) float64 { return clamp(0.5-d, 0, 1) }

// paint colors every point by its distance from a shape: below zero is inside.
func (c *canvas) paint(dist func(x, y float64) float64, fill func(x, y float64) color, a float64) {
	for y := 0; y < c.H; y++ {
		for x := 0; x < c.W; x++ {
			fx, fy := float64(x)+0.5, float64(y)+0.5
			if v := cover(dist(fx, fy)); v > 0 {
				c.put(x, y, fill(fx, fy), v*a)
			}
		}
	}
}

func plain(k color) func(x, y float64) color { return func(float64, float64) color { return k } }
func water(top, bottom float64) func(x, y float64) color {
	return func(_, y float64) color {
		t := clamp((y-top)/(bottom-top), 0, 1)
		return color{teal.r + (deep.r-teal.r)*t, teal.g + (deep.g-teal.g)*t, teal.b + (deep.b-teal.b)*t}
	}
}

func toLine(x, y float64, a, b [2]float64) float64 {
	dx, dy := b[0]-a[0], b[1]-a[1]
	t := 0.0
	if l := dx*dx + dy*dy; l > 0 {
		t = clamp(((x-a[0])*dx+(y-a[1])*dy)/l, 0, 1)
	}
	return math.Hypot(x-a[0]-t*dx, y-a[1]-t*dy)
}
func stroke2(pts [][2]float64, width float64) func(x, y float64) float64 {
	return func(x, y float64) float64 {
		d := math.MaxFloat64
		for i := 1; i < len(pts); i++ {
			d = math.Min(d, toLine(x, y, pts[i-1], pts[i]))
		}
		return d - width/2
	}
}
func polygon(pts [][2]float64) func(x, y float64) float64 {
	return func(x, y float64) float64 {
		d, in := math.MaxFloat64, false
		for i, j := 0, len(pts)-1; i < len(pts); j, i = i, i+1 {
			a, b := pts[i], pts[j]
			d = math.Min(d, toLine(x, y, a, b))
			if (a[1] > y) != (b[1] > y) && x < (b[0]-a[0])*(y-a[1])/(b[1]-a[1])+a[0] {
				in = !in
			}
		}
		if in {
			return -d
		}
		return d
	}
}

// bezier makes points of curves that follow each other: four points for the first, three more for each one after it.
func bezier(p ...[2]float64) [][2]float64 {
	res := [][2]float64{p[0]}
	for i := 0; i+3 < len(p); i += 3 {
		for k := 1; k <= 10; k++ {
			t := float64(k) / 10
			u := 1 - t
			var q [2]float64
			for j := range q {
				q[j] = u*u*u*p[i][j] + 3*u*u*t*p[i+1][j] + 3*u*t*t*p[i+2][j] + t*t*t*p[i+3][j]
			}
			res = append(res, q)
		}
	}
	return res
}

// arrow is the pointer: an arrow of deep water with a wave through it, its tip at (cx, cy).
func (c *canvas) arrow(cx, cy, ui float64) {
	var pts [][2]float64
	for _, p := range [][2]float64{{0, 0}, {0, 20.5}, {4.8, 16}, {8, 23.8}, {11.6, 22.3}, {8.4, 14.8}, {14.8, 14.8}} {
		pts = append(pts, [2]float64{cx + p[0]*ui, cy + p[1]*ui})
	}
	body := polygon(pts)
	c.paint(func(x, y float64) float64 { return body(x, y-1.2*ui) - 2*ui }, plain(color{}), 70.0/255)
	c.paint(func(x, y float64) float64 { return body(x, y) - 1.5*ui }, plain(white), 1)
	c.paint(body, water(cy-1, cy+25*ui), 1)
	w := [][2]float64{{cx - 3*ui, cy + 11.5*ui}}
	for k := 0; k < 3; k++ {
		x := cx + float64(-3+k*7)*ui
		w = append(w, [2]float64{x + 2.3*ui, cy + 8.3*ui}, [2]float64{x + 4.7*ui, cy + 14.7*ui}, [2]float64{x + 7*ui, cy + 11.5*ui})
	}
	crest := stroke2(bezier(w...), 1.4*ui)
	c.paint(func(x, y float64) float64 { return math.Max(crest(x, y), body(x, y)) }, plain(white), 230.0/255)
}

// ring is the wave of a click, p from 0 to 1.
func (c *canvas) ring(p, e, ui float64) {
	m := float64(c.W) / 2
	r := 12 * ui * (0.3 + 0.85*e)
	c.paint(func(x, y float64) float64 {
		a := math.Atan2(y-m, x-m)
		return math.Abs(math.Hypot(x-m, y-m)-(r+0.9*ui*math.Sin(a*9))) - 0.9*ui
	}, plain(teal), 1-p)
}

// ---- words

type letters2 struct {
	f    *sfnt.Font
	face font.Face
}

func fcMatch(q string) *sfnt.Font {
	c := exec.Command("fc-match", "-f", "%{file}\n%{index}", q)
	done := make(chan []byte, 1)
	go func() { b, _ := c.Output(); done <- b }()
	var b []byte
	select {
	case b = <-done:
	case <-time.After(700 * time.Millisecond):
		return nil
	}
	file, idx, _ := strings.Cut(strings.TrimSpace(string(b)), "\n")
	data, err := os.ReadFile(file)
	if err != nil {
		return nil
	}
	if col, err := opentype.ParseCollection(data); err == nil {
		n, _ := strconv.Atoi(idx)
		if f, err := col.Font(n & 0xffff % max(1, col.NumFonts())); err == nil {
			return f
		}
	}
	return nil
}

var faces = map[string]letters2{}

// faceFor finds a font that has all the letters of a text: the one of the desktop, one that knows this script, or the one that comes along.
func faceFor(text string, size float64, bold bool) font.Face {
	knows := func(f *sfnt.Font) bool {
		if f == nil {
			return false
		}
		var b sfnt.Buffer
		for _, r := range text {
			if i, err := f.GlyphIndex(&b, r); err != nil || i == 0 {
				return false
			}
		}
		return true
	}
	weight := ":weight=80"
	own := goregular.TTF
	if bold {
		weight, own = ":weight=180", gomedium.TTF
	}
	key := func(k string) string { return k + weight + strconv.FormatFloat(size, 'f', 1, 64) }
	try := func(k string, load func() *sfnt.Font) font.Face {
		l, ok := faces[key(k)]
		if !ok {
			if l.f = load(); l.f != nil {
				l.face, _ = opentype.NewFace(l.f, &opentype.FaceOptions{Size: size, DPI: 72, Hinting: font.HintingNone})
			}
			faces[key(k)] = l
		}
		if l.face != nil && knows(l.f) {
			return l.face
		}
		return nil
	}
	if f := try("sans", func() *sfnt.Font { return fcMatch("sans-serif" + weight) }); f != nil {
		return f
	}
	set := ""
	for _, r := range text {
		if r > 0x7e {
			set += " " + strconv.FormatInt(int64(r), 16)
		}
	}
	if set != "" {
		if f := try("set"+set, func() *sfnt.Font { return fcMatch("sans-serif:charset=" + strings.TrimSpace(set)) }); f != nil {
			return f
		}
	}
	if f := try("own", func() *sfnt.Font { f, _ := opentype.Parse(own); return f }); f != nil {
		return f
	}
	f, _ := opentype.Parse(own)
	r, _ := opentype.NewFace(f, &opentype.FaceOptions{Size: size, DPI: 72})
	return r
}

func widthOf(f font.Face, s string) float64 { return float64(font.MeasureString(f, s)) / 64 }

func (c *canvas) words(f font.Face, s string, x float64, k color, a float64) {
	m := image.NewAlpha(image.Rect(0, 0, c.W, c.H))
	q := f.Metrics()
	base := (float64(c.H)*64 + float64(q.CapHeight)) / 2
	if q.CapHeight <= 0 {
		base = (float64(c.H)*64 + float64(q.Ascent-q.Descent)) / 2
	}
	d := font.Drawer{Dst: m, Src: image.Opaque, Face: f, Dot: fixed.Point26_6{X: fixed.Int26_6(x * 64), Y: fixed.Int26_6(math.Round(base/64) * 64)}}
	d.DrawString(s)
	for i, v := range m.Pix {
		if v > 0 {
			c.put(i%m.Stride, i/m.Stride, k, a*float64(v)/255)
		}
	}
}

// sign is the small pill at the top of the screen.
func signPicture(title, note string, ui float64) *canvas {
	h := 30 * ui
	bold, light := faceFor(title, 12.5*ui, true), font.Face(nil)
	a, b := widthOf(bold, title), 0.0
	w := 31*ui + a + 12*ui
	if note != "" {
		light = faceFor(note, 11.5*ui, false)
		b = widthOf(light, note)
		w += 6*ui + b
	}
	c := newCanvas(int(math.Ceil(w)), int(math.Ceil(h)))
	r := (float64(c.H) - 1) / 2
	pill := func(x, y float64) float64 {
		m := float64(c.H) / 2
		return toLine(x, y, [2]float64{0.5 + r, m}, [2]float64{float64(c.W) - 0.5 - r, m}) - r
	}
	c.paint(pill, plain(color{8, 18, 36}), 235.0/255)
	c.paint(func(x, y float64) float64 { return math.Abs(pill(x, y)+0.5) - 0.5 }, plain(teal), 140.0/255)
	// The mark: a waterline and an arrow diving under it, on deep water.
	x0, y0, side := 5*ui, 5*ui, 20*ui
	c.paint(func(x, y float64) float64 { return math.Hypot(x-x0-side/2, y-y0-side/2) - side/2 }, water(y0-1, y0+side+1), 1)
	at := func(x, y float64) [2]float64 { return [2]float64{x0 + side*x, y0 + side*(1-y)} }
	for _, l := range [][][2]float64{bezier(at(0.20, 0.71), at(0.30, 0.81), at(0.40, 0.81), at(0.50, 0.71), at(0.60, 0.61), at(0.70, 0.61), at(0.80, 0.71)), {at(0.50, 0.56), at(0.50, 0.22)}, {at(0.35, 0.37), at(0.50, 0.22), at(0.65, 0.37)}} {
		c.paint(stroke2(l, 1.6*ui), plain(white), 1)
	}
	c.words(bold, title, 31*ui, white, 1)
	if note != "" {
		c.words(light, note, 37*ui+a, white, 180.0/255)
	}
	return c
}
