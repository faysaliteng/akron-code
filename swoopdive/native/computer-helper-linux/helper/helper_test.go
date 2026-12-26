package main

import (
	"bytes"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// These need no desktop: `go test ./...` on any Linux computer.

func TestWordsNoReflexMayClick(t *testing.T) {
	out, err := exec.Command("node", "-e", "process.stdout.write(require('../../../src/gate').neverWords())").Output()
	if err != nil {
		t.Skip("Node.js is not here")
	}
	e := neverOf(string(out))
	for _, name := range []string{"Pay now", "Buy now", "Delete account"} {
		if !isNever(e, name) {
			t.Errorf("a reflex would click %q", name)
		}
	}
	for _, name := range []string{"Start", "Next page", "Blue", "5"} {
		if isNever(e, name) {
			t.Errorf("a reflex would stay away from %q", name)
		}
	}
}

func TestCoveredParts(t *testing.T) {
	box := Rect{0, 0, 200, 100}
	if l := uncovered(box, []Rect{{-50, -50, 400, 300}}, 1); len(l) != 0 {
		t.Errorf("wholly covered, still in sight: %v", l)
	}
	area := 0
	for _, r := range uncovered(box, []Rect{{100, -50, 200, 300}}, 1) {
		area += r.W * r.H
	}
	if area < 100*100 || area > 120*100 { // the edge of a window can be see-through, so a little more counts as in sight
		t.Errorf("half covered, %d points in sight", area)
	}
}

func TestLettersAndTheirNames(t *testing.T) {
	for r, want := range map[rune]uint32{'a': 'a', 'ß': 0xdf, '€': 0x20ac, 'я': 0x6d1, '你': 0x1004f60} {
		ok := false
		for _, s := range symsOf(r) {
			ok = ok || s == want
		}
		if !ok {
			t.Errorf("%c has the names %x, not %x", r, symsOf(r), want)
		}
	}
}

func TestDesktopFile(t *testing.T) {
	f := filepath.Join(t.TempDir(), "x.desktop")
	os.WriteFile(f, []byte("[Desktop Entry]\nType=Application\nName=Files\nName[de]=Dateien\nExec=files %U\n\n[Desktop Action new]\nName=New window\nExec=files --new\n"), 0o600)
	e, ok := readEntry(f, "x.desktop")
	if !ok || e.Name != "Files" || e.ID != "x" || strings.Join(e.Names, ",") != "Files,Dateien" || !strings.HasPrefix(e.Exec, "files") || strings.Contains(e.Exec, "--new") {
		t.Errorf("%v %+v", ok, e)
	}
}

func TestMessageBusValues(t *testing.T) {
	e := &enc{}
	e.value("a{sv}", map[string]Variant{"token": {"s", "x1"}})
	d := &dec{b: e.b}
	v, _ := d.value("a{sv}")
	if m, _ := v.(map[string]any); m["token"] != "x1" {
		t.Errorf("came back as %v", v)
	}
}

func TestPlainRequests(t *testing.T) {
	if r := answerTo(D{"id": 7.0, "cmd": "ping"}); r["ok"] != true || r["id"] != 7.0 || r["platform"] != "linux" {
		t.Errorf("%v", r)
	}
	t.Setenv("DISPLAY", "")
	t.Setenv("WAYLAND_DISPLAY", "")
	t.Setenv("XDG_SESSION_TYPE", "")
	if r := answerTo(D{"cmd": "click", "x": 1.0, "y": 1.0}); r["ok"] != false || r["code"] != "no_display" {
		t.Errorf("without a desktop: %v", r)
	}
	if c := check(); c["session"] != "none" || c["note"] == "" {
		t.Errorf("without a desktop: %v", c)
	}
}

// A field on white: at every place a disc of that size, or a hollow letter as wide.
func drawn(w, h int, at []int, size int, hollow, caret bool) []byte {
	px := bytes.Repeat([]byte{250}, w*h*4)
	put := func(x, y int) { copy(px[(y*w+x)*4:], []byte{40, 40, 40, 0}) }
	for _, x0 := range at {
		for y := 0; y < size; y++ {
			for x := 0; x < size; x++ {
				dx, dy := 2*x-size+1, 2*y-size+1
				if d := dx*dx + dy*dy; d <= size*size && (!hollow || d > (size-3)*(size-3)) {
					put(x0+x, h/2-size/2+y)
				}
			}
		}
	}
	if caret {
		for y := 6; y < h-6; y++ {
			put(at[len(at)-1]+size+3, y)
		}
	}
	return px
}

func TestDotsInsteadOfLetters(t *testing.T) {
	seven := []int{10, 21, 32, 43, 54, 65, 76}
	for _, c := range []struct {
		name        string
		px          []byte
		letters     int
		dots, blank bool
	}{
		{"seven dots for seven letters, and the line where the next one comes", drawn(180, 34, seven, 8, false, true), 7, true, false},
		{"one dot for one letter", drawn(180, 34, seven[:1], 8, false, true), 1, true, false},
		{"a long password: as many as fit", drawn(90, 34, seven, 8, false, false), 40, true, false},
		{"letters", drawn(180, 34, seven, 9, true, true), 7, false, false},
		{"a dot in a text", drawn(180, 34, seven[2:3], 4, false, false), 12, false, false},
		{"nothing yet", bytes.Repeat([]byte{250}, 180*34*4), 7, false, true},
	} {
		if dots, blank := dotted(c.px, 180-map[bool]int{true: 90}[len(c.px) == 90*34*4], 34, c.letters); dots != c.dots || blank != c.blank {
			t.Errorf("%s: dots %v, blank %v", c.name, dots, blank)
		}
	}
	for w, want := range map[string]bool{"Password": true, "New passphrase:": true, "Passwort": true, "Mot de passe": true, "パスワード": true, "Пароль": true, "Name": false, "Compass": false, "Passport number": false} {
		if saysPassword.MatchString(w) != want {
			t.Errorf("%q", w)
		}
	}
}

// 25 Dec: a calculator that started for the first time did not say within 0.4 s what it is made with. The silence was kept as the answer, its places were asked for in the
// wrong way from then on, and five clicks on five buttons all went to the same corner of its window.
func TestSilenceIsNoAnswer(t *testing.T) {
	at := filepath.Join(t.TempDir(), "bus")
	l, err := net.ListenUnix("unix", &net.UnixAddr{Name: at, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	c, err := net.DialUnix("unix", nil, &net.UnixAddr{Name: at, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	far, err := l.AcceptUnix()
	if err != nil {
		t.Fatal(err)
	}
	b, out := &Bus{c: c, wait: map[uint32]chan *Msg{}}, &Bus{c: far, wait: map[uint32]chan *Msg{}}
	go b.read()
	say := func(to uint32, name string) { // the program at the other end answers question number `to`
		out.send(&Msg{Type: 2, Reply: to}, "v", []any{Variant{"s", name}}, nil)
	}
	a11y.Lock()
	a11y.kits, a11y.mute = map[string]string{}, map[string]int64{}
	a11y.Unlock()
	if k, said := kitOf(b, ":1.9"); said || k != "" {
		t.Errorf("nothing came, and it is %q, %v", k, said)
	}
	if t0 := ms(); func() bool { _, said := kitOf(b, ":1.9"); return said }() || ms()-t0 > 100 {
		t.Error("right afterwards nobody waits for it once more")
	}
	nap(260)
	go func() { nap(30); say(3, "GTK"); say(4, "4.14.5") }()
	if k, said := kitOf(b, ":1.9"); !said || k != "gtk 4.14.5" {
		t.Errorf("now it answers, and it is %q, %v", k, said)
	}
	if k, said := kitOf(b, ":1.9"); !said || k != "gtk 4.14.5" {
		t.Errorf("that is kept: %q, %v", k, said)
	}
}

// Whose window it is, is asked again before "not a password manager's" is believed.
func TestNoIsNotBelievedAtFirstSight(t *testing.T) {
	r := &recheck{since: 1000}
	var at []int64
	for now := int64(1000); r.next(now, true); now = r.due {
		at = append(at, r.due-1000)
	}
	if len(at) != 4 || at[0] != 100 || at[3] != 2500 {
		t.Errorf("a program that is known is asked again after %v ms", at)
	}
	r = &recheck{since: 1000}
	now := int64(1000)
	for i := 0; i < 20; i++ {
		if !r.next(now, false) {
			t.Fatal("one that nobody knows is never settled")
		}
		now = r.due
	}
}

func TestQuestionsOfTheSystem(t *testing.T) {
	for _, f := range []string{"polkit-gnome-authentication-agent-1", "polkit-kde-authentication-agent-1", "lxqt-policykit-agent", "gcr-prompter"} {
		if !isAsker(f) {
			t.Errorf("%s asks the person, and it was not known", f)
		}
	}
	for _, f := range []string{"", "firefox", "polkit", "gnome-shell", "xdg-desktop-portal-gtk", "my-gcr-prompter"} {
		if isAsker(f) {
			t.Errorf("%q was taken for a question of the system", f)
		}
	}
	t.Setenv("SWOOPDIVE_TEST_ASKER", "play")
	if a, b := testAsker("/work/build/computer-helper-linux/x64/helper", nil), testAsker("/opt/SwoopDive/resources/computer-helper-linux/helper", nil); a != "play" || b != "" {
		t.Errorf("the switch of the tests: %q beside the code, %q in an installed app", a, b)
	}
	r := fromJSON(`{"cmd":"drag","x":1,"y":2,"x2":30,"y2":40,"through":[[5,6],[7,8]]}`)
	if p := askPlaces("drag", r); len(p) != 4 || p[1] != [2]int{30, 40} || p[3] != [2]int{7, 8} {
		t.Errorf("a line that is drawn: %v", p)
	}
	if p := askPlaces("scroll", fromJSON(`{"dy":-3}`)); len(p) != 0 {
		t.Errorf("a wheel without a place: %v", p)
	}
	if p := askPlaces("click", fromJSON(`{"x":9.6,"y":4}`)); len(p) != 1 || p[0] != [2]int{10, 4} {
		t.Errorf("a click: %v", p)
	}
}

// A window that opens by itself, or a stop, in the middle of a text: nothing more is sent, and the count says how much went out.
func TestLettersStayInTheirWindow(t *testing.T) {
	const text = "Dear Ms Weber, the invoice is attached."
	// at: how many letters are out when `to` has the keyboard; back: after how many looks the first window has it again (0: never)
	for _, c := range []struct {
		name     string
		at, back int
		to       uint32
		stop     bool
		sent     int
		left     string
	}{
		{"nothing happens", -1, 0, 7, false, len(text), ""},
		{"another window", 12, 0, 9, false, 12, "window"},
		{"no window at all", 12, 0, 0, false, 12, "window"},
		{"another one for a moment", 12, 5, 9, false, len(text), ""},
		{"another part of the same window", 12, 0, 71, false, len(text), ""},
		{"the job is stopped", 12, 0, 7, true, 12, "stop"},
		{"stopped while the other window lies there", 12, 0, 9, true, 12, "stop"},
	} {
		sent, looks, waited := 0, 0, 0
		at := func() uint32 {
			if c.at < 0 || sent < c.at || (c.back > 0 && looks >= c.back) {
				return 7
			}
			looks++
			return c.to
		}
		s := &stay{win: 7, at: at, same: func(w uint32) bool { return w == 7 || w == 71 }, off: func() bool { return c.stop && sent >= c.at }, rest: func(n int) { waited += n }}
		now := at()
		for range text {
			if !s.goesOn(now) {
				break
			}
			sent++
			now = at()
		}
		if sent != c.sent || s.left != c.left {
			t.Errorf("%s: %d letters and %q, wanted %d and %q", c.name, sent, s.left, c.sent, c.left)
		}
		if s.left == "" && c.back == 0 && waited > 0 {
			t.Errorf("%s: waited %d ms for nothing", c.name, waited)
		}
		if waited > 200 {
			t.Errorf("%s: waited %d ms", c.name, waited)
		}
	}
	for _, c := range []struct {
		text       string
		sent, want int
	}{{"abc", 2, 2}, {"a\r\nb", 2, 3}, {"a\r\nb", 3, 4}, {"a😀b", 2, 3}, {"কি", 1, 1}, {"abc", 0, 0}, {"", 0, 0}} {
		if n := units(c.text, c.sent); n != c.want {
			t.Errorf("%q, %d letters: %d and not %d", c.text, c.sent, n, c.want)
		}
	}
}
