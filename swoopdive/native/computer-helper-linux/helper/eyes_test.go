package main

import "testing"

func paint(w, h int, l ...[7]int) []byte {
	px := make([]byte, w*h*4)
	for i := range px {
		px[i] = 255
	}
	for _, q := range l {
		for y := q[1]; y < q[1]+q[3]; y++ {
			for x := q[0]; x < q[0]+q[2]; x++ {
				o := (y*w + x) * 4
				px[o+2], px[o+1], px[o] = byte(q[4]), byte(q[5]), byte(q[6])
			}
		}
	}
	return px
}

func TestEyesFindTheAreasOfAColor(t *testing.T) {
	a := Rect{100, 50, 640, 400}
	px := paint(640, 400, [7]int{40, 60, 44, 40, 220, 40, 40}, [7]int{300, 200, 20, 20, 200, 60, 60}, [7]int{500, 100, 40, 40, 40, 90, 220})
	e := &eyesState{}
	l := e.areas(px, a, Rect{0, 0, 640, 400}, [3]int{220, 40, 40}, 16, 1, nil)
	if len(l) != 2 {
		t.Fatal(l)
	}
	if f := l[0].([]float64); abs(int(f[0])-162) > 1 || abs(int(f[1])-130) > 1 || f[2] != 140 || f[3] != 110 {
		t.Fatal(f)
	}
	if l = e.areas(px, a, Rect{0, 0, 640, 400}, [3]int{220, 40, 40}, 16, 1, []Rect{{30, 50, 80, 80}}); len(l) != 1 {
		t.Fatal("what is hidden is not told: ", l)
	}
}

func TestWhatMovesIsToldWithItsSpeed(t *testing.T) {
	a := Rect{0, 0, 800, 500}
	at := func(ms int) []byte {
		return paint(800, 500, [7]int{100 + ms*180/1000, 100, 40, 40, 220, 40, 40}, [7]int{600 - ms*180/1000, 160, 40, 40, 220, 40, 40}, [7]int{300, 300, 40, 40, 40, 90, 220})
	}
	m := &moversState{}
	for i := 0; i <= 4; i++ {
		m.see(at(i*200), a, int64(i*200))
	}
	r := m.tell(shrunk(at(1000), a, 1000), nil)
	l := list(r["moves"])
	if len(l) != 2 {
		t.Fatal(r)
	}
	for _, o := range l {
		if v := abs(int(num(obj(o), "vx", 0))); v < 170 || v > 190 {
			t.Fatal(o)
		}
	}
	if r = m.tell(shrunk(at(1000), a, 5000), nil); len(list(r["moves"])) != 0 {
		t.Fatal("nothing is known of so long ago", r)
	}
}
