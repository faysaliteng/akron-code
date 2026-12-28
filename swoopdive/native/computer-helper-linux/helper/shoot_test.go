package main

import (
	"image/gif"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// A page with even ground, a soft edge, a small red dot and a box that moves.
func page(w, h, at int) []byte {
	px := make([]byte, w*h*4)
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			o := (y*w + x) * 4
			px[o], px[o+1], px[o+2] = 250, 250, 250
			if y > h/2 {
				px[o], px[o+1], px[o+2] = byte(x*255/w), byte(255-x*255/w), 90
			}
			if x >= at && x < at+20 && y >= 10 && y < 30 {
				px[o], px[o+1], px[o+2] = 200, 80, 20
			}
			if x == 3 && y == 3 {
				px[o], px[o+1], px[o+2] = 0, 0, 255
			}
		}
	}
	return px
}

func TestChangedIn(t *testing.T) {
	a := page(200, 100, 40)
	if q := changedIn(a, a, 200, 100); !q.Empty() {
		t.Fatal("the same picture:", q)
	}
	if q := changedIn(a, page(200, 100, 50), 200, 100); q != (Rect{40, 10, 30, 20}) {
		t.Fatal(q)
	}
}

func TestPalettedKeepsTheColors(t *testing.T) {
	w, h := 200, 100
	px := page(w, h, 40)
	pic := paletted(px, w, Rect{0, 0, w, h})
	worst := 0
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			o := (y*w + x) * 4
			r, g, b, _ := pic.At(x, y).RGBA()
			for _, d := range []int{int(r>>8) - int(px[o+2]), int(g>>8) - int(px[o+1]), int(b>>8) - int(px[o])} {
				worst = max(worst, max(d, -d))
			}
		}
	}
	if worst > 6 {
		t.Fatal("a color is off by", worst)
	}
}

func TestGifReel(t *testing.T) {
	out := filepath.Join(t.TempDir(), "a.gif")
	m := &gifReel{out: out, w: 200, h: 100, fromW: 400, fromH: 200}
	for i := 0; i < 10; i++ {
		at := i * 20
		if i > 6 {
			at = 120 // it stands still at the end
		}
		m.add(page(400, 200, at), time.Duration(i)*80*time.Millisecond)
	}
	if err := m.end(time.Second); err != nil {
		t.Fatal(err)
	}
	f, _ := os.Open(out)
	defer f.Close()
	g, err := gif.DecodeAll(f)
	if err != nil {
		t.Fatal(err)
	}
	all := 0
	for _, d := range g.Delay {
		all += d
	}
	if len(g.Image) != 7 || all != 100 || g.Config.Width != 200 || g.LoopCount != 0 || g.Image[3].Rect.Dx() > 40 {
		t.Fatal(len(g.Image), "pictures,", all, "hundredths of a second,", g.Config.Width, g.LoopCount, g.Image[3].Rect)
	}
}

func TestMpeg(t *testing.T) {
	bin := filmProgram()
	if bin == "" {
		t.Skip("no ffmpeg here")
	}
	out := filepath.Join(t.TempDir(), "a.mp4")
	m := &mpeg{bin: bin, out: out, w: 200, h: 100, full: 201}
	if err := m.begin(); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 5; i++ {
		m.add(page(201, 101, i*20), time.Duration(i)*200*time.Millisecond)
	}
	if err := m.end(time.Second); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(out); len(b) < 500 || string(b[4:8]) != "ftyp" || m.n != 25 {
		t.Fatal(len(b), "bytes,", m.n, "pictures")
	}
}
