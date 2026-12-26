package main

import (
	"bytes"
	"image"
	"image/jpeg"
	"math"
	"runtime"
	"sync"
)

// Work on the points of a picture. Every picture is a row of bytes: blue, green, red, nothing.

func inParts(n int, each func(lo, hi int)) {
	k := min(4, runtime.NumCPU(), max(1, n/32))
	if k <= 1 {
		each(0, n)
		return
	}
	var g sync.WaitGroup
	for i := 0; i < k; i++ {
		g.Add(1)
		go func() { defer g.Done(); each(n*i/k, n*(i+1)/k) }()
	}
	g.Wait()
}

type weigh struct {
	from int
	w    []int32 // sums up to 1<<14
}

// weights says for each new point which of the old ones it is made of: all it covers when it gets smaller, four around it when it gets larger.
func weights(from, to int) []weigh {
	res := make([]weigh, to)
	r := float64(from) / float64(to)
	for i := range res {
		var ks []float64
		lo := 0
		if r > 1 {
			a, b := float64(i)*r, float64(i+1)*r
			lo = int(a)
			for k := lo; k < from && float64(k) < b-1e-9; k++ {
				ks = append(ks, math.Min(b, float64(k+1))-math.Max(a, float64(k)))
			}
		} else {
			c := (float64(i)+0.5)*r - 0.5
			lo = int(math.Floor(c)) - 1
			for k := 0; k < 4; k++ {
				t := math.Abs(c - float64(lo+k))
				v := 0.0
				if t < 1 {
					v = 1.5*t*t*t - 2.5*t*t + 1
				} else if t < 2 {
					v = -0.5*t*t*t + 2.5*t*t - 4*t + 2
				}
				ks = append(ks, v)
			}
			for lo < 0 { // at the edges the last point stands for those beyond it
				if len(ks) > 1 {
					ks[1] += ks[0]
				}
				ks = ks[1:]
				lo++
			}
			for lo+len(ks) > from && len(ks) > 1 {
				ks[len(ks)-2] += ks[len(ks)-1]
				ks = ks[:len(ks)-1]
			}
		}
		sum := 0.0
		for _, k := range ks {
			sum += k
		}
		w := make([]int32, len(ks))
		left := int32(1 << 14)
		big := 0
		for k := range ks {
			w[k] = int32(math.Round(ks[k] / sum * (1 << 14)))
			left -= w[k]
			if w[k] > w[big] {
				big = k
			}
		}
		w[big] += left
		res[i] = weigh{lo, w}
	}
	return res
}

func byteOf(v int32) byte {
	if v < 0 {
		return 0
	}
	if v > 255 {
		return 255
	}
	return byte(v)
}

func scaled(px []byte, w, h, pw, ph int) []byte {
	if w == pw && h == ph {
		return px
	}
	wx, wy := weights(w, pw), weights(h, ph)
	mid := make([]byte, pw*h*4)
	inParts(h, func(lo, hi int) {
		for y := lo; y < hi; y++ {
			row, out := px[y*w*4:(y+1)*w*4], mid[y*pw*4:(y+1)*pw*4]
			for x := range wx {
				var b, g, r int32
				o := wx[x].from * 4
				for _, k := range wx[x].w {
					b += int32(row[o]) * k
					g += int32(row[o+1]) * k
					r += int32(row[o+2]) * k
					o += 4
				}
				out[x*4], out[x*4+1], out[x*4+2] = byteOf((b+8192)>>14), byteOf((g+8192)>>14), byteOf((r+8192)>>14)
			}
		}
	})
	res := make([]byte, pw*ph*4)
	inParts(ph, func(lo, hi int) {
		acc := make([]int32, pw*4)
		for y := lo; y < hi; y++ {
			clear(acc)
			for i, k := range wy[y].w {
				row := mid[(wy[y].from+i)*pw*4:]
				row = row[:pw*4]
				for x := range row {
					acc[x] += int32(row[x]) * k
				}
			}
			out := res[y*pw*4 : (y+1)*pw*4]
			for x := range out {
				out[x] = byteOf((acc[x] + 8192) >> 14)
			}
		}
	})
	return res
}

func encodeJPEG(px []byte, w, h, quality int) []byte {
	pic := image.NewYCbCr(image.Rect(0, 0, w, h), image.YCbCrSubsampleRatio420)
	inParts((h+1)/2, func(lo, hi int) {
		for cy := lo; cy < hi; cy++ {
			for d := 0; d < 2 && cy*2+d < h; d++ {
				y := cy*2 + d
				row, out := px[y*w*4:(y+1)*w*4], pic.Y[y*pic.YStride:]
				for x := 0; x < w; x++ {
					b, g, r := int32(row[x*4]), int32(row[x*4+1]), int32(row[x*4+2])
					out[x] = byte((19595*r + 38470*g + 7471*b + 1<<15) >> 16)
				}
			}
			for cx := 0; cx < (w+1)/2; cx++ {
				x0, y0 := cx*2, cy*2
				x1, y1 := min(w-1, x0+1), min(h-1, y0+1)
				var b, g, r int32
				for _, o := range [4]int{(y0*w + x0) * 4, (y0*w + x1) * 4, (y1*w + x0) * 4, (y1*w + x1) * 4} {
					b += int32(px[o])
					g += int32(px[o+1])
					r += int32(px[o+2])
				}
				i := cy*pic.CStride + cx
				pic.Cb[i] = byteOf((-11056*r - 21712*g + 32768*b + 4*128<<16 + 1<<17) >> 18)
				pic.Cr[i] = byteOf((32768*r - 27440*g - 5328*b + 4*128<<16 + 1<<17) >> 18)
			}
		}
	})
	var out bytes.Buffer
	out.Grow(w * h / 4)
	jpeg.Encode(&out, pic, &jpeg.Options{Quality: quality})
	return out.Bytes()
}

// The figures of the grid, five points wide and seven high.
var digits = map[rune][7]byte{
	'0': {14, 17, 19, 21, 25, 17, 14}, '1': {4, 12, 4, 4, 4, 4, 14}, '2': {14, 17, 1, 2, 4, 8, 31}, '3': {31, 2, 4, 2, 1, 17, 14}, '4': {2, 6, 10, 18, 31, 2, 2},
	'5': {31, 16, 30, 1, 1, 17, 14}, '6': {6, 8, 16, 30, 17, 17, 14}, '7': {31, 1, 2, 4, 8, 8, 8}, '8': {14, 17, 17, 14, 17, 17, 14}, '9': {14, 17, 17, 15, 1, 2, 12}, ',': {0, 0, 0, 0, 12, 4, 8},
}

func blend(px []byte, w, h, x, y int, r, g, b, a int) {
	if x < 0 || y < 0 || x >= w || y >= h {
		return
	}
	o := (y*w + x) * 4
	px[o] = byte((int(px[o])*(255-a) + b*a) / 255)
	px[o+1] = byte((int(px[o+1])*(255-a) + g*a) / 255)
	px[o+2] = byte((int(px[o+2])*(255-a) + r*a) / 255)
}

func drawGrid(px []byte, w, h, grid int, k1000 bool) {
	for x := grid; x < w; x += grid {
		for y := 0; y < h; y++ {
			blend(px, w, h, x, y, 0, 255, 255, 115)
		}
	}
	for y := grid; y < h; y += grid {
		for x := 0; x < w; x++ {
			blend(px, w, h, x, y, 0, 255, 255, 115)
		}
	}
	for x := grid; x < w; x += grid {
		for y := grid; y < h; y += grid {
			a, b := x, y
			if k1000 {
				a, b = round(float64(x)*1000/float64(w)), round(float64(y)*1000/float64(h))
			}
			s := itoa(a) + "," + itoa(b)
			for yy := 0; yy < 13; yy++ {
				for xx := 0; xx < len(s)*7+4; xx++ {
					blend(px, w, h, x+1+xx, y+1+yy, 0, 0, 0, 153)
				}
			}
			for i, c := range s {
				d := digits[c]
				for yy := 0; yy < 9; yy++ {
					for xx := 0; xx < 5; xx++ {
						if d[yy*7/9]>>(4-xx)&1 == 1 {
							blend(px, w, h, x+3+i*7+xx, y+3+yy, 0, 255, 255, 255)
						}
					}
				}
			}
		}
	}
}
func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	s := ""
	neg := n < 0
	for n = abs(n); n > 0; n /= 10 {
		s = string(rune('0'+n%10)) + s
	}
	if neg {
		s = "-" + s
	}
	return s
}
