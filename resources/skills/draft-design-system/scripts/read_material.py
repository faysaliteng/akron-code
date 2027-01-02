#!/usr/bin/env python3
"""A first look at a brand's own files: which colours, fonts and logos they really hold.

    python3 read_material.py <file or folder> [...]      facts about each file
    python3 read_material.py --text <guide.pdf>          the words of a PDF, page by page

Reads PDF, pictures, SVG, Office files and the style files of a codebase. It only reads, runs nothing it
finds and uses no network. PDF needs pdfplumber and pictures need Pillow; without them it says so and goes on.
Python 3.8 or newer.
"""
import collections
import os
import re
import sys
import zipfile
import xml.etree.ElementTree as ET

SKIP = {"node_modules", ".git", "dist", "build", "out", "target", "vendor", ".next", "coverage", "Pods",
        ".venv", "venv", "__pycache__"}
CODE = {".css", ".scss", ".sass", ".less", ".styl", ".html", ".htm", ".js", ".jsx", ".mjs", ".ts", ".tsx", ".vue",
        ".svelte", ".astro", ".json", ".xml", ".dart", ".kt"}
PICTURES = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".tif", ".tiff", ".bmp"}
OFFICE = {".pptx", ".potx", ".docx", ".dotx", ".xlsx", ".xltx"}
FONTS = {".ttf", ".otf", ".ttc", ".woff", ".woff2"}
MAX_BYTES = 2_000_000   # longer style files are generated ones
MAX_FILES = 5000
COLOUR = re.compile(r"(?<![&\w])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b|\b0x[fF]{2}[0-9a-fA-F]{6}\b"
                    r"|\b(?:rgba?|hsla?|oklch)\([^()\n]{5,60}\)")


def tidy(colour):
    c = re.sub(r"\s+", " ", colour.strip().lower())
    if c.startswith("0xff"):
        return "#" + c[4:]
    if re.fullmatch(r"#[0-9a-f]{3}", c):
        return "#" + "".join(x * 2 for x in c[1:])
    return c


def table(title, counter, limit=14, unit="time(s)"):
    if not counter:
        return
    print(f"  {title}")
    for name, n in counter.most_common(limit):
        print(f"    {name}   {n} {unit}")
    if len(counter) > limit:
        print(f"    and {len(counter) - limit} more")


def read_text(path):
    with open(path, "rb") as f:
        raw = f.read(MAX_BYTES + 1)
    if raw[:2] in (b"\xff\xfe", b"\xfe\xff"):
        return raw.decode("utf-16", "replace")
    return raw.decode("utf-8-sig", "replace")


# ---- PDF ----

def pdf_colour(value, space):
    """A PDF colour as readable text; only plain RGB and grey give a hex value."""
    if value is None:
        return None
    v = list(value) if isinstance(value, (list, tuple)) else [value]
    if not v or not all(isinstance(x, (int, float)) for x in v):
        return f"pattern or named colour {value!r}"
    if not space and len(v) == 1:  # for shapes the PDF reader does not say which of the two it is
        return f"{v[0] * 100:.0f} % of a grey or of a spot colour"
    plain = str(space or "").startswith(("Device", "ICC", "Cal")) or not space
    if plain and len(v) in (1, 3):
        rgb = [round(max(0, min(1, x)) * 255) for x in (v * 3 if len(v) == 1 else v)]
        return "#%02x%02x%02x" % tuple(rgb)
    numbers = " ".join(f"{x * 100:.0f}" for x in v)
    if plain and len(v) == 4:
        return f"CMYK {numbers}"
    return f"spot colour at {numbers} %" if "Separation" in str(space) else f"{space} {numbers} %"


def pdf(path, words):
    import pdfplumber
    fonts, colours = collections.Counter(), collections.Counter()
    with pdfplumber.open(path) as doc:
        print(f"  {len(doc.pages)} pages")
        for page in doc.pages:
            if words:
                print(f"\n--- page {page.page_number} ---\n{page.extract_text() or '(no text: a picture of a page; look at it)'}")
            for ch in page.chars:
                fonts[re.sub(r"^[A-Z]{6}\+", "", ch.get("fontname") or "?")] += 1
            seen = set()
            for kind in ("chars", "rects", "curves", "lines"):
                for o in getattr(page, kind):
                    if kind != "lines" and (kind == "chars" or o.get("fill")):
                        seen.add(pdf_colour(o.get("non_stroking_color"), o.get("ncs")))
                    if kind != "chars" and o.get("stroke"):
                        seen.add(pdf_colour(o.get("stroking_color"), o.get("scs")))
            colours.update(c for c in seen if c)
            if page.images and not words:
                print(f"  page {page.page_number}: {len(page.images)} picture(s)")
            page.close()
    if not words:
        table("fonts (letters set in them)", fonts, unit="letter(s)")
        table("colours (pages they stand on)", colours, 24, "page(s)")
        if any(c.startswith("CMYK") for c in colours):
            print("  CMYK values have no exact screen value; take the one the guideline prints, or ask")


# ---- Pictures ----

def picture(path):
    from PIL import Image, ImageCms
    import io
    with Image.open(path) as im:
        size, mode, profile, lossy = im.size, im.mode, im.info.get("icc_profile"), im.format in ("JPEG", "WEBP")
        im.draft("RGB", (800, 800)) if im.format == "JPEG" and im.mode != "CMYK" else None
        im.load()
        alpha = im.convert("RGBA").getchannel("A") if mode in ("RGBA", "LA", "P", "PA") or "transparency" in im.info else None
        rgb, said = None, ""
        if profile:
            try:
                source = ImageCms.ImageCmsProfile(io.BytesIO(profile))
                base = im if im.mode in ("RGB", "CMYK", "L") else im.convert("RGB")
                rgb = ImageCms.profileToProfile(base, source, ImageCms.createProfile("sRGB"), outputMode="RGB")
                said = f", converted to sRGB from {ImageCms.getProfileDescription(source).strip()}"
            except (ImageCms.PyCMSError, OSError, ValueError):
                said = ", its colour profile could not be used"
        if rgb is None:
            rgb = im.convert("RGB")
    rgb.thumbnail((500, 500), Image.Resampling.NEAREST)
    data = list(rgb.get_flattened_data() if hasattr(rgb, "get_flattened_data") else rgb.getdata())
    if alpha is not None:
        small = alpha.resize(rgb.size, Image.Resampling.NEAREST)
        see = list(small.get_flattened_data() if hasattr(small, "get_flattened_data") else small.getdata())
        clear = sum(a < 250 for a in see)
        data = [c for c, a in zip(data, see) if a >= 250]
        said += f", {100 * clear / len(see):.0f} % see-through" if clear else ""
    print(f"  {size[0]} x {size[1]} px, {mode}{said}")
    groups = []
    for colour, n in collections.Counter(data).most_common(4000):
        for g in groups:
            if max(abs(a - b) for a, b in zip(colour, g[0])) <= 10:
                g[1] += n
                break
        else:
            groups.append([colour, n])
    for colour, n in sorted(groups, key=lambda g: -g[1])[:8]:
        if n * 200 >= len(data):
            print("    #%02x%02x%02x   %.1f %%" % (*colour, 100 * n / len(data)))
    if lossy:
        print("  colours in such a file are near the true ones, not exact; prefer the SVG, PNG or guideline")


# ---- SVG, Office, code ----

def svg(path):
    t = read_text(path)
    box = re.search(r"viewBox\s*=\s*[\"']([^\"']+)", t)
    print(f"  viewBox {box.group(1) if box else 'not given'}")
    table("colours", collections.Counter(tidy(c) for c in COLOUR.findall(t)))
    named = collections.Counter(re.findall(r"(?:fill|stroke|stop-color)\s*[:=]\s*[\"']?\s*([a-zA-Z]+)\b(?!\()", t))
    for word in ("none", "url", "inherit"):
        named.pop(word, None)
    table("colours by name", named)
    table("fonts named", collections.Counter(f.strip() for f in re.findall(r"font-family\s*[:=]\s*[\"']?([^\"';>]+)", t)))
    for what, pattern in {
        "holds a script: show it with <img>, never paste it into a page": r"<script\b|\son\w+\s*=",
        "holds live text: it looks different where the font is missing": r"<text\b",
        "holds a picture made of pixels": r"<image\b",
        "points to the internet": r"(?:href|src)\s*=\s*[\"']\s*(?:https?:)?//|url\(\s*[\"']?\s*(?:https?:)?//",
    }.items():
        if re.search(pattern, t, re.I):
            print(f"  {what}")


def office(path):
    ns = {"a": "http://schemas.openxmlformats.org/drawingml/2006/main"}
    with zipfile.ZipFile(path) as z:
        themes = sorted(n for n in z.namelist() if re.search(r"/theme/theme\d+\.xml$", n))
        for n in themes[:3]:
            if z.getinfo(n).file_size > MAX_BYTES:
                continue
            raw = z.read(n)
            if b"<!DOCTYPE" in raw or b"<!ENTITY" in raw:
                print(f"  {n}: not read, it holds a DOCTYPE")
                continue
            root = ET.fromstring(raw)
            scheme = root.find(".//a:clrScheme", ns)
            print(f"  {n}: {root.get('name') or 'no name'}")
            for c in (scheme if scheme is not None else []):
                for v in c:
                    print(f"    {c.tag.split('}')[1]:<9} #{(v.get('val') if 'srgb' in v.tag else v.get('lastClr') or '').lower()}")
            for kind in ("majorFont", "minorFont"):
                f = root.find(f".//a:{kind}/a:latin", ns)
                if f is not None:
                    print(f"    {kind} {f.get('typeface')}")
        if not themes:
            print("  holds no theme")


def folder(top):
    colours, where, fonts, variables = collections.Counter(), collections.defaultdict(set), collections.Counter(), {}
    found, looked, full = collections.defaultdict(list), 0, False
    for base, dirs, names in os.walk(top):
        dirs[:] = sorted(d for d in dirs if d not in SKIP and not os.path.islink(os.path.join(base, d)))
        for n in sorted(names):
            p = os.path.join(base, n)
            rel, ext = os.path.relpath(p, top), os.path.splitext(n)[1].lower()
            if os.path.islink(p):
                continue
            if ext in FONTS:
                found["font files"].append(rel)
            elif ext == ".pdf" or ext in OFFICE:
                found["documents"].append(rel)
            elif (ext == ".svg" or ext in PICTURES) and (re.search(r"logo|brand|wordmark", rel, re.I) or re.search(r"(^|[^a-z])(mark|icon)", n, re.I)):
                found["pictures that may be logos"].append(rel)
            elif re.search(r"licen[cs]e|ofl|eula", n, re.I) and ext in ("", ".txt", ".md", ".pdf"):
                found["licence texts"].append(rel)
            elif ext in (".txt", ".md", ".rtf"):
                found["texts, read them yourself"].append(rel)
            if ext not in CODE or n.endswith((".min.js", ".min.css")) or "lock" in n or os.path.getsize(p) > MAX_BYTES:
                continue
            if looked >= MAX_FILES:
                full = True
                continue
            looked += 1
            t = read_text(p)
            for c in COLOUR.findall(t):
                if ext in (".js", ".jsx", ".mjs", ".ts", ".tsx", ".json", ".html", ".htm") and re.fullmatch(r"#\d{3,4}", c):
                    continue  # an issue number looks the same
                colours[tidy(c)] += 1
                where[tidy(c)].add(rel)
            for f in re.findall(r"(?:font-family|fontFamily)[\"']?\s*:\s*([^;}\n]{2,120})", t):
                fonts[f.strip().rstrip(",")] += 1
            if ext in (".css", ".scss", ".less", ".html", ".vue", ".svelte", ".astro"):
                for name, v in re.findall(r"(?:^|[;{\s])(--[\w-]+|\$[\w-]+|@[\w-]+(?=:\s*#))\s*:\s*([^;{}\n]{1,90})", t):
                    variables.setdefault((name, v.strip()), rel)
    for title, items in found.items():
        print(f"  {title}")
        for i in items[:30]:
            print(f"    {i}")
        if len(items) > 30:
            print(f"    and {len(items) - 30} more")
    print(f"  {looked} style and code files read{' (the limit; name a smaller folder for the rest)' if full else ''}")
    if colours:
        print("  colours")
        for c, n in colours.most_common(24):
            print(f"    {c}   {n} time(s) in {len(where[c])} file(s), such as {sorted(where[c])[0]}")
    table("font families", fonts)
    if variables:
        print("  variables")
        for (name, v), rel in list(variables.items())[:80]:
            print(f"    {name}: {v}   ({rel})")
        if len(variables) > 80:
            print(f"    and {len(variables) - 80} more")


def main(args):
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8", errors="replace")
    words = "--text" in args
    paths = [a for a in args if a != "--text"]
    if not paths or any(a.startswith("--") for a in paths):
        print(__doc__.strip(), file=sys.stderr)
        return 2
    bad = 0
    for p in paths:
        print(p)
        ext = os.path.splitext(p)[1].lower()
        try:
            if os.path.isdir(p):
                folder(p)
            elif ext in (".pdf", ".ai"):
                pdf(p, words)
            elif ext in PICTURES:
                picture(p)
            elif ext == ".svg":
                svg(p)
            elif ext in OFFICE:
                office(p)
            elif ext in FONTS:
                print("  a font: use font-info.mjs")
            elif ext in CODE:
                t = read_text(p)
                table("colours", collections.Counter(tidy(c) for c in COLOUR.findall(t)), 40)
            else:
                print("  this script does not read such files")
        except ImportError as e:
            bad = 1
            print(f"  not read: the Python package {e.name} is missing here")
        except Exception as e:  # a damaged file must not stop the others
            bad = 1
            print(f"  not read: {type(e).__name__}: {e}")
    return bad


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
