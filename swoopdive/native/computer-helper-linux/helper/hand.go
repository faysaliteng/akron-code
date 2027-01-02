package main

import (
	"math"
	"strings"
)

// The hands of a small program of the AI (src/plays.js) and of following (src/live-chase.js), as on Windows: one deed at a time, at once.

type grip struct {
	gripped, known bool
	at             pt
	keys           map[string][]byte // what is down, by its name; the key itself is the last
	never          string
	words          func(string) bool
}

var fist = &grip{keys: map[string][]byte{}}

// lift lets the button go. Under no lock.
func (s *Screen) lift() {
	h := &s.hand
	h.lock.Lock()
	defer h.lock.Unlock()
	if !fist.gripped {
		return
	}
	fist.gripped = false
	s.button(1, false)
	s.x.Sync()
	s.used()
	h.mark(s)
}
func (s *Screen) keyOff(name string) {
	l, ok := fist.keys[name]
	if !ok {
		return
	}
	delete(fist.keys, name)
	for i := len(l) - 1; i >= 0; i-- {
		s.pressKey(l[i], false)
	}
	s.x.Sync()
	s.hand.mark(s)
}

// handOff: nothing stays pressed at the end of a program, and none when the job is over.
func (s *Screen) handOff() {
	s.lift()
	for name := range fist.keys {
		s.keyOff(name)
	}
	fist.known = false
}

// tooEarly waits for the moment of a deed; when something comes in meanwhile, it is asked for again.
func tooEarly(r D) bool {
	if r["when"] == nil {
		return false
	}
	t := num(r, "when", 0)
	left := func() float64 { return t - float64(wallUs())/1000 }
	for end := ms() + 4000; left() > 0.5 && ms() < end && !called(); {
		napUs(int(clamp(left()*500, 200, 2000)))
	}
	return left() > 2
}

// away says what stands in the way of a deed, after letting everything go.
func (s *Screen) away(code, msg string) {
	s.handOff()
	fail(code, msg)
}

func (s *Screen) handCmd(r D) D {
	what, x, y, pid := str(r, "do"), round(num(r, "x", 0)), round(num(r, "y", 0)), int(num(r, "pid", 0))
	did := func() D { return D{"ok": true, "did": nowMs()} }
	switch what {
	case "off":
		s.handOff()
		return D{"ok": true}
	case "keyup":
		tooEarly(r)
		s.keyOff(strings.ToLower(str(r, "key")))
		return D{"ok": true}
	case "up":
		if !fist.gripped {
			return did()
		}
		if r["x"] == nil || r["y"] == nil { // where the hand is
			x, y = fist.at.X, fist.at.Y
		}
	case "click", "down", "move", "keydown":
	default:
		fail("bad_request", "this is no deed of the hand: "+what)
	}
	if what != "up" && locked() {
		s.away("locked", "the screen is locked")
	}
	if tooEarly(r) {
		return D{"ok": true, "early": true}
	}
	if what == "keydown" {
		name := strings.ToLower(str(r, "key"))
		if _, ok := fist.keys[name]; ok {
			return D{"ok": true}
		}
		if w, ok := s.front(); ok && pid != 0 && w.Pid != 0 && w.Pid != pid {
			s.away("elsewhere", "another app came to the front")
		}
		if s.askKeys() {
			s.away("system_asks", asksWhy)
		}
		mods, key := s.combo(name)
		l := append(append([]byte(nil), mods...), key)
		fist.keys[name] = l
		for _, k := range l {
			s.pressKey(k, true)
		}
		s.x.Sync()
		s.hand.mark(s)
		return did()
	}
	if what == "click" || what == "down" {
		w, ok := s.winAt(x, y)
		if !ok {
			fail("in_the_way", "there is no window at that point")
		}
		if s.askAt(x, y) {
			s.away("system_asks", asksWhy)
		}
		if pid != 0 && w.Pid != pid {
			s.away("elsewhere", "another window lies over that place")
		}
		if words := str(r, "never"); words != "" {
			if fist.words == nil || fist.never != words {
				e := neverOf(words)
				fist.never, fist.words = words, func(n string) bool { return isNever(e, n) }
			}
			if n := s.nameAt(x, y); n != "" && fist.words(n) {
				fail("never", "there is \""+clip(n, 60)+"\" at that place now")
			}
		}
	}
	h := &s.hand
	switch what {
	case "click":
		s.lift()
		s.quickClick(x, y)
	case "down":
		if !fist.gripped {
			h.lock.Lock()
			s.borrow()
			s.moveTo(x, y)
			nap(3)
			s.button(1, true)
			s.x.Sync()
			fist.gripped = true
			h.seen = s.pointer()
			h.lock.Unlock()
			h.mark(s)
		}
	case "up":
		h.lock.Lock()
		s.moveTo(x, y)
		h.lock.Unlock()
		nap(4)
		s.lift()
	case "move": // as evenly as a hand, in so many ms
		from := fist.at
		if !fist.known && !fist.gripped {
			from = s.pointer()
		}
		n := max(1, int(clamp(num(r, "ms", 0), 0, 3000)/8))
		for i := 1; i <= n && (i == 1 || !called()); i++ {
			f := float64(i) / float64(n)
			q := pt{from.X + int(math.Round(float64(x-from.X)*f)), from.Y + int(math.Round(float64(y-from.Y)*f))}
			h.lock.Lock()
			if i == 1 {
				s.borrow()
			}
			s.moveTo(q.X, q.Y)
			fist.at = q
			h.seen = s.pointer()
			h.lock.Unlock()
			h.mark(s)
			if n > 1 {
				nap(8)
			}
		}
		fist.known = true
		return did()
	}
	fist.at, fist.known = pt{x, y}, true
	return did()
}
