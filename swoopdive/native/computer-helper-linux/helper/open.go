package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// Bringing an app to the front, and starting one by its name.

var opened = map[string]uint32{} // names that `open` was asked for, and the window that came

func (s *Screen) alive(id uint32) bool {
	_, err := s.x.Call(rq(14, 0).u32(id))
	return err == nil
}

// windowOf finds the window that a name means.
func (s *Screen) windowOf(name string) (Win, bool) {
	q := strings.TrimSpace(name)
	if q == "" {
		return s.front()
	}
	low := strings.ToLower(q)
	all := s.appWindows()
	if id, ok := opened[low]; ok {
		for _, w := range all {
			if w.ID == id {
				return w, true
			}
		}
		delete(opened, low)
	}
	if pid, err := strconv.Atoi(q); err == nil {
		for _, w := range all {
			if w.Pid == pid {
				return w, true
			}
		}
	}
	type said struct{ n, file, t, id, gen string }
	as := make([]said, len(all))
	for i, w := range all {
		p := procOf(w.Pid)
		as[i] = said{n: strings.ToLower(s.appOf(w)["name"].(string)), file: p.file, t: strings.ToLower(plainTitle(w.Title))}
		if e := entryOf(w, p.file); e != nil {
			as[i].id, as[i].gen = strings.ToLower(e.ID), strings.ToLower(e.Generic)
		}
	}
	want := ""
	if also[low] != "" {
		if e := findApp(low); e != nil {
			want = strings.ToLower(e.ID)
		}
	}
	for pass := 0; pass < 7; pass++ {
		for i, w := range all {
			a := as[i]
			ok := false
			switch pass {
			case 0:
				ok = a.n == low || a.file == low || a.id == low || strings.EqualFold(w.Class, low)
			case 1:
				ok = a.t == low || (want != "" && a.id == want)
			case 2:
				ok = len(low) > 2 && strings.Contains(a.n, low)
			case 3:
				ok = a.gen != "" && a.gen == low
			case 4:
				ok = strings.HasSuffix(a.t, " - "+low) || strings.HasSuffix(a.t, " — "+low)
			case 5:
				ok = len(a.n) > 3 && strings.Contains(low, a.n)
			case 6:
				ok = len(low) > 3 && strings.Contains(a.t, low)
			}
			if ok {
				return w, true
			}
		}
	}
	return Win{}, false
}

// isFront: the window itself, or one of its dialogs.
func (s *Screen) isFront(id uint32) bool {
	f := s.activeID()
	for k := 0; k < 6 && f != 0; k++ {
		if f == id {
			return true
		}
		f = s.x.Prop(f, "WM_TRANSIENT_FOR").one()
	}
	return false
}

func (s *Screen) raise(w Win) bool {
	x := s.x
	if s.askKeys() { // the question keeps its place until the person has answered it
		return false
	}
	for k := 0; k < 4 && !s.isFront(w.ID); k++ {
		if k >= 2 { // the window manager does not answer to it, or there is none
			x.Do(rq(8, 0).u32(w.ID))
			x.Do(rq(12, 0).u32(w.ID).u16(64, 0).u32(0))
			x.Do(rq(42, 2).u32(w.ID, 0))
			x.Flush()
		}
		x.ClientMessage(w.ID, "_NET_ACTIVE_WINDOW", 2, 0, 0)
		for i := 0; i < 20 && !s.isFront(w.ID); i++ {
			nap(10)
		}
	}
	return s.isFront(w.ID)
}

func (s *Screen) activate(r D) D {
	app := str(r, "app")
	w, ok := s.windowOf(app)
	if strings.TrimSpace(app) == "" || !ok {
		fail("not_running", "app not running: "+app)
	}
	return D{"ok": true, "front": s.raise(w), "app": s.appOf(w)}
}

// cleanEnv is the surroundings an app is started in: the person's own, without what belongs to SwoopDive's own window (an AppImage brings its libraries along).
func cleanEnv() []string {
	var env []string
	appdir := os.Getenv("APPDIR")
	for _, kv := range os.Environ() {
		k, v, _ := strings.Cut(kv, "=")
		switch k {
		case "ELECTRON_RUN_AS_NODE", "APPDIR", "APPIMAGE", "ARGV0", "OWD", "LD_LIBRARY_PATH", "LD_PRELOAD", "NODE_OPTIONS", "CHROME_DESKTOP", "GDK_BACKEND", "ORIGINAL_XDG_CURRENT_DESKTOP", "DESKTOP_STARTUP_ID", "XDG_ACTIVATION_TOKEN":
			continue
		}
		if strings.HasPrefix(k, "SWOOPDIVE_") {
			continue
		}
		if appdir != "" && strings.Contains(v, appdir) {
			var keep []string
			for _, p := range strings.Split(v, ":") {
				if !strings.HasPrefix(p, appdir) {
					keep = append(keep, p)
				}
			}
			if len(keep) == 0 {
				continue
			}
			kv = k + "=" + strings.Join(keep, ":")
		}
		env = append(env, kv)
	}
	return append(env, "GNOME_ACCESSIBILITY=1", "ACCESSIBILITY_ENABLED=1", "QT_ACCESSIBILITY=1", "QT_LINUX_ACCESSIBILITY_ALWAYS_ON=1") // so that it says what its controls are called
}

func start(args []string) error {
	prog := inPath(args[0])
	if prog == "" {
		return os.ErrNotExist
	}
	c := exec.Command(prog, args[1:]...)
	c.Env = cleanEnv()
	c.Dir = os.Getenv("HOME")
	c.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := c.Start(); err != nil {
		return err
	}
	go c.Wait()
	return nil
}

func startEntry(e *Entry, fresh bool) error {
	line := e.Exec
	if fresh && e.Fresh != "" {
		line = e.Fresh
	}
	args := split(line)
	if e.Shell { // a program that lives in a terminal
		t := usual("terminal")
		if t == nil {
			return os.ErrNotExist
		}
		how := "-e"
		if f := progOf(t.Exec); f == "gnome-terminal" || f == "kgx" || f == "ptyxis" {
			how = "--"
		} else if f == "xfce4-terminal" {
			how = "-x"
		}
		args = append(append(split(t.Exec), how), args...)
	}
	return start(args)
}

func badName(q string) bool {
	return q == "" || len(q) > 120 || strings.ContainsAny(q, "/\\:\"<>|~\n\r")
}

// open starts an app by the name it has in the menu of apps, or brings the one that runs to the front. Never a path, a link or a command line.
func (s *Screen) open(r D) D {
	q := strings.TrimSpace(str(r, "app"))
	if f := str(r, "file"); f != "" {
		return s.openFile(q, f)
	}
	low, fresh := strings.ToLower(q), yes(r, "fresh")
	if badName(q) {
		fail("bad_target", "apps are opened by name only")
	}
	came := ms()
	// A program only tells about its controls when the accessibility service is there as it starts. Right after signing in, or in SwoopDive's first moment, it may not be yet.
	up := make(chan bool, 1)
	go func() {
		defer func() { recover(); up <- true }()
		a11yBus()
	}()
	select {
	case <-up:
	case <-time.After(1500 * time.Millisecond):
	}
	if !fresh {
		if w, ok := s.windowOf(q); ok {
			was := s.isFront(w.ID) && !w.Hidden
			front := s.raise(w)
			return D{"ok": true, "via": "running", "front": front, "was": was, "app": s.appOf(w), "waited": ms() - came}
		}
	}
	e := findApp(low)
	if e == nil {
		fail("not_found", "no app named \""+q+"\" among the installed apps")
	}
	before := map[uint32]bool{}
	for _, w := range s.appWindows() {
		before[w.ID] = true
	}
	if err := startEntry(e, fresh); err != nil {
		fail("not_found", "\""+e.Name+"\" could not be started: "+err.Error())
	}
	asked := ms()
	for ms()-asked < 20000 {
		nap(15)
		all := s.appWindows()
		for _, w := range all {
			if before[w.ID] || w.Box.W < 60 || w.Box.H < 40 || w.Hidden {
				continue
			}
			opened[low] = w.ID
			front := s.raise(w)
			return D{"ok": true, "via": "menu", "front": front, "app": s.appOf(w), "askedMs": asked - came, "windowMs": ms() - asked}
		}
		if ms()-asked > 1500 && !fresh { // it took a window that was there
			if w, ok := s.windowOf(q); ok {
				return D{"ok": true, "via": "menu", "front": s.raise(w), "app": s.appOf(w)}
			}
		}
	}
	return D{"ok": true, "via": "menu", "front": false, "app": nil}
}

// appFor is the app that this desktop opens a file with, or nil.
func appFor(file string) *Entry {
	for _, m := range strings.Split(strings.TrimSpace(ask(3000, "xdg-mime", "query", "filetype", file)), "\n") {
		m, _, _ = strings.Cut(strings.TrimSpace(m), ";")
		if m == "" {
			continue
		}
		for _, id := range defaultsFor(m) {
			if e := byID(id); e != nil {
				return e
			}
		}
		all := entries()
		for i := range all {
			for _, k := range all[i].Mimes {
				if strings.EqualFold(k, m) && !all[i].Hidden {
					return &all[i]
				}
			}
		}
	}
	return nil
}

// openFile opens a file of the person's in its usual app, or in the one that is named.
func (s *Screen) openFile(q, file string) D {
	if !filepath.IsAbs(file) {
		fail("bad_target", "a file is opened by its whole path")
	}
	if _, err := os.Stat(file); err != nil {
		fail("not_found", "there is no such file")
	}
	var e *Entry
	if q == "" {
		e = appFor(file)
	} else if badName(q) {
		fail("bad_target", "apps are opened by name only")
	} else if e = findApp(strings.ToLower(q)); e == nil {
		fail("not_found", "no app named \""+q+"\" among the installed apps")
	}
	if e == nil {
		fail("not_found", "no app on this computer opens this kind of file by itself")
	}
	titles := map[uint32]string{}
	for _, w := range s.appWindows() {
		titles[w.ID] = w.Title
	}
	args := split(e.Exec)
	if i := slices.Index(args, "@@"); i > 0 { // Flatpak: the files stand between two of these
		args = slices.Insert(args, i+1, file)
	} else if i := slices.Index(args, "@@u"); i > 0 {
		args = slices.Insert(args, i+1, file)
	} else {
		args = append(args, file)
	}
	if err := start(args); err != nil {
		fail("not_found", "\""+e.Name+"\" could not be started: "+err.Error())
	}
	name := strings.ToLower(filepath.Base(file))
	stem := strings.TrimSuffix(name, filepath.Ext(name))
	for came := ms(); ms()-came < 15000; nap(20) {
		for _, w := range s.appWindows() {
			was, old := titles[w.ID]
			if old && was == w.Title || w.Box.W < 60 || w.Box.H < 40 {
				continue
			}
			if t := strings.ToLower(w.Title); !strings.Contains(t, stem) && ms()-came < 4000 { // the picture of an app that starts comes before its window
				continue
			}
			return D{"ok": true, "front": s.raise(w), "app": s.appOf(w)}
		}
	}
	return D{"ok": true, "front": false, "app": nil}
}

// browser names the person's default browser.
func browser() string {
	for _, m := range []string{"x-scheme-handler/https", "x-scheme-handler/http", "text/html"} {
		for _, id := range defaultsFor(m) {
			if e := byID(id); e != nil {
				return e.Name
			}
		}
	}
	if l, err := os.Readlink("/etc/alternatives/x-www-browser"); err == nil {
		f := strings.ToLower(filepath.Base(l))
		for _, e := range entries() {
			if progOf(e.Exec) == f {
				return e.Name
			}
		}
	}
	best := ""
	for _, e := range entries() {
		if hasKind(&e, "WebBrowser") && !e.Hidden && (best == "" || strings.Contains(strings.ToLower(e.Name), "firefox")) {
			best = e.Name
		}
	}
	return best
}
