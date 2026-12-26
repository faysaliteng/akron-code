package main

import (
	"bufio"
	"encoding/base64"
	"encoding/json"
	"os"
	"os/exec"
	"strings"
	"syscall"
)

// A long text at once, through the clipboard, which holds afterwards what it held before. On X11 the clipboard is no store: whoever
// copied something keeps it and hands it out when asked. So the old content is read in every form it has, the text is offered for a
// moment, and then a small process of its own offers the old content again, for as long as nobody copies anything else.

type form struct {
	Target string `json:"target"`
	Type   string `json:"type"`
	Format byte   `json:"format"`
	Data   string `json:"data"` // base64
	data   []byte
}

type sending struct {
	w    uint32
	prop uint32
	typ  uint32
	form byte
	left []byte
}

type clipboard struct {
	s     *Screen
	win   uint32
	ev    chan []byte
	parts []*sending
}

const chunk = 200000

func (s *Screen) clipWindow() *clipboard {
	if s.clip != nil {
		return s.clip
	}
	c := &clipboard{s: s, win: s.x.NewID(), ev: make(chan []byte, 4000)}
	s.x.Do(rq(1, 0).u32(c.win, s.x.Root).u16(-10, -10, 1, 1, 0, 2).u32(0, 1<<9|1<<11, 1, 1<<22)) // an InputOnly window, never shown
	s.x.Sync()
	s.clip = c
	return c
}

// event is called by the reader of the X connection and must not wait.
func (c *clipboard) event(b []byte) {
	select {
	case c.ev <- b:
	default:
	}
}
func (c *clipboard) drain() {
	for {
		select {
		case <-c.ev:
		default:
			return
		}
	}
}
func (c *clipboard) owner() uint32 {
	b, err := c.s.x.Call(rq(23, 0).u32(c.s.x.Atom("CLIPBOARD")))
	if err != nil {
		return 0
	}
	return le.Uint32(b[8:])
}
func (c *clipboard) own(w uint32) bool {
	c.s.x.Do(rq(22, 0).u32(w, c.s.x.Atom("CLIPBOARD"), 0))
	c.s.x.Flush()
	return c.owner() == w
}

type got struct {
	typ    uint32
	format byte
	data   []byte
}

// take reads a property of our window and removes it.
func (c *clipboard) take(prop uint32) (got, bool) {
	x := c.s.x
	var g got
	for off := uint32(0); ; {
		b, err := x.Call(rq(20, 0).u32(c.win, prop, 0, off, 1<<20))
		if err != nil || b[1] == 0 {
			return g, false
		}
		g.typ, g.format = le.Uint32(b[8:]), b[1]
		n := int(le.Uint32(b[16:])) * int(b[1]) / 8
		g.data = append(g.data, b[32:32+n]...)
		if le.Uint32(b[12:]) == 0 {
			break
		}
		off += uint32(n / 4)
	}
	x.Do(rq(19, 0).u32(c.win, prop))
	x.Flush()
	return g, true
}

func (c *clipboard) wait(until int64, ok func(b []byte) bool) bool {
	for {
		left := until - ms()
		if left <= 0 {
			return false
		}
		select {
		case b := <-c.ev:
			if ok(b) {
				return true
			}
		case <-after(int(left)):
			return false
		}
	}
}

// ask gets the content of the clipboard in one form.
func (c *clipboard) ask(target string, until int64, limit int) (got, bool) {
	x := c.s.x
	sel, tar, prop := x.Atom("CLIPBOARD"), x.Atom(target), x.Atom("_SWOOPDIVE_CLIP")
	x.Do(rq(19, 0).u32(c.win, prop))
	x.Do(rq(24, 0).u32(c.win, sel, tar, prop, 0))
	x.Flush()
	there := false
	if !c.wait(until, func(b []byte) bool {
		if b[0]&0x7f == 31 && le.Uint32(b[8:]) == c.win && le.Uint32(b[16:]) == tar {
			there = le.Uint32(b[20:]) != 0
			return true
		}
		return false
	}) || !there {
		return got{}, false
	}
	incr := x.Atom("INCR")
	c.drain()
	g, ok := c.take(prop)
	if !ok || g.typ != incr {
		return g, ok
	}
	all := got{}
	for { // in parts
		if !c.wait(until, func(b []byte) bool {
			return b[0]&0x7f == 28 && le.Uint32(b[4:]) == c.win && le.Uint32(b[8:]) == prop && b[16] == 0
		}) {
			return all, false
		}
		g, ok := c.take(prop)
		if !ok {
			return all, false
		}
		if len(g.data) == 0 {
			return all, true
		}
		all.typ, all.format, all.data = g.typ, g.format, append(all.data, g.data...)
		if len(all.data) > limit {
			return all, false
		}
	}
}

// keepAll copies what is on the clipboard, in every form it is there. The answer says what cannot be kept, and then nothing was touched.
func (c *clipboard) keepAll() (forms []form, why string) {
	x := c.s.x
	if c.owner() == 0 {
		return nil, ""
	}
	until := ms() + 800
	t, ok := c.ask("TARGETS", ms()+500, 1<<20)
	if !ok {
		return nil, "its program does not answer"
	}
	var names []string
	png := false
	for i := 0; i+4 <= len(t.data); i += 4 {
		if n := x.AtomName(le.Uint32(t.data[i:])); n != "" {
			names = append(names, n)
			png = png || n == "image/png"
		}
	}
	if len(names) > 80 {
		return nil, "too many forms"
	}
	size := 0
	for _, n := range names {
		switch n {
		case "TARGETS", "TIMESTAMP", "MULTIPLE", "SAVE_TARGETS", "DELETE", "INSERT_PROPERTY", "INSERT_SELECTION", "COMPOUND_TEXT":
			continue
		}
		if png && strings.HasPrefix(n, "image/") && n != "image/png" && n != "image/jpeg" && n != "image/svg+xml" {
			continue // the same picture once more; every program that takes pictures takes this form
		}
		g, ok := c.ask(n, until, 64<<20)
		if !ok {
			if ms() >= until {
				return nil, "it takes too long"
			}
			continue // named, but not there
		}
		if size += len(g.data); size > 64<<20 {
			return nil, "it is too large"
		}
		forms = append(forms, form{Target: n, Type: x.AtomName(g.typ), Format: g.format, data: g.data})
	}
	if len(forms) == 0 && len(names) > 0 {
		return nil, "it cannot be read"
	}
	return forms, ""
}

// serve answers one request for what we offer.
func (c *clipboard) serve(b []byte, forms []form, may func(w uint32, target string) bool) {
	x := c.s.x
	at, w, sel, target, prop := le.Uint32(b[4:]), le.Uint32(b[12:]), le.Uint32(b[16:]), le.Uint32(b[20:]), le.Uint32(b[24:])
	if prop == 0 {
		prop = target
	}
	name := x.AtomName(target)
	done := uint32(0)
	switch {
	case name == "TARGETS":
		l := []uint32{x.Atom("TARGETS")}
		for _, f := range forms {
			l = append(l, x.Atom(f.Target))
		}
		var d []byte
		for _, v := range l {
			d = le.AppendUint32(d, v)
		}
		x.Do(rq(18, 0).u32(w, prop, 4).u8(32, 0, 0, 0).u32(uint32(len(l))).raw(d))
		done = prop
	default:
		for _, f := range forms {
			if f.Target != name || !may(w, name) {
				continue
			}
			typ := x.Atom(f.Type)
			if len(f.data) > chunk { // in parts: the other side removes each one when it has it
				x.Do(rq(2, 0).u32(w, 1<<11, 1<<22))
				x.Do(rq(18, 0).u32(w, prop, x.Atom("INCR")).u8(32, 0, 0, 0).u32(1, uint32(len(f.data))))
				c.parts = append(c.parts, &sending{w, prop, typ, f.Format, f.data})
			} else {
				x.Do(rq(18, 0).u32(w, prop, typ).u8(f.Format, 0, 0, 0).u32(uint32(len(f.data) / max(1, int(f.Format)/8))).raw(f.data))
			}
			done = prop
			break
		}
	}
	e := rq(31, 0).u32(at, w, sel, target, done)
	x.Do(rq(25, 0).u32(w, 0).raw(append(e.b, make([]byte, 32-len(e.b))...)))
	x.Flush()
}

// next sends the following part of something long.
func (c *clipboard) next(b []byte) {
	if b[16] != 1 {
		return
	}
	w, prop := le.Uint32(b[4:]), le.Uint32(b[8:])
	for i, p := range c.parts {
		if p.w != w || p.prop != prop {
			continue
		}
		n := min(chunk, len(p.left))
		c.s.x.Do(rq(18, 0).u32(w, prop, p.typ).u8(p.form, 0, 0, 0).u32(uint32(n / max(1, int(p.form)/8))).raw(p.left[:n]))
		c.s.x.Flush()
		p.left = p.left[n:]
		if n == 0 {
			c.parts = append(c.parts[:i], c.parts[i+1:]...)
		}
		return
	}
}

// handOver gives the old content to a process of its own, which outlives this one.
func handOver(forms []form) bool {
	me, err := os.Executable()
	if err != nil {
		return false
	}
	c := exec.Command(me, "--clip")
	c.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	in, err := c.StdinPipe()
	if err != nil {
		return false
	}
	out, err := c.StdoutPipe()
	if err != nil || c.Start() != nil {
		return false
	}
	go func() {
		j := json.NewEncoder(in)
		for _, f := range forms {
			f.Data = base64.StdEncoding.EncodeToString(f.data)
			if j.Encode(f) != nil {
				break
			}
		}
		in.Close()
	}()
	ok := make(chan bool, 1)
	go func() {
		l, _ := bufio.NewReader(out).ReadString('\n')
		ok <- strings.HasPrefix(l, "ok")
		out.Close()
		c.Wait()
	}()
	select {
	case r := <-ok:
		return r
	case <-after(3000):
		return false
	}
}

// clipHolder is the small process: `--clip`.
func clipHolder() int {
	s, err := newScreen()
	if err != nil {
		return 1
	}
	var forms []form
	d := json.NewDecoder(bufio.NewReader(os.Stdin))
	for {
		var f form
		if d.Decode(&f) != nil {
			break
		}
		f.data, _ = base64.StdEncoding.DecodeString(f.Data)
		f.Data = ""
		forms = append(forms, f)
	}
	c := s.clipWindow()
	if !c.own(c.win) {
		return 1
	}
	os.Stdout.WriteString("ok\n")
	os.Stdout.Close()
	for {
		select {
		case b := <-c.ev:
			switch b[0] & 0x7f {
			case 30:
				c.serve(b, forms, func(uint32, string) bool { return true })
			case 28:
				c.next(b)
			case 29:
				return 0 // somebody has copied something else
			}
		case <-after(5000):
			if s.x.dead() {
				return 0
			}
		}
	}
}

func (s *Screen) isTerminal(w Win) bool {
	app := s.appOf(w)
	n, _ := app["name"].(string)
	b, _ := app["bundleId"].(string)
	for _, v := range []string{w.Class, w.Instance, n, b} {
		v = strings.ToLower(v)
		for _, t := range terminals {
			if v == strings.ToLower(t) {
				return true
			}
		}
		if strings.Contains(v, "terminal") || v == "konsole" || v == "ptyxis" || v == "uxterm" {
			return true
		}
	}
	return false
}

// paste: `pasted` false says that nothing was typed, and `why` whether the clipboard could not be kept or the program did not take it.
func (s *Screen) paste(r D) D {
	text := strings.ReplaceAll(strings.ReplaceAll(str(r, "text"), "\r\n", "\n"), "\r", "\n")
	wait, rest := int64(clamp(num(r, "waitMs", 2500), 100, 8000)), int(clamp(num(r, "restMs", 120), 20, 2000))
	t0 := ms()
	no := func(why, detail string) D {
		d := D{"ok": true, "pasted": false, "why": why}
		if detail != "" {
			d["detail"] = detail
		}
		return d
	}
	if num(r, "pid", 0) > 0 {
		return no("not in front", "")
	}
	if text == "" || strings.Contains(text, "\x00") {
		return no("text", "")
	}
	s.awake()
	front, ok := s.front()
	if !ok {
		return no("not in front", "")
	}
	c := s.clipWindow()
	c.drain()
	c.parts = nil
	kept, why := c.keepAll()
	if why != "" {
		return no("clipboard", why)
	}
	utf := []byte(text)
	forms := []form{{Target: "UTF8_STRING", Type: "UTF8_STRING", Format: 8, data: utf}, {Target: "text/plain;charset=utf-8", Type: "text/plain;charset=utf-8", Format: 8, data: utf}, {Target: "text/plain", Type: "text/plain", Format: 8, data: utf}}
	if len(utf) == len([]rune(text)) { // plain letters only
		forms = append(forms, form{Target: "STRING", Type: "STRING", Format: 8, data: utf})
	}
	forms = append(forms, form{Target: "x-kde-passwordManagerHint", Type: "x-kde-passwordManagerHint", Format: 8, data: []byte("secret")}) // programs that keep a history of the clipboard leave out what bears this
	if !c.own(c.win) {
		return no("clipboard", "another program holds it")
	}
	pressed, asked, refused, lost := int64(-1), int64(-1), 0, false
	pids := map[uint32]int{}
	may := func(w uint32, target string) bool {
		if target == "x-kde-passwordManagerHint" {
			return true
		}
		pid, known := pids[w]
		if !known {
			pid = s.pidsOf([]uint32{w})[0]
			pids[w] = pid
		}
		mine := w&^s.x.mask == front.ID&^s.x.mask
		if pressed < 0 || !(mine || (pid != 0 && pid == front.Pid)) {
			refused++
			return false
		}
		if asked < 0 {
			asked = ms()
		}
		return true
	}
	pump := func(until int64, stop func() bool) {
		for !stop() {
			left := until - ms()
			if left <= 0 {
				return
			}
			select {
			case b := <-c.ev:
				switch b[0] & 0x7f {
				case 30:
					c.serve(b, forms, may)
				case 28:
					c.next(b)
				case 29:
					lost = true
				}
			case <-after(int(min(left, 20))):
			}
		}
	}
	pump(ms()+25, func() bool { return false })
	combo := "ctrl+v"
	if s.isTerminal(front) {
		combo = "ctrl+shift+v"
	}
	// what was there comes back in any case
	back := func() bool {
		if lost || c.owner() != c.win {
			return true // somebody has copied something meanwhile, and that stays
		}
		if len(kept) == 0 {
			return c.own(0)
		}
		return handOver(kept)
	}
	keyed := make(chan any, 1)
	pressed = ms()
	go func() {
		defer func() { keyed <- recover() }()
		s.key(D{"combo": combo})
	}()
	pump(pressed+wait, func() bool { return asked >= 0 || lost })
	if e := <-keyed; e != nil {
		back()
		panic(e)
	}
	took := asked >= 0
	if took {
		pump(ms()+int64(rest), func() bool { return false })
		pump(ms()+3000, func() bool { return len(c.parts) == 0 })
	}
	kb := back()
	s.hand.mark(s)
	d := D{"ok": true, "pasted": took, "typed": 0, "via": "clipboard", "why": "not taken", "kept": kb, "refused": refused, "takenMs": -1, "ms": ms() - t0}
	if took {
		d["typed"], d["why"], d["takenMs"] = len([]rune(text)), "", asked-pressed
	}
	return d
}
