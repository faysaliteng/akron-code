#!/usr/bin/env python3
"""Frame Akron screenshots for the README and release notes, the way product
sites present features: the app window with rounded corners and a soft shadow,
centred on a calm brand gradient. Also turns a folder of frames into a GIF.

  python3 scripts/showcase.py frame in.png out.png [--width 1600] [--crop x0,y0,x1,y1]
  python3 scripts/showcase.py gif frames_dir out.gif [--width 1200] [--fps 6] [--crop ...]

Needs Pillow.
"""
import argparse
import glob
import os
import sys

from PIL import Image, ImageDraw, ImageFilter

BG_TOP = (9, 25, 22)       # deep green-black (Akron)
BG_BOTTOM = (16, 68, 56)   # emerald glow
ACCENT = (16, 185, 129)


def gradient(w, h):
    base = Image.new('RGB', (w, h), BG_TOP)
    top = Image.new('RGB', (w, h), BG_BOTTOM)
    mask = Image.new('L', (w, h))
    md = ImageDraw.Draw(mask)
    for y in range(h):
        md.line([(0, y), (w, y)], fill=int(255 * (y / max(1, h - 1)) ** 1.6))
    out = Image.composite(top, base, mask)
    # a soft accent glow behind the window
    glow = Image.new('L', (w, h), 0)
    ImageDraw.Draw(glow).ellipse([w * 0.15, h * 0.25, w * 0.85, h * 1.1], fill=70)
    glow = glow.filter(ImageFilter.GaussianBlur(w // 10))
    out = Image.composite(Image.new('RGB', (w, h), ACCENT), out, glow)
    return out


def rounded(img, r):
    mask = Image.new('L', img.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, img.size[0] - 1, img.size[1] - 1], r, fill=255)
    out = img.convert('RGBA')
    out.putalpha(mask)
    return out


def redact(img, boxes):
    """Blur private regions (emails, home paths) before publishing."""
    img = img.copy()
    for b in boxes or []:
        region = img.crop(b).filter(ImageFilter.GaussianBlur(9))
        img.paste(region, b[:2])
    return img


def frame(img, width, crop=None, boxes=None):
    if boxes:
        img = redact(img, boxes)
    if crop:
        img = img.crop(crop)
    img = img.convert('RGB')
    pad = max(28, width // 22)
    inner_w = width - 2 * pad
    scale = inner_w / img.size[0]
    img = img.resize((inner_w, int(img.size[1] * scale)), Image.LANCZOS)
    h = img.size[1] + 2 * pad
    canvas = gradient(width, h).convert('RGBA')
    r = max(10, width // 110)
    shadow = Image.new('RGBA', canvas.size, (0, 0, 0, 0))
    ImageDraw.Draw(shadow).rounded_rectangle([pad, pad + pad // 4, pad + img.size[0], pad + img.size[1] + pad // 4], r, fill=(0, 0, 0, 150))
    shadow = shadow.filter(ImageFilter.GaussianBlur(pad // 2))
    canvas = Image.alpha_composite(canvas, shadow)
    win = rounded(img, r)
    canvas.paste(win, (pad, pad), win)
    return canvas.convert('RGB')


def parse_crop(s):
    return tuple(int(v) for v in s.split(',')) if s else None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('mode', choices=['frame', 'gif'])
    ap.add_argument('src')
    ap.add_argument('out')
    ap.add_argument('--width', type=int, default=0)
    ap.add_argument('--fps', type=float, default=6)
    ap.add_argument('--crop', default='')
    ap.add_argument('--redact', action='append', default=[], help='x0,y0,x1,y1 (source pixels), repeatable')
    ap.add_argument('--frames', default='', help='frame index ranges to use, e.g. 26-51,63-69')
    ap.add_argument('--dedupe', type=float, default=0.0, help='skip frames that barely differ from the last kept one (mean diff below this)')
    ap.add_argument('--hold-every', type=int, default=6, help='keep at least every Nth frame of a still stretch, for pacing')
    a = ap.parse_args()
    crop = parse_crop(a.crop)
    boxes = [parse_crop(r) for r in a.redact]
    if a.mode == 'frame':
        frame(Image.open(a.src), a.width or 1600, crop, boxes).save(a.out, optimize=True)
        return
    files = sorted(glob.glob(os.path.join(a.src, '*.png')))
    if a.frames:
        keep = set()
        for part in a.frames.split(','):
            lo, _, hi = part.partition('-')
            keep.update(range(int(lo), int(hi or lo) + 1))
        files = [f for i, f in enumerate(files) if i in keep]
    if a.dedupe:
        from PIL import ImageChops, ImageStat
        kept, last, still = [], None, 0
        for f in files:
            small = Image.open(f).convert('L').resize((320, 200))
            if last is not None and ImageStat.Stat(ImageChops.difference(small, last)).mean[0] < a.dedupe and still < a.hold_every:
                still += 1
                continue
            kept.append(f); last = small; still = 0
        files = kept
    if not files:
        sys.exit('no frames')
    frames = [frame(Image.open(f), a.width or 1200, crop, boxes) for f in files]
    # one shared palette keeps the GIF small and flicker-free
    pal = frames[len(frames) // 2].quantize(colors=200, method=Image.Quantize.MEDIANCUT)
    q = [f.quantize(palette=pal, dither=Image.Dither.NONE) for f in frames]
    dur = int(1000 / a.fps)
    durations = [dur] * len(q)
    durations[-1] = dur * 6  # hold the last frame
    q[0].save(a.out, save_all=True, append_images=q[1:], duration=durations, loop=0, optimize=True, disposal=1)


if __name__ == '__main__':
    main()
