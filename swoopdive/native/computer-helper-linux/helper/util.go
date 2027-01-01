package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// D is a JSON object, as every request and answer is one.
type D map[string]any

// HelperError is a failure the caller can act on: a short code and a sentence.
type HelperError struct{ Code, Msg string }

func (e *HelperError) Error() string { return e.Msg }

func fail(code, msg string) { panic(&HelperError{code, msg}) }

var began = time.Now()

// ms is a clock that never jumps.
func ms() int64           { return time.Since(began).Milliseconds() }
func msf() float64        { return float64(time.Since(began).Microseconds()) / 1000 }
func nowMs() int64        { return time.Now().UnixMilli() }
func wallUs() int64       { return time.Now().UnixMicro() }
func nap(n int)           { time.Sleep(time.Duration(n) * time.Millisecond) }
func napUs(n int)         { time.Sleep(time.Duration(n) * time.Microsecond) }
func round(v float64) int { return int(math.Floor(v + 0.5)) }

func num(r D, k string, d float64) float64 { return numOf(r[k], d) }
func numOf(v any, d float64) float64 {
	switch x := v.(type) {
	case float64:
		if math.IsNaN(x) || math.IsInf(x, 0) {
			return d
		}
		return x
	case int:
		return float64(x)
	case int64:
		return float64(x)
	case string:
		if f, err := strconv.ParseFloat(strings.TrimSpace(x), 64); err == nil && !math.IsNaN(f) && !math.IsInf(f, 0) {
			return f
		}
	}
	return d
}
func str(r D, k string) string {
	switch x := r[k].(type) {
	case nil:
		return ""
	case string:
		return x
	case float64:
		return strconv.FormatFloat(x, 'f', -1, 64)
	default:
		return fmt.Sprint(x)
	}
}
func yes(r D, k string) bool { b, _ := r[k].(bool); return b }
func obj(v any) D {
	switch x := v.(type) {
	case D:
		return x
	case map[string]any:
		return D(x)
	}
	return nil
}
func list(v any) []any                { l, _ := v.([]any); return l }
func clamp(v, lo, hi float64) float64 { return math.Max(lo, math.Min(hi, v)) }
func clip(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	i := 0
	for p := range s {
		if i == n {
			return s[:p]
		}
		i++
	}
	return s
}
func abs(a int) int {
	if a < 0 {
		return -a
	}
	return a
}
func hypot(a, b float64) float64 { return math.Hypot(a, b) }

// Rect is a place on the screen, in pixels.
type Rect struct{ X, Y, W, H int }

func (a Rect) R() int            { return a.X + a.W }
func (a Rect) B() int            { return a.Y + a.H }
func (a Rect) Empty() bool       { return a.W <= 0 || a.H <= 0 }
func (a Rect) Has(x, y int) bool { return x >= a.X && y >= a.Y && x < a.R() && y < a.B() }
func (a Rect) Cut(b Rect) Rect {
	x, y := max(a.X, b.X), max(a.Y, b.Y)
	return Rect{x, y, max(0, min(a.R(), b.R())-x), max(0, min(a.B(), b.B())-y)}
}
func (a Rect) Hits(b Rect) bool { return !a.Cut(b).Empty() }
func (a Rect) Join(b Rect) Rect {
	if a.Empty() {
		return b
	}
	if b.Empty() {
		return a
	}
	x, y := min(a.X, b.X), min(a.Y, b.Y)
	return Rect{x, y, max(a.R(), b.R()) - x, max(a.B(), b.B()) - y}
}
func (a Rect) Grow(dx, dy int) Rect { return Rect{a.X - dx, a.Y - dy, a.W + 2*dx, a.H + 2*dy} }
func rectOf(v any) Rect {
	d := obj(v)
	if d == nil {
		return Rect{}
	}
	return Rect{int(num(d, "x", 0)), int(num(d, "y", 0)), int(num(d, "w", 0)), int(num(d, "h", 0))}
}

var outLock sync.Mutex

// send writes one line; false when nobody reads any more.
func send(o D) bool {
	b, err := json.Marshal(o)
	if err != nil {
		b, _ = json.Marshal(D{"ok": false, "code": "error", "error": err.Error(), "id": o["id"]})
	}
	outLock.Lock()
	defer outLock.Unlock()
	_, err = os.Stdout.Write(append(b, '\n'))
	return err == nil
}

// lines hands over each line of standard input; the end of it means that the program that started this one is gone.
func lines(each func(string), end func()) {
	in := bufio.NewReaderSize(os.Stdin, 1<<16)
	for {
		l, err := in.ReadString('\n')
		if l != "" {
			each(strings.TrimRight(l, "\r\n"))
		}
		if err != nil {
			end()
			return
		}
	}
}

func fromJSON(s string) D {
	var v map[string]any
	if json.Unmarshal([]byte(s), &v) != nil {
		return nil
	}
	return D(v)
}

// errOf turns whatever went wrong into an answer.
func errOf(p any) D {
	if e, ok := p.(*HelperError); ok {
		return D{"ok": false, "code": e.Code, "error": e.Msg}
	}
	return D{"ok": false, "code": "error", "error": fmt.Sprint(p)}
}

func after(n int) <-chan time.Time { return time.After(time.Duration(n) * time.Millisecond) }
