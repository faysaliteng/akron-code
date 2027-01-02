#!/usr/bin/env python3
"""Print an overview of a PDF file as JSON. Reads only; changes nothing.

    python3 pdf_look.py file.pdf [--pages 1-50]

The password of a locked file is taken from the environment variable PDF_PASSWORD.
Needs pypdf. With pypdfium2 it also tells scans, drawings and blank pages apart.
Page numbers in the output count the sheets of the file from 1.
Exit codes: 0 fine, 1 the file could not be read, 2 wrong call, 3 a password is needed or wrong.
"""
import argparse
import json
import logging
import os
import re
import sys

OUTLINE_MAX = 60
LIST_MAX = 40
NAMES = {(595, 842): "A4", (612, 792): "Letter", (612, 1008): "Legal", (842, 1191): "A3", (420, 595): "A5"}


def ranges(numbers):
    """[1, 2, 3, 7] -> '1-3,7'"""
    out = []
    for n in sorted(set(numbers)):
        if out and out[-1][1] == n - 1:
            out[-1][1] = n
        else:
            out.append([n, n])
    return ",".join(str(a) if a == b else f"{a}-{b}" for a, b in out)


def wanted(spec, count):
    if not spec:
        return list(range(1, count + 1))
    pages = set()
    for part in spec.split(","):
        a, _, b = part.strip().partition("-")
        first = int(a)
        last = int(b) if b else (count if part.strip().endswith("-") else first)
        pages.update(range(max(1, first), min(count, last) + 1))
    return sorted(pages)


def is_wrong(ch):
    """Characters that stand for 'nobody knows which letter this is'."""
    code = ord(ch)
    return code == 0xFFFD or 0xE000 <= code <= 0xF8FF or (code < 32 and ch not in "\t\r\n\f\x02")


def no_letter_table(page):
    """True when a font of the page gives glyph numbers and no table that turns them into letters."""
    fonts = (page.get("/Resources") or {}).get("/Font") or {}
    for ref in fonts.get_object().values() if fonts else []:
        font = ref.get_object()
        if font.get("/Subtype") != "/Type0" or "/ToUnicode" in font or not str(font.get("/Encoding")).startswith("/Identity"):
            continue
        for part in font.get("/DescendantFonts", []):
            info = part.get_object().get("/CIDSystemInfo")
            if info and str(info.get_object().get("/Ordering")) == "Identity":
                return True
    return False


def drawn(page, raw):
    """(share of the page that pictures cover, number of pictures, has invisible text, has lines or shapes)"""
    left, bottom, right, top = page.get_bbox()
    area = max(1.0, (right - left) * (top - bottom))
    covered, pictures, invisible, shapes = 0.0, 0, False, False
    for obj in page.get_objects():
        if obj.type == raw.FPDF_PAGEOBJ_IMAGE:
            pictures += 1
            box = obj.get_bounds() if hasattr(obj, "get_bounds") else obj.get_pos()
            holder = getattr(obj, "container", None)
            while holder is not None:  # a picture inside a form object has that object's coordinates
                box = holder.get_matrix().on_rect(*box)
                holder = getattr(holder, "container", None)
            wide = min(box[2], right) - max(box[0], left)
            high = min(box[3], top) - max(box[1], bottom)
            covered += max(0.0, wide) * max(0.0, high)
        elif obj.type == raw.FPDF_PAGEOBJ_TEXT:
            invisible = invisible or raw.FPDFTextObj_GetTextRenderMode(obj) == 3
        elif obj.type in (raw.FPDF_PAGEOBJ_PATH, raw.FPDF_PAGEOBJ_SHADING):
            shapes = True
    return min(1.0, covered / area), pictures, invisible, shapes


def look_at_pages(reader, path, password, numbers, notes):
    """What is on each page: text, a picture of a page, both, a drawing or nothing."""
    try:
        import pypdfium2
        import pypdfium2.raw as raw
        fast = pypdfium2.PdfDocument(path, password=password)
    except ImportError:
        fast = None
        notes.append("pypdfium2 is missing: pages are told apart by text and pictures alone, and slowly")
    except Exception as err:
        fast = None
        notes.append(f"pypdfium2 cannot open the file: {err}")
    kinds, few, invisible, wrong, tables, pictures = {}, [], [], {}, [], {}
    total = 0
    for n in numbers:
        page = reader.pages[n - 1]
        try:
            if fast:
                sheet = fast[n - 1]
                words = sheet.get_textpage()
                text = words.get_text_range()
                share, count, hidden, shapes = drawn(sheet, raw)
                words.close()
                sheet.close()
            else:
                text = page.extract_text() or ""
                found = ((page.get("/Resources") or {}).get("/XObject") or {})
                count = sum(1 for x in found.get_object().values() if x.get_object().get("/Subtype") == "/Image") if found else 0
                share, hidden, shapes = (1.0 if count and len(text.strip()) < 100 else 0.0), False, False
        except Exception as err:
            kinds.setdefault("not_readable", []).append(n)
            notes.append(f"page {n}: {type(err).__name__}: {err}")
            continue
        size = len("".join(text.split()))
        total += size
        if size and share >= 0.6:
            kind = "picture_with_text"
        elif size:
            kind = "text"
        elif count:
            kind = "picture_only"
        else:
            kind = "drawing_only" if shapes else "blank" if fast else "no_text_or_picture"
        kinds.setdefault(kind, []).append(n)
        if 0 < size < 100:
            few.append(n)
        if hidden:
            invisible.append(n)
        if count:
            pictures[n] = count
        bad = sum(1 for ch in text if is_wrong(ch))
        if size and bad / size > 0.02:
            wrong[n] = round(bad / size, 2)
        try:
            if no_letter_table(page):
                tables.append(n)
        except Exception:
            pass
    out = {"page_kinds": {k: ranges(v) for k, v in kinds.items()}, "characters": total}
    if few:
        out["pages_with_under_100_characters"] = ranges(few)
    if invisible:
        out["pages_with_invisible_text"] = ranges(invisible)
    if wrong:
        out["pages_with_unknown_characters"] = {"pages": ranges(wrong), "highest_share": max(wrong.values())}
    if tables:
        out["pages_with_a_font_without_letter_table"] = ranges(tables)
    if pictures:
        out["pictures"] = {"placed": sum(pictures.values()), "pages": ranges(pictures)}
    return out


def look_at_marks(reader, numbers):
    """Links and notes, counted."""
    web, inside, notes, where = 0, 0, {}, []
    for n in numbers:
        for ref in reader.pages[n - 1].get("/Annots") or []:
            mark = ref.get_object()
            kind = str(mark.get("/Subtype", "")).lstrip("/") if mark else ""
            if kind == "Link":
                action = mark.get("/A")
                if action and "/URI" in action.get_object():
                    web += 1
                else:
                    inside += 1
            elif kind and kind not in ("Widget", "Popup"):
                notes[kind] = notes.get(kind, 0) + 1
                where.append(n)
    out = {}
    if web or inside:
        out["links"] = {"to_addresses": web, "other": inside}
    if notes:
        out["notes"] = {"kinds": notes, "pages": ranges(where)}
    return out


def look_at_form(reader):
    fields = reader.get_fields() or {}
    xfa = bool((reader.root_object.get("/AcroForm") or {}).get("/XFA")) if "/AcroForm" in reader.root_object else False
    real = [f for f in fields.values() if f.get("/FT")]
    if not real and not xfa:
        return {}
    signed = [f for f in real if f.get("/FT") == "/Sig"]
    filled = [f for f in real if f.get("/V") not in (None, "", "/Off")]
    return {"form": {"fields": len(real), "filled": len(filled), "signature_fields": len(signed), "xfa": xfa}}


def look_at_outline(reader):
    found = []

    def walk(items, level):
        for item in items:
            if isinstance(item, list):
                walk(item, level + 1)
            else:
                try:
                    page = reader.get_destination_page_number(item)
                except Exception:
                    page = None
                found.append({"level": level, "title": str(item.title), "page": page + 1 if page is not None and page >= 0 else None})

    walk(reader.outline, 1)
    if not found:
        return {}
    return {"outline_entries": len(found), "outline": found[:OUTLINE_MAX]}


def look_at_labels(reader):
    """Printed page numbers, only where they differ from the sheet number; one entry for each new count."""
    labels = list(reader.page_labels)
    if all(label == str(n) for n, label in enumerate(labels, 1)):
        return {}
    starts, before = {}, None
    for n, label in enumerate(labels, 1):
        step = n - int(label) if label.isdigit() else "other"
        if step != before or step == "other" and n <= 3:
            starts[str(n)] = label
        before = step
    return {"printed_page_numbers": {"starts": dict(list(starts.items())[:LIST_MAX]), "last": {str(len(labels)): labels[-1]}}}


def look_at_shape(reader, numbers):
    sizes, turned = {}, {}
    for n in numbers:
        page = reader.pages[n - 1]
        wide, high = round(float(page.cropbox.width)), round(float(page.cropbox.height))
        name = NAMES.get((wide, high)) or (NAMES[(high, wide)] + " on its side" if (high, wide) in NAMES else "")
        sizes.setdefault(f"{wide} x {high} pt" + (f" ({name})" if name else ""), []).append(n)
        if page.rotation % 360:
            turned.setdefault(str(page.rotation % 360), []).append(n)
    ordered = sorted(sizes.items(), key=lambda kv: -len(kv[1]))
    out = {"page_sizes": {k: ranges(v) for k, v in ordered[:12]}}
    if turned:
        out["pages_turned_by"] = {k: ranges(v) for k, v in turned.items()}
    return out


def look_at_rest(reader):
    out = {}
    meta = {str(k).lstrip("/"): str(v)[:300] for k, v in (reader.metadata or {}).items() if str(v).strip()}
    if meta:
        out["metadata"] = meta
    files = [{"name": name, "bytes": len(data)} for name, many in reader.attachments.items() for data in many]
    if files:
        out["attachments"] = files[:LIST_MAX]
        out["attachment_count"] = len(files)
    root = reader.root_object
    if "/Collection" in root:
        out["portfolio"] = True
    layers = (root.get("/OCProperties") or {})
    off = (layers.get_object().get("/D") or {}).get("/OFF") if layers else None
    if off:
        out["layers_switched_off"] = [str(x.get_object().get("/Name")) for x in off][:LIST_MAX]
    return out


def main():
    ask = argparse.ArgumentParser(description="Overview of a PDF file as JSON; the password comes from PDF_PASSWORD")
    ask.add_argument("file")
    ask.add_argument("--pages", help="look only at these sheets, e.g. 1-50,80 (for very long files)")
    args = ask.parse_args()
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8", errors="backslashreplace")

    notes = []

    class Keep(logging.Handler):
        def emit(self, record):
            notes.append(record.getMessage())

    log = logging.getLogger("pypdf")
    log.addHandler(Keep())
    log.propagate = False

    out = {"file": args.file}

    def finish(code):
        unique = list(dict.fromkeys(notes))
        if unique:
            out["remarks"] = [n[:300] for n in unique[:6]] + ([f"and {len(unique) - 6} more"] if len(unique) > 6 else [])
        print(json.dumps(out, ensure_ascii=False, indent=1))
        return code

    try:
        import pypdf
    except ImportError:
        out["error"] = f"the package pypdf is missing in {sys.executable}"
        return finish(1)
    try:
        out["bytes"] = os.path.getsize(args.file)
        with open(args.file, "rb") as f:
            head = f.read(1024)
    except OSError as err:
        out["error"] = str(err)
        return finish(1)
    if b"%PDF-" not in head:
        out["error"] = "this is not a PDF file" + (": it is empty" if not head else f": it starts with {head[:24]!r}")
        return finish(1)
    password = os.environ.get("PDF_PASSWORD") or None
    try:
        reader = pypdf.PdfReader(args.file, password=password)
        out["version"] = re.search(rb"%PDF-([\d.]*)", head).group(1).decode()
        out["encrypted"] = reader.is_encrypted
        count = len(reader.pages)
    except (pypdf.errors.FileNotDecryptedError, pypdf.errors.WrongPasswordError) as err:
        out["encrypted"] = True
        out["error"] = "a password is needed" if not password else f"the password does not open it ({err})"
        return finish(3)
    except Exception as err:
        out["error"] = f"{type(err).__name__}: {err}"
        return finish(1)
    if out["encrypted"]:
        rights = reader.user_access_permissions
        if rights is not None:
            kinds = {"PRINT": "print", "MODIFY": "change", "EXTRACT": "copy text and pictures", "ADD_OR_MODIFY": "add notes"}
            closed = [text for name, text in kinds.items() if not rights & getattr(pypdf.constants.UserAccessPermissions, name)]
            if closed:
                out["owner_does_not_allow"] = closed
    out["pages"] = count
    try:
        numbers = wanted(args.pages, count)
    except ValueError:
        ask.error("--pages takes numbers such as 1-50,80")
    if len(numbers) != count:
        out["looked_at"] = ranges(numbers) or "no page: the numbers lie outside the file"
    for part in (
        lambda: look_at_shape(reader, numbers),
        lambda: look_at_pages(reader, args.file, password, numbers, notes),
        lambda: look_at_labels(reader),
        lambda: look_at_form(reader),
        lambda: look_at_marks(reader, numbers),
        lambda: look_at_outline(reader),
        lambda: look_at_rest(reader),
    ):
        try:
            out.update(part())
        except Exception as err:  # one broken part of a file must not hide the others
            notes.append(f"{type(err).__name__}: {err}")
    return finish(0)


if __name__ == "__main__":
    sys.exit(main())
