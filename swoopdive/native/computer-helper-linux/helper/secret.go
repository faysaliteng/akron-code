package main

import (
	"encoding/base64"
	"errors"
	"os"
	"strings"
	"time"
)

// `--secret`: a password goes into the keyring of the desktop (GNOME Keyring, KWallet, KeePassXC: whoever answers to the Secret Service of
// freedesktop.org), and comes out of it again. One request on standard input, one answer, so that nothing secret stands on a command line.
// Where no keyring answers, it says so, and nothing is kept.

const vaultName, vaultPath, vaultFace = "org.freedesktop.secrets", "/org/freedesktop/secrets", "org.freedesktop.Secret."

var errNoVault = errors.New("this desktop has no keyring that answers, so passwords cannot be kept safely. Install gnome-keyring (or KWallet), then sign in to the desktop again")

type vault struct {
	b       *Bus
	session string
	done    chan *Msg
	waits   time.Duration // for the person, when the keyring asks
}

func openVault() (*vault, error) {
	b, err := sessionBus()
	if err != nil {
		return nil, errNoVault
	}
	v := &vault{b: b, done: make(chan *Msg, 8), waits: 100 * time.Second}
	b.OnSignal = func(m *Msg) {
		if m.Member == "Completed" {
			select {
			case v.done <- m:
			default:
			}
		}
	}
	b.Call(2*time.Second, "org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "AddMatch", "s", "type='signal',interface='"+vaultFace+"Prompt',member='Completed'")
	r, err := b.Call(10*time.Second, vaultName, vaultPath, vaultFace+"Service", "OpenSession", "sv", "plain", Variant{"s", ""})
	if err != nil || len(r) < 2 {
		return nil, errNoVault
	}
	v.session, _ = r[1].(string)
	return v, nil
}

// prompt lets the keyring ask the person for its password, and waits for them.
func (v *vault) prompt(path string) error {
	if path == "" || path == "/" {
		return nil
	}
	if _, err := v.b.Call(5*time.Second, vaultName, path, vaultFace+"Prompt", "Prompt", "s", ""); err != nil {
		return err
	}
	for late := time.After(v.waits); ; {
		select {
		case m := <-v.done:
			if m.Path != path {
				continue
			}
			if a := m.Args(); len(a) > 0 && a[0] == true {
				return errors.New("the keyring stayed locked")
			}
			return nil
		case <-late:
			return errors.New("the keyring stayed locked")
		}
	}
}

func (v *vault) unlock(paths []any) error {
	r, err := v.b.Call(10*time.Second, vaultName, vaultPath, vaultFace+"Service", "Unlock", "ao", paths)
	if err != nil {
		return err
	}
	if len(r) > 1 {
		p, _ := r[1].(string)
		return v.prompt(p)
	}
	return nil
}

func pairs(service, account string) []any {
	return []any{[]any{"xdg:schema", "org.swoopdive.Login"}, []any{"service", service}, []any{"account", account}}
}

func (v *vault) find(service, account string) (string, error) {
	r, err := v.b.Call(10*time.Second, vaultName, vaultPath, vaultFace+"Service", "SearchItems", "a{ss}", pairs(service, account))
	if err != nil {
		return "", err
	}
	for i, l := range r {
		for _, x := range l.([]any) {
			p, _ := x.(string)
			if i == 1 {
				if err := v.unlock([]any{p}); err != nil {
					return "", err
				}
			}
			return p, nil
		}
	}
	return "", nil
}

// open brings the keyring to where something can be kept in it. When it is locked, or when there is none yet, the person is asked, once. It says where that is.
func (v *vault) open() (string, error) {
	r, err := v.b.Call(5*time.Second, vaultName, vaultPath, vaultFace+"Service", "ReadAlias", "s", "default")
	if err != nil {
		return "", err
	}
	p, _ := r[0].(string)
	if p != "" && p != "/" {
		return p, v.unlock([]any{p})
	}
	r, err = v.b.Call(10*time.Second, vaultName, vaultPath, vaultFace+"Service", "CreateCollection", "a{sv}s", map[string]Variant{vaultFace + "Collection.Label": {"s", "Default keyring"}}, "default")
	if err != nil {
		return "", err
	}
	if p, _ := r[1].(string); v.prompt(p) != nil {
		return "", errors.New("the keyring was not set up")
	}
	return vaultPath + "/aliases/default", nil
}

func (v *vault) put(service, account, secret string) error {
	at, err := v.open()
	if err != nil {
		return err
	}
	props := map[string]Variant{vaultFace + "Item.Label": {"s", service}, vaultFace + "Item.Attributes": {"a{ss}", pairs(service, account)}}
	r, err := v.b.Call(20*time.Second, vaultName, at, vaultFace+"Collection", "CreateItem", "a{sv}(oayays)b", props, []any{v.session, []any{}, octets(secret), "text/plain"}, true)
	if err != nil {
		return err
	}
	if len(r) > 1 {
		p, _ := r[1].(string)
		return v.prompt(p)
	}
	return nil
}

// state: is the keyring open, locked, or is there none yet (then the first secret makes one, and the person is asked for a new password)?
// Nobody is asked for anything by this.
func (v *vault) state() (string, error) {
	r, err := v.b.Call(5*time.Second, vaultName, vaultPath, vaultFace+"Service", "ReadAlias", "s", "default")
	if err != nil || len(r) == 0 {
		return "", err
	}
	p, _ := r[0].(string)
	if p == "" || p == "/" {
		return "new", nil
	}
	if r, err = v.b.Call(5*time.Second, vaultName, p, "org.freedesktop.DBus.Properties", "Get", "ss", vaultFace+"Collection", "Locked"); err != nil || len(r) == 0 {
		return "", err
	}
	if r[0] == true {
		return "locked", nil
	}
	return "open", nil
}

func octets(s string) []any {
	l := make([]any, len(s))
	for i := range l {
		l[i] = s[i]
	}
	return l
}

func (v *vault) get(service, account string) (string, bool, error) {
	p, err := v.find(service, account)
	if err != nil || p == "" {
		return "", false, err
	}
	r, err := v.b.Call(10*time.Second, vaultName, p, vaultFace+"Item", "GetSecret", "o", v.session)
	if err != nil {
		return "", false, err
	}
	if l, _ := r[0].([]any); len(l) > 2 {
		b, _ := l[2].([]byte)
		return string(b), true, nil
	}
	return "", false, errors.New("the keyring gave no answer that can be read")
}

func (v *vault) drop(service, account string) error {
	p, err := v.find(service, account)
	if err != nil || p == "" {
		return err
	}
	r, err := v.b.Call(10*time.Second, vaultName, p, vaultFace+"Item", "Delete", "")
	if err == nil && len(r) > 0 {
		q, _ := r[0].(string)
		err = v.prompt(q)
	}
	return err
}

func secretMode() int {
	lines(func(l string) {
		r := fromJSON(l)
		if strings.TrimSpace(l) == "" || r == nil {
			return
		}
		v, err := openVault()
		a := D{"ok": true}
		if err == nil {
			service, account := str(r, "service"), str(r, "account")
			switch str(r, "do") {
			case "there":
			case "state":
				a["state"], err = v.state()
			case "open":
				v.waits = 24 * time.Hour // whoever started this ends it when nobody wants the answer any more
				_, err = v.open()
			case "put":
				err = v.put(service, account, str(r, "secret"))
			case "drop":
				err = v.drop(service, account)
			case "get":
				var s string
				var ok bool
				if s, ok, err = v.get(service, account); ok {
					a["secret"] = base64.StdEncoding.EncodeToString([]byte(s))
				} else if err == nil {
					err = errors.New("the keyring has no such password")
				}
			default:
				err = errors.New("put, get, drop, there, state or open")
			}
		}
		if err != nil {
			a = D{"ok": false, "error": err.Error()}
			if err == errNoVault {
				a["code"] = "no_keyring"
			}
		}
		send(a)
		os.Exit(0)
	}, func() {})
	return 1
}
