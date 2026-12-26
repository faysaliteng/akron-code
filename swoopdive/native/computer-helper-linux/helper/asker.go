package main

import (
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
)

// Questions of the system. The desktop itself asks the person for a permission or a password, in a window of a program that does nothing else.
// SwoopDive answers there like in any other window: that is the owner's decision and the default. Only when the user keeps these answers for
// themselves (a setting; the request then says `leave`) is nothing clicked in such a window, no key goes to it, and it never counts as the app in
// front: `may` refuses a whole command before anything of it is done, and `fake`, by which every event goes, is the last gate.
// A program is known by its file, never by the title of a window.
//
// Not known here, because their program does a lot more: the question that GNOME and Cinnamon draw as a part of the desktop itself (it holds the
// keyboard and the mouse, so nothing else gets them meanwhile), and what the portal asks for a sandboxed app (the same program shows the window for
// choosing a file).
var askers = map[string]bool{
	"polkit-gnome-authentication-agent-1": true, "polkit-mate-authentication-agent-1": true, "polkit-kde-authentication-agent-1": true,
	"lxqt-policykit-agent": true, "lxpolkit": true, "xfce-polkit": true, "hyprpolkitagent": true,
	"gcr-prompter": true, "kwalletd5": true, "kwalletd6": true, // the password of the keyring
}

const asksWhy = "the system asks the person something there, and that answer is theirs"

// leaveAsks: the user answers these themselves (a setting, with every request). False, the default and the owner's decision: such a window is a window like any other.
var leaveAsks atomic.Bool

var standIn = testAsker(os.Executable()) // only for the tests: the file name of a program that plays such a question

// testAsker reads it, and an installed app has no such switch: there the helper lies in the app's `resources`.
func testAsker(self string, err error) string {
	if err != nil || filepath.Base(filepath.Dir(filepath.Dir(self))) == "resources" {
		return ""
	}
	return os.Getenv("SWOOPDIVE_TEST_ASKER")
}

func isAsker(file string) bool { return askers[file] || standIn != "" && file == standIn }
func asksPid(pid int) bool     { return leaveAsks.Load() && pid > 0 && isAsker(procOf(pid).file) }

var asking struct {
	sync.Mutex
	at   int64
	wins []Win
}

// askWins are the open questions, front to back. Looked up anew at most every 50 ms: every key and every click asks.
func (s *Screen) askWins() []Win {
	asking.Lock()
	defer asking.Unlock()
	if asking.at > 0 && ms()-asking.at < 50 {
		return asking.wins
	}
	asking.wins = nil
	for _, w := range s.windows() {
		if !w.Hidden && asksPid(w.Pid) {
			asking.wins = append(asking.wins, w)
		}
	}
	asking.at = ms()
	return asking.wins
}

// askAt: would a click at this point go to a question?
func (s *Screen) askAt(x, y int) bool {
	l := s.askWins()
	if len(l) == 0 {
		return false
	}
	top := s.at(x, y)
	for _, w := range l {
		if top != 0 && s.topOf(w.ID) == top {
			return true
		}
	}
	return false
}

// askKeys: would a key go to a question?
func (s *Screen) askKeys() bool {
	l := s.askWins()
	if len(l) == 0 {
		return false
	}
	f, front := uint32(0), s.activeID()
	if w, ok := s.focusWindow(); ok {
		f = s.topOf(w)
	}
	for _, w := range l {
		if w.ID == front || f != 0 && s.topOf(w.ID) == f {
			return true
		}
	}
	return false
}

// askOpen is the question that is open, by the number of its window; nil when there is none, or none of it can be seen.
func (s *Screen) askOpen() any {
	for _, w := range s.askWins() {
		b := w.Box
		for _, p := range [][2]int{{b.X + b.W/2, b.Y + b.H/2}, {b.X + 12, b.Y + 12}, {b.R() - 12, b.Y + 12}, {b.X + 12, b.B() - 12}, {b.R() - 12, b.B() - 12}} {
			if s.at(p[0], p[1]) == s.topOf(w.ID) {
				return D{"id": w.ID, "keys": s.askKeys()}
			}
		}
	}
	return nil
}

// askPlaces are the points of a command where something would be pressed.
func askPlaces(cmd string, r D) [][2]int {
	at := func(a, b string) [2]int { return [2]int{round(num(r, a, 0)), round(num(r, b, 0))} }
	var l [][2]int
	switch cmd {
	case "click":
		l = append(l, at("x", "y"))
	case "scroll", "react_start":
		if r["x"] != nil && r["y"] != nil {
			l = append(l, at("x", "y"))
		}
	case "drag":
		l = append(l, at("x", "y"), at("x2", "y2"))
		for _, o := range list(r["through"]) {
			if q := list(o); len(q) >= 2 {
				l = append(l, [2]int{round(numOf(q[0], 0)), round(numOf(q[1], 0))})
			}
		}
	}
	return l
}

// may stands before a command: nothing of it is done when it would end in a question.
func (s *Screen) may(cmd string, r D) {
	keys := cmd == "type" || cmd == "key" || cmd == "paste" || cmd == "react_start" && str(r, "combo") != ""
	if keys && s.askKeys() {
		fail("system_asks", asksWhy)
	}
	for _, p := range askPlaces(cmd, r) {
		if s.askAt(p[0], p[1]) {
			fail("system_asks", asksWhy)
		}
	}
}

// bars is the last gate. What comes up may always go: a button or a key that stayed down would be worse.
func (s *Screen) bars(kind, detail byte) {
	if kind != 2 && kind != 4 {
		return
	}
	no := false
	if kind == 2 {
		no = s.askKeys()
	} else {
		p := s.pointer()
		no = s.askAt(p.X, p.Y)
	}
	if no {
		fail("system_asks", asksWhy)
	}
}
