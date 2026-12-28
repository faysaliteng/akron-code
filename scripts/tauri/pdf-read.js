'use strict';
// What stands in a PDF, read the same way on every system: the size of its sheets, their text, and where a patch of plain red
// lies (its left edge and its width, in points). The proofs measure the pages with it that the app has printed.

const PDFJS = require('pdf-parse/lib/pdf.js/v2.0.550/build/pdf.js');

const times = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];

/** The boxes, in points, that a sheet fills with plain red. */
function reds(list) {
  const { OPS } = PDFJS; const out = []; const kept = [];
  let now = { m: [1, 0, 0, 1, 0, 0], red: false }; let path = [];
  const box = (x, y, w, h) => { const p = [[x, y], [x + w, y], [x, y + h], [x + w, y + h]].map(([a, b]) => [now.m[0] * a + now.m[2] * b + now.m[4], now.m[1] * a + now.m[3] * b + now.m[5]]); const xs = p.map((q) => q[0]); const ys = p.map((q) => q[1]); return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) }; };
  list.fnArray.forEach((fn, i) => {
    const a = list.argsArray[i] || [];
    if (fn === OPS.save) kept.push({ ...now });
    else if (fn === OPS.restore) now = kept.pop() || now;
    else if (fn === OPS.transform) now = { ...now, m: times(now.m, a) };
    else if (fn === OPS.paintFormXObjectBegin) { kept.push({ ...now }); if (a[0]) now = { ...now, m: times(now.m, a[0]) }; }
    else if (fn === OPS.paintFormXObjectEnd) now = kept.pop() || now;
    else if (fn === OPS.setFillRGBColor) now = { ...now, red: a[0] > 200 && a[1] < 80 && a[2] < 80 };
    else if (fn === OPS.constructPath) {
      let at = 0; const xs = []; const ys = []; const point = () => { xs.push(a[1][at]); ys.push(a[1][at + 1]); at += 2; };
      for (const op of a[0]) {
        if (op === OPS.rectangle) { const [x, y, w, h] = a[1].slice(at, at + 4); at += 4; path.push(box(x, y, w, h)); } else if (op === OPS.moveTo || op === OPS.lineTo) point(); else if (op === OPS.curveTo) { point(); point(); point(); } else if (op === OPS.curveTo2 || op === OPS.curveTo3) { point(); point(); }
      }
      if (xs.length) path.push(box(Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)));
    } else if ([OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke].includes(fn)) { if (now.red) out.push(...path); path = []; } else if (fn === OPS.endPath || fn === OPS.stroke || fn === OPS.closeStroke) path = [];
  });
  return out;
}

/** @returns {Promise<{w: number, h: number, text: string, red: number, first: number}[]>} one line per sheet */
async function read(data) {
  PDFJS.disableWorker = true;
  const doc = await PDFJS.getDocument({ data: new Uint8Array(data), verbosity: 0 }); const out = [];
  for (let n = 1; n <= doc.numPages; n += 1) {
    const page = await doc.getPage(n); const [x0, y0, x1, y1] = page.view;
    const words = await page.getTextContent(); const r = reds(await page.getOperatorList());
    const left = Math.min(...r.map((b) => b.x)); const right = Math.max(...r.map((b) => b.x + b.w));
    out.push({ w: x1 - x0, h: y1 - y0, text: words.items.map((t) => t.str).join(''), red: r.length ? right - left : 0, first: r.length ? left - x0 : -1 });
  }
  await doc.destroy(); return out;
}

module.exports = { read };
