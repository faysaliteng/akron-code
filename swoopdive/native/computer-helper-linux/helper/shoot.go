package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"image"
	palettes "image/color"
	"image/gif"
	"image/png"
	"io"
	"math"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// A picture or a short film of one part of the screen, for the user: `--shoot`.
//
// One line of JSON comes in: { film, seconds, area {x,y,w,h}, out, own [pids], hide [names], clip }. For a film {"evt":"going"} goes out
// with its first picture; it ends after `seconds`, or as soon as another line comes in or the input is closed. Then one line: { ok, file,
// width, height, bytes, seconds, clip }. The picture is a PNG. The film is an MP4 where ffmpeg is installed, else a GIF, which every mail
// program plays. SwoopDive's sign, pointer and windows are not in it, what it has drawn is, and the windows of password managers are black.

// showDrawing: what SwoopDive has drawn on the screen belongs to the picture.
var showDrawing bool

const drawingMark = 2 // the value of `ownMark` on the window that `draw` paints on

func shootMode() (code int) {
	defer func() {
		if p := recover(); p != nil {
			d := errOf(p)
			d["ok"] = false
			send(d)
			code = 1
		}
	}()
	in := bufio.NewReader(os.Stdin)
	line, _ := in.ReadString('\n')
	var r D
	if json.Unmarshal([]byte(line), &r) != nil || r == nil {
		fail("bad_request", "one line of JSON")
	}
	c := obj(r["area"])
	if c == nil || num(c, "w", 0) < 4 || num(c, "h", 0) < 4 {
		fail("area", "which part of the screen?")
	}
	showDrawing = true
	s := theScreen()
	s.watchStart(D{"fps": 1.0, "crop": c, "hide": r["hide"], "own": r["own"]})
	w := watch
	w.Lock()
	a := rectOf(c).Cut(w.area)
	w.Unlock()
	if a.W < 4 || a.H < 4 {
		fail("area", "that part is on no screen")
	}
	// The part as it is now, with what stays hidden in black.
	take := func() []byte {
		w.Lock()
		defer w.Unlock()
		s.grab(0)
		if w.err != "" {
			fail("capture", w.err)
		}
		all, res := w.px(), make([]byte, a.W*a.H*4)
		for y := 0; y < a.H; y++ {
			o := ((a.Y-w.area.Y+y)*w.area.W + a.X - w.area.X) * 4
			copy(res[y*a.W*4:(y+1)*a.W*4], all[o:o+a.W*4])
		}
		for _, v := range veil.places {
			black(res, a.W, a.H, Rect{v.X - a.X, v.Y - a.Y, v.W, v.H}.Grow(1, 1))
		}
		return res
	}
	out := str(r, "out")
	res := D{"ok": true, "width": a.W, "height": a.H}
	var forms []form
	if film, _ := r["film"].(bool); film {
		stop := make(chan bool)
		go func() {
			in.ReadString('\n')
			close(stop)
		}()
		long := time.Duration(clamp(num(r, "seconds", 3), 0.5, 120) * float64(time.Second))
		var made reel
		if bin := filmProgram(); bin != "" {
			out = strings.TrimSuffix(out, filepath.Ext(out)) + ".mp4"
			made = &mpeg{bin: bin, out: out, w: a.W &^ 1, h: a.H &^ 1, full: a.W}
		} else {
			f := min(1, 960/float64(max(a.W, a.H)))
			made = &gifReel{out: out, w: max(1, round(float64(a.W)*f)), h: max(1, round(float64(a.H)*f)), fromW: a.W, fromH: a.H}
		}
		first := take()
		if err := made.begin(); err != nil {
			fail("film", err.Error())
		}
		began, going := time.Now(), true
		send(D{"evt": "going"})
		made.add(first, 0)
		tick := time.NewTicker(made.every())
		end := time.After(long)
		for going {
			select {
			case <-stop:
				going = false
			case <-end:
				going = false
			case <-tick.C:
				made.add(take(), time.Since(began))
			}
		}
		tick.Stop()
		ran := min(time.Since(began), long)
		if err := made.end(ran); err != nil {
			fail("film", err.Error())
		}
		res["seconds"] = float64(ran.Milliseconds()/10) / 100
		res["width"], res["height"] = made.size()
		uri := "file://" + (&url.URL{Path: out}).EscapedPath()
		forms = []form{{Target: "text/uri-list", Type: "text/uri-list", Format: 8, data: []byte(uri + "\r\n")}, {Target: "x-special/gnome-copied-files", Type: "x-special/gnome-copied-files", Format: 8, data: []byte("copy\n" + uri)},
			{Target: "application/x-kde-cutselection", Type: "application/x-kde-cutselection", Format: 8, data: []byte("0")}}
	} else {
		px := take()
		pic := image.NewNRGBA(image.Rect(0, 0, a.W, a.H))
		for i := 0; i < len(px); i += 4 {
			pic.Pix[i], pic.Pix[i+1], pic.Pix[i+2], pic.Pix[i+3] = px[i+2], px[i+1], px[i], 255
		}
		var b bytes.Buffer
		if err := png.Encode(&b, pic); err != nil {
			fail("capture", err.Error())
		}
		if err := os.WriteFile(out, b.Bytes(), 0o644); err != nil {
			fail("file", "the picture cannot be saved: "+err.Error())
		}
		forms = []form{{Target: "image/png", Type: "image/png", Format: 8, data: b.Bytes()}}
	}
	s.watchStop()
	if st, err := os.Stat(out); err == nil {
		res["bytes"] = st.Size()
	}
	res["file"] = out
	want, _ := r["clip"].(bool)
	res["clip"] = want && handOver(forms)
	send(res)
	return 0
}

// ---- films

type reel interface {
	begin() error
	every() time.Duration
	add(px []byte, at time.Duration)
	end(ran time.Duration) error
	size() (int, int)
}

// filmProgram is ffmpeg, when it is there and can write what every program plays.
func filmProgram() string {
	bin, err := exec.LookPath("ffmpeg")
	if err != nil {
		return ""
	}
	c := exec.Command(bin, "-hide_banner", "-encoders")
	out, err := c.Output()
	if err != nil || !(bytes.Contains(out, []byte("libx264 ")) || bytes.Contains(out, []byte("libopenh264 "))) {
		return ""
	}
	return bin
}

type mpeg struct {
	bin, out   string
	w, h, full int
	cmd        *exec.Cmd
	in         io.WriteCloser
	said       bytes.Buffer
	last       []byte
	n          int
	err        error
}

const mpegRate = 25

func (m *mpeg) size() (int, int)     { return m.w, m.h }
func (m *mpeg) every() time.Duration { return time.Second / mpegRate }
func (m *mpeg) begin() error {
	size := itoa(m.w) + "x" + itoa(m.h)
	m.cmd = exec.Command(m.bin, "-hide_banner", "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "bgra", "-s", size, "-r", itoa(mpegRate), "-i", "-", "-an", "-pix_fmt", "yuv420p", "-b:v", itoa(min(12000000, max(1500000, m.w*m.h*5))), "-movflags", "+faststart", "-f", "mp4", m.out)
	m.cmd.Stderr = &m.said
	var err error
	if m.in, err = m.cmd.StdinPipe(); err != nil {
		return err
	}
	return m.cmd.Start()
}

// fill writes the newest picture as often as the time that has passed asks for.
func (m *mpeg) fill(until time.Duration) {
	for want := int(until * mpegRate / time.Second); m.err == nil && m.n < want; m.n++ {
		_, m.err = m.in.Write(m.last)
	}
}
func (m *mpeg) add(px []byte, at time.Duration) {
	if m.last != nil {
		m.fill(at)
	}
	if m.last == nil {
		m.last = make([]byte, m.w*m.h*4)
	}
	for y := 0; y < m.h; y++ {
		copy(m.last[y*m.w*4:(y+1)*m.w*4], px[y*m.full*4:])
	}
}
func (m *mpeg) end(ran time.Duration) error {
	m.fill(max(ran, time.Second/mpegRate))
	m.in.Close()
	if err := m.cmd.Wait(); err != nil {
		return errors.New("the film was not finished: " + clip(strings.TrimSpace(m.said.String()), 200))
	}
	return m.err
}

// gifReel keeps of every picture only the part that has changed, each with 256 colors of its own.
type gifReel struct {
	out                string
	w, h, fromW, fromH int
	last               []byte
	g                  gif.GIF
	at                 []time.Duration
}

func (m *gifReel) size() (int, int)     { return m.w, m.h }
func (m *gifReel) every() time.Duration { return 80 * time.Millisecond }
func (m *gifReel) begin() error         { return nil }
func (m *gifReel) add(px []byte, at time.Duration) {
	px = scaled(px, m.fromW, m.fromH, m.w, m.h)
	q := Rect{0, 0, m.w, m.h}
	if m.last != nil {
		if q = changedIn(m.last, px, m.w, m.h); q.Empty() {
			return
		}
	}
	m.last = px
	m.g.Image = append(m.g.Image, paletted(px, m.w, q))
	m.g.Disposal = append(m.g.Disposal, gif.DisposalNone)
	m.at = append(m.at, at)
}
func (m *gifReel) end(ran time.Duration) error {
	cs := func(d time.Duration) int { return int(d / (10 * time.Millisecond)) }
	for i := range m.at {
		next := ran
		if i+1 < len(m.at) {
			next = m.at[i+1]
		}
		m.g.Delay = append(m.g.Delay, max(2, cs(next)-cs(m.at[i])))
	}
	m.g.Config = image.Config{Width: m.w, Height: m.h}
	f, err := os.Create(m.out)
	if err != nil {
		return errors.New("the film cannot be saved: " + err.Error())
	}
	b := bufio.NewWriterSize(f, 1<<18)
	if err = gif.EncodeAll(b, &m.g); err == nil {
		err = b.Flush()
	}
	if e := f.Close(); err == nil {
		err = e
	}
	return err
}

// changedIn is the smallest part that holds everything that is different.
func changedIn(a, b []byte, w, h int) Rect {
	row := w * 4
	top := 0
	for top < h && bytes.Equal(a[top*row:(top+1)*row], b[top*row:(top+1)*row]) {
		top++
	}
	if top == h {
		return Rect{}
	}
	bottom := h
	for bytes.Equal(a[(bottom-1)*row:bottom*row], b[(bottom-1)*row:bottom*row]) {
		bottom--
	}
	left, right := w, 0
	for y := top; y < bottom; y++ {
		p, q := a[y*row:(y+1)*row], b[y*row:(y+1)*row]
		x := 0
		for x < left && p[x*4] == q[x*4] && p[x*4+1] == q[x*4+1] && p[x*4+2] == q[x*4+2] {
			x++
		}
		left = min(left, x)
		x = w
		for x > right && p[x*4-4] == q[x*4-4] && p[x*4-3] == q[x*4-3] && p[x*4-2] == q[x*4-2] {
			x--
		}
		right = max(right, x)
	}
	if right <= left {
		return Rect{}
	}
	return Rect{left, top, right - left, bottom - top}
}

type shade struct {
	n       int
	b, g, r int
	at      int
}

func (s *shade) of(k int) int { return [3]int{s.b / s.n, s.g / s.n, s.r / s.n}[k] }

// paletted is that part with the 256 colors that fit it best: the colors are divided again and again where most of them lie furthest apart.
func paletted(px []byte, w int, q Rect) *image.Paletted {
	bin := func(p []byte) int { return int(p[0])>>3 | int(p[1])>>2<<5 | int(p[2])>>3<<11 }
	seen := make([]shade, 65536)
	for y := q.Y; y < q.B(); y++ {
		for p := px[(y*w+q.X)*4 : (y*w+q.R())*4]; len(p) >= 4; p = p[4:] {
			s := &seen[bin(p)]
			s.n++
			s.b += int(p[0])
			s.g += int(p[1])
			s.r += int(p[2])
		}
	}
	var all []shade
	for i, s := range seen {
		if s.n > 0 {
			s.at = i
			all = append(all, s)
		}
	}
	type box struct {
		l    []shade
		axis int
		size float64
	}
	measure := func(l []shade) box {
		var lo, hi [3]int
		n := 0
		for i := range l {
			n += l[i].n
			for k := range lo {
				v := l[i].of(k)
				if i == 0 || v < lo[k] {
					lo[k] = v
				}
				if i == 0 || v > hi[k] {
					hi[k] = v
				}
			}
		}
		b := box{l: l}
		for k, weight := range [3]float64{0.6, 1, 0.8} {
			if d := float64(hi[k]-lo[k]) * weight; len(l) > 1 && d*d*math.Sqrt(float64(n)) > b.size {
				b.axis, b.size = k, d*d*math.Sqrt(float64(n))
			}
		}
		return b
	}
	boxes := []box{measure(all)}
	for len(boxes) < 256 {
		at := 0
		for i := range boxes {
			if boxes[i].size > boxes[at].size {
				at = i
			}
		}
		b := boxes[at]
		if b.size == 0 {
			break
		}
		sort.Slice(b.l, func(i, j int) bool { return b.l[i].of(b.axis) < b.l[j].of(b.axis) })
		// Cut in the middle between the darkest and the lightest: a few pixels of a color of their own keep it beside a large even ground.
		mid, cut := (b.l[0].of(b.axis)+b.l[len(b.l)-1].of(b.axis))/2, 1
		for cut < len(b.l)-1 && b.l[cut].of(b.axis) <= mid {
			cut++
		}
		boxes[at] = measure(b.l[:cut])
		boxes = append(boxes, measure(b.l[cut:]))
	}
	pal := make(palettes.Palette, len(boxes))
	index := make([]uint8, 65536)
	for i, b := range boxes {
		var n, bl, g, r int
		for _, s := range b.l {
			n, bl, g, r = n+s.n, bl+s.b, g+s.g, r+s.r
			index[s.at] = uint8(i)
		}
		pal[i] = palettes.RGBA{uint8(r / n), uint8(g / n), uint8(bl / n), 255}
	}
	res := image.NewPaletted(image.Rect(q.X, q.Y, q.R(), q.B()), pal)
	for y := q.Y; y < q.B(); y++ {
		row := res.Pix[(y-q.Y)*res.Stride:]
		for x, p := 0, px[(y*w+q.X)*4:(y*w+q.R())*4]; len(p) >= 4; x, p = x+1, p[4:] {
			row[x] = index[bin(p)]
		}
	}
	return res
}
