package main

import (
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"unicode"
)

// The keyboard as the X server has it: which key writes which letter just now. Letters that no key has get one of the keys that are free.

type keymap struct {
	stale      atomic.Bool
	lock       sync.Mutex
	loaded     bool
	first, per int
	syms       []uint32
	free       []byte
	level3     byte
	numlock    uint16
	lent       map[uint32]byte // letters that have a free key for now
	order      []uint32
	down       map[byte]bool
}

type stroke struct {
	code         byte
	shift, altgr bool
}

const koi8 = "юабцдефгхийклмнопярстужвьызшэщчъЮАБЦДЕФГХИЙКЛМНОПЯРСТУЖВЬЫЗШЭЩЧЪ"

var older = map[rune]uint32{'€': 0x20ac, 'ё': 0x6a3, 'Ё': 0x6b3, 'є': 0x6a4, 'Є': 0x6b4, 'і': 0x6a6, 'І': 0x6b6, 'ї': 0x6a7, 'Ї': 0x6b7, 'ґ': 0x6ad, 'Ґ': 0x6bd, '№': 0x6b0,
	'ą': 0x1b1, 'Ą': 0x1a1, 'ł': 0x1b3, 'Ł': 0x1a3, 'ś': 0x1b6, 'Ś': 0x1a6, 'š': 0x1b9, 'Š': 0x1a9, 'ş': 0x1ba, 'Ş': 0x1aa, 'ť': 0x1bb, 'Ť': 0x1ab, 'ź': 0x1bc, 'Ź': 0x1ac, 'ž': 0x1be, 'Ž': 0x1ae, 'ż': 0x1bf, 'Ż': 0x1af,
	'ă': 0x1e3, 'Ă': 0x1c3, 'ć': 0x1e6, 'Ć': 0x1c6, 'č': 0x1e8, 'Č': 0x1c8, 'ę': 0x1ea, 'Ę': 0x1ca, 'ě': 0x1ec, 'Ě': 0x1cc, 'ď': 0x1ef, 'Ď': 0x1cf, 'đ': 0x1f0, 'Đ': 0x1d0, 'ń': 0x1f1, 'Ń': 0x1d1, 'ň': 0x1f2, 'Ň': 0x1d2, 'ő': 0x1f5, 'Ő': 0x1d5, 'ř': 0x1f8, 'Ř': 0x1d8, 'ů': 0x1f9, 'Ů': 0x1d9, 'ű': 0x1fb, 'Ű': 0x1db, 'ţ': 0x1fe, 'Ţ': 0x1de,
	'ğ': 0x2bb, 'Ğ': 0x2ab, 'ı': 0x2b9, 'İ': 0x2a9, 'œ': 0x13bd, 'Œ': 0x13bc, 'Ÿ': 0x13be, '–': 0xaaa, '—': 0xaa9, '‘': 0xad0, '’': 0xad1, '“': 0xad2, '”': 0xad3, '„': 0xafe, '‚': 0xafd, '…': 0xaae, '•': 0xae6, '™': 0xac9}

func init() {
	k := uint32(0x6c0)
	for _, r := range koi8 {
		older[r] = k
		k++
	}
}

// symsOf lists the names the X server may have for a letter.
func symsOf(r rune) []uint32 {
	var res []uint32
	if r >= 0x20 && r <= 0x7e || r >= 0xa0 && r <= 0xff {
		res = append(res, uint32(r))
	}
	if k, ok := older[r]; ok {
		res = append(res, k)
	}
	if r > 0xff {
		res = append(res, 0x1000000|uint32(r))
	}
	return res
}

// load reads the keyboard again when something about it has changed. Under the lock.
func (k *keymap) load(x *X) {
	if k.loaded && !k.stale.Swap(false) {
		return
	}
	k.first = int(x.MinKey)
	n := int(x.MaxKey) - k.first + 1
	b, err := x.Call(rq(101, 0).u8(byte(k.first), byte(n), 0, 0))
	if err != nil {
		return
	}
	k.per = int(b[1])
	k.syms = make([]uint32, n*k.per)
	for i := range k.syms {
		if o := 32 + i*4; o+4 <= len(b) {
			k.syms[i] = le.Uint32(b[o:])
		}
	}
	k.free, k.level3 = nil, 0
	mine := map[byte]bool{}
	for _, c := range k.lent {
		mine[c] = true
	}
	mod := map[byte]int{}
	if m, err := x.Call(rq(119, 0)); err == nil {
		per := int(m[1])
		for i := 0; i < 8*per && 32+i < len(m); i++ {
			if c := m[32+i]; c != 0 {
				mod[c] = i / per
			}
		}
	}
	for i := 0; i < n; i++ {
		c := byte(k.first + i)
		row := k.syms[i*k.per : (i+1)*k.per]
		empty := true
		for _, s := range row {
			empty = empty && s == 0
			if s == 0xfe03 && k.level3 == 0 {
				k.level3 = c
			}
			if s == 0xff7f {
				k.numlock = 1 << mod[c]
			}
		}
		if _, used := mod[c]; empty && !used && !mine[c] {
			k.free = append([]byte{c}, k.free...) // the highest ones first: nobody has those
		}
	}
	k.loaded = true
}

func (k *keymap) state(x *X) (group int, locked byte) {
	e := x.Ext("XKEYBOARD")
	if !e.ok {
		return
	}
	if b, err := x.Call(rq(e.op, 4).u16(0x100, 0)); err == nil {
		return int(b[12]), b[11]
	}
	return
}

// at gives the sign of a key in a group, 0 to 3 for its levels.
func (k *keymap) at(i, group, level int) uint32 {
	o := -1
	switch {
	case group == 0 && level < 2:
		o = level
	case group == 1 && level < 2:
		o = 2 + level
	case group == 0:
		o = 2 + level // 4 and 5
	case group == 1:
		o = 4 + level // 6 and 7
	case level < 2 && k.per >= 8+group*4: // from the third group on they stand one after the other
		o = group*4 + level
	}
	if o < 0 || o >= k.per {
		return 0
	}
	return k.syms[i*k.per+o]
}

func (k *keymap) find(sym uint32, group int) (stroke, bool) {
	n := len(k.syms) / max(1, k.per)
	for level := 0; level < 4; level++ {
		if level >= 2 && k.level3 == 0 {
			break
		}
		for i := 0; i < n; i++ {
			s := k.at(i, group, level)
			if s == 0 && group == 1 && level < 2 { // a key with one group only means the same in the second
				s = k.at(i, 0, level)
			}
			if s == sym {
				c := byte(k.first + i)
				if k.isLent(c) {
					continue
				}
				return stroke{c, level&1 == 1, level >= 2}, true
			}
		}
	}
	return stroke{}, false
}
func (k *keymap) isLent(c byte) bool {
	for _, v := range k.lent {
		if v == c {
			return true
		}
	}
	return false
}

func turnsWithCaps(r rune) bool {
	return unicode.IsLetter(r) && unicode.ToUpper(r) != unicode.ToLower(r)
}

// strokes finds the keys for a text. Letters without a key get one of the free keys; the programs have a moment to notice.
func (s *Screen) strokes(text []rune) []stroke {
	k := &s.keys
	k.lock.Lock()
	defer k.lock.Unlock()
	k.load(s.x)
	group, locked := k.state(s.x)
	res := make([]stroke, len(text))
	fresh := false
	for i, r := range text {
		var sym uint32
		switch r {
		case '\n', '\r':
			sym = 0xff0d
		case '\t':
			sym = 0xff09
		}
		if sym != 0 {
			res[i], _ = k.find(sym, group)
			continue
		}
		done := false
		for _, y := range symsOf(r) {
			if t, ok := k.find(y, group); ok {
				if locked&2 != 0 && turnsWithCaps(r) {
					t.shift = !t.shift
				}
				res[i], done = t, true
				break
			}
		}
		if !done {
			c, isNew := k.lend(s.x, symsOf(r))
			res[i] = stroke{code: c}
			fresh = fresh || isNew
		}
	}
	if fresh {
		s.x.Sync()
		nap(60)
	}
	return res
}

func (k *keymap) lend(x *X, syms []uint32) (byte, bool) {
	if len(syms) == 0 {
		return 0, false
	}
	sym := syms[len(syms)-1]
	if c, ok := k.lent[sym]; ok {
		return c, false
	}
	if k.lent == nil {
		k.lent = map[uint32]byte{}
	}
	var c byte
	if len(k.free) > 0 {
		c = k.free[0]
		k.free = k.free[1:]
	} else if len(k.order) > 0 { // the one that has been here longest has to go
		c = k.lent[k.order[0]]
		delete(k.lent, k.order[0])
		k.order = k.order[1:]
	} else {
		return 0, false
	}
	k.lent[sym] = c
	k.order = append(k.order, sym)
	k.set(x, c, sym)
	return c, true
}
func (k *keymap) set(x *X, c byte, sym uint32) {
	x.Do(rq(100, 1).u8(c, 4, 0, 0).u32(sym, sym, sym, sym))
}

// giveBack frees the keys that letters were put on.
func (s *Screen) giveKeysBack() {
	k := &s.keys
	k.lock.Lock()
	defer k.lock.Unlock()
	for sym, c := range k.lent {
		k.set(s.x, c, 0)
		delete(k.lent, sym)
	}
	k.order = nil
	k.stale.Store(true)
	s.x.Sync()
}

var keyNames = map[string]uint32{"return": 0xff0d, "enter": 0xff0d, "tab": 0xff09, "escape": 0xff1b, "esc": 0xff1b, "space": 0x20, "backspace": 0xff08, "delete": 0xffff, "del": 0xffff, "forwarddelete": 0xffff, "insert": 0xff63,
	"up": 0xff52, "down": 0xff54, "left": 0xff51, "right": 0xff53, "arrowup": 0xff52, "arrowdown": 0xff54, "arrowleft": 0xff51, "arrowright": 0xff53, "home": 0xff50, "end": 0xff57, "pageup": 0xff55, "pagedown": 0xff56, "page_up": 0xff55, "page_down": 0xff56, "menu": 0xff67, "apps": 0xff67, "printscreen": 0xff61, "capslock": 0xffe5,
	"numpadmultiply": 0xffaa, "numpadadd": 0xffab, "numpadsubtract": 0xffad, "numpaddecimal": 0xffae, "numpaddivide": 0xffaf, "numpadenter": 0xff8d,
	"volumedown": 0x1008ff11, "mute": 0x1008ff12, "volumeup": 0x1008ff13, "playpause": 0x1008ff14, "previoustrack": 0x1008ff16, "nexttrack": 0x1008ff17}
var modNames = map[string]uint32{"cmd": 0xffe3, "command": 0xffe3, "ctrl": 0xffe3, "control": 0xffe3, "alt": 0xffe9, "option": 0xffe9, "opt": 0xffe9, "shift": 0xffe1, "win": 0xffeb, "windows": 0xffeb, "super": 0xffeb, "meta": 0xffeb}
var signNames = map[string]string{"comma": ",", "period": ".", "slash": "/", "equals": "=", "equal": "=", "hyphen": "-", "minus": "-", "plus": "+", "numpadequal": "="}

func init() {
	for i := uint32(0); i < 10; i++ {
		keyNames["numpad"+strconv.Itoa(int(i))] = 0xffb0 + i
	}
	for i := uint32(1); i <= 24; i++ {
		keyNames["f"+strconv.Itoa(int(i))] = 0xffbd + i
	}
}

// parts takes "ctrl+shift+t" apart.
func parts(combo string) []string {
	c := strings.ToLower(strings.TrimSpace(combo))
	var res []string
	split := func(s string) {
		for _, p := range strings.Split(s, "+") {
			if p = strings.TrimSpace(p); p != "" {
				res = append(res, p)
			}
		}
	}
	if c == "+" || strings.HasSuffix(c, "++") {
		split(strings.TrimRight(c, "+"))
		res = append(res, "+")
	} else {
		split(c)
	}
	if len(res) == 2 && (res[0] == "cmd" || res[0] == "command") && res[1] == "tab" {
		res[0] = "alt"
	}
	return res
}

// combo finds the keys of a shortcut: those that are held, and the one that is pressed.
func (s *Screen) combo(combo string) (mods []byte, key byte) {
	k := &s.keys
	k.lock.Lock()
	defer k.lock.Unlock()
	k.load(s.x)
	group, locked := k.state(s.x)
	any := func(sym uint32) (stroke, bool) {
		for _, g := range []int{group, 0, 1, 2, 3} {
			if t, ok := k.find(sym, g); ok {
				return t, true
			}
		}
		return stroke{}, false
	}
	add := func(sym uint32) {
		t, ok := any(sym)
		if !ok {
			fail("bad_key", "this keyboard has no key for a modifier in \""+combo+"\"")
		}
		for _, m := range mods {
			if m == t.code {
				return
			}
		}
		mods = append(mods, t.code)
	}
	all := parts(combo)
	for i, p := range all {
		if v, ok := signNames[p]; ok {
			p = v
		}
		if m, ok := modNames[p]; ok {
			if i == len(all)-1 && m == 0xffeb && len(all) == 1 {
				t, _ := any(m)
				key = t.code
			} else {
				add(m)
			}
			continue
		}
		if key != 0 {
			fail("bad_key", "more than one key in \""+combo+"\"")
		}
		sym, named := keyNames[p]
		r := []rune(p)
		if !named && len(r) != 1 {
			fail("bad_key", "unknown key \""+p+"\"")
		}
		var t stroke
		ok := false
		if named {
			t, ok = any(sym)
			if ok && sym >= 0xffaa && sym <= 0xffb9 && t.shift && uint16(locked)&k.numlock != 0 {
				t.shift = false
			}
			if !ok && sym == 0xffeb {
				t, ok = any(0xffec)
			}
		} else {
			for _, y := range symsOf(r[0]) {
				if t, ok = any(y); ok {
					break
				}
			}
			// The key of a digit is the same everywhere; on French or Czech keyboards the Shift that types it would make another shortcut of it.
			if r[0] >= '0' && r[0] <= '9' && len(mods) > 0 {
				t.shift = false
			}
			if !ok && len(mods) == 0 {
				var c byte
				if c, _ = k.lend(s.x, symsOf(r[0])); c != 0 {
					s.x.Sync()
					nap(60)
					t, ok = stroke{code: c}, true
				}
			}
		}
		if !ok || t.code == 0 {
			fail("bad_key", "no key for \""+p+"\" on this keyboard")
		}
		key = t.code
		if t.shift {
			add(0xffe1)
		}
		if t.altgr && k.level3 != 0 {
			mods = append(mods, k.level3)
		}
	}
	if key == 0 && len(mods) == 1 { // Shift, Alt or Ctrl by itself, as a game wants it held
		key, mods = mods[0], nil
	}
	if key == 0 {
		fail("bad_key", "no key in \""+combo+"\"")
	}
	return
}
