package main

import (
	"regexp"
	"strings"
	"sync"
)

// GTK 4 does not say of every password field that it is one. Its own password entry does; an ordinary entry whose letters are hidden, and the password row of
// Libadwaita (the settings of GNOME and the password window of Zenity are made of them), give themselves out as plain text fields and hand their content to
// whoever asks. What gives them away is their name, or what they show: one round dot like the other instead of letters.

var saysPassword = regexp.MustCompile(`(?i)\b(?:pass\s?(?:word|code|phrase)|passwor[dt]|kennwort|contraseña|mot de passe|senha|palavra-passe|parol[aăe]|wachtwoord|hasło|lösenord|adgangskode|passord|salasana|heslo|jelszó|şifre|kata sandi|mật khẩu)\b|парол|κωδικ[όο]|密码|密碼|口令|パスワード|暗証|비밀번호|암호|पासवर्ड|পাসওয়ার্ড|كلمة (?:ال)?(?:مرور|سر)|رمز عبور|סיסמ|รหัสผ่าน`)

var hiddenFields = struct {
	sync.Mutex
	m map[Ref]bool
}{m: map[Ref]bool{}}

// cloak makes a password field out of a text field that is one. `n.box` has to be the place on the screen, `kit4` says that GTK 4 made it.
func (s *Screen) cloak(n *Node, kit4 bool) {
	if !kit4 || n.role != "text" && n.role != "entry" || has(n.state, sMulti) || !has(n.state, sEditable) {
		return
	}
	hiddenFields.Lock()
	hide := hiddenFields.m[n.ref]
	hiddenFields.Unlock()
	if !hide {
		hide = saysPassword.MatchString(n.name) || saysPassword.MatchString(n.hint) || saysPassword.MatchString(n.desc)
	}
	if !hide && n.up != nil { // the words before it, when the program has not tied them to it
		for _, k := range n.up.kids {
			if k == n {
				break
			}
			hide = k.role == "label" && saysPassword.MatchString(k.name)
		}
	}
	if !hide && n.value != "" && has(n.state, sShowing) && n.has && n.box.W >= 12 && n.box.H >= 10 && n.box.H <= 120 {
		dots, blank := s.dotsAt(n.box, len([]rune(n.value)))
		if hide = dots; blank && !dots {
			n.value = "" // it has a content and shows nothing, or not yet: nobody can say what it is
			return
		}
	}
	if !hide {
		return
	}
	hiddenFields.Lock()
	if len(hiddenFields.m) > 2000 {
		hiddenFields.m = map[Ref]bool{}
	}
	hiddenFields.m[n.ref] = true
	hiddenFields.Unlock()
	n.role, n.filled, n.value = "password text", strings.TrimSpace(n.value) != "" || n.filled, ""
}

func (s *Screen) dotsAt(box Rect, letters int) (dots, blank bool) {
	a := box.Cut(Rect{0, 0, int(s.x.W), int(s.x.H)})
	if a.W < 12 || a.H < 10 {
		return false, false
	}
	shot := s.x.NewShot(a.W, a.H)
	defer shot.Free()
	if shot.Take(s.x.Root, a.X, a.Y, a.W, a.H) != nil {
		return false, true
	}
	return dotted(shot.Px, a.W, a.H, letters)
}

// dotted: does this small picture (4 bytes a point) show as many equal round dots in a row as there are letters? blank: it shows nothing at all.
func dotted(px []byte, w, h, letters int) (dots, blank bool) {
	luma := make([]int, w*h)
	var often [256]int
	for i := range luma {
		luma[i] = (int(px[i*4])*29 + int(px[i*4+1])*150 + int(px[i*4+2])*77) >> 8
		often[luma[i]]++
	}
	back, far := 0, 0
	for v, n := range often {
		if n > often[back] {
			back = v
		}
	}
	for y := 3; y < h-3; y++ { // not the frame around it
		for x := 3; x < w-3; x++ {
			far = max(far, abs(luma[y*w+x]-back))
		}
	}
	if far < 40 {
		return false, true
	}
	ink := make([]bool, w*h)
	for i, v := range luma {
		ink[i] = abs(v-back)*2 > far
	}
	type blob struct{ x, y, w, h int }
	var round []blob
	var todo []int
	for i := range ink {
		if !ink[i] {
			continue
		}
		x0, y0, x1, y1, n := w, h, 0, 0, 0
		todo = append(todo[:0], i)
		ink[i] = false
		for len(todo) > 0 {
			p := todo[len(todo)-1]
			todo = todo[:len(todo)-1]
			x, y := p%w, p/w
			x0, y0, x1, y1, n = min(x0, x), min(y0, y), max(x1, x), max(y1, y), n+1
			for dy := -1; dy <= 1; dy++ {
				for dx := -1; dx <= 1; dx++ {
					if q := p + dy*w + dx; x+dx >= 0 && x+dx < w && y+dy >= 0 && y+dy < h && ink[q] {
						ink[q] = false
						todo = append(todo, q)
					}
				}
			}
		}
		if b := (blob{x0, y0, x1 - x0 + 1, y1 - y0 + 1}); b.w >= 3 && b.w <= 24 && abs(b.w-b.h) <= 1 && n*100 >= b.w*b.h*62 {
			round = append(round, b)
		}
	}
	best := 0
	for _, a := range round { // the longest row of equal ones, from each of them to the right
		row, last, step := 1, a, 0
		for {
			var next *blob
			for k := range round {
				b := &round[k]
				if b.x > last.x && abs(b.y-a.y) <= 1 && abs(b.w-a.w) <= 1 && abs(b.h-a.h) <= 1 && b.x-last.x <= a.w*4 && (next == nil || b.x < next.x) {
					next = b
				}
			}
			if next == nil || step > 0 && abs(next.x-last.x-step) > 2 { // the line where the next letter comes may cover a part of one
				break
			}
			if step == 0 {
				step = next.x - last.x
			}
			row, last = row+1, *next
		}
		if fits := w; step > 0 {
			fits = w / step
			if want := min(letters, fits); row >= 2 && row*3 >= want*2 {
				best = max(best, row)
			}
		} else if letters == 1 && len(round) == 1 {
			best = 1
		}
	}
	return best > 0, false
}
