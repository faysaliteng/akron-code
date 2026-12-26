package main

import (
	"sync/atomic"
	"testing"
)

// The words of a moment, without a desktop: the pictures and what the things are called come from the test.

type stage struct {
	d    *diaryState
	name map[string]*atomic.Value
	h    *held
	at   []Rect
}

func newStage(t *testing.T, at ...Rect) *stage {
	s := &stage{d: &diaryState{on: true}, name: map[string]*atomic.Value{}, h: &held{}, at: at}
	for i, r := range at {
		k := string(rune('a' + i))
		s.name[k] = &atomic.Value{}
		s.name[k].Store("?")
		s.h.nodes = append(s.h.nodes, &Node{ref: Ref{"x", k}, role: "push button", name: "?", box: r, has: true, state: 1 << sShowing})
	}
	names.forget()
	names.name = func(f Ref) (string, bool) { v, _ := s.name[f.path].Load().(string); return v, v != "" }
	names.point = func(x, y int) (Rect, string, bool) { return Rect{0, 0, 640, 400}, "", true }
	on, area, shot := watch.on, watch.area, watch.shot
	watch.on, watch.area, watch.shot = true, Rect{0, 0, 640, 400}, &Shot{}
	t.Cleanup(func() {
		names.forget()
		names.name, names.point, watch.on, watch.area, watch.shot = nil, nil, on, area, shot
	})
	return s
}

func (s *stage) show(up ...byte) {
	px := make([]byte, 640*400*4)
	for i := range px {
		px[i] = 230
	}
	for i, r := range s.at {
		for y := r.Y; y < r.B(); y++ {
			for x := r.X; x < r.R(); x++ {
				o := (y*640 + x) * 4
				px[o], px[o+1], px[o+2] = up[i], up[i], up[i]
			}
		}
	}
	watch.Lock()
	s.d.see(px, 640, 400, ms())
	watch.Unlock()
}

func (s *stage) told() (l []string) {
	for _, e := range s.d.tell(D{"mark": true})["events"].([]D) {
		if e["text"] != nil && e["told"] == nil {
			l = append(l, e["text"].(string))
		}
	}
	return l
}

// Two neighbours change in one stroke, so the middle of what changed is the gap between them. One of them turns back before anybody read the screen.
func TestWhatStoodThereForAMoment(t *testing.T) {
	s := newStage(t, Rect{200, 150, 90, 60}, Rect{300, 150, 90, 60})
	s.show(90, 90)
	names.seen(s.h, ms())
	s.told()
	nap(20)
	s.show(40, 160)
	s.name["b"].Store("river")
	nap(500)
	s.show(90, 90)
	s.name["b"].Store("?")
	nap(150)
	if l := s.told(); len(l) != 1 || l[0] != "river" {
		t.Fatalf("told: %q", l)
	}
	if l := s.told(); len(l) != 0 {
		t.Errorf("told twice: %q", l)
	}
	// What still stands there has not come and gone.
	s.show(90, 160)
	s.name["b"].Store("bridge")
	nap(300)
	if l := s.told(); len(l) != 0 {
		t.Errorf("%q is still there and was told as gone", l)
	}
	s.show(90, 90)
	s.name["b"].Store("?")
	nap(150)
	if l := s.told(); len(l) != 0 {
		t.Errorf("%q was on the screen that was told last", l)
	}
}

// The picture is busy, so nobody notices that the card has turned back, and the program answers no question. But a reading in the middle of the
// step has seen the word, and the last one has not.
func TestWhatOnlyAReadingInBetweenHasSeen(t *testing.T) {
	s := newStage(t, Rect{200, 150, 90, 60}, Rect{300, 150, 90, 60})
	names.name = func(f Ref) (string, bool) { return "", false }
	names.point = func(x, y int) (Rect, string, bool) { return Rect{}, "", false }
	reads := func(a, b string) {
		h := &held{}
		for i, n := range s.h.nodes {
			c := *n
			c.name = []string{a, b}[i]
			h.nodes = append(h.nodes, &c)
		}
		names.seen(h, ms())
	}
	s.show(90, 90)
	reads("?", "?")
	s.told()
	nap(20)
	s.show(40, 160)
	reads("moon", "river")
	nap(200)
	reads("moon", "?")
	if l := s.told(); len(l) != 1 || l[0] != "river" {
		t.Fatalf("told: %q", l)
	}
	// "moon" was told with the screen: when it goes, that is an ordinary change and nothing of a moment.
	s.show(90, 160)
	nap(200)
	reads("?", "?")
	if l := s.told(); len(l) != 0 {
		t.Errorf("told again: %q", l)
	}
}

// A message that nobody knew before comes over the page and leaves by itself.
func TestAMessageThatFlashedUp(t *testing.T) {
	s := newStage(t, Rect{200, 300, 200, 40})
	s.h.nodes = nil
	names.seen(s.h, ms())
	var said atomic.Value
	said.Store("")
	names.point = func(x, y int) (Rect, string, bool) { return s.at[0], said.Load().(string), true }
	s.show(230)
	s.told()
	nap(20)
	s.show(40)
	said.Store("Saved as draft")
	nap(400)
	s.show(230)
	said.Store("")
	nap(150)
	if l := s.told(); len(l) != 1 || l[0] != "Saved as draft" {
		t.Fatalf("told: %q", l)
	}
}

// A film changes all the time: nobody is asked for its names over and over.
func TestAFilmIsLeftAlone(t *testing.T) {
	var asked atomic.Int64
	n := &namesState{some: make(chan bool, 1), point: func(x, y int) (Rect, string, bool) { asked.Add(1); return Rect{}, "", false }}
	for t0 := ms(); ms()-t0 < 1500; nap(20) {
		n.want(Rect{100, 100, 40, 40}, ms())
	}
	some := asked.Load()
	for t0 := ms(); ms()-t0 < 400; nap(20) {
		n.want(Rect{100, 100, 40, 40}, ms())
	}
	if more := asked.Load() - some; some > 30 || more > 1 {
		t.Errorf("asked %d times, then %d more", some, more)
	}
}
