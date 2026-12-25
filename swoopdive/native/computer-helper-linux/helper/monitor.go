package main

import (
	"bufio"
	"os"
	"time"
)

// `--monitor`: tells when the person uses the mouse or the keyboard, never which key; and the emergency stop, Escape twice within a second.

func endWithParent(last func()) {
	r := bufio.NewReader(os.Stdin)
	for {
		if _, err := r.ReadString('\n'); err != nil {
			break
		}
	}
	if last != nil {
		last()
	}
	os.Exit(0)
}

func monitorMode() int {
	s, err := newScreen()
	if err != nil {
		send(D{"evt": "error", "code": "no_display", "error": err.Error()})
		return 2
	}
	x := s.x
	e := x.Ext("XInputExtension")
	if !e.ok {
		send(D{"evt": "error", "code": "no_hook", "error": "this X server does not tell what its devices do (its XInput extension is missing)"})
		return 2
	}
	events := make(chan D, 500)
	note := func(d D) {
		d["t"] = nowMs()
		select {
		case events <- d:
		default:
		}
	}
	var esc byte
	s.keys.lock.Lock()
	s.keys.load(x)
	if t, ok := s.keys.find(0xff1b, 0); ok {
		esc = t.code
	}
	s.keys.lock.Unlock()
	lastEsc, lastMove := int64(-10000), int64(-1000)
	x.OnEvent = func(b []byte) {
		if b[0]&0x7f != 35 || len(b) < 32 {
			return
		}
		kind := le.Uint16(b[8:])
		if kind == 11 {
			go s.askDevices()
			return
		}
		s.hand.in.Lock()
		d, known := s.hand.devices[le.Uint16(b[20:])]
		s.hand.in.Unlock()
		if !known || d.test {
			return
		}
		n := le.Uint32(b[16:])
		switch kind {
		case 13:
			if byte(n) == esc {
				if t := ms(); t-lastEsc < 1000 && t-lastEsc > 40 {
					note(D{"evt": "stop", "why": "esc2"})
					lastEsc = -10000
				} else {
					lastEsc = t
				}
			}
			note(D{"evt": "input", "kind": "key"}) // that a key was pressed, never which one
		case 15:
			if n >= 4 && n <= 7 {
				note(D{"evt": "input", "kind": "scroll"})
			} else {
				note(D{"evt": "input", "kind": "click"})
			}
		case 17:
			if le.Uint16(b[22:]) > 0 && len(b) >= 36 && le.Uint32(b[32:])&3 == 0 {
				return // the wheel, which comes as a button too
			}
			if t := ms(); t-lastMove >= 50 {
				lastMove = t
				note(D{"evt": "input", "kind": "mouse"})
			}
		}
	}
	if err := s.listen(); err != nil {
		send(D{"evt": "error", "code": "no_hook", "error": err.Error()})
		return 2
	}
	send(D{"evt": "ready", "version": version, "pid": os.Getpid()})
	go endWithParent(nil)
	for {
		select {
		case d := <-events:
			if !send(d) {
				return 0
			}
		case <-time.After(2 * time.Second):
			if x.dead() {
				return 0
			}
		}
	}
}
