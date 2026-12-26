package main

// Wayland keeps every program from looking at the windows of others and from using the mouse and the keyboard in them. The way around it that the system
// offers (its portals for the screen and for remote control) is not built here yet. Until it is, that is said, and nothing is tried halfway.

const waylandSays = "This desktop runs on Wayland, and there SwoopDive cannot see the screen or use the mouse and keyboard yet. It needs a session with X11: sign out, " +
	"choose one on the sign-in screen (on Ubuntu 24.04 \"Ubuntu on Xorg\", at the gear in the corner), and sign in again. Not every system offers one."

func wayland(cmd string, r D) D { fail("wayland", waylandSays); return nil }
