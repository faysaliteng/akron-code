package main

import "testing"

func TestDisplays(t *testing.T) {
	names := []string{"eDP-1", "DP-2", "DP-2", ""}
	for i, want := range []string{"eDP-1", "DP-2", "DP-2#2", "#1"} {
		if k := keyOf(names, i); k != want || pick(names, k) != i {
			t.Errorf("display %d: key %q, found at %d", i, k, pick(names, k))
		}
	}
	if pick(names, "") != -1 || pick(names, "HDMI-1") != -1 {
		t.Error("none chosen, or one that is not there")
	}
	// left of the main one and above it: negative places
	left := Rect{-1920, -180, 1920, 1080}
	for _, w := range []Rect{{100, 100, 800, 600}, {100, 100, 3000, 2000}, {-500, 900, 8, 8}} {
		r := fitting(w, left)
		if r.X < left.X || r.Y < left.Y || r.X+r.W > left.X+left.W || r.Y+r.H > left.Y+left.H || r.W > w.W || r.H > w.H {
			t.Errorf("%v does not lie on %v", r, left)
		}
	}
}
