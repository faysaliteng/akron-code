package main

import (
	"bytes"
	"encoding/hex"
	"errors"
	"fmt"
	"math"
	"net"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

// A small client for D-Bus, written from its public specification. Many questions can be on their way at once: reading the controls of
// a window is thousands of small ones, and waiting for each in turn would take seconds.

type Variant struct {
	Sig string
	V   any
}
type Msg struct {
	Type                                 byte
	Serial, Reply                        uint32
	Path, Iface, Member, Err, From, Dest string
	Sig                                  string
	Body                                 []any
	Fds                                  []int
	raw                                  []byte
	order                                bool // big endian
}

// Args takes the body apart when somebody wants it.
func (m *Msg) Args() []any {
	if m.Body == nil && len(m.raw) > 0 && m.Sig != "" {
		d := &dec{b: m.raw, big: m.order}
		func() {
			defer func() { recover() }() // a body that does not fit its description is an empty one
			var res []any
			for s := m.Sig; s != ""; {
				var v any
				v, s = d.value(s)
				res = append(res, v)
			}
			m.Body = res
		}()
	}
	return m.Body
}

type Bus struct {
	c        *net.UnixConn
	lock     sync.Mutex
	out      bytes.Buffer
	serial   uint32
	wait     map[uint32]chan *Msg
	gone     error
	Name     string
	OnSignal func(*Msg)
	fds      []int
}

type enc struct{ b []byte }

func (e *enc) align(n int) {
	for len(e.b)%n != 0 {
		e.b = append(e.b, 0)
	}
}
func (e *enc) u32(v uint32) { e.align(4); e.b = le.AppendUint32(e.b, v) }
func (e *enc) str(s string) { e.u32(uint32(len(s))); e.b = append(append(e.b, s...), 0) }

// one cuts the first whole type off a signature.
func one(s string) (string, string) {
	if s == "" {
		return "", ""
	}
	switch s[0] {
	case 'a':
		h, r := one(s[1:])
		return "a" + h, r
	case '(', '{':
		n := 0
		for i := range s {
			if s[i] == '(' || s[i] == '{' {
				n++
			} else if s[i] == ')' || s[i] == '}' {
				if n--; n == 0 {
					return s[:i+1], s[i+1:]
				}
			}
		}
	}
	return s[:1], s[1:]
}
func alignOf(c byte) int {
	switch c {
	case 'y', 'g', 'v':
		return 1
	case 'n', 'q':
		return 2
	case 'x', 't', 'd', '(', '{':
		return 8
	}
	return 4
}
func asInt(v any) int64 {
	switch x := v.(type) {
	case int:
		return int64(x)
	case int32:
		return int64(x)
	case uint32:
		return int64(x)
	case int64:
		return x
	case uint64:
		return int64(x)
	case byte:
		return int64(x)
	case int16:
		return int64(x)
	case uint16:
		return int64(x)
	case bool:
		if x {
			return 1
		}
	case float64:
		return int64(x)
	}
	return 0
}
func (e *enc) value(sig string, v any) string {
	t, rest := one(sig)
	switch t[0] {
	case 'y':
		e.b = append(e.b, byte(asInt(v)))
	case 'b', 'i', 'u', 'h':
		e.u32(uint32(asInt(v)))
	case 'n', 'q':
		e.align(2)
		e.b = le.AppendUint16(e.b, uint16(asInt(v)))
	case 'x', 't':
		e.align(8)
		e.b = le.AppendUint64(e.b, uint64(asInt(v)))
	case 'd':
		e.align(8)
		f, ok := v.(float64)
		if !ok {
			f = float64(asInt(v))
		}
		e.b = le.AppendUint64(e.b, math.Float64bits(f))
	case 's', 'o':
		e.str(v.(string))
	case 'g':
		s := v.(string)
		e.b = append(append(append(e.b, byte(len(s))), s...), 0)
	case 'v':
		x := v.(Variant)
		e.b = append(append(append(e.b, byte(len(x.Sig))), x.Sig...), 0)
		e.value(x.Sig, x.V)
	case '(', '{':
		e.align(8)
		s := t[1 : len(t)-1]
		for _, x := range v.([]any) {
			s = e.value(s, x)
		}
	case 'a':
		e.u32(0)
		at := len(e.b)
		e.align(alignOf(t[1]))
		from := len(e.b)
		if m, ok := v.(map[string]Variant); ok {
			for k, x := range m {
				e.align(8)
				e.str(k)
				e.value("v", x)
			}
		} else if l, ok := v.([]string); ok {
			for _, x := range l {
				e.value(t[1:], x)
			}
		} else if v != nil {
			for _, x := range v.([]any) {
				e.value(t[1:], x)
			}
		}
		le.PutUint32(e.b[at-4:], uint32(len(e.b)-from))
	}
	return rest
}

type dec struct {
	b   []byte
	p   int
	big bool
}

func (d *dec) align(n int) { d.p = (d.p + n - 1) / n * n }
func (d *dec) u32() uint32 {
	d.align(4)
	v := le.Uint32(d.b[d.p:])
	if d.big {
		v = v<<24 | v>>24 | v<<8&0xff0000 | v>>8&0xff00
	}
	d.p += 4
	return v
}
func (d *dec) u64() uint64 {
	d.align(8)
	a, b := uint64(d.u32()), uint64(d.u32())
	if d.big {
		return a<<32 | b
	}
	return b<<32 | a
}
func (d *dec) str() string { n := int(d.u32()); s := string(d.b[d.p : d.p+n]); d.p += n + 1; return s }
func (d *dec) sig() string {
	n := int(d.b[d.p])
	s := string(d.b[d.p+1 : d.p+1+n])
	d.p += n + 2
	return s
}
func (d *dec) value(sig string) (any, string) {
	t, rest := one(sig)
	switch t[0] {
	case 'y':
		d.p++
		return d.b[d.p-1], rest
	case 'b':
		return d.u32() != 0, rest
	case 'i':
		return int32(d.u32()), rest
	case 'u', 'h':
		return d.u32(), rest
	case 'n', 'q':
		d.align(2)
		v := le.Uint16(d.b[d.p:])
		if d.big {
			v = v<<8 | v>>8
		}
		d.p += 2
		if t == "n" {
			return int16(v), rest
		}
		return v, rest
	case 'x':
		return int64(d.u64()), rest
	case 't':
		return d.u64(), rest
	case 'd':
		return math.Float64frombits(d.u64()), rest
	case 's', 'o':
		return d.str(), rest
	case 'g':
		return d.sig(), rest
	case 'v':
		v, _ := d.value(d.sig())
		return v, rest
	case '(':
		d.align(8)
		var l []any
		for s := t[1 : len(t)-1]; s != ""; {
			var v any
			v, s = d.value(s)
			l = append(l, v)
		}
		return l, rest
	case 'a':
		n := int(d.u32())
		d.align(alignOf(t[1]))
		end := d.p + n
		if end > len(d.b) {
			panic("too long")
		}
		if t == "ay" {
			v := append([]byte(nil), d.b[d.p:end]...)
			d.p = end
			return v, rest
		}
		if t[1] == '{' {
			in := t[2 : len(t)-1]
			m := map[string]any{}
			for d.p < end {
				d.align(8)
				k, r := d.value(in)
				v, _ := d.value(r)
				m[fmt.Sprint(k)] = v
			}
			return m, rest
		}
		l := []any{}
		for d.p < end {
			v, _ := d.value(t[1:])
			l = append(l, v)
		}
		return l, rest
	}
	panic("unknown type " + t)
}

func dialBus(address string, hello bool) (*Bus, error) {
	var err error = errors.New("there is no address for the message bus")
	for _, a := range strings.Split(address, ";") {
		kind, rest, _ := strings.Cut(a, ":")
		if kind != "unix" {
			continue
		}
		path := ""
		for _, kv := range strings.Split(rest, ",") {
			k, v, _ := strings.Cut(kv, "=")
			v, _ = url.PathUnescape(v)
			if k == "path" {
				path = v
			} else if k == "abstract" {
				path = "@" + v
			}
		}
		if path == "" {
			continue
		}
		var c net.Conn
		if c, err = net.DialTimeout("unix", path, 2*time.Second); err != nil {
			continue
		}
		b := &Bus{c: c.(*net.UnixConn), wait: map[uint32]chan *Msg{}}
		if err = b.greet(); err != nil {
			c.Close()
			continue
		}
		go b.read()
		if hello {
			r, e := b.Call(3*time.Second, "org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "Hello", "")
			if e != nil {
				c.Close()
				return nil, e
			}
			b.Name, _ = r[0].(string)
		}
		return b, nil
	}
	return nil, err
}

func (b *Bus) greet() error {
	b.c.SetDeadline(time.Now().Add(3 * time.Second))
	defer b.c.SetDeadline(time.Time{})
	line := func(s string) (string, error) {
		if _, err := b.c.Write([]byte(s)); err != nil {
			return "", err
		}
		var l []byte
		one := make([]byte, 1)
		for !bytes.HasSuffix(l, []byte("\r\n")) {
			if _, err := b.c.Read(one); err != nil {
				return "", err
			}
			l = append(l, one[0])
		}
		return strings.TrimSpace(string(l)), nil
	}
	l, err := line("\x00AUTH EXTERNAL " + hex.EncodeToString([]byte(strconv.Itoa(os.Getuid()))) + "\r\n")
	if err != nil {
		return err
	}
	if !strings.HasPrefix(l, "OK") {
		return errors.New("the message bus refused the connection")
	}
	line("NEGOTIATE_UNIX_FD\r\n")
	_, err = b.c.Write([]byte("BEGIN\r\n"))
	return err
}

func (b *Bus) read() {
	buf := make([]byte, 0, 1<<16)
	part, oob := make([]byte, 1<<16), make([]byte, 256)
	end := func() {
		b.lock.Lock()
		b.gone = errors.New("the message bus is gone")
		for k, ch := range b.wait {
			ch <- nil
			delete(b.wait, k)
		}
		b.lock.Unlock()
	}
	for {
		n, on, _, _, err := b.c.ReadMsgUnix(part, oob)
		if err != nil || n == 0 {
			end()
			return
		}
		if on > 0 {
			if cs, e := syscall.ParseSocketControlMessage(oob[:on]); e == nil {
				for i := range cs {
					if f, e := syscall.ParseUnixRights(&cs[i]); e == nil {
						b.fds = append(b.fds, f...)
					}
				}
			}
		}
		buf = append(buf, part[:n]...)
		for len(buf) >= 16 {
			d := &dec{b: buf, big: buf[0] == 'B'}
			d.p = 4
			body := int(d.u32())
			serial := d.u32()
			fl := int(d.u32())
			head := (16 + fl + 7) / 8 * 8
			if len(buf) < head+body {
				break
			}
			m := &Msg{Type: buf[1], Serial: serial, order: d.big}
			nfd := 0
			func() {
				defer func() { recover() }()
				h := &dec{b: buf[:16+fl], p: 16, big: d.big}
				for h.p < 16+fl {
					h.align(8)
					k := h.b[h.p]
					h.p++
					v, _ := h.value("v")
					switch k {
					case 1:
						m.Path = v.(string)
					case 2:
						m.Iface = v.(string)
					case 3:
						m.Member = v.(string)
					case 4:
						m.Err = v.(string)
					case 5:
						m.Reply = v.(uint32)
					case 6:
						m.Dest = v.(string)
					case 7:
						m.From = v.(string)
					case 8:
						m.Sig = v.(string)
					case 9:
						nfd = int(v.(uint32))
					}
				}
			}()
			m.raw = append([]byte(nil), buf[head:head+body]...)
			if nfd > 0 && len(b.fds) >= nfd {
				m.Fds = b.fds[:nfd]
				b.fds = b.fds[nfd:]
			}
			buf = buf[head+body:]
			switch m.Type {
			case 2, 3:
				b.lock.Lock()
				ch := b.wait[m.Reply]
				delete(b.wait, m.Reply)
				b.lock.Unlock()
				if ch != nil {
					ch <- m
				}
			case 4:
				if b.OnSignal != nil {
					b.OnSignal(m)
				}
			case 1: // nobody has to ask this program anything
				b.send(&Msg{Type: 3, Reply: m.Serial, Dest: m.From, Err: "org.freedesktop.DBus.Error.UnknownMethod"}, "", nil, nil)
			}
		}
		if len(buf) == 0 && cap(buf) > 1<<22 {
			buf = make([]byte, 0, 1<<16)
		}
	}
}

func (b *Bus) send(m *Msg, sig string, args []any, ch chan *Msg) {
	body := &enc{}
	for s, i := sig, 0; s != ""; i++ {
		s = body.value(s, args[i])
	}
	b.lock.Lock()
	defer b.lock.Unlock()
	if b.gone != nil {
		if ch != nil {
			ch <- nil
		}
		return
	}
	b.serial++
	e := &enc{b: []byte{'l', m.Type, 0, 1}}
	e.u32(uint32(len(body.b)))
	e.u32(b.serial)
	e.u32(0)
	field := func(k byte, s, v string) {
		if v == "" {
			return
		}
		e.align(8)
		e.b = append(e.b, k)
		e.value("v", Variant{s, v})
	}
	field(1, "o", m.Path)
	field(2, "s", m.Iface)
	field(3, "s", m.Member)
	field(4, "s", m.Err)
	if m.Reply != 0 {
		e.align(8)
		e.b = append(e.b, 5)
		e.value("v", Variant{"u", m.Reply})
	}
	field(6, "s", m.Dest)
	field(8, "g", sig)
	le.PutUint32(e.b[12:], uint32(len(e.b)-16))
	e.align(8)
	if ch != nil {
		b.wait[b.serial] = ch
	}
	b.out.Write(e.b)
	b.out.Write(body.b)
	if ch == nil || b.out.Len() > 1<<15 {
		b.c.Write(b.out.Bytes())
		b.out.Reset()
	}
}

// Go sends a question and leaves the answer for later. Flush sends what has gathered.
func (b *Bus) Go(dest, path, iface, member, sig string, args ...any) chan *Msg {
	ch := make(chan *Msg, 1)
	b.send(&Msg{Type: 1, Dest: dest, Path: path, Iface: iface, Member: member}, sig, args, ch)
	return ch
}
func (b *Bus) Flush() {
	b.lock.Lock()
	if b.out.Len() > 0 && b.gone == nil {
		b.c.Write(b.out.Bytes())
		b.out.Reset()
	}
	b.lock.Unlock()
}

func answer(m *Msg) ([]any, error) {
	if m == nil {
		return nil, errors.New("the message bus is gone")
	}
	if m.Type == 3 {
		t := m.Err
		if a := m.Args(); len(a) > 0 {
			t = fmt.Sprint(a[0])
		}
		return nil, errors.New(t)
	}
	return m.Args(), nil
}

var errSlow = errors.New("no answer in time")

func (b *Bus) Call(limit time.Duration, dest, path, iface, member, sig string, args ...any) ([]any, error) {
	m, err := b.CallMsg(limit, dest, path, iface, member, sig, args...)
	if err != nil {
		return nil, err
	}
	return answer(m)
}
func (b *Bus) CallMsg(limit time.Duration, dest, path, iface, member, sig string, args ...any) (*Msg, error) {
	ch := b.Go(dest, path, iface, member, sig, args...)
	b.Flush()
	select {
	case m := <-ch:
		if m == nil {
			return nil, errors.New("the message bus is gone")
		}
		return m, nil
	case <-time.After(limit):
		return nil, errSlow
	}
}
func (b *Bus) Get(limit time.Duration, dest, path, iface, prop string) (any, error) {
	r, err := b.Call(limit, dest, path, "org.freedesktop.DBus.Properties", "Get", "ss", iface, prop)
	if err != nil || len(r) == 0 {
		return nil, err
	}
	return r[0], nil
}

func (b *Bus) alive() bool { b.lock.Lock(); defer b.lock.Unlock(); return b.gone == nil }

var buses struct {
	sync.Mutex
	session, system *Bus
}

func sessionBus() (*Bus, error) {
	buses.Lock()
	defer buses.Unlock()
	if buses.session != nil && buses.session.alive() {
		return buses.session, nil
	}
	a := os.Getenv("DBUS_SESSION_BUS_ADDRESS")
	if a == "" {
		a = "unix:path=/run/user/" + strconv.Itoa(os.Getuid()) + "/bus"
	}
	b, err := dialBus(a, true)
	if err == nil {
		buses.session = b
	}
	return b, err
}
func systemBus() (*Bus, error) {
	buses.Lock()
	defer buses.Unlock()
	if buses.system != nil && buses.system.alive() {
		return buses.system, nil
	}
	a := os.Getenv("DBUS_SYSTEM_BUS_ADDRESS")
	if a == "" {
		a = "unix:path=/run/dbus/system_bus_socket;unix:path=/var/run/dbus/system_bus_socket"
	}
	b, err := dialBus(a, true)
	if err == nil {
		buses.system = b
	}
	return b, err
}

var seat struct {
	sync.Mutex
	path  string
	asked bool
	saver []string
}

// locked asks the login service, and the screen saver of the desktop, whether the session is locked.
func locked() bool {
	limit := 700 * time.Millisecond
	seat.Lock()
	defer seat.Unlock()
	if b, err := systemBus(); err == nil {
		if !seat.asked {
			seat.asked = true
			if id := os.Getenv("XDG_SESSION_ID"); id != "" {
				if r, err := b.Call(limit, "org.freedesktop.login1", "/org/freedesktop/login1", "org.freedesktop.login1.Manager", "GetSession", "s", id); err == nil && len(r) > 0 {
					seat.path, _ = r[0].(string)
				}
			}
			if seat.path == "" { // started from somewhere else (a service, a remote shell): the session this person sits at
				if v, err := b.Get(limit, "org.freedesktop.login1", "/org/freedesktop/login1/user/self", "org.freedesktop.login1.User", "Display"); err == nil {
					if l, _ := v.([]any); len(l) == 2 {
						seat.path, _ = l[1].(string)
					}
				}
			}
		}
		if seat.path != "" && seat.path != "/" {
			if v, err := b.Get(limit, "org.freedesktop.login1", seat.path, "org.freedesktop.login1.Session", "LockedHint"); err == nil {
				if on, _ := v.(bool); on {
					return true
				}
			}
		}
	}
	if b, err := sessionBus(); err == nil {
		if seat.saver == nil {
			seat.saver = []string{}
			if r, err := b.Call(limit, "org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "ListNames", ""); err == nil && len(r) > 0 {
				for _, n := range r[0].([]any) {
					if s, _ := n.(string); s == "org.gnome.ScreenSaver" || s == "org.freedesktop.ScreenSaver" || s == "org.xfce.ScreenSaver" || s == "org.cinnamon.ScreenSaver" || s == "org.mate.ScreenSaver" {
						seat.saver = append(seat.saver, s)
					}
				}
			}
		}
		for _, n := range seat.saver {
			path := "/" + strings.ReplaceAll(n, ".", "/")
			if n == "org.xfce.ScreenSaver" {
				path = "/org/xfce/ScreenSaver"
			}
			if r, err := b.Call(limit, n, path, n, "GetActive", ""); err == nil && len(r) > 0 {
				if on, _ := r[0].(bool); on {
					return true
				}
			}
		}
	}
	return false
}
