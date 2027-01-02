// The helper of SwoopDive for Linux: the live picture of the screen, the mouse and the keyboard on X11, and the controls that programs
// describe for screen readers. One program without any library of its own, driven by lines of JSON.
package main

import (
	_ "embed"
	"fmt"
	"os"
	"os/signal"
	"runtime"
	"strconv"
	"strings"
	"syscall"
)

//go:embed LICENSES.txt
var licenses string

const version = "0.18.0" // 0.18.0: where the areas of a color are right now, and what moves (`eyes`, `moving`), and quick hands (`hand`). 0.17.0: the badge draws on top of the screen (`draw`), and `--shoot` takes a picture or a film for the user; 0.16.0: `--record` tells what the user does by hand, by the names of the controls, so that it can be repeated as steps. 0.15.0: a text stays in the window of its first letter, and `type` says how much went out (`sent`, `left`, `into`). 0.14.0: which screen; a question of the system for a permission or a password is a window like any other, unless a request says `leave`

// These would reach the field for the password when the screen is locked.
var hands = map[string]bool{"click": true, "drag": true, "scroll": true, "turn": true, "type": true, "key": true, "paste": true, "activate": true, "open": true, "react_start": true}
var acts = map[string]bool{"hand": true, "click": true, "drag": true, "beside": true, "move": true, "scroll": true, "turn": true, "type": true, "key": true, "paste": true, "ax_node": true, "activate": true, "open": true, "activity": true, "react_start": true}

func sessionKind() string {
	if os.Getenv("WAYLAND_DISPLAY") != "" || strings.EqualFold(os.Getenv("XDG_SESSION_TYPE"), "wayland") {
		return "wayland"
	}
	if os.Getenv("DISPLAY") != "" {
		return "x11"
	}
	return "none"
}

// keepToItself: what the program that started this one left open (a port, a file) is not handed on to the programs that are started from here.
// They may live longer than both.
func keepToItself() {
	l, err := os.ReadDir("/proc/self/fd")
	if err != nil {
		return
	}
	for _, e := range l {
		if n, err := strconv.Atoi(e.Name()); err == nil && n > 2 {
			syscall.CloseOnExec(n)
		}
	}
}

func main() {
	keepToItself()
	mode := ""
	if len(os.Args) > 1 {
		mode = os.Args[1]
	}
	switch mode {
	case "--version":
		fmt.Println(version)
	case "--licenses": // of what is compiled into this program
		fmt.Print(licenses)
	case "--monitor":
		os.Exit(monitorMode())
	case "--record": // what the person does by hand, by the names of the controls
		own := ""
		if len(os.Args) > 2 {
			own = os.Args[2]
		}
		os.Exit(recordMode(own))
	case "--badge":
		os.Exit(badgeMode())
	case "--shoot": // a picture or a film of a part of the screen, for the user
		os.Exit(shootMode())
	case "--clip":
		os.Exit(clipHolder())
	case "--secret":
		os.Exit(secretMode())
	case "--check":
		send(check())
	case "--pointer":
		os.Exit(pointerMode())
	case "--window":
		os.Exit(windowMode(os.Args[2:]))
	case "":
		serve()
	default:
		fmt.Fprintln(os.Stderr, "unknown option "+mode)
		os.Exit(2)
	}
}

var screenNow *Screen
var screenErr error
var triedAt int64

// theScreen opens the connection when it is first needed, and again when it broke.
func theScreen() *Screen {
	if screenNow != nil && !screenNow.x.dead() {
		return screenNow
	}
	if screenNow == nil && screenErr != nil && ms()-triedAt < 1000 {
		fail("no_display", screenErr.Error())
	}
	triedAt = ms()
	s, err := newScreen()
	if err != nil {
		screenErr = err
		if os.Getenv("DISPLAY") == "" {
			screenErr = fmt.Errorf("there is no desktop to work on (DISPLAY is not set)")
		}
		fail("no_display", screenErr.Error())
	}
	screenNow, screenErr = s, nil
	s.listen()
	return s
}

func serve() {
	stop, end := make(chan os.Signal, 1), make(chan bool, 1)
	signal.Notify(stop, syscall.SIGTERM, syscall.SIGINT, syscall.SIGHUP)
	go func() {
		<-stop
		end <- true
		nap(500) // the command that runs is given this long; then the keys are let go without it
		if os.Getenv("SWOOPDIVE_TRACE") != "" {
			b := make([]byte, 1<<20)
			os.Stderr.Write(b[:runtime.Stack(b, true)])
		}
		if s := screenNow; s != nil {
			s.letAllGo()
			s.x.Flush()
		}
		os.Exit(1)
	}()
	in := make(chan string, 64)
	go lines(func(l string) { pending.Add(1); in <- l }, func() { pending.Add(1); close(in) })
	go func() { // the reader's first answer is a moment faster when this has been done before
		defer func() { recover() }()
		a11yBus()
	}()
loop:
	for {
		select {
		case <-end:
			break loop
		case l, ok := <-in:
			if !ok {
				break loop
			}
			pending.Add(-1)
			if strings.TrimSpace(l) == "" {
				continue
			}
			r := fromJSON(l)
			if r == nil {
				send(D{"ok": false, "code": "bad_json", "error": "the request is not JSON"})
				continue
			}
			if !send(answerTo(r)) {
				break loop
			}
		}
	}
	if s := screenNow; s != nil && !s.x.dead() {
		s.watchStop()
		acting.Lock() // a click that a reflex has begun is brought to its end
		s.letAllGo()
		s.besideMode(false)
		s.giveKeysBack()
		acting.Unlock()
	}
}

func answerTo(r D) (res D) {
	defer func() {
		if p := recover(); p != nil {
			res = errOf(p)
		}
		if id, ok := r["id"]; ok {
			res["id"] = id
		}
	}()
	cmd := str(r, "cmd")
	switch cmd {
	case "ping":
		return ping()
	case "trusted":
		return D{"ok": true, "trusted": true}
	case "signal":
		return D{"ok": true}
	case "check":
		return check()
	}
	if sessionKind() == "wayland" && os.Getenv("SWOOPDIVE_X11") != "1" {
		return wayland(cmd, r)
	}
	return x11Cmd(theScreen(), cmd, r)
}

func x11Cmd(s *Screen, cmd string, r D) D {
	if watch.on && (cmd == "ax_tree" || cmd == "hit") {
		watch.Lock()
		watch.goodUntil = 0
		watch.Unlock()
		watch.wantSoon()
	}
	if hands[cmd] && darkNow() != "" {
		fail("locked", "the screen is locked")
	}
	leaveAsks.Store(r["leave"] == true)
	s.may(cmd, r)
	if acts[cmd] {
		acting.Lock()
		defer acting.Unlock()
	}
	switch cmd {
	case "browser":
		return D{"ok": true, "name": browser()}
	case "usual_app":
		name := ""
		if e := appFor(str(r, "file")); e != nil {
			name = e.Name
		}
		return D{"ok": true, "name": name}
	case "caret":
		return s.caret()
	case "keys":
		return s.keysReady()
	case "front":
		w, _ := s.front()
		return D{"ok": true, "front": s.appOf(w), "secureInput": false}
	case "activate":
		return s.activate(r)
	case "open":
		return s.open(r)
	case "ax_tree":
		return s.tree(r)
	case "ax_node":
		return s.nodeCmd(r)
	case "hit":
		return s.hit(r)
	case "click":
		return s.click(r)
	case "drag":
		return s.drag(r)
	case "beside":
		return s.besideMode(yes(r, "on"))
	case "move": // it stays there: what opens under it needs it
		h := &s.hand
		h.lock.Lock()
		defer h.lock.Unlock()
		s.borrow()
		s.moveTo(round(num(r, "x", 0)), round(num(r, "y", 0)))
		h.seen = s.pointer()
		h.mark(s)
		return D{"ok": true}
	case "hush": // the key by which every screen reader falls silent
		if s.askKeys() {
			return D{"ok": true, "silent": true}
		}
		_, c := s.combo("ctrl")
		s.pressKey(c, true)
		s.x.Sync()
		nap(20)
		s.pressKey(c, false)
		s.x.Sync()
		return D{"ok": true}
	case "scroll":
		return s.scroll(r)
	case "shapes":
		if b, ok := r["boxes"]; ok {
			return s.inks(list(b))
		}
		if b, ok := r["cuts"]; ok {
			return s.cuts(list(b))
		}
		return s.shapes(yes(r, "all"), yes(r, "marks"), obj(r["area"]))
	case "react_start":
		return s.reactStart(r)
	case "react_status":
		return reactStatus()
	case "react_stop":
		return reactStop()
	case "turn":
		return s.turn(r)
	case "type":
		return s.typeText(r)
	case "key":
		return s.key(r)
	case "paste":
		return s.paste(r)
	case "activity":
		return s.activity(r)
	case "watch_start":
		return s.watchStart(r)
	case "hand": // hand.go
		return s.handCmd(r)
	case "watch_stop":
		s.handOff()
		s.watchStop()
		return D{"ok": true}
	case "screens":
		return s.screens()
	case "to_screen":
		return s.toScreen(r)
	case "watch_status":
		return s.watchStatus(int64(clamp(num(r, "maxAge", 16), 0, 200)))
	case "settle":
		return s.settle(r)
	case "patch":
		return s.patch(r)
	case "diary":
		return diary.tell(r)
	case "eyes": // the live eyes (eyes.go)
		return s.eyes(r)
	case "moving":
		return s.moving(r)
	case "frame":
		return s.frame(r)
	}
	fail("bad_cmd", "unknown command "+cmd)
	return nil
}

func ping() D {
	d := D{"ok": true, "version": version, "trusted": true, "platform": "linux", "layout": "atspi", "pid": os.Getpid(), "session": sessionKind()}
	if n := sessionNote(); n != "" {
		d["note"] = n
	}
	return d
}
