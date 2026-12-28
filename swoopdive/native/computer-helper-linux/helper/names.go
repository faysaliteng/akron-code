package main

import (
	"regexp"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
)

// What stood there for a moment, in words. To the diary a card that turns back, or a message that flashes up, is a change of color. So where
// something small has changed, the things that stand there are asked for their names, a few times from then on: those the last reading knew,
// and whatever lies in the middle, which may be new. When a name has gone before anybody read the screen, it is still known. Nobody waits for
// that, and it makes way for a reading. Only names, never what stands in a field; in memory only, for a moment only.

type word struct {
	at                Rect
	said              string
	first, last, over int64 // over: when something else stood there
	told              bool  // it was there when the screen was told
}
type known struct {
	at   Rect
	ref  Ref
	said string
}
type place struct {
	at                Rect
	ref               Ref
	asks, turns       int
	since, due, begun int64
}
type part struct {
	box Rect
	t   int64
}
type readings struct {
	h *held
	t int64
}
type namesState struct {
	sync.Mutex
	places     []*place
	words      []*word
	fresh      []part
	runs       bool
	some       chan bool
	read, told *held // the last reading, and the one of the screen that was told last
	readAt     int64
	reads      []readings // the readings since the screen was told, that one first
	moved      []Rect     // what has changed since then
	reading    atomic.Int32
	name       func(f Ref) (string, bool)                  // what a thing is called now; false when it is gone
	point      func(x, y int) (at Rect, s string, ok bool) // what stands at a point; false when nobody can tell
}

var names = &namesState{some: make(chan bool, 1)}

var namePace = []int64{25, 90, 200, 400, 800} // ms after a change: a program has its names ready a little later than its picture

const (
	namePlaces = 12
	nameLate   = 1600
)

var holdsThings = regexp.MustCompile(`^(frame|window|dialog|document.*|application|panel|filler|viewport|scroll pane|split pane|layered pane|root pane|internal frame|text|entry|password text|terminal|editbar|spin button|combo box|scroll bar|slider|list|list box|tree|tree table|table|menu bar|tool bar|page tab list|separator|landmark|form)$`)

func (n *namesState) forget() {
	n.Lock()
	n.places, n.words, n.fresh, n.read, n.told, n.reads, n.moved = nil, nil, nil, nil, nil, nil, nil
	n.Unlock()
}

// seen: what a reading has found is what stands there.
func (n *namesState) seen(h *held, t int64) {
	n.Lock()
	n.read, n.readAt = h, t
	if n.reads = append(n.reads, readings{h, t}); len(n.reads) > 6 {
		n.reads = append(n.reads[:1:1], n.reads[2:]...)
	}
	n.Unlock()
}

// want: something has changed in this part of the screen.
func (n *namesState) want(box Rect, t int64) {
	n.Lock()
	defer n.Unlock()
	if len(n.moved) < 60 {
		n.moved = append(n.moved, box)
	}
	if len(n.fresh) >= 24 {
		return
	}
	n.fresh = append(n.fresh, part{box, t})
	if !n.runs {
		n.runs = true
		go n.run()
	}
	select {
	case n.some <- true:
	default:
	}
}

func mid(r Rect) (int, int) { return r.X + r.W/2, r.Y + r.H/2 }
func area(r Rect) int       { return max(0, r.W) * max(0, r.H) }
func (r Rect) over(q Rect) bool {
	x, y := mid(q)
	return r.Has(x, y)
}

func knownIn(h *held, most int) []known {
	var l []known
	if h == nil {
		return l
	}
	for _, n := range h.nodes {
		if a := area(n.box); !n.has || a == 0 || a > most || !has(n.state, sShowing) || holdsThings.MatchString(n.role) {
			continue
		}
		if said := clip(strings.TrimSpace(n.name), 120); said != "" {
			if l = append(l, known{n.box, n.ref, said}); len(l) >= 1500 {
				break
			}
		}
	}
	return l
}

// sorts: which things a changed part is about.
func (n *namesState) sorts(p part, now, before []known, at int64) {
	var there []known
	for _, k := range now {
		if area(k.at.Cut(p.box))*10 >= min(area(k.at), area(p.box))*4 {
			there = append(there, k)
		}
	}
	sort.SliceStable(there, func(i, j int) bool { return area(there[i].at.Cut(p.box)) > area(there[j].at.Cut(p.box)) })
	middle := false
	for i, k := range there {
		if i >= 6 {
			break
		}
		middle = middle || k.at.over(p.box)
		if w := n.newest(k.at); w == nil || w.said != k.said && w.last < at { // what it was called until now
			w = &word{at: k.at, said: k.said, first: at, last: at}
			for _, q := range before {
				w.told = w.told || q.said == k.said && q.at.over(k.at)
			}
			n.add(w)
		}
		n.take(k.at, k.ref, p.t)
	}
	if x, y := mid(p.box); !middle {
		n.take(Rect{x - 2, y - 2, 4, 4}, Ref{}, p.t)
	}
}

// take: what changes all the time is a film or a clock: it is left alone until it rests.
func (n *namesState) take(at Rect, ref Ref, t int64) {
	var p *place
	for _, q := range n.places {
		if abs(q.at.X-at.X) <= 4 && abs(q.at.Y-at.Y) <= 4 && abs(q.at.W-at.W) <= 6 && abs(q.at.H-at.H) <= 6 {
			p = q
			break
		}
	}
	if p == nil {
		if len(n.places) >= namePlaces {
			for i, q := range n.places {
				if q.asks >= len(namePace) {
					n.places = append(n.places[:i:i], n.places[i+1:]...)
					break
				}
			}
			if len(n.places) >= namePlaces {
				return
			}
		}
		p = &place{at: at, begun: t}
		n.places = append(n.places, p)
	}
	if ref.path != "" {
		p.ref = ref
	}
	if t-p.begun > 2000 {
		p.begun, p.turns = t, 0
	}
	p.turns++
	p.since, p.due, p.asks = t, t+namePace[0], 0
	if p.turns > 10 {
		p.asks = len(namePace)
	}
}

func (n *namesState) newest(at Rect) *word {
	for i := len(n.words) - 1; i >= 0; i-- {
		if w := n.words[i]; w.over == 0 && w.at.over(at) {
			return w
		}
	}
	return nil
}

func (n *namesState) add(w *word) {
	for _, q := range n.words {
		if q.over == 0 && q.at.over(w.at) {
			q.over = w.first
		}
	}
	if n.words = append(n.words, w); len(n.words) > 300 {
		n.words = append([]*word(nil), n.words[100:]...)
	}
}

func (n *namesState) run() {
	idle := ms()
	var a, b *held
	var now, before []known
	for {
		n.Lock()
		a1, b1, at0, more := n.read, n.told, n.readAt, len(n.fresh) > 0
		n.Unlock()
		if more && b1 != b {
			if before = now; b1 != a {
				before = knownIn(b1, area(watch.area)/6)
			}
			b = b1
		}
		if more && a1 != a {
			if now = before; a1 != b {
				now = knownIn(a1, area(watch.area)/6)
			}
			a = a1
		}
		n.Lock()
		if more {
			for _, p := range n.fresh {
				n.sorts(p, now, before, at0)
			}
			n.fresh = nil
		}
		t, wait := ms(), int64(1000)
		var p *place
		for _, q := range n.places { // first what nobody has asked about yet; and on a slow computer a second question that comes late is of no use any more
			if q.asks > 0 && t-q.since > nameLate {
				q.asks = len(namePace)
			}
			if q.asks < len(namePace) && (p == nil || q.asks == 0 && p.asks > 0 || (q.asks == 0) == (p.asks == 0) && q.due < p.due) {
				p = q
			}
		}
		var ref Ref
		var at Rect
		var since int64
		if p != nil {
			idle, ref, at, since, wait = t, p.ref, p.at, p.since, p.due-t
		} else if len(n.fresh) == 0 && t-idle > 20000 {
			n.runs = false
			n.Unlock()
			return
		}
		n.Unlock()
		if wait > 0 {
			select {
			case <-n.some:
			case <-after(int(wait)):
			}
			continue
		}
		for i := 0; i < 10 && n.reading.Load() > 0; i++ {
			nap(6)
		}
		t = ms()
		at, said, still, ok := n.ask(ref, at)
		end := ms()
		n.Lock()
		if !still {
			p.ref = Ref{}
		}
		if p.since == since {
			if p.asks++; p.asks < len(namePace) {
				p.due = max(end+10, p.since+namePace[p.asks])
			}
		}
		if ok {
			if w := n.newest(at); w != nil && w.said == said {
				w.last = end
			} else {
				n.add(&word{at: at, said: said, first: t, last: end})
			}
		}
		n.Unlock()
		nap(int(max(4, min(100, (end-t)*2)))) // on a busy computer it asks less often
	}
}

// ask: `still`: the thing itself has answered. Otherwise it is no longer there, or nobody knew it: what is there now?
func (n *namesState) ask(ref Ref, box Rect) (at Rect, said string, still, ok bool) {
	defer func() {
		if recover() != nil {
			ok = false
		}
	}()
	at = box
	if ref.path != "" {
		name := n.name
		if name == nil {
			name = nameNow
		}
		if said, ok = name(ref); ok {
			return at, clip(strings.TrimSpace(said), 120), true, true
		}
	}
	x, y := mid(box)
	if n.point != nil {
		r, s, got := n.point(x, y)
		if s != "" {
			at = r
		}
		return at, s, false, got
	}
	s := screenNow
	if s == nil {
		return at, "", false, false
	}
	r, said, ok := s.saidAt(x, y)
	if said != "" {
		at = r
	}
	return at, said, false, ok
}

func nameNow(f Ref) (string, bool) {
	b, err := a11yBus()
	if err != nil {
		return "", false
	}
	state, name := b.Go(f.bus, f.path, aAcc, "GetState", ""), b.Go(f.bus, f.path, aProps, "Get", "ss", aAcc, "Name")
	b.Flush()
	v, err := answer(within(state, 300))
	if err != nil || len(v) == 0 {
		return "", false
	}
	if l, _ := v[0].([]any); len(l) < 1 || !has(uint64(asInt(l[0])), sShowing) {
		return "", false
	}
	return textOf(within(name, 300)), true
}

// saidAt is the name of what stands at a point, "" where nothing stands but the window or the page itself.
func (s *Screen) saidAt(x, y int) (Rect, string, bool) {
	w, ok := s.winAt(x, y)
	if !ok || asksPid(w.Pid) {
		return Rect{}, "", false
	}
	_, n, ok := s.pointed(w, x, y)
	if !ok || !n.has || area(n.box) == 0 || n.role == "password text" {
		return Rect{}, "", false
	}
	watch.Lock()
	hidden := veil.holds(n.box) || veil.touches(Rect{x - 1, y - 1, 2, 2})
	watch.Unlock()
	if hidden {
		return Rect{}, "", false
	}
	if holdsThings.MatchString(n.role) {
		return n.box, "", true
	}
	return n.box, clip(strings.TrimSpace(n.name), 120), true
}

// movedIn: the things of a reading that lie where something has changed.
func (n *namesState) movedIn(h *held) (l []known) {
	for _, k := range knownIn(h, area(watch.area)/6) {
		for _, m := range n.moved {
			if m.Hits(k.at) {
				l = append(l, k)
				break
			}
		}
	}
	return l
}

// between: a step reads the screen several times and tells the last reading. What an earlier one has seen and the last one has not is known
// without asking anybody, also when the picture was busy and nobody could notice that it had changed again.
func (n *namesState) between() {
	if len(n.reads) < 2 || len(n.moved) == 0 {
		return
	}
	var all [][]known
	for _, r := range n.reads {
		all = append(all, n.movedIn(r.h))
	}
	last := len(n.reads) - 1
	end := n.reads[last].t
	for _, w := range n.words {
		if w.over != 0 || w.last >= end {
			continue
		}
		for _, k := range all[last] {
			if k.at.over(w.at) && w.at.over(k.at) {
				if k.said != w.said {
					w.over = end
				}
				break
			}
		}
	}
	first := 0
	if n.reads[0].h == n.told {
		first = 1
	}
	for i := first; i < last; i++ {
		for _, k := range all[i] {
			t, gone, knew := n.reads[i].t, false, false
			for _, c := range all[i+1] {
				gone = gone || c.at == k.at && c.said != k.said
			}
			for _, w := range n.words {
				knew = knew || w.said == k.said && w.at.over(k.at) && (w.over == 0 || w.over >= t)
			}
			if !gone || knew {
				continue
			}
			w := &word{at: k.at, said: k.said, first: t, last: t, over: n.reads[i+1].t}
			for _, q := range all[0] {
				w.told = w.told || first == 1 && q.at == k.at && q.said == k.said
			}
			n.words = append(n.words, w)
		}
	}
}

// gone is what has gone since then, oldest first. `now`: this screen is told, and its reading began then: what stands there has been told
// with it, unless something has just changed there.
func (n *namesState) gone(since, now int64) []word {
	n.Lock()
	defer n.Unlock()
	n.between()
	var res []word
	for _, w := range n.words {
		if w.over > 0 && w.over >= since && w.said != "" && w.over-w.first >= short {
			res = append(res, *w)
		}
	}
	if now <= 0 {
		return res
	}
	n.told, n.moved = n.read, nil
	if k := len(n.reads); k > 1 {
		n.reads = append([]readings(nil), n.reads[k-1])
	}
	for _, w := range n.words {
		if w.over > 0 {
			w.told = true
			continue
		}
		if w.first >= now {
			continue
		}
		changing := false
		for _, p := range n.places {
			changing = changing || p.since > w.last && p.at.Hits(w.at)
		}
		for _, p := range n.fresh {
			changing = changing || p.box.Hits(w.at)
		}
		w.told = w.told || !changing
	}
	return res
}
