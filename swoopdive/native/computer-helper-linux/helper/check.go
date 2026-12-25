package main

import (
	"os"
	"os/exec"
	"strings"
	"time"
)

// What this desktop lacks, in words: the app shows them as they are.

func sessionNote() string {
	switch sessionKind() {
	case "none":
		return "There is no desktop to work on: SwoopDive has to be started inside your desktop session."
	case "wayland":
		return waylandSays
	}
	return ""
}

func haveProg(name string) bool { _, err := exec.LookPath(name); return err == nil }

func isDebian() bool { return haveProg("apt-get") }

func installHint(deb, rpm string) string {
	switch {
	case isDebian():
		return "sudo apt install " + deb
	case haveProg("dnf"):
		return "sudo dnf install " + rpm
	case haveProg("pacman"):
		return "sudo pacman -S " + rpm
	case haveProg("zypper"):
		return "sudo zypper install " + rpm
	}
	return ""
}

func check() (res D) {
	var missing []D
	lack := func(what, why, fix string) {
		d := D{"what": what, "why": why}
		if fix != "" {
			d["fix"] = fix
		}
		missing = append(missing, d)
	}
	res = D{"ok": true, "session": sessionKind(), "version": version, "desktop": os.Getenv("XDG_CURRENT_DESKTOP"), "works": sessionKind() == "x11"}
	if n := sessionNote(); n != "" {
		res["note"] = n
	}
	defer func() {
		if missing == nil {
			missing = []D{}
		}
		res["missing"] = missing
	}()
	if _, err := sessionBus(); err != nil {
		lack("the message bus of the desktop", "without it SwoopDive cannot read the names of buttons and fields", installHint("dbus-user-session", "dbus-daemon"))
	} else if _, err := a11yBus(); err != nil {
		lack("the accessibility service", "without it SwoopDive sees the screen but not the names of buttons and fields", installHint("at-spi2-core", "at-spi2-core"))
	}
	if !haveProg("zenity") && !haveProg("kdialog") {
		lack("a program that asks questions", "SwoopDive has to ask you before some steps; until zenity or kdialog is there, the answer is always no", installHint("zenity", "zenity"))
	}
	if sessionKind() == "x11" {
		x, err := dialX(displayName())
		if err != nil {
			lack("the X server", err.Error(), "")
			return
		}
		defer x.c.Close()
		res["composited"] = composited(x)
		for _, e := range [][2]string{{"XTEST", "without it no mouse and no keyboard can be used"}, {"XInputExtension", "without it your own mouse and keys cannot be told apart from SwoopDive's"}, {"Composite", "without it SwoopDive's own pointer hides what lies under it"}, {"SHAPE", "without it the pointer and the sign cannot be drawn"}} {
			if !x.Ext(e[0]).ok {
				lack("the "+e[0]+" extension of the X server", e[1], "")
			}
		}
	}
	return
}

// runs a program for a short answer.
func ask(limit int, name string, args ...string) string {
	c := exec.Command(name, args...)
	done := make(chan string, 1)
	go func() { b, _ := c.Output(); done <- strings.TrimSpace(string(b)) }()
	select {
	case v := <-done:
		return v
	case <-time.After(time.Duration(limit) * time.Millisecond):
		if c.Process != nil {
			c.Process.Kill()
		}
		return ""
	}
}
