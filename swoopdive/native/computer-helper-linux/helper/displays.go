package main

// Which screen: with two or more displays the person can give SwoopDive one of them. `screens` tells which there are; `display` of `watch_start`
// names one by its key, and the pictures are of that one then, whatever window lies in front; `to_screen` brings the window of a program there.
// All places are pixels of the desk that all displays make up together.

// pick finds the display with this name; two that say the same name are told apart by their number.
func pick(names []string, key string) int {
	if key == "" {
		return -1
	}
	for i := range names {
		if keyOf(names, i) == key {
			return i
		}
	}
	return -1
}

func keyOf(names []string, i int) string {
	n := 0
	for _, v := range names[:i] {
		if v == names[i] {
			n++
		}
	}
	if names[i] != "" && n == 0 {
		return names[i]
	}
	return names[i] + "#" + string(rune('1'+n))
}

func (s *Screen) named() ([]Rect, []string) {
	s.monitors()
	monCache.Lock()
	defer monCache.Unlock()
	return monCache.all, monCache.names
}

func (s *Screen) displayOf(key string) (Rect, bool) {
	all, names := s.named()
	if i := pick(names, key); i >= 0 && i < len(all) {
		return all[i], true
	}
	return Rect{}, false
}

func (s *Screen) screens() D {
	all, names := s.named()
	l := []any{}
	for i, m := range all {
		l = append(l, D{"key": keyOf(names, i), "name": names[i], "main": i == 0, "x": m.X, "y": m.Y, "w": m.W, "h": m.H, "scale": 1})
	}
	return D{"ok": true, "screens": l}
}

// fitting is the place for a window of this size on a display: in its middle, as large as it is or as fits there.
func fitting(w, to Rect) Rect {
	r := Rect{0, 0, min(w.W, to.W-20), min(w.H, to.H-60)}
	r.X, r.Y = to.X+(to.W-r.W)/2, to.Y+40+(to.H-60-r.H)/2
	return r
}

func (s *Screen) toScreen(r D) D {
	to, ok := s.displayOf(str(r, "display"))
	if !ok {
		fail("no_display", "that screen is not there any more")
	}
	w, ok := s.windowOf(str(r, "app"))
	if !ok || str(r, "app") == "" {
		return D{"ok": true, "moved": false, "there": false}
	}
	on := func(b Rect) bool { return to.Has(b.X+b.W/2, b.Y+b.H/2) }
	if on(w.Box) {
		return D{"ok": true, "moved": false, "there": true}
	}
	x, at := s.x, fitting(w.Box, to)
	x.ClientMessage(w.ID, "_NET_WM_STATE", 0, x.Atom("_NET_WM_STATE_MAXIMIZED_VERT"), x.Atom("_NET_WM_STATE_MAXIMIZED_HORZ"), 2)
	nap(40)
	x.ClientMessage(w.ID, "_NET_MOVERESIZE_WINDOW", 1|15<<8|2<<12, uint32(int32(at.X)), uint32(int32(at.Y)), uint32(at.W), uint32(at.H))
	for i := 0; i < 24; i++ {
		nap(25)
		if d := s.describe([]uint32{w.ID}); len(d) == 1 && on(d[0].Box) {
			return D{"ok": true, "moved": true, "there": true}
		}
		if i == 10 { // the window manager does not answer to it, or there is none: x, y, width and height by hand
			x.Do(rq(12, 0).u32(w.ID).u16(15, 0).u32(uint32(int32(at.X)), uint32(int32(at.Y)), uint32(at.W), uint32(at.H)))
			x.Flush()
		}
	}
	return D{"ok": true, "moved": false, "there": false}
}
