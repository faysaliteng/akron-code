package main

import (
	"bufio"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"unsafe"
)

// A small client for the X11 protocol, written from its public description: only what this helper needs. No library has
// to be on the computer for it. Requests are written without waiting; an answer is waited for only where it is read.

var le = binary.LittleEndian

type xReply struct {
	b   []byte
	err error
}

// XError is what the server says about a request it did not carry out.
type XError struct {
	Code, Major byte
	Minor       uint16
	Bad         uint32
}

func (e *XError) Error() string {
	return fmt.Sprintf("X error %d (request %d.%d, value %d)", e.Code, e.Major, e.Minor, e.Bad)
}

type Visual struct {
	ID    uint32
	Class byte
	Depth byte
}

// X is one connection to the server.
type X struct {
	c        net.Conn
	w        *bufio.Writer
	lock     sync.Mutex
	seq      uint64
	asked    uint64 // the last request that has an answer
	wait     map[uint64]chan xReply
	gone     error
	base     uint32
	mask     uint32
	next     uint32
	ids      sync.Mutex
	Root     uint32
	RootVis  uint32
	Depth    byte
	W, H     int
	MmW      int
	MinKey   byte
	MaxKey   byte
	ShmOK    bool
	visuals  []Visual
	bpp      map[byte]byte
	exts     map[string]extInfo
	extLock  sync.Mutex
	atoms    map[string]uint32
	names    map[uint32]string
	atomLock sync.Mutex
	OnEvent  func([]byte) // called from the reader: it must not wait for an answer
	maxLen   int
}
type extInfo struct {
	ok           bool
	op, ev, errs byte
}

type xb struct{ b []byte } // a request that is being written

func rq(op, data byte) *xb     { return &xb{[]byte{op, data, 0, 0}} }
func (q *xb) u8(v ...byte) *xb { q.b = append(q.b, v...); return q }
func (q *xb) u16(v ...int) *xb {
	for _, x := range v {
		q.b = le.AppendUint16(q.b, uint16(x))
	}
	return q
}
func (q *xb) u32(v ...uint32) *xb {
	for _, x := range v {
		q.b = le.AppendUint32(q.b, x)
	}
	return q
}
func (q *xb) i32(v ...int) *xb {
	for _, x := range v {
		q.b = le.AppendUint32(q.b, uint32(int32(x)))
	}
	return q
}
func (q *xb) raw(b []byte) *xb { q.b = append(q.b, b...); return q }
func (q *xb) pad() *xb {
	for len(q.b)%4 != 0 {
		q.b = append(q.b, 0)
	}
	return q
}

func displayName() string { return os.Getenv("DISPLAY") }

// cookie finds the key for this display in the file that the login wrote.
func cookie(num string) (string, []byte) {
	file := os.Getenv("XAUTHORITY")
	if file == "" {
		file = filepath.Join(os.Getenv("HOME"), ".Xauthority")
	}
	b, err := os.ReadFile(file)
	if err != nil {
		return "", nil
	}
	host, _ := os.Hostname()
	take := func() []byte {
		if len(b) < 2 {
			b = nil
			return nil
		}
		n := int(b[0])<<8 | int(b[1])
		if len(b) < 2+n {
			b = nil
			return nil
		}
		v := b[2 : 2+n]
		b = b[2+n:]
		return v
	}
	var name string
	var data []byte
	best := 0
	for len(b) >= 2 {
		fam := int(b[0])<<8 | int(b[1])
		b = b[2:]
		addr, no, n, d := take(), take(), take(), take()
		if string(n) != "MIT-MAGIC-COOKIE-1" || (len(no) > 0 && string(no) != num) {
			continue
		}
		rank := 1
		if fam == 65535 {
			rank = 2
		}
		if fam == 256 && string(addr) == host {
			rank = 3
		}
		if rank > best {
			best, name, data = rank, string(n), d
		}
	}
	return name, data
}

func dialX(display string) (*X, error) {
	if display == "" {
		return nil, errors.New("there is no X display (DISPLAY is not set)")
	}
	i := strings.LastIndex(display, ":")
	if i < 0 {
		return nil, fmt.Errorf("%q is not the name of a display", display)
	}
	host, no := display[:i], display[i+1:]
	screen := 0
	if j := strings.Index(no, "."); j >= 0 {
		screen, _ = strconv.Atoi(no[j+1:])
		no = no[:j]
	}
	var c net.Conn
	var err error
	if host == "" || host == "unix" {
		c, err = net.Dial("unix", "/tmp/.X11-unix/X"+no)
		if err != nil {
			c, err = net.Dial("unix", "@/tmp/.X11-unix/X"+no)
		}
	} else if strings.HasPrefix(host, "/") {
		c, err = net.Dial("unix", display)
	} else {
		n, _ := strconv.Atoi(no)
		c, err = net.Dial("tcp", net.JoinHostPort(host, strconv.Itoa(6000+n)))
	}
	if err != nil {
		return nil, fmt.Errorf("the X server %s cannot be reached: %w", display, err)
	}
	name, key := cookie(no)
	q := &xb{[]byte{'l', 0}}
	q.u16(11, 0, len(name), len(key), 0).raw([]byte(name)).pad().raw(key).pad()
	if _, err = c.Write(q.b); err != nil {
		return nil, err
	}
	r := bufio.NewReaderSize(c, 1<<18)
	head := make([]byte, 8)
	if _, err = io.ReadFull(r, head); err != nil {
		return nil, err
	}
	body := make([]byte, int(le.Uint16(head[6:]))*4)
	if _, err = io.ReadFull(r, body); err != nil {
		return nil, err
	}
	if head[0] != 1 {
		n := min(int(head[1]), len(body))
		return nil, fmt.Errorf("the X server refused the connection: %s", strings.TrimSpace(string(body[:n])))
	}
	x := &X{c: c, w: bufio.NewWriterSize(c, 1<<16), wait: map[uint64]chan xReply{}, exts: map[string]extInfo{}, atoms: map[string]uint32{}, names: map[uint32]string{}, bpp: map[byte]byte{}}
	x.base, x.mask = le.Uint32(body[4:]), le.Uint32(body[8:])
	vendor := int(le.Uint16(body[16:]))
	x.maxLen = int(le.Uint16(body[18:])) * 4
	roots, formats := int(body[20]), int(body[21])
	x.MinKey, x.MaxKey = body[26], body[27]
	p := 32 + (vendor+3)/4*4
	for k := 0; k < formats; k++ {
		x.bpp[body[p]] = body[p+1]
		p += 8
	}
	for s := 0; s < roots; s++ {
		root, vis, depth := le.Uint32(body[p:]), le.Uint32(body[p+32:]), body[p+38]
		w, h, mm := int(le.Uint16(body[p+20:])), int(le.Uint16(body[p+22:])), int(le.Uint16(body[p+24:]))
		n := int(body[p+39])
		p += 40
		var vs []Visual
		for d := 0; d < n; d++ {
			dep, cnt := body[p], int(le.Uint16(body[p+2:]))
			p += 8
			for v := 0; v < cnt; v++ {
				vs = append(vs, Visual{le.Uint32(body[p:]), body[p+4], dep})
				p += 24
			}
		}
		if s == screen || s == 0 {
			x.Root, x.RootVis, x.Depth, x.W, x.H, x.MmW, x.visuals = root, vis, depth, w, h, mm, vs
		}
	}
	go x.read(r)
	return x, nil
}

func (x *X) read(r *bufio.Reader) {
	var last uint64
	head := make([]byte, 32)
	for {
		if _, err := io.ReadFull(r, head); err != nil {
			x.lock.Lock()
			x.gone = errors.New("the X server is gone")
			for k, ch := range x.wait {
				ch <- xReply{nil, x.gone}
				delete(x.wait, k)
			}
			x.lock.Unlock()
			return
		}
		b := append([]byte(nil), head...)
		kind := b[0] & 0x7f
		if kind == 1 || kind == 35 {
			if n := int(le.Uint32(b[4:])) * 4; n > 0 {
				all := make([]byte, 32+n)
				copy(all, b)
				if _, err := io.ReadFull(r, all[32:]); err != nil {
					continue
				}
				b = all
			}
		}
		if kind != 11 { // a KeymapNotify has no number
			seq := last&^0xffff | uint64(le.Uint16(b[2:]))
			if seq < last {
				seq += 0x10000
			}
			last = seq
		}
		if kind > 1 {
			if x.OnEvent != nil {
				x.OnEvent(b)
			}
			continue
		}
		x.lock.Lock()
		ch := x.wait[last]
		delete(x.wait, last)
		x.lock.Unlock()
		if ch == nil {
			if kind == 0 && os.Getenv("SWOOPDIVE_X_ERRORS") == "1" {
				fmt.Fprintln(os.Stderr, (&XError{b[1], b[10], le.Uint16(b[8:]), le.Uint32(b[4:])}).Error())
			}
			continue
		}
		if kind == 0 {
			ch <- xReply{nil, &XError{b[1], b[10], le.Uint16(b[8:]), le.Uint32(b[4:])}}
		} else {
			ch <- xReply{b, nil}
		}
	}
}

func (x *X) put(q *xb, ch chan xReply) {
	q.pad()
	if n := len(q.b) / 4; n < 65536 {
		le.PutUint16(q.b[2:], uint16(n))
	} else { // a request longer than that carries its length in a word of its own
		big := make([]byte, 0, len(q.b)+4)
		big = append(big, q.b[0], q.b[1], 0, 0)
		big = le.AppendUint32(big, uint32(n+1))
		q.b = append(big, q.b[4:]...)
	}
	x.seq++
	if ch != nil {
		x.asked = x.seq
		if x.gone != nil {
			ch <- xReply{nil, x.gone}
			return
		}
		x.wait[x.seq] = ch
	}
	x.w.Write(q.b)
	if ch == nil && x.seq-x.asked > 30000 { // the numbers in the answers have 16 bits: now and then one has to come
		x.seq++
		x.asked = x.seq
		x.wait[x.seq] = make(chan xReply, 1)
		x.w.Write([]byte{43, 0, 1, 0})
	}
}

// Do sends a request that has no answer.
func (x *X) Do(q *xb) { x.lock.Lock(); x.put(q, nil); x.lock.Unlock() }

// Ask sends a request and leaves the answer for later.
func (x *X) Ask(q *xb) chan xReply {
	ch := make(chan xReply, 1)
	x.lock.Lock()
	x.put(q, ch)
	x.lock.Unlock()
	return ch
}
func (x *X) Flush() { x.lock.Lock(); x.w.Flush(); x.lock.Unlock() }

// Call sends a request and waits for its answer.
func (x *X) Call(q *xb) ([]byte, error) { ch := x.Ask(q); x.Flush(); r := <-ch; return r.b, r.err }

// Sync waits until the server has come past everything that was sent.
func (x *X) Sync() { x.Call(rq(43, 0)) }

// Try sends a request that has no answer and tells whether the server took it.
func (x *X) Try(q *xb) error {
	ch := make(chan xReply, 1)
	x.lock.Lock()
	x.put(q, ch)
	n := x.seq
	x.lock.Unlock()
	x.Sync()
	select {
	case r := <-ch:
		return r.err
	default:
		x.lock.Lock()
		delete(x.wait, n)
		x.lock.Unlock()
		return nil
	}
}

func (x *X) NewID() uint32 {
	x.ids.Lock()
	defer x.ids.Unlock()
	x.next++
	return x.base | (x.next * (x.mask & -x.mask) & x.mask)
}

func (x *X) Ext(name string) extInfo {
	x.extLock.Lock()
	defer x.extLock.Unlock()
	if e, ok := x.exts[name]; ok {
		return e
	}
	e := extInfo{}
	b, err := x.Call(rq(98, 0).u16(len(name), 0).raw([]byte(name)))
	if err != nil {
		return e
	}
	if b[8] == 1 {
		e = extInfo{true, b[9], b[10], b[11]}
	}
	x.exts[name] = e
	return e
}

func (x *X) Atom(name string) uint32 {
	x.atomLock.Lock()
	defer x.atomLock.Unlock()
	if a, ok := x.atoms[name]; ok {
		return a
	}
	b, err := x.Call(rq(16, 0).u16(len(name), 0).raw([]byte(name)))
	if err != nil {
		return 0
	}
	a := le.Uint32(b[8:])
	x.atoms[name], x.names[a] = a, name
	return a
}
func (x *X) AtomName(a uint32) string {
	x.atomLock.Lock()
	defer x.atomLock.Unlock()
	if n, ok := x.names[a]; ok {
		return n
	}
	b, err := x.Call(rq(17, 0).u32(a))
	if err != nil {
		return ""
	}
	n := string(b[32 : 32+int(le.Uint16(b[8:]))])
	x.names[a], x.atoms[n] = n, a
	return n
}

type prop struct {
	typ    uint32
	format byte
	b      []byte
}

func readProp(r xReply) prop {
	if r.err != nil || len(r.b) < 32 || r.b[1] == 0 {
		return prop{}
	}
	n := int(le.Uint32(r.b[16:])) * int(r.b[1]) / 8
	return prop{le.Uint32(r.b[8:]), r.b[1], r.b[32 : 32+n]}
}
func (p prop) u32s() []uint32 {
	if p.format != 32 {
		return nil
	}
	v := make([]uint32, len(p.b)/4)
	for i := range v {
		v[i] = le.Uint32(p.b[i*4:])
	}
	return v
}
func (p prop) one() uint32 {
	if v := p.u32s(); len(v) > 0 {
		return v[0]
	}
	return 0
}

func (x *X) AskProp(w uint32, name string, limit int) chan xReply {
	return x.Ask(rq(20, 0).u32(w, x.Atom(name), 0, 0, uint32(limit/4)))
}
func (x *X) Prop(w uint32, name string) prop {
	ch := x.AskProp(w, name, 1<<20)
	x.Flush()
	return readProp(<-ch)
}
func (x *X) SetProp(w uint32, name, typ string, format byte, data []byte) {
	x.Do(rq(18, 0).u32(w, x.Atom(name), x.Atom(typ)).u8(format, 0, 0, 0).u32(uint32(len(data) / (int(format) / 8))).raw(data))
}
func (x *X) SetProp32(w uint32, name, typ string, v ...uint32) {
	b := &xb{}
	b.u32(v...)
	x.SetProp(w, name, typ, 32, b.b)
}

// Pointer tells where the mouse is, and which keys and buttons are down.
func (x *X) Pointer() (int, int, uint16) {
	b, err := x.Call(rq(38, 0).u32(x.Root))
	if err != nil {
		return 0, 0, 0
	}
	return int(int16(le.Uint16(b[16:]))), int(int16(le.Uint16(b[18:]))), le.Uint16(b[24:])
}

// ClientMessage asks the window manager for something.
func (x *X) ClientMessage(w uint32, kind string, data ...uint32) {
	for len(data) < 5 {
		data = append(data, 0)
	}
	e := (&xb{[]byte{33, 32, 0, 0}}).u32(w, x.Atom(kind)).u32(data[:5]...)
	x.Do(rq(25, 0).u32(x.Root, 1<<19|1<<20).raw(e.b))
	x.Flush()
}

// Rect asks for a window's place on the screen, without its border.
func (x *X) Rect(w uint32) (Rect, bool) {
	g, t := x.Ask(rq(14, 0).u32(w)), x.Ask(rq(40, 0).u32(w, x.Root, 0))
	x.Flush()
	a, b := <-g, <-t
	if a.err != nil || b.err != nil {
		return Rect{}, false
	}
	return Rect{int(int16(le.Uint16(b.b[12:]))), int(int16(le.Uint16(b.b[14:]))), int(le.Uint16(a.b[16:])), int(le.Uint16(a.b[18:]))}, true
}

// ---- pictures

// Shot is a piece of memory that a picture is written to; shared with the server where that works.
type Shot struct {
	x    *X
	W, H int
	Px   []byte // blue, green, red, nothing
	seg  uint32
	addr uintptr
}

func (x *X) NewShot(w, h int) *Shot {
	s := &Shot{x: x, W: w, H: h}
	size := w * h * 4
	if e := x.Ext("MIT-SHM"); e.ok && os.Getenv("SWOOPDIVE_NO_SHM") != "1" {
		id, _, no := syscall.Syscall(syscall.SYS_SHMGET, 0, uintptr(size), 0o1600)
		if no == 0 {
			addr, _, no := syscall.Syscall(syscall.SYS_SHMAT, id, 0, 0)
			if no == 0 {
				seg := x.NewID()
				err := x.Try(rq(e.op, 1).u32(seg, uint32(id)).u8(0, 0, 0, 0))
				syscall.Syscall(syscall.SYS_SHMCTL, id, 0, 0) // it goes away by itself with the last one that uses it
				if err == nil {
					s.seg, s.addr = seg, addr
					s.Px = unsafe.Slice((*byte)(*(*unsafe.Pointer)(unsafe.Pointer(&addr))), size)
					return s
				}
				syscall.Syscall(syscall.SYS_SHMDT, addr, 0, 0)
			} else {
				syscall.Syscall(syscall.SYS_SHMCTL, id, 0, 0)
			}
		}
	}
	s.Px = make([]byte, size)
	return s
}
func (s *Shot) Free() {
	if s == nil || s.seg == 0 {
		return
	}
	s.x.Do(rq(s.x.Ext("MIT-SHM").op, 2).u32(s.seg))
	s.x.Sync()
	s.Px = nil
	syscall.Syscall(syscall.SYS_SHMDT, s.addr, 0, 0)
	s.seg = 0
}

// Take copies a part of a window or a pixmap into it, from its upper left corner on.
func (s *Shot) Take(from uint32, x0, y0, w, h int) error {
	if w*h*4 > len(s.Px) {
		return errors.New("the picture is larger than its memory")
	}
	if s.seg != 0 {
		_, err := s.x.Call(rq(s.x.Ext("MIT-SHM").op, 4).u32(from).u16(x0, y0, w, h).u32(0xffffffff).u8(2, 0, 0, 0).u32(s.seg, 0))
		return err
	}
	b, err := s.x.Call(rq(73, 2).u32(from).u16(x0, y0, w, h).u32(0xffffffff))
	if err != nil {
		return err
	}
	if len(b)-32 < w*h*4 {
		return errors.New("the screen does not have 24 or 32 bits for each point")
	}
	copy(s.Px, b[32:32+w*h*4])
	return nil
}

func (x *X) dead() bool { x.lock.Lock(); defer x.lock.Unlock(); return x.gone != nil }
