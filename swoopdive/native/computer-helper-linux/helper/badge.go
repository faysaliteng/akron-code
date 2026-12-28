package main

import (
	"math"
	"os"
	"os/exec"
	"strings"
	"time"
)

// `--badge`: the sign that SwoopDive is at work, its pointer, and a wave at every click. Windows of their own, which take no click and
// never the keyboard. The mark on them (`ownMark`) keeps them out of every picture SwoopDive takes.

type float2 struct {
	id    uint32
	box   Rect
	shown bool
	pic   *canvas
	large bool // a drawing: where points can be half clear it needs no cut
}

type badge struct {
	s       *Screen
	x       *X
	vis     Visual
	cmap    uint32
	visible bool // they may be in pictures (for a film of SwoopDive at work)
	soft    bool // half-clear points are possible
	gc      map[byte]uint32
}

func (b *badge) window() *float2 {
	x := b.x
	f := &float2{id: x.NewID(), box: Rect{0, 0, 1, 1}}
	// override-redirect: no window manager gives it a frame, a place or the keyboard
	x.Do(rq(1, b.vis.Depth).u32(f.id, x.Root).u16(-100, -100, 1, 1, 0, 1).u32(b.vis.ID, 1<<1|1<<3|1<<9|1<<13, 0, 0, 1, b.cmap))
	x.SetProp(f.id, "WM_CLASS", "STRING", 8, []byte("swoopdive\x00SwoopDive\x00"))
	x.SetProp(f.id, "_NET_WM_NAME", "UTF8_STRING", 8, []byte("SwoopDive"))
	x.SetProp32(f.id, "_NET_WM_WINDOW_TYPE", "ATOM", x.Atom("_NET_WM_WINDOW_TYPE_NOTIFICATION"))
	x.SetProp32(f.id, "_NET_WM_PID", "CARDINAL", uint32(os.Getpid()))
	if !b.visible {
		x.SetProp32(f.id, ownMark, "CARDINAL", 1)
	}
	if e := x.Ext("SHAPE"); e.ok { // clicks go through it
		x.Do(rq(e.op, 1).u8(0, 2, 0, 0).u32(f.id).u16(0, 0))
	}
	x.Flush()
	return f
}

// paint gives the window a new picture; the server keeps it, so nothing has to be painted again when something was over it.
func (b *badge) paint(f *float2, c *canvas, px, py int) {
	x := b.x
	if f.pic != c {
		pix := x.NewID()
		x.Do(rq(53, b.vis.Depth).u32(pix, x.Root).u16(c.W, c.H))
		if b.gc[b.vis.Depth] == 0 {
			g := x.NewID()
			x.Do(rq(55, 0).u32(g, pix, 0))
			b.gc[b.vis.Depth] = g
		}
		rows := max(1, 200000/(c.W*4))
		for y := 0; y < c.H; y += rows {
			n := min(rows, c.H-y)
			x.Do(rq(72, 2).u32(pix, b.gc[b.vis.Depth]).u16(c.W, n, 0, y).u8(0, b.vis.Depth, 0, 0).raw(c.Px[y*c.W*4 : (y+n)*c.W*4]))
		}
		x.Do(rq(2, 0).u32(f.id, 1<<0, pix))
		x.Do(rq(54, 0).u32(pix))
		f.pic = c
		x.Do(rq(12, 0).u32(f.id).u16(1|2|4|8, 0).i32(px, py, c.W, c.H))
		if !f.large || !b.soft {
			b.shape(f.id, c)
		} // after the size: a compositor cuts the shape to the size it knows
		x.Do(rq(61, 0).u32(f.id).u16(0, 0, 0, 0))
	} else {
		x.Do(rq(12, 0).u32(f.id).u16(1|2, 0).i32(px, py))
	}
	f.box = Rect{px, py, c.W, c.H}
	if !f.shown {
		f.shown = true
		x.Do(rq(8, 0).u32(f.id))
		b.top(f)
	}
	x.Flush()
}

// shape cuts the window to what is drawn on it. Without a compositor nothing can be half clear: such points are there or not.
func (b *badge) shape(id uint32, c *canvas) {
	e := b.x.Ext("SHAPE")
	if !e.ok {
		return
	}
	least := byte(1)
	if !b.soft {
		least = 128
	}
	q := rq(e.op, 1).u8(0, 0, 0, 0).u32(id).u16(0, 0)
	for y := 0; y < c.H; y++ {
		for x := 0; x < c.W; {
			if c.Px[(y*c.W+x)*4+3] < least {
				x++
				continue
			}
			from := x
			for x < c.W && c.Px[(y*c.W+x)*4+3] >= least {
				x++
			}
			q.u16(from, y, x-from, 1)
		}
	}
	b.x.Do(q)
}
func (b *badge) hide(f *float2) {
	if f.shown {
		f.shown = false
		b.x.Do(rq(10, 0).u32(f.id))
		b.x.Flush()
	}
}
func (b *badge) top(f *float2) {
	if f.shown {
		b.x.Do(rq(12, 0).u32(f.id).u16(1<<6, 0).u32(0))
	}
}

func quietDesktop() bool {
	c := exec.Command("gsettings", "get", "org.gnome.desktop.interface", "enable-animations")
	done := make(chan string, 1)
	go func() { b, _ := c.Output(); done <- string(b) }()
	select {
	case v := <-done:
		return strings.TrimSpace(v) == "false"
	case <-time.After(500 * time.Millisecond):
		return false
	}
}

func badgeMode() int {
	if sessionKind() == "wayland" && os.Getenv("SWOOPDIVE_X11") != "1" {
		send(D{"evt": "error", "code": "wayland", "error": "a Wayland desktop lets no program float its own pointer over the others"})
		return 2
	}
	s, err := newScreen()
	if err != nil {
		send(D{"evt": "error", "code": "no_display", "error": err.Error()})
		return 2
	}
	x := s.x
	b := &badge{s: s, x: x, visible: os.Getenv("SWOOPDIVE_SHOW_IN_CAPTURE") == "1", gc: map[byte]uint32{}}
	b.vis = Visual{x.RootVis, 4, x.Depth}
	cm, err := x.Call(rq(23, 0).u32(x.Atom("_NET_WM_CM_S0")))
	b.soft = err == nil && le.Uint32(cm[8:]) != 0
	if b.soft {
		for _, v := range x.visuals {
			if v.Depth == 32 && v.Class == 4 {
				b.vis = v
				break
			}
		}
	}
	b.cmap = x.NewID()
	x.Do(rq(78, 0).u32(b.cmap, x.Root, b.vis.ID))
	fix := x.Ext("XFIXES")
	ui := s.unit()
	calm := quietDesktop()
	const wave = 400
	board, sign, point := b.window(), b.window(), b.window()
	board.large = true
	if !b.visible {
		x.SetProp32(board.id, ownMark, "CARDINAL", drawingMark)
	}
	type ripple struct {
		f          *float2
		at         int64
		x, y       float64
		told, tell bool
	}
	var rings [6]ripple
	for i := range rings {
		rings[i] = ripple{f: b.window(), at: -1}
	}
	side := int(80 * ui)
	arrows := map[int]*canvas{}
	arrowPic := func(a int) *canvas {
		if arrows[a] == nil {
			c := newCanvas(side, side)
			c.arrow(float64(side)/2, float64(side)/2, ui)
			if a < 255 && b.soft {
				for i := range c.Px {
					c.Px[i] = byte(int(c.Px[i]) * a / 255)
				}
			}
			arrows[a] = c
		}
		return arrows[a]
	}
	ringPics := map[int]*canvas{}
	ringPic := func(step int) *canvas { // 24 pictures of one wave, each drawn once
		if ringPics[step] == nil {
			p := math.Min(0.98, float64(step)/24)
			e := 1 - (1-p)*(1-p)
			if calm {
				p, e = 0, 0.7
			}
			c := newCanvas(side, side)
			c.ring(p, e, ui)
			ringPics[step] = c
		}
		return ringPics[step]
	}
	arrowPic(255)
	for i := 0; i < 24; i++ {
		ringPic(i)
	}
	title, note := "", "\x00"
	show := func(t, n string) {
		if t == title && n == note {
			return
		}
		title, note = t, n
		m := s.monitors()[0]
		top := m.Y
		if v := x.Prop(x.Root, "_NET_WORKAREA").u32s(); len(v) >= 4 && int(v[1]) >= m.Y && int(v[1]) < m.Y+m.H/4 {
			top = int(v[1]) // below the bar of the desktop, which would lie over it or have its clock covered by it
		}
		c := signPicture(t, n, ui)
		b.paint(sign, c, m.X+(m.W-c.W)/2, top+int(3*ui))
	}
	// The real pointer is hidden while SwoopDive's stands in its place: there is one pointer on the screen.
	ours := false
	hideReal := func(on bool) {
		if on == ours {
			return
		}
		ours = on
		if fix.ok {
			op := byte(30)
			if on {
				op = 29
			}
			x.Do(rq(fix.op, op).u32(x.Root))
			x.Flush()
		}
	}
	const text = "SwoopDive is using this PC"
	var from, to [2]float64
	glideAt, clickAt, hereSince := int64(-1), int64(-1), int64(-1)
	glide, next := int64(0), 0
	placed, resting, strong, two := false, false, false, false
	tickMs := 15
	way := func(t int64) [2]float64 {
		k := 1.0
		if glideAt >= 0 && t-glideAt < glide {
			k = float64(t-glideAt) / float64(glide)
		}
		k = k * k * (3 - 2*k)
		return [2]float64{from[0] + (to[0]-from[0])*k, from[1] + (to[1]-from[1])*k}
	}
	draw := func() {
		if resting {
			return
		}
		now := ms()
		gliding := glideAt >= 0 && now-glideAt < glide
		moving := gliding
		want, strength := (*[2]int)(nil), 255
		var m pt
		if two || ours {
			m = s.pointer()
		}
		if two {
			// The mouse is lying where this pointer is, untouched: then they are one. When the person has it, both are seen.
			here := placed && !gliding && math.Abs(float64(m.X)-to[0])+math.Abs(float64(m.Y)-to[1]) <= 3
			if !here {
				hereSince = -1
			} else if hereSince < 0 {
				hereSince = now
			}
			hideReal(here && now-hereSince >= 150)
		}
		if gliding {
			w := way(now)
			want = &[2]int{round(w[0]), round(w[1])}
			if !strong {
				strength = 150
			}
		} else if ours && !two {
			away := placed && clickAt >= 0 && now-clickAt > glide+80 && now-clickAt < 1500 && math.Abs(float64(m.X)-to[0])+math.Abs(float64(m.Y)-to[1]) > 3
			if away {
				want = &[2]int{round(to[0]), round(to[1])}
			} else {
				want = &[2]int{m.X, m.Y}
				moving = moving || point.box.X != m.X-side/2 || point.box.Y != m.Y-side/2
			}
		} else if two && placed {
			want = &[2]int{round(to[0]), round(to[1])}
		}
		if want == nil {
			b.hide(point)
		} else if c := arrowPic(strength); !point.shown || point.pic != c || point.box.X != want[0]-side/2 || point.box.Y != want[1]-side/2 {
			b.paint(point, c, want[0]-side/2, want[1]-side/2)
		}
		for i := range rings {
			r := &rings[i]
			if r.at < 0 || now < r.at {
				moving = moving || r.at >= 0
				continue
			}
			if now-r.at >= wave && r.told {
				r.at = -1
				b.hide(r.f)
				continue
			}
			moving = true
			first := !r.told
			if calm && !first {
				continue // without motion: one still ring
			}
			b.paint(r.f, ringPic(int(min(23, (now-r.at)*24/wave))), round(r.x)-side/2, round(r.y)-side/2)
			if first {
				r.told = true
				b.top(r.f)
				b.top(point)
				x.Sync()
				if r.tell {
					send(D{"evt": "click", "x": r.x, "y": r.y})
				}
			}
		}
		tickMs = 60
		if moving {
			tickMs = 12
		} else if ours && !two {
			tickMs = 16
		}
	}
	ripples := func(px, py float64, tell bool, at int64) {
		rings[next].x, rings[next].y, rings[next].at, rings[next].told, rings[next].tell = px, py, at, false, tell
		next = (next + 1) % len(rings)
	}
	goTo := func(px, py float64, click bool, over float64) {
		now := ms()
		same := placed && math.Abs(to[0]-px) < 1 && math.Abs(to[1]-py) < 1
		strong = click
		if !same {
			here := way(now)
			if !placed {
				p := s.pointer()
				here = [2]float64{float64(p.X), float64(p.Y)}
			}
			from, to = here, [2]float64{px, py}
			switch {
			case calm:
				glide = 0
			case over > 0:
				glide = int64(over)
			case click:
				glide = 40
			default:
				glide = int64(math.Min(240, 90+math.Hypot(px-from[0], py-from[1])/5))
			}
			glideAt, placed = now, true
		}
		if click {
			clickAt = now
			ripples(px, py, true, max(now, glideAt+glide))
		} else {
			clickAt = -1
		}
		if !two {
			hideReal(true)
		}
		draw()
	}
	take := func(o D) {
		cur, hasCur := o["cursor"].(bool)
		if yes(o, "hide") {
			hideReal(false)
			placed, resting, title, note = false, true, "", "\x00"
			b.hide(board)
			b.hide(sign)
			b.hide(point)
			for i := range rings {
				rings[i].at = -1
				b.hide(rings[i].f)
			}
			return
		}
		if !yes(o, "dim") && !(hasCur && !cur) {
			resting = false
		}
		if t, ok := o["text"].(string); ok {
			head := text
			if h, ok := o["title"]; ok {
				h2, _ := h.(string)
				head = clip(h2, 40)
			}
			show(head, clip(t, 60))
		}
		if v, ok := o["sign"].(bool); ok && !v {
			title, note = "", "\x00"
			b.hide(sign)
		}
		if v, ok := o["draw"].([]any); ok {
			if c, px, py := drawingPicture(v, ui, b.soft, s.monitors()); c == nil {
				b.hide(board)
			} else {
				b.paint(board, c, px, py)
				b.top(board)
				b.top(sign)
				b.top(point)
			}
		}
		if c := list(o["click"]); len(c) == 2 {
			goTo(numOf(c[0], 0), numOf(c[1], 0), true, 0)
		}
		if c := list(o["move"]); len(c) == 2 {
			goTo(numOf(c[0], 0), numOf(c[1], 0), false, math.Min(1000, num(o, "ms", 0)))
		}
		if yes(o, "pulse") && !calm {
			px, py := to[0], to[1]
			if !placed {
				p := s.pointer()
				px, py = float64(p.X), float64(p.Y)
			}
			ripples(px, py, false, ms())
		}
		if yes(o, "dim") {
			hideReal(false)
			placed = false
		}
		if v, ok := o["beside"].(bool); ok {
			two = v
			if two {
				hideReal(false)
			}
		}
		if hasCur {
			hideReal(cur && !two)
			if !cur {
				placed = false
			}
		}
		draw()
	}
	show(text, "")
	x.Sync()
	in := make(chan D, 200)
	go lines(func(l string) {
		if o := fromJSON(l); o != nil {
			in <- o
		}
	}, func() { close(in) })
	send(D{"evt": "ready", "pid": os.Getpid(), "hidden": !b.visible, "ui": ui})
	beat := 0
	timer := time.NewTimer(15 * time.Millisecond)
	for {
		select {
		case o, ok := <-in:
			if !ok { // the parent closed it, or is gone
				hideReal(false)
				x.Sync()
				return 0
			}
			take(o)
			timer.Reset(time.Duration(tickMs) * time.Millisecond)
		case <-timer.C:
			if x.dead() {
				return 0
			}
			draw()
			if beat++; beat%5 == 0 && !resting {
				b.top(board)
				b.top(sign)
				b.top(point)
				x.Flush()
			}
			timer.Reset(time.Duration(tickMs) * time.Millisecond)
		}
	}
}
