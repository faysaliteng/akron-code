package main

import "testing"

// What the keys of a German keyboard write, and what they are called in a shortcut.
func TestNamesAndLettersOfKeys(t *testing.T) {
	k := &keymap{first: 8, per: 6, loaded: true, level3: 108}
	rows := map[int][6]uint32{
		24: {'q', 'Q', 0, 0, '@', 0}, 38: {'a', 'A', 0, 0, 0, 0}, 11: {'2', '"', 0, 0, 0xb2, 0}, 47: {0xf6, 0xd6, 0, 0, 0, 0}, 36: {0xff0d, 0, 0, 0, 0, 0},
		65: {0x20, 0x20, 0, 0, 0, 0}, 21: {0xfe51, 0xfe50, 0, 0, 0, 0}, 87: {0xff9c, 0xffb1, 0, 0, 0, 0}, 71: {0xffc2, 0, 0, 0, 0, 0}, 23: {0xff09, 0xfe20, 0, 0, 0, 0}}
	k.syms = make([]uint32, 100*k.per)
	for c, r := range rows {
		copy(k.syms[(c-k.first)*k.per:], r[:])
	}
	for _, x := range []struct {
		code          byte
		mods          uint16
		name, letters string
	}{{24, 0, "q", "q"}, {24, 1, "q", "Q"}, {24, 2, "q", "Q"}, {24, 3, "q", "q"}, {24, 128, "q", "@"}, {11, 1, "2", `"`}, {11, 2, "2", "2"}, {47, 1, "ö", "Ö"}, {38, 4, "a", "a"},
		{36, 0, "return", ""}, {65, 0, "space", " "}, {21, 0, "", ""}, {87, 16, "1", "1"}, {71, 0, "f5", ""}, {23, 1, "tab", ""}, {200, 0, "", ""}} {
		if n, l := k.keyOf(x.code, 0, x.mods); n != x.name || l != x.letters {
			t.Errorf("key %d with %d: %q writes %q, not %q writes %q", x.code, x.mods, n, l, x.name, x.letters)
		}
	}
}

func TestWhatCameIntoAText(t *testing.T) {
	for _, x := range [][3]string{{"", "Anna", "Anna"}, {"Dear ", "Dear Anna", "Anna"}, {"Dear , hello", "Dear Anna, hello", "Anna"}, {"aa", "aaa", "a"}, {"Grüße", "Größe", "ö"}, {"same", "same", ""}} {
		if g := differs(x[0], x[1]); g != x[2] {
			t.Errorf("%q to %q: %q, not %q", x[0], x[1], g, x[2])
		}
	}
	if shorter("Aö") != "A" || shorter("") != "" {
		t.Error("the last letter is taken away whole")
	}
}

// The second "Delete" is counted as one reads: from the top down, and in a line from the left.
func TestWhichOfSeveral(t *testing.T) {
	l := []*Node{{ref: Ref{"b", "/3"}, box: Rect{10, 100, 50, 20}}, {ref: Ref{"b", "/2"}, box: Rect{200, 12, 50, 20}}, {ref: Ref{"b", "/1"}, box: Rect{10, 10, 50, 20}}}
	for i, p := range []string{"/1", "/2", "/3"} {
		if n := placeAmong(l, Ref{"b", p}, Rect{}); n != i+1 {
			t.Errorf("%s is number %d, not %d", p, n, i+1)
		}
	}
	if n := placeAmong(l, Ref{"b", "/9"}, Rect{205, 14, 20, 10}); n != 2 {
		t.Errorf("by its place it is %d, not 2", n)
	}
}

func TestTheOnlyControlAmongWords(t *testing.T) {
	key, shown, other := &Node{ref: Ref{path: "/key"}, role: "push button"}, &Node{ref: Ref{path: "/display"}, role: "label"}, &Node{ref: Ref{path: "/other"}, role: "push button"}
	if !onlyControl([]*Node{shown, key}, key.ref) {
		t.Fatal("the display that shows the same is no second key")
	}
	if onlyControl([]*Node{shown, key}, shown.ref) || onlyControl([]*Node{other, shown, key}, key.ref) {
		t.Fatal("the words themselves, and one of two keys, are counted")
	}
}

func TestWordsForControls(t *testing.T) {
	for role, want := range map[string]string{"entry": "AXTextField", "password text": "AXTextField", "text": "AXTextArea", "combo box": "AXPopUpButton", "push button": "AXButton", "check box": "AXCheckBox", "menu item": "AXMenuItem", "page tab": "AXTab"} {
		if g := said(&Node{role: role}); g != want {
			t.Errorf("%s is %s, not %s", role, g, want)
		}
	}
}

func TestLettersBeforeTheFieldWasKnown(t *testing.T) {
	early := &typing{win: 7, typed: true, keys: "made-up", rest: "made-up"}
	if !early.unseen() {
		t.Fatal("letters whose field nobody named must not be told")
	}
	secret := &typing{win: 7, secret: true}
	secret.s.ref.path = "/field"
	secret.takes(early)
	if !secret.typed || secret.keys != "" || secret.rest != "" {
		t.Fatalf("a password keeps none of its letters: %+v", secret)
	}
	now := "made-up"
	plain := &typing{win: 7, before: &now, now: &now}
	plain.s.ref.path = "/field"
	plain.takes(early)
	if !plain.typed || plain.keys != "made-up" || plain.before != nil {
		t.Fatalf("a field takes the letters over: %+v", plain)
	}
	if !plain.unseen() {
		t.Fatal("a field that has not shown them yet may be one for a password")
	}
	plain.shown = true
	if plain.unseen() {
		t.Fatal("what stands there to be read is written down")
	}
	if (&typing{}).unseen() {
		t.Fatal("nothing typed is nothing to ask for")
	}
}

func TestOnlyWhatShowsIsWrittenDown(t *testing.T) {
	for _, x := range []struct {
		text, typed string
		want        bool
	}{
		{"Dear Mina,", "Dear Mina,", true}, {"dear mi", "Dear Mi", true}, {"y", "y", true}, {"", "hunter2", false},
		{"\u2022\u2022\u2022\u2022\u2022\u2022\u2022", "hunter2", false}, {"*******", "hunter2", false}, {"[sudo] password for kim: ", "hunter2", false}, {"***", "***", false}, {"abc", "", false},
	} {
		if got := standsIn(x.text, x.typed); got != x.want {
			t.Errorf("%q in %q: %v", x.typed, x.text, got)
		}
	}
}

func TestShiftIsKnownFromItsOwnPress(t *testing.T) {
	m := modsHeld{}
	m.down(0xffe1)
	if got := m.with(0); got != 1 {
		t.Fatalf("held while the letter came: %d", got)
	}
	m.up(0xffe1)
	if got := m.with(1); got != 0 {
		t.Fatalf("the Shift of the next letter is not that of this one: %d", got)
	}
	if got := m.with(2); got != 2 {
		t.Fatalf("Caps Lock comes from the X server: %d", got)
	}
	m.down(0xffe1)
	m.up(0xffe1)
	if got := m.with(1); got != 1 {
		t.Fatalf("a sticky Shift counts for the next letter: %d", got)
	}
	if got := m.with(0); got != 0 {
		t.Fatalf("and then no more: %d", got)
	}
}
