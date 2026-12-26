'use strict';
// Pre-Bundled Zero-Install Office, PDF, ZIP, SQLite, EPUB & LaTeX Engine.
// Works 100% offline with zero external `pip install`, `libreoffice`, or `pdftotext` required.

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { execFileSync, execFile } = require('child_process');
// The engines are loaded the first time a document needs them (perf budgets, 11 Dec 2026): required
// at the top they were ~400 modules (pdf-lib, mammoth, xlsx, docx, pptxgenjs, jszip, katex...) in
// the main process of every window, from start-up, although most sessions never touch a document.
const lib = {};
for (const [name, load] of Object.entries({
  pdf: () => require('pdf-lib'),
  pdfParse: () => require('pdf-parse/lib/pdf-parse.js'),
  docx: () => require('docx'),
  mammoth: () => require('mammoth'),
  XLSX: () => require('xlsx'),
  PptxGenJS: () => require('pptxgenjs'),
  JSZip: () => require('jszip'),
  AdmZip: () => require('adm-zip'),
  katex: () => require('katex'),
})) {
  Object.defineProperty(lib, name, { configurable: true, enumerable: true, get() { const v = load(); Object.defineProperty(lib, name, { value: v, enumerable: true }); return v; } });
}

const DOC_EXT_RE = /\.(pdf|docx|xlsx|xls|xlsm|ods|pptx|zip|tar\.gz|tgz|epub|odt|rtf|sqlite|sqlite3|db)$/i;
const ATTACHMENT_EXTRACT_EXT_RE = /\.(pdf|docx|xlsx|xls|ods|pptx|zip|tar\.gz|tgz|epub|odt|rtf|csv|tsv)$/i;

function isDocumentPath(p) {
  return DOC_EXT_RE.test(String(p || '').trim());
}

function isExtractableAttachment(name) {
  return ATTACHMENT_EXTRACT_EXT_RE.test(String(name || '').trim());
}

function parsePageRange(pagesSpec, totalPages) {
  if (!pagesSpec) return null;
  const set = new Set();
  for (const part of String(pagesSpec).split(/[,\s]+/).filter(Boolean)) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part.trim());
    if (!m) continue;
    const a = Math.max(1, parseInt(m[1], 10));
    const b = Math.min(totalPages || 9999, parseInt(m[2] || m[1], 10));
    for (let i = a; i <= b; i++) set.add(i);
  }
  return set.size ? set : null;
}

function decodeHexPdfBytes(hexRaw) {
  const clean = String(hexRaw || '').replace(/\s+/g, '');
  if (!clean) return '';
  const padded = clean.length % 2 ? clean + '0' : clean;
  const bytes = Buffer.from(padded, 'hex');
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    let out = '';
    for (let j = 2; j + 1 < bytes.length; j += 2) {
      out += String.fromCharCode((bytes[j] << 8) | bytes[j + 1]);
    }
    return out;
  }
  let out = '';
  for (let j = 0; j < bytes.length; j++) {
    const b = bytes[j];
    out += b === 0x95 ? '•' : String.fromCharCode(b);
  }
  return out;
}

function decodePdfLiteralStrings(raw) {
  const chunks = [];
  let inText = false;
  let i = 0;
  while (i < raw.length) {
    if (!inText) {
      if (raw[i] === 'B' && raw[i + 1] === 'T' && /\s/.test(raw[i + 2] || ' ')) {
        inText = true;
        i += 2;
        continue;
      }
      i++;
      continue;
    }
    if (raw[i] === 'E' && raw[i + 1] === 'T' && /\s|$/.test(raw[i + 2] || ' ')) {
      inText = false;
      chunks.push('\n');
      i += 2;
      continue;
    }
    if (raw[i] === '<' && raw[i + 1] !== '<') {
      const end = raw.indexOf('>', i + 1);
      if (end > i) {
        const dec = decodeHexPdfBytes(raw.slice(i + 1, end));
        if (dec) chunks.push(dec);
        i = end + 1;
        continue;
      }
    }
    if (raw[i] === '(') {
      i++;
      let s = '';
      let depth = 1;
      while (i < raw.length && depth > 0) {
        const ch = raw[i];
        if (ch === '\\' && i + 1 < raw.length) {
          const nx = raw[i + 1];
          if (nx === 'n') s += '\n';
          else if (nx === 'r') s += ' ';
          else if (nx === 't') s += '\t';
          else if (/[0-7]{1,3}/.test(raw.slice(i + 1, i + 4))) {
            const oct = /^([0-7]{1,3})/.exec(raw.slice(i + 1, i + 4))[1];
            s += String.fromCharCode(parseInt(oct, 8));
            i += oct.length + 1;
            continue;
          } else s += nx;
          i += 2;
          continue;
        }
        if (ch === '(') depth++;
        else if (ch === ')') {
          depth--;
          if (depth === 0) { i++; break; }
        }
        s += ch;
        i++;
      }
      if (s) chunks.push(s);
      continue;
    }
    i++;
  }
  return chunks.join(' ').replace(/[ \t]+/g, ' ').replace(/\n +/g, '\n').trim();
}

function extractPdfPagesDirect(pdfDoc) {
  const pages = pdfDoc.getPages();
  const out = [];
  for (let idx = 0; idx < pages.length; idx++) {
    const pg = pages[idx];
    const parts = [];
    try {
      const contents = pg.node && typeof pg.node.Contents === 'function' ? pg.node.Contents() : null;
      const arr = contents ? (typeof contents.asArray === 'function' ? contents.asArray() : [contents]) : [];
      for (const ref of arr) {
        const stream = pdfDoc.context.lookup(ref);
        if (!stream || !stream.contents) continue;
        const rawBuf = Buffer.from(stream.contents);
        let decoded = '';
        try { decoded = zlib.inflateSync(rawBuf).toString('latin1'); }
        catch (_) { decoded = rawBuf.toString('latin1'); }
        const extracted = decodePdfLiteralStrings(decoded);
        if (extracted) parts.push(extracted);
      }
    } catch (_) {}
    out.push({ page: idx + 1, text: parts.join('\n').trim() });
  }
  return out;
}

function extractPdfStreamsFallback(buf) {
  const latin = buf.toString('latin1');
  const texts = [];
  let idx = 0;
  while ((idx = latin.indexOf('stream', idx)) !== -1) {
    const startAfter = latin[idx + 6] === '\r' && latin[idx + 7] === '\n'
      ? idx + 8
      : (latin[idx + 6] === '\n' || latin[idx + 6] === '\r' ? idx + 7 : -1);
    if (startAfter < 0) { idx += 6; continue; }
    const endIdx = latin.indexOf('endstream', startAfter);
    if (endIdx < 0) break;
    let body = buf.subarray(startAfter, endIdx);
    while (body.length && (body[body.length - 1] === 0x0a || body[body.length - 1] === 0x0d)) {
      body = body.subarray(0, body.length - 1);
    }
    let decodedStr = '';
    try {
      decodedStr = zlib.inflateSync(body).toString('latin1');
    } catch (_) {
      decodedStr = body.toString('latin1');
    }
    const extracted = decodePdfLiteralStrings(decodedStr);
    if (extracted) texts.push(extracted);
    idx = endIdx + 9;
  }
  return texts.join('\n\n').trim();
}

async function readPdfDocument(buf, opts = {}) {
  const pdfDoc = await lib.pdf.PDFDocument.load(buf, { ignoreEncryption: true });
  const totalPages = pdfDoc.getPageCount();
  const wantedPages = parsePageRange(opts.pages, totalPages);
  const directPages = extractPdfPagesDirect(pdfDoc);
  const perPage = [];
  let parsed = null;
  try {
    let pageCounter = 0;
    const hasXrefStream = buf.includes('/XRef');
    const pdfBytes = hasXrefStream
      ? await pdfDoc.save({ useObjectStreams: false })
      : new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    parsed = await lib.pdfParse(pdfBytes, {
      pagerender: (pageData) => pageData.getTextContent().then((tc) => {
        pageCounter++;
        let lastY;
        let text = '';
        for (const item of tc.items || []) {
          if (lastY === item.transform[5] || lastY == null) text += item.str;
          else text += '\n' + item.str;
          lastY = item.transform[5];
        }
        perPage.push({ page: pageCounter, text: text.trim() });
        return text;
      }),
    });
  } catch (_) {}

  const mergedPages = [];
  for (let pNum = 1; pNum <= Math.max(totalPages, perPage.length, directPages.length); pNum++) {
    const pp = perPage.find((x) => x.page === pNum);
    const dp = directPages.find((x) => x.page === pNum);
    const best = (pp && pp.text ? pp.text : '') || (dp && dp.text ? dp.text : '');
    mergedPages.push({ page: pNum, text: best });
  }
  if (mergedPages.every((p) => !p.text)) {
    const fb = (parsed && parsed.text ? String(parsed.text).trim() : '') || extractPdfStreamsFallback(buf);
    if (fb && mergedPages[0]) mergedPages[0].text = fb;
  }

  const pagesOut = mergedPages.filter((p) => !wantedPages || wantedPages.has(p.page));
  const text = pagesOut.map((p) => (totalPages > 1 ? `## Page ${p.page}\n${p.text}` : p.text)).join('\n\n').trim();

  let formFields = {};
  try {
    const form = pdfDoc.getForm();
    for (const f of form.getFields()) {
      const name = f.getName();
      let val = '';
      try { val = typeof f.getText === 'function' ? f.getText() : ''; } catch (_) {}
      formFields[name] = val;
    }
  } catch (_) {}

  return {
    ok: true,
    format: 'pdf',
    pageCount: totalPages,
    pages: pagesOut,
    formFields,
    text,
    markdown: text || `(PDF has ${totalPages} page${totalPages === 1 ? '' : 's'} with no extractable text)`,
  };
}

function decodeXmlEntities(s) {
  return String(s || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, '&'); // last: "&amp;lt;" is the text "&lt;"
}

function xmlTextRuns(xml, tag = 'w:t') {
  const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'g');
  const out = [];
  let m;
  while ((m = re.exec(xml))) out.push(decodeXmlEntities(m[1]));
  return out;
}

async function readDocxDocument(buf) {
  let markdown = '';
  try {
    const r = await lib.mammoth.convertToMarkdown({ buffer: buf });
    if (r && r.value) markdown = r.value.replace(/\\([.\-_!*#()])/g, '$1').trim();
  } catch (_) {}
  const zip = await lib.JSZip.loadAsync(buf);
  const mediaFiles = Object.keys(zip.files).filter((k) => /^word\/media\//i.test(k) && !zip.files[k].dir);
  if (!markdown && zip.files['word/document.xml']) {
    const xml = await zip.files['word/document.xml'].async('string');
    const paras = xml.split(/<\/w:p>/i).map((p) => xmlTextRuns(p, 'w:t').join('').trim()).filter(Boolean);
    markdown = paras.join('\n\n');
  }
  return {
    ok: true,
    format: 'docx',
    text: markdown,
    markdown: markdown || '(empty DOCX)',
    mediaFiles,
  };
}

function sheetToMarkdown(headers, rows) {
  if (!headers.length && !rows.length) return '_(empty sheet)_';
  const cols = headers.length ? headers : (rows[0] || []).map((_, i) => `Col ${i + 1}`);
  const escCell = (v) => String(v == null ? '' : v).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
  const line1 = '| ' + cols.map(escCell).join(' | ') + ' |';
  const sep = '| ' + cols.map(() => '---').join(' | ') + ' |';
  const body = rows.slice(0, 200).map((r) => '| ' + cols.map((_, i) => escCell(r[i])).join(' | ') + ' |');
  const tail = rows.length > 200 ? `\n\n_(Showing 200 of ${rows.length} rows)_` : '';
  return [line1, sep, ...body].join('\n') + tail;
}

function readSpreadsheetDocument(buf, opts = {}) {
  // A CSV has no encoding mark and the reader took UTF-8 for Latin-1 ("größe" became "grÃ¶Ãe").
  let csv = null;
  if (opts.csv) { try { csv = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch (_) {} }
  const wb = lib.XLSX.read(csv == null ? buf : csv, { type: csv == null ? 'buffer' : 'string', raw: !!opts.csv, cellFormula: true, cellNF: true, cellDates: true });
  const sheetNames = wb.SheetNames || [];
  if (opts.sheet && !sheetNames.includes(opts.sheet)) throw new Error(`No sheet named "${opts.sheet}". Sheets: ${sheetNames.join(', ')}`);
  const wanted = opts.sheet ? sheetNames.filter((n) => n === opts.sheet) : sheetNames;
  const sheets = [];
  const mdParts = [];
  for (const name of wanted) {
    const ws = wb.Sheets[name];
    const aoa = lib.XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' });
    const headers = aoa.length ? aoa[0].map((v) => String(v == null ? '' : v)) : [];
    const rows = aoa.slice(1);
    const formulas = {};
    for (const [addr, cell] of Object.entries(ws)) {
      if (addr.startsWith('!')) continue;
      if (cell && cell.f) formulas[addr] = '=' + cell.f;
    }
    sheets.push({ name, headers, rows, formulas, rowCount: rows.length });
    mdParts.push(`### Sheet: ${name} (${rows.length} rows)\n` + sheetToMarkdown(headers, rows));
  }
  const markdown = mdParts.join('\n\n') || '(empty workbook)';
  return { ok: true, format: 'xlsx', sheetNames, sheets, text: markdown, markdown };
}

async function readPptxDocument(buf) {
  const zip = await lib.JSZip.loadAsync(buf);
  const slideNames = Object.keys(zip.files)
    .filter((k) => /^ppt\/slides\/slide\d+\.xml$/i.test(k))
    .sort((a, b) => parseInt(/slide(\d+)\.xml/i.exec(a)[1], 10) - parseInt(/slide(\d+)\.xml/i.exec(b)[1], 10));
  const slides = [];
  const mdParts = [];
  for (const sPath of slideNames) {
    const num = parseInt(/slide(\d+)\.xml/i.exec(sPath)[1], 10);
    const xml = await zip.files[sPath].async('string');
    const paras = xml.split(/<\/a:p>/i).map((p) => xmlTextRuns(p, 'a:t').join('').trim()).filter(Boolean);
    const title = paras[0] || `Slide ${num}`;
    const body = paras.slice(1);
    const notePath = `ppt/notesSlides/notesSlide${num}.xml`;
    let notes = '';
    if (zip.files[notePath]) {
      const nXml = await zip.files[notePath].async('string');
      notes = xmlTextRuns(nXml, 'a:t').filter((t) => !/^\d+$/.test(t.trim())).join(' ').trim();
    }
    slides.push({ slideNumber: num, title, body, notes });
    mdParts.push(`## Slide ${num}: ${title}\n${body.map((b) => `- ${b}`).join('\n')}${notes ? `\n\n_Notes:_ ${notes}` : ''}`);
  }
  const markdown = mdParts.join('\n\n') || '(empty presentation)';
  return { ok: true, format: 'pptx', slideCount: slides.length, slides, text: markdown, markdown };
}

/** The `path` of a pax record block ("<length> path=<value>\n" lines, lengths in bytes). */
function paxPath(data) {
  for (let i = 0; i < data.length;) {
    const sp = data.indexOf(32, i);
    const len = sp > i ? parseInt(data.toString('latin1', i, sp), 10) : 0;
    if (!(len > 0)) break;
    const rec = data.toString('utf8', sp + 1, i + len - 1);
    if (rec.startsWith('path=')) return rec.slice(5);
    i += len;
  }
  return '';
}

function parseTarEntries(tarBuf) {
  const entries = [];
  let off = 0;
  let longName = ''; // from the record before an entry whose path does not fit its own header
  while (off + 512 <= tarBuf.length) {
    const hdr = tarBuf.subarray(off, off + 512);
    if (hdr.every((b) => b === 0)) break;
    const rawName = hdr.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const sizeOct = hdr.subarray(124, 136).toString('utf8').replace(/\0.*$/, '').trim();
    const typeFlag = String.fromCharCode(hdr[156] || 48);
    const prefix = hdr.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
    const fullName = prefix ? `${prefix}/${rawName}` : rawName;
    const size = parseInt(sizeOct || '0', 8) || 0;
    const dataStart = off + 512;
    const data = tarBuf.subarray(dataStart, dataStart + size);
    off = dataStart + Math.ceil(size / 512) * 512;
    // Records about the next entry (GNU 'L'/'K', pax 'x'/'g') are not files of the archive (hunt 61).
    if (typeFlag === 'L') { longName = data.toString('utf8').replace(/\0.*$/s, ''); continue; }
    if (typeFlag === 'x') { longName = paxPath(data) || longName; continue; }
    if (typeFlag === 'K' || typeFlag === 'g') continue;
    const name = longName || fullName;
    longName = '';
    entries.push({ path: name, size, isDirectory: typeFlag === '5' || name.endsWith('/'), isLink: typeFlag === '1' || typeFlag === '2', data });
  }
  return entries;
}

function assertSafeArchiveEntryPath(entryName, destRoot) {
  const rel = String(entryName || '').replace(/\\/g, '/');
  if (!rel || rel.startsWith('/') || /^[A-Za-z]:/.test(rel)) {
    throw new Error(`Blocked zip-slip path traversal: ${entryName}`);
  }
  const segs = rel.split('/');
  if (segs.some((s) => s === '..')) {
    throw new Error(`Blocked zip-slip path traversal: ${entryName}`);
  }
  const root = path.resolve(destRoot);
  const target = path.resolve(root, rel);
  if (target !== root && !target.startsWith(root + path.sep)) {
    throw new Error(`Blocked zip-slip path traversal: ${entryName}`);
  }
  return target;
}

const MAX_ARCHIVE_BYTES = 200 * 1024 * 1024; // total uncompressed
const MAX_ARCHIVE_ENTRIES = 5000;

function gunzipLimited(buf) {
  try {
    return zlib.gunzipSync(buf, { maxOutputLength: MAX_ARCHIVE_BYTES });
  } catch (e) {
    if (e && (e.code === 'ERR_BUFFER_TOO_LARGE' || /larger than|too large/i.test(String(e.message)))) {
      throw new Error(`Archive too large: more than ${MAX_ARCHIVE_BYTES / 1048576} MB uncompressed`);
    }
    throw e;
  }
}

function assertArchiveLimits(count, totalBytes) {
  if (count > MAX_ARCHIVE_ENTRIES) throw new Error(`Archive has too many entries (limit ${MAX_ARCHIVE_ENTRIES})`);
  if (totalBytes > MAX_ARCHIVE_BYTES) throw new Error(`Archive too large: more than ${MAX_ARCHIVE_BYTES / 1048576} MB uncompressed`);
}

// Hunt 53: assertSafeArchiveEntryPath compares names only. A link already inside the destination (`out/docs ->
// ~/Documents`, or a file link) would carry writeFileSync outside, so every entry's nearest existing parent is
// compared with links resolved too, and an entry that lands on an existing link is refused.
function assertEntryRealInside(target, realDest, entryName) {
  let probe = target;
  let real = null;
  for (;;) {
    try { real = fs.realpathSync(probe); break; } catch (_) {}
    const up = path.dirname(probe);
    if (up === probe) break;
    probe = up;
  }
  const realTarget = real ? path.join(real, path.relative(probe, target)) : target;
  if (realTarget !== realDest && !realTarget.startsWith(realDest + path.sep)) {
    throw new Error(`Blocked archive entry through a link leading outside the destination: ${entryName}`);
  }
  try { if (fs.lstatSync(target).isSymbolicLink()) throw new Error(`Blocked archive entry onto a link: ${entryName}`); } catch (e) { if (e && e.code !== 'ENOENT') throw e; }
}

function extractArchive(archivePath, destDir) {
  const absArchive = path.resolve(archivePath);
  const absDest = path.resolve(destDir);
  fs.mkdirSync(absDest, { recursive: true });
  const realDest = fs.realpathSync(absDest);
  const extracted = [];
  if (/\.(tar\.gz|tgz)$/i.test(absArchive)) {
    const tarBuf = gunzipLimited(fs.readFileSync(absArchive));
    const tarEntries = parseTarEntries(tarBuf);
    assertArchiveLimits(tarEntries.length, tarBuf.length);
    for (const ent of tarEntries) {
      if (ent.isLink) continue; // links are never made here; an empty file in their place would look like the real one
      const target = assertSafeArchiveEntryPath(ent.path, absDest);
      assertEntryRealInside(target, realDest, ent.path);
      if (ent.isDirectory) {
        fs.mkdirSync(target, { recursive: true });
      } else {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, ent.data);
        extracted.push(target);
      }
    }
    return { ok: true, destDir: absDest, count: extracted.length, files: extracted };
  }
  const zip = new lib.AdmZip(absArchive);
  const zipEntries = zip.getEntries();
  let zipTotal = 0;
  for (const ent of zipEntries) zipTotal += Number(ent.header && ent.header.size) || 0;
  assertArchiveLimits(zipEntries.length, zipTotal); // header sizes checked before any getData()
  for (const ent of zipEntries) {
    const target = assertSafeArchiveEntryPath(ent.entryName, absDest);
    assertEntryRealInside(target, realDest, ent.entryName);
    if (ent.isDirectory) {
      fs.mkdirSync(target, { recursive: true });
    } else {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, ent.getData());
      extracted.push(target);
    }
  }
  return { ok: true, destDir: absDest, count: extracted.length, files: extracted };
}

async function readArchiveDocument(buf, ext, opts = {}) {
  let entries = [];
  let preview = '';
  if (ext === '.tar.gz' || ext === '.tgz') {
    const tarBuf = gunzipLimited(buf);
    const parsed = parseTarEntries(tarBuf);
    assertArchiveLimits(parsed.length, tarBuf.length);
    entries = parsed.map((e) => ({ path: e.path, size: e.size, isDirectory: e.isDirectory }));
    if (opts.entry) {
      const hit = parsed.find((e) => e.path === opts.entry || e.path.endsWith('/' + opts.entry));
      if (hit && !hit.isDirectory) preview = hit.data.toString('utf8');
    }
  } else {
    const zip = await lib.JSZip.loadAsync(buf);
    let zipTotal = 0;
    const zipList = Object.values(zip.files);
    for (const f of zipList) zipTotal += (f._data && f._data.uncompressedSize) || 0;
    assertArchiveLimits(zipList.length, zipTotal);
    for (const [p, f] of Object.entries(zip.files)) {
      entries.push({
        path: p,
        size: (f._data && f._data.uncompressedSize) || 0,
        isDirectory: !!f.dir,
      });
    }
    if (opts.entry) {
      const hit = zip.files[opts.entry] || Object.values(zip.files).find((f) => f.name.endsWith('/' + opts.entry));
      if (hit && !hit.dir) preview = await hit.async('string');
    }
  }
  const treeLines = entries.slice(0, 200).map((e) => `- ${e.path}${e.isDirectory ? '/' : ` (${e.size} bytes)`}`);
  const markdown = (opts.entry && preview)
    ? `### Archive entry: ${opts.entry}\n\n${preview}`
    : `### Archive (${entries.length} entries)\n${treeLines.join('\n')}`;
  return { ok: true, format: ext.replace(/^\./, ''), entryCount: entries.length, entries, preview, text: markdown, markdown };
}

function stripXmlTags(htmlOrXml) {
  return decodeXmlEntities(
    String(htmlOrXml || '')
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  );
}

async function readEpubOrOdt(buf, ext) {
  const zip = await lib.JSZip.loadAsync(buf);
  if (ext === '.odt' && zip.files['content.xml']) {
    const txt = stripXmlTags(await zip.files['content.xml'].async('string'));
    return { ok: true, format: 'odt', text: txt, markdown: txt };
  }
  const htmlKeys = Object.keys(zip.files).filter((k) => /\.(x?html?|xml)$/i.test(k) && !/META-INF/i.test(k));
  const chapters = [];
  for (const k of htmlKeys.slice(0, 30)) {
    const raw = await zip.files[k].async('string');
    const clean = stripXmlTags(raw);
    if (clean) chapters.push(`## ${path.basename(k)}\n${clean}`);
  }
  const md = chapters.join('\n\n');
  return { ok: true, format: 'epub', text: md, markdown: md || '(empty EPUB)' };
}

// Groups that hold no text of the document (font names, colours, pictures ...).
const RTF_SKIP = new Set(['fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'listtable', 'listoverridetable', 'generator', 'fldinst', 'object', 'themedata', 'header', 'footer']);
const RTF_CHARS = { par: '\n', line: '\n', row: '\n', sect: '\n', page: '\n', tab: '\t', cell: '\t', emdash: '—', endash: '–', lquote: '‘', rquote: '’', ldblquote: '“', rdblquote: '”', bullet: '•' };
function readRtfDocument(buf) {
  const raw = buf.toString('latin1');
  const byCodePage = (cp) => { try { return new TextDecoder('windows-' + cp); } catch (_) { return new TextDecoder('windows-1252'); } };
  let dec = byCodePage(1252);
  let st = { skip: false, uc: 1 };
  const stack = [];
  let drop = 0; // characters after \uN that only repeat it for old readers
  let out = '';
  const put = (t) => { if (!st.skip) out += t; };
  const re = /\\'([0-9a-f]{2})|\\([a-z]+)(-?\d+)? ?|\\([^a-z])|([{}])|[\r\n]+|([^\\{}\r\n]+)/gi;
  let m;
  while ((m = re.exec(raw))) {
    if (m[1]) { if (drop) drop--; else put(dec.decode(Uint8Array.of(parseInt(m[1], 16)))); continue; }
    if (m[6]) { put(m[6].slice(drop)); drop = Math.max(0, drop - m[6].length); continue; }
    if (m[5] === '{') { stack.push({ ...st }); drop = 0; } else if (m[5]) { st = stack.pop() || st; drop = 0; }
    else if (m[2]) {
      const word = m[2];
      if (word === 'u') { put(String.fromCharCode(Number(m[3]) & 0xffff)); drop = st.uc; }
      else if (word === 'uc') st.uc = Number(m[3]) || 0;
      else if (word === 'ansicpg') dec = byCodePage(Number(m[3]));
      else if (RTF_SKIP.has(word)) st.skip = true;
      else if (RTF_CHARS[word]) put(RTF_CHARS[word]);
    } else if (m[4] === '*') st.skip = true;
    else if (m[4] === '\n' || m[4] === '\r') put('\n');
    else if (m[4] === '~') put(' ');
    else if (m[4] === '_') put('-');
    else if (m[4] && '\\{}'.includes(m[4])) put(m[4]);
  }
  const txt = out.replace(/\n{3,}/g, '\n\n').trim();
  return { ok: true, format: 'rtf', text: txt, markdown: txt };
}

async function readSqliteDocument(buf) {
  const initSqlJs = require('sql.js');
  const SQL = await initSqlJs();
  const db = new SQL.Database(new Uint8Array(buf));
  try {
    const tablesRes = db.exec("SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'");
    const tables = [];
    const md = [];
    if (tablesRes[0]) {
      for (const row of tablesRes[0].values) {
        const name = String(row[0]);
        const ddl = String(row[1] || '');
        const sampleRes = db.exec(`SELECT * FROM "${name.replace(/"/g, '""')}" LIMIT 10`);
        const cols = sampleRes[0] ? sampleRes[0].columns : [];
        const rows = sampleRes[0] ? sampleRes[0].values : [];
        tables.push({ name, ddl, columns: cols, rows });
        md.push(`### Table: ${name}\n\`\`\`sql\n${ddl}\n\`\`\`\n` + sheetToMarkdown(cols, rows));
      }
    }
    const markdown = md.join('\n\n') || '(SQLite database has no user tables)';
    return { ok: true, format: 'sqlite', tables, text: markdown, markdown };
  } finally {
    db.close();
  }
}

// Size caps keep a huge file from freezing or OOMing the main process (parsing is synchronous).
const DOC_MAX_BYTES_DEFAULT = 50 * 1024 * 1024;
const DOC_MAX_BYTES_DATA = 25 * 1024 * 1024;
function documentSizeProblem(fp) {
  let st;
  try { st = fs.statSync(fp); } catch (_) { return ''; }
  if (!st.isFile()) return '';
  const data = /\.(csv|tsv|sqlite3?|db)$/i.test(fp);
  const cap = data ? DOC_MAX_BYTES_DATA : DOC_MAX_BYTES_DEFAULT;
  if (st.size <= cap) return '';
  const mb = (n) => Math.round(n / 1048576);
  return `${path.basename(fp)} is ${mb(st.size)} MB, over the ${mb(cap)} MB limit for reading this type in the app. Use Bash instead (${data ? 'head -n 50 file, or sqlite3 file ".tables" / "select ... limit 20"' : 'a command-line extractor such as pdftotext or unzip -p'}).`;
}

async function readDocument(inputPath, opts = {}) {
  const cwd = opts.cwd || process.cwd();
  const fp = path.isAbsolute(inputPath) ? path.normalize(inputPath) : path.resolve(cwd, inputPath);
  if (!fs.existsSync(fp)) throw new Error(`Document not found: ${fp}`);
  { const big = documentSizeProblem(fp); if (big) throw new Error(big); }
  const buf = fs.readFileSync(fp);
  const lower = fp.toLowerCase();
  let res;
  if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) res = { path: fp, ...(await readArchiveDocument(buf, '.tar.gz', opts)) };
  else {
    const ext = path.extname(lower);
    if (ext === '.pdf') res = { path: fp, ...(await readPdfDocument(buf, opts)) };
    else if (ext === '.docx') res = { path: fp, ...(await readDocxDocument(buf)) };
    else if (['.xlsx', '.xls', '.xlsm', '.csv', '.tsv', '.ods'].includes(ext)) res = { path: fp, ...readSpreadsheetDocument(buf, { ...opts, csv: ext === '.csv' || ext === '.tsv' }) };
    else if (ext === '.pptx') res = { path: fp, ...(await readPptxDocument(buf)) };
    else if (ext === '.zip') res = { path: fp, ...(await readArchiveDocument(buf, '.zip', opts)) };
    else if (ext === '.epub' || ext === '.odt') res = { path: fp, ...(await readEpubOrOdt(buf, ext)) };
    else if (ext === '.rtf') res = { path: fp, ...readRtfDocument(buf) };
    else if (ext === '.sqlite' || ext === '.sqlite3' || ext === '.db') res = { path: fp, ...(await readSqliteDocument(buf)) };
    else {
      const text = buf.toString('utf8');
      res = { path: fp, ok: true, format: ext.slice(1) || 'txt', text, markdown: text };
    }
  }
  if (opts.extract_images && ['.docx', '.pptx', '.epub', '.odt'].includes(path.extname(lower))) {
    try {
      const zip = await lib.JSZip.loadAsync(buf);
      const imgEntries = Object.keys(zip.files).filter((k) => /\.(png|jpe?g|webp|gif|svg|emf|wmf)$/i.test(k));
      res.images = imgEntries;
      res.imageCount = imgEntries.length;
    } catch (_) {
      res.images = [];
      res.imageCount = 0;
    }
  }
  return res;
}

function wrapTextToLines(text, maxWidth, font, fontSize) {
  const paragraphs = String(text || '').split(/\r?\n/);
  const lines = [];
  for (const para of paragraphs) {
    if (!para.trim()) { lines.push(''); continue; }
    const words = para.split(/\s+/);
    let cur = '';
    for (const w of words) {
      const cand = cur ? `${cur} ${w}` : w;
      if (font.widthOfTextAtSize(cand, fontSize) <= maxWidth) {
        cur = cand;
      } else {
        if (cur) lines.push(cur);
        cur = w;
      }
    }
    if (cur) lines.push(cur);
  }
  return lines;
}

function parseMarkdownBlocks(md) {
  const lines = String(md || '').split(/\r?\n/);
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const h = /^(#{1,3})\s+(.+)$/.exec(line);
    if (h) {
      blocks.push({ type: 'heading', level: h[1].length, text: h[2].trim() });
      i++;
      continue;
    }
    if (/^\s*[-*]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*]\s+/, '').trim());
        i++;
      }
      blocks.push({ type: 'bullets', items });
      continue;
    }
    if (line.trim().startsWith('|') && i + 1 < lines.length && /^\s*\|[\s|:-]+\|\s*$/.test(lines[i + 1])) {
      const parseRow = (r) => r.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
      const headers = parseRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        rows.push(parseRow(lines[i]));
        i++;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }
    if (line.trim()) {
      blocks.push({ type: 'paragraph', text: line.trim() });
    }
    i++;
  }
  return blocks;
}

function latexToReadableText(tex) {
  let s = String(tex || '');
  const titleMatch = /\\title\{([^}]*)\}/.exec(s);
  const authorMatch = /\\author\{([^}]*)\}/.exec(s);
  const bodyMatch = /\\begin\{document\}([\s\S]*?)\\end\{document\}/.exec(s);
  const body = bodyMatch ? bodyMatch[1] : s;
  const lines = [];
  if (titleMatch) lines.push(`# ${titleMatch[1].trim()}`);
  if (authorMatch) lines.push(`Author: ${authorMatch[1].trim()}`);
  const clean = body
    .replace(/\\maketitle/g, '')
    .replace(/\\section\*?\{([^}]*)\}/g, '\n# $1\n')
    .replace(/\\subsection\*?\{([^}]*)\}/g, '\n## $1\n')
    .replace(/\\textbf\{([^}]*)\}/g, '$1')
    .replace(/\\textit\{([^}]*)\}/g, '$1')
    .replace(/\\frac\{([^}]*)\}\{([^}]*)\}/g, '($1)/($2)')
    .replace(/\\sqrt\{([^}]*)\}/g, 'sqrt($1)')
    .replace(/\\alpha/g, 'alpha').replace(/\\beta/g, 'beta').replace(/\\gamma/g, 'gamma')
    .replace(/\\sum/g, 'SUM').replace(/\\int/g, 'INT').replace(/\\pi/g, 'pi')
    .replace(/\\item\s+/g, '\n- ')
    .replace(/\\begin\{[^}]+\}|\\end\{[^}]+\}/g, '\n')
    .replace(/\\([a-zA-Z]+)\*?(?:\[[^\]]*\])?/g, '')
    .replace(/[{}]/g, '')
    .replace(/\$\$/g, '')
    .replace(/\$/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (clean) lines.push(clean);
  return {
    title: titleMatch ? titleMatch[1].trim() : 'LaTeX Document',
    markdown: lines.join('\n\n'),
  };
}

async function generatePdfDocument(args, outPath) {
  // Merge mode
  if (Array.isArray(args.merge_paths) && args.merge_paths.length) {
    const merged = await lib.pdf.PDFDocument.create();
    for (const srcRaw of args.merge_paths) {
      const srcPath = path.isAbsolute(srcRaw) ? srcRaw : path.resolve(args.cwd || process.cwd(), srcRaw);
      const srcDoc = await lib.pdf.PDFDocument.load(fs.readFileSync(srcPath));
      const copied = await merged.copyPages(srcDoc, srcDoc.getPageIndices());
      for (const p of copied) merged.addPage(p);
    }
    fs.writeFileSync(outPath, await merged.save({ useObjectStreams: false }));
    return { pageCount: merged.getPageCount() };
  }

  // Watermark / Stamp / Split existing PDF
  if (args.input_path) {
    const srcPath = path.isAbsolute(args.input_path) ? args.input_path : path.resolve(args.cwd || process.cwd(), args.input_path);
    const pdfDoc = await lib.pdf.PDFDocument.load(fs.readFileSync(srcPath));
    const font = await pdfDoc.embedFont(lib.pdf.StandardFonts.HelveticaBold);
    const pages = pdfDoc.getPages();
    if (args.watermark) {
      for (const p of pages) {
        const { width, height } = p.getSize();
        p.drawText(westernText(font, args.watermark), {
          x: width * 0.22,
          y: height * 0.48,
          size: 42,
          font,
          color: lib.pdf.rgb(0.45, 0.55, 0.5),
          opacity: 0.28,
          rotate: lib.pdf.degrees(35),
        });
      }
    }
    if (args.stamp_page_numbers) {
      pages.forEach((p, idx) => {
        const { width } = p.getSize();
        p.drawText(`Page ${idx + 1} of ${pages.length}`, { x: width / 2 - 36, y: 24, size: 10, font, color: lib.pdf.rgb(0.35, 0.4, 0.38) });
      });
    }
    fs.writeFileSync(outPath, await pdfDoc.save({ useObjectStreams: false }));
    return { pageCount: pdfDoc.getPageCount() };
  }

  const pdfDoc = await lib.pdf.PDFDocument.create();
  const font = await pdfDoc.embedFont(lib.pdf.StandardFonts.Helvetica);
  const bold = await pdfDoc.embedFont(lib.pdf.StandardFonts.HelveticaBold);
  const said = [args.title, args.watermark, args.markdown, args.content, args.text, ...(args.sections || []).flatMap((x) => (x ? [x.heading, x.title, x.body, x.text] : []))].map((x) => (x == null ? '' : String(x))).join('\n');
  if (!fitsFont(font, said)) {
    // The built-in PDF fonts hold only Western letters: the app's own browser engine writes every script (Bengali, Arabic, Cyrillic, arrows).
    const pages = await pdfThroughBrowser(args, outPath);
    if (pages) return { pageCount: pages };
    const plain = (x) => (x == null ? x : westernText(font, x)); // the CLI has no such engine
    args = { ...args, title: plain(args.title), watermark: plain(args.watermark), markdown: plain(args.markdown), content: plain(args.content), text: plain(args.text), ...(args.sections ? { sections: args.sections.map((x) => (x ? { ...x, heading: plain(x.heading), title: plain(x.title), body: plain(x.body), text: plain(x.text) } : x)) } : {}) };
  }
  let page = pdfDoc.addPage([612, 792]);
  let y = 740;
  const left = 54;
  const maxW = 504;

  const ensureSpace = (needed = 24) => {
    if (y - needed < 54) {
      page = pdfDoc.addPage([612, 792]);
      y = 740;
    }
  };

  if (args.title) {
    page.drawText(String(args.title), { x: left, y, size: 22, font: bold, color: lib.pdf.rgb(0.05, 0.35, 0.25) });
    y -= 34;
  }

  const blocks = args.sections
    ? args.sections.map((s) => ({ type: 'heading', level: 2, text: s.heading || s.title || '', body: s.body || s.text || '' }))
    : parseMarkdownBlocks(args.markdown || args.content || args.text || '');

  for (const b of blocks) {
    if (b.type === 'heading') {
      ensureSpace(32);
      const sz = b.level === 1 ? 18 : (b.level === 2 ? 15 : 13);
      for (const ln of wrapTextToLines(b.text, maxW, bold, sz)) {
        ensureSpace(sz + 8);
        page.drawText(ln, { x: left, y, size: sz, font: bold, color: lib.pdf.rgb(0.1, 0.14, 0.12) });
        y -= sz + 7;
      }
      if (b.body) {
        for (const ln of wrapTextToLines(b.body, maxW, font, 11)) {
          ensureSpace(18);
          if (ln) page.drawText(ln, { x: left, y, size: 11, font, color: lib.pdf.rgb(0.18, 0.22, 0.2) });
          y -= 16;
        }
      }
    } else if (b.type === 'bullets') {
      for (const item of b.items) {
        const lines = wrapTextToLines(`• ${item}`, maxW - 12, font, 11);
        for (const ln of lines) {
          ensureSpace(16);
          page.drawText(ln, { x: left + 12, y, size: 11, font, color: lib.pdf.rgb(0.18, 0.22, 0.2) });
          y -= 16;
        }
      }
    } else if (b.type === 'table') {
      const rowText = (r) => r.join('  |  ');
      ensureSpace(20);
      page.drawText(rowText(b.headers), { x: left, y, size: 10, font: bold, color: lib.pdf.rgb(0.06, 0.3, 0.22) });
      y -= 16;
      for (const r of b.rows) {
        ensureSpace(16);
        page.drawText(rowText(r), { x: left, y, size: 10, font, color: lib.pdf.rgb(0.2, 0.22, 0.22) });
        y -= 15;
      }
      y -= 6;
    } else {
      for (const ln of wrapTextToLines(b.text, maxW, font, 11)) {
        ensureSpace(16);
        if (ln) page.drawText(ln, { x: left, y, size: 11, font, color: lib.pdf.rgb(0.18, 0.22, 0.2) });
        y -= 16;
      }
      y -= 4;
    }
  }

  if (args.watermark) {
    for (const p of pdfDoc.getPages()) {
      p.drawText(String(args.watermark), { x: 140, y: 380, size: 36, font: bold, color: lib.pdf.rgb(0.5, 0.6, 0.55), opacity: 0.25, rotate: lib.pdf.degrees(35) });
    }
  }

  fs.writeFileSync(outPath, await pdfDoc.save({ useObjectStreams: false }));
  return { pageCount: pdfDoc.getPageCount() };
}

/** Can the built-in PDF fonts write this text? */
function fitsFont(font, text) {
  try { font.encodeText(String(text || '').replace(/\s/g, ' ')); return true; } catch (_) { return false; }
}
const WESTERN = { '→': '->', '←': '<-', '↔': '<->', '⇒': '=>', '✓': '[x]', '✔': '[x]', '☑': '[x]', '☐': '[ ]', '✗': '[ ]', '✘': '[ ]', '≤': '<=', '≥': '>=', '≠': '!=', '≈': '~', '−': '-', '‑': '-', '\u202f': ' ', '\u2009': ' ' };
/** The text with a readable stand-in for every character that the built-in fonts do not hold. */
function westernText(font, text) {
  const s = String(text == null ? '' : text);
  if (fitsFont(font, s)) return s;
  return [...s].map((c) => (/\s/.test(c) && !WESTERN[c]) || fitsFont(font, c) ? c : (WESTERN[c] || (/\p{M}|\u200b|\u200d|\ufe0f/u.test(c) ? '' : '?'))).join('');
}
/** The blocks of a PDF as a page: text only (escaped), nothing is loaded and no script runs. */
function pdfHtml(args) {
  const esc = (x) => String(x == null ? '' : x).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const lines = (x) => esc(x).replace(/\n/g, '<br>');
  const blocks = args.sections
    ? args.sections.map((x) => ({ type: 'heading', level: 2, text: x.heading || x.title || '', body: x.body || x.text || '' }))
    : parseMarkdownBlocks(args.markdown || args.content || args.text || '');
  const row = (cells, tag) => `<tr>${cells.map((c) => `<${tag} dir="auto">${lines(c)}</${tag}>`).join('')}</tr>`;
  const body = blocks.map((b) => {
    if (b.type === 'heading') { const n = b.level === 1 ? 1 : b.level === 2 ? 2 : 3; return `<h${n} dir="auto">${lines(b.text)}</h${n}>${b.body ? `<p dir="auto">${lines(b.body)}</p>` : ''}`; }
    if (b.type === 'bullets') return `<ul dir="auto">${b.items.map((x) => `<li dir="auto">${lines(x)}</li>`).join('')}</ul>`;
    if (b.type === 'table') return `<table dir="auto">${row(b.headers, 'th')}${b.rows.map((x) => row(x, 'td')).join('')}</table>`;
    return `<p dir="auto">${lines(b.text)}</p>`;
  }).join('\n');
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${esc(args.title || '')}</title><style>
body{font:11pt/1.45 Helvetica,Arial,"Segoe UI","Nirmala UI","Noto Sans",sans-serif;color:#2e3833;margin:0}
.title{font-size:22pt;color:#0d5940;margin:0 0 14pt;line-height:1.2}h1{font-size:18pt}h2{font-size:15pt}h3{font-size:13pt}h1,h2,h3{color:#1a241f;margin:14pt 0 6pt;line-height:1.25;break-after:avoid}
p{margin:0 0 8pt;overflow-wrap:anywhere}ul{margin:0 0 8pt;padding-inline-start:18pt}table{border-collapse:collapse;margin:0 0 10pt}th,td{border:.6pt solid #b9c6bf;padding:3pt 6pt;text-align:start;font-size:10pt}th{color:#0f4d38}tr{break-inside:avoid}
.mark{position:fixed;inset:0;display:flex;align-items:center;justify-content:center;font-size:42pt;font-weight:700;color:#738c80;opacity:.25;transform:rotate(-35deg)}
</style></head><body>${args.watermark ? `<div class="mark" dir="auto">${esc(args.watermark)}</div>` : ''}${args.title ? `<div class="title" dir="auto"><b>${lines(args.title)}</b></div>` : ''}${body}</body></html>`;
}
/** Writes the PDF with the app's own browser engine; 0 where there is none (the CLI, unit tests). */
async function pdfThroughBrowser(args, outPath) {
  if (!process.versions.electron) return 0;
  let win = null; let dir = '';
  try {
    const { app, BrowserWindow } = require('electron');
    if (!app || !BrowserWindow || !app.isReady()) return 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-pdf-'));
    const file = path.join(dir, 'page.html');
    fs.writeFileSync(file, pdfHtml(args), 'utf8');
    win = new BrowserWindow({ show: false, width: 816, height: 1056, webPreferences: { javascript: false, sandbox: true, contextIsolation: true, nodeIntegration: false, partition: 'akron-pdf' } });
    await win.loadFile(file);
    const data = await win.webContents.printToPDF({ printBackground: true, pageSize: 'Letter', margins: { top: 0.75, bottom: 0.75, left: 0.75, right: 0.75 } });
    fs.writeFileSync(outPath, data);
    return (await lib.pdf.PDFDocument.load(data)).getPageCount();
  } catch (_) {
    return 0;
  } finally {
    try { if (win && !win.isDestroyed()) win.destroy(); } catch (_) {}
    if (dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} }
  }
}

async function generateLatexPdf(args, outPath) {
  const tex = String(args.latex || args.tex || args.content || args.markdown || '');
  // Try system tectonic / pdflatex if installed
  for (const cmd of ['tectonic', 'pdflatex', 'xelatex']) {
    try {
      const bin = execFileSync(process.platform === 'win32' ? 'where' : 'which', [cmd], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split(/\r?\n/)[0];
      if (bin && fs.existsSync(bin)) {
        const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-tex-'));
        try {
          const texFile = path.join(workDir, 'doc.tex');
          fs.writeFileSync(texFile, tex, 'utf8');
          const cargs = cmd === 'tectonic' ? [texFile] : ['-interaction=nonstopmode', '-output-directory', workDir, texFile];
          // Async with a timeout: a slow compile must not freeze the main process.
          await new Promise((resolve, reject) => {
            execFile(bin, cargs, { cwd: workDir, timeout: 25000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err) => (err ? reject(err) : resolve()));
          });
          const produced = path.join(workDir, 'doc.pdf');
          if (fs.existsSync(produced)) {
            fs.copyFileSync(produced, outPath);
            return { compiler: cmd, pageCount: 1 };
          }
        } catch (_) {
          // try the next compiler
        } finally {
          try { fs.rmSync(workDir, { recursive: true, force: true }); } catch (__) {}
        }
      }
    } catch (_) {}
  }

  // Offline fallback: verify KaTeX renders inline math if present, and build clean PDF via pdf-lib
  try {
    const mathMatch = /\$([^$]+)\$/.exec(tex);
    if (mathMatch) lib.katex.renderToString(mathMatch[1], { throwOnError: false });
  } catch (_) {}
  const parsed = latexToReadableText(tex);
  const res = await generatePdfDocument({ ...args, title: args.title || parsed.title, markdown: parsed.markdown }, outPath);
  return { compiler: 'akron-katex-pdf-fallback', ...res };
}

async function generateDocxDocument(args, outPath) {
  const { Document, Packer, Paragraph, HeadingLevel, TextRun, Table, TableRow, TableCell, WidthType, Header, Footer } = lib.docx;
  const children = [];
  if (args.title) {
    children.push(new Paragraph({ text: String(args.title), heading: HeadingLevel.TITLE }));
  }
  const blocks = parseMarkdownBlocks(args.markdown || args.content || args.text || '');
  for (const b of blocks) {
    if (b.type === 'heading') {
      const lvl = b.level === 1 ? HeadingLevel.HEADING_1 : (b.level === 2 ? HeadingLevel.HEADING_2 : HeadingLevel.HEADING_3);
      children.push(new Paragraph({ text: b.text, heading: lvl }));
    } else if (b.type === 'bullets') {
      for (const item of b.items) {
        children.push(new Paragraph({ text: item, bullet: { level: 0 } }));
      }
    } else if (b.type === 'table') {
      const makeRow = (cells, isHdr) => new TableRow({
        children: cells.map((c) => new TableCell({
          width: { size: Math.floor(100 / Math.max(1, cells.length)), type: WidthType.PERCENTAGE },
          children: [new Paragraph({ children: [new TextRun({ text: String(c), bold: !!isHdr })] })],
        })),
      });
      children.push(new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        rows: [makeRow(b.headers, true), ...b.rows.map((r) => makeRow(r, false))],
      }));
    } else {
      children.push(new Paragraph({ text: b.text }));
    }
  }
  if (!children.length) children.push(new Paragraph({ text: String(args.title || 'Akron Document') }));
  const doc = new Document({
    sections: [{
      headers: args.header ? { default: new Header({ children: [new Paragraph({ text: String(args.header) })] }) } : undefined,
      footers: args.footer ? { default: new Footer({ children: [new Paragraph({ text: String(args.footer) })] }) } : undefined,
      children,
    }],
  });
  const buf = await Packer.toBuffer(doc);
  fs.writeFileSync(outPath, buf);
  return { size: buf.length };
}

function evalSimpleExcelFormula(ws, expr) {
  const m = /^(SUM|AVERAGE|MIN|MAX)\(([A-Z]+)(\d+):([A-Z]+)(\d+)\)$/i.exec(String(expr || '').trim());
  if (!m) return 0;
  const fn = m[1].toUpperCase();
  const c1 = lib.XLSX.utils.decode_col(m[2].toUpperCase());
  const r1 = parseInt(m[3], 10) - 1;
  const c2 = lib.XLSX.utils.decode_col(m[4].toUpperCase());
  const r2 = parseInt(m[5], 10) - 1;
  const nums = [];
  for (let r = Math.min(r1, r2); r <= Math.max(r1, r2); r++) {
    for (let c = Math.min(c1, c2); c <= Math.max(c1, c2); c++) {
      const cell = ws[lib.XLSX.utils.encode_cell({ r, c })];
      if (cell && typeof cell.v === 'number') nums.push(cell.v);
    }
  }
  if (!nums.length) return 0;
  if (fn === 'SUM') return nums.reduce((a, b) => a + b, 0);
  if (fn === 'AVERAGE') return nums.reduce((a, b) => a + b, 0) / nums.length;
  if (fn === 'MIN') return Math.min(...nums);
  if (fn === 'MAX') return Math.max(...nums);
  return 0;
}

function generateXlsxDocument(args, outPath) {
  const wb = lib.XLSX.utils.book_new();
  const sheets = Array.isArray(args.sheets) && args.sheets.length
    ? args.sheets
    : [{ name: args.sheetName || 'Sheet1', columns: args.columns || [], rows: args.rows || [] }];

  for (const s of sheets) {
    const name = String(s.name || 'Sheet').slice(0, 31);
    const cols = Array.isArray(s.columns) ? s.columns : [];
    const rows = Array.isArray(s.rows) ? s.rows : [];
    const aoa = cols.length ? [cols, ...rows] : rows;
    const ws = lib.XLSX.utils.aoa_to_sheet(aoa);
    // Upgrade formula strings ("=SUM(...)") and formula objects ({ formula, numFmt })
    const range = lib.XLSX.utils.decode_range(ws['!ref'] || 'A1');
    for (let r = range.s.r; r <= range.e.r; r++) {
      for (let c = range.s.c; c <= range.e.c; c++) {
        const srcRow = aoa[r];
        const rawVal = srcRow ? srcRow[c] : undefined;
        const addr = lib.XLSX.utils.encode_cell({ r, c });
        if (typeof rawVal === 'string' && rawVal.startsWith('=')) {
          const fExpr = rawVal.slice(1);
          ws[addr] = { t: 'n', v: evalSimpleExcelFormula(ws, fExpr), f: fExpr };
        } else if (rawVal && typeof rawVal === 'object' && rawVal.formula) {
          const fExpr = String(rawVal.formula).replace(/^=/, '');
          const v = rawVal.value != null ? rawVal.value : evalSimpleExcelFormula(ws, fExpr);
          ws[addr] = { t: 'n', v, f: fExpr, z: rawVal.numFmt || undefined };
        }
      }
    }
    // Auto-size columns + freeze header row
    ws['!cols'] = (cols.length ? cols : (aoa[0] || [])).map((h, ci) => {
      let maxW = String(h || '').length;
      for (const r of rows) maxW = Math.max(maxW, String((r && r[ci]) || '').length);
      return { wch: Math.min(48, Math.max(10, maxW + 3)) };
    });
    if (s.freezeHeader !== false && cols.length) {
      ws['!views'] = [{ state: 'frozen', ySplit: 1 }];
    }
    lib.XLSX.utils.book_append_sheet(wb, ws, name);
  }
  lib.XLSX.writeFile(wb, outPath);
  return { sheetCount: sheets.length };
}

async function generatePptxDocument(args, outPath) {
  const pptx = new lib.PptxGenJS();
  pptx.layout = args.aspect === '4:3' ? 'LAYOUT_4x3' : 'LAYOUT_WIDE';
  if (args.title) pptx.title = String(args.title);

  const rawSlides = Array.isArray(args.slides) && args.slides.length
    ? args.slides
    : [{ title: args.title || 'Presentation', bullets: args.bullets || [args.content || 'Generated by Akron Code'] }];

  for (let i = 0; i < rawSlides.length; i++) {
    const s = rawSlides[i] || {};
    const slide = pptx.addSlide();
    slide.background = { color: i === 0 ? '0C1713' : 'F4FAF7' };
    const fg = i === 0 ? 'ECFDF5' : '0F172A';
    const accent = '10B981';

    slide.addText(String(s.title || `Slide ${i + 1}`), {
      x: 0.6, y: 0.45, w: 12.1, h: 0.7,
      fontSize: i === 0 ? 30 : 24, bold: true, color: fg,
    });
    if (s.subtitle) {
      slide.addText(String(s.subtitle), { x: 0.6, y: 1.15, w: 12.1, h: 0.45, fontSize: 15, color: accent });
    }
    const bullets = Array.isArray(s.bullets) ? s.bullets : (s.body ? String(s.body).split(/\r?\n/).filter(Boolean) : []);
    if (bullets.length) {
      slide.addText(
        bullets.map((b) => ({ text: String(b), options: { bullet: true } })),
        { x: 0.65, y: s.subtitle ? 1.7 : 1.3, w: 11.8, h: 4.5, fontSize: 16, color: fg, valign: 'top' }
      );
    }
    if (Array.isArray(s.table) && s.table.length) {
      slide.addTable(s.table.map((row) => row.map((cell) => ({ text: String(cell == null ? '' : cell) }))), {
        x: 0.6, y: 2.2, w: 12.0, fontSize: 12, color: '0F172A',
      });
    }
    if (s.notes) {
      slide.addNotes(String(s.notes));
    }
  }
  await pptx.writeFile({ fileName: outPath });
  return { slideCount: rawSlides.length };
}

function safeZipEntryName(name) {
  const parts = String(name == null ? '' : name).replace(/\\/g, '/').split('/').filter((x) => x && x !== '.');
  if (!parts.length || parts.includes('..') || /^[a-zA-Z]:$/.test(parts[0])) return null;
  return parts.join('/');
}

async function generateZipArchive(args, outPath) {
  const zip = new lib.JSZip();
  const cwd = args.cwd || process.cwd();
  if (Array.isArray(args.files)) {
    for (const f of args.files) {
      if (typeof f === 'string') {
        const abs = path.isAbsolute(f) ? f : path.resolve(cwd, f);
        if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
          // Two files of the same name (a/index.js, b/index.js) both go in, with their folders.
          let nm = path.basename(abs);
          if (zip.files[nm]) nm = safeZipEntryName(path.relative(cwd, abs)) || nm;
          for (let n = 2; zip.files[nm]; n++) nm = `${n}-${path.basename(abs)}`;
          zip.file(nm, fs.readFileSync(abs));
        }
      } else if (f && f.name) {
        const nm = safeZipEntryName(f.name);
        if (nm) zip.file(nm, String(f.content == null ? '' : f.content));
      }
    }
  }
  if (args.source_dir) {
    const dir = path.isAbsolute(args.source_dir) ? args.source_dir : path.resolve(cwd, args.source_dir);
    let rootReal = '';
    try { rootReal = fs.realpathSync(dir); } catch (_) { rootReal = ''; }
    const walk = (d, relBase) => {
      for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
        if (ent.name === 'node_modules' || ent.name === '.git') continue;
        const full = path.join(d, ent.name);
        const rel = relBase ? `${relBase}/${ent.name}` : ent.name;
        let st;
        try { st = fs.lstatSync(full); } catch (_) { continue; }
        if (st.isSymbolicLink()) continue; // never follow a link out of the folder
        if (st.isDirectory()) { walk(full, rel); continue; }
        if (!st.isFile()) continue;
        try {
          const real = fs.realpathSync(full);
          if (real !== rootReal && !real.startsWith(rootReal + path.sep)) continue;
        } catch (_) { continue; }
        const nm = safeZipEntryName(rel);
        if (nm) zip.file(nm, fs.readFileSync(full));
      }
    };
    if (rootReal) walk(dir, '');
  }
  const buf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  fs.writeFileSync(outPath, buf);
  return { entryCount: Object.keys(zip.files).length, size: buf.length };
}

async function generateDocument(rawArgs = {}, ctx = {}) {
  const args = (rawArgs && rawArgs.spec && typeof rawArgs.spec === 'object' && !Array.isArray(rawArgs.spec))
    ? { ...rawArgs.spec, ...rawArgs }
    : (rawArgs || {});
  // No project folder given: the default file goes to the temp folder, never the folder the app was started from
  // (a checkout when started from a terminal, "/" from Finder, where the write fails).
  const ownCwd = args.cwd || ctx.cwd || '';
  const cwd = ownCwd || process.cwd();
  const outRaw = args.output_path || args.path || '';
  const fmt = String(args.format || (outRaw ? path.extname(outRaw).slice(1) : '') || 'pdf').toLowerCase().replace(/^\./, '');
  const latexMode = fmt === 'tex' || fmt === 'latex' || fmt === 'latex_pdf' || !!(args.latex || args.tex);
  const resolvedFmt = latexMode ? 'pdf' : fmt;
  let dest = outRaw
    ? (path.isAbsolute(outRaw) ? path.normalize(outRaw) : path.resolve(cwd, outRaw))
    : path.join(ownCwd || os.tmpdir(), '.akron-studio', `doc-${crypto.randomBytes(3).toString('hex')}.${resolvedFmt}`);
  // The file written is always in the resolved format: when the asked-for path has another extension
  // (x.tex for a PDF, x.docx with format pdf) the extension follows the format, so the user's source
  // file is never overwritten with other bytes.
  if (outRaw && path.extname(dest).slice(1).toLowerCase() !== resolvedFmt) {
    dest = (path.extname(dest) ? dest.slice(0, -path.extname(dest).length) : dest) + '.' + resolvedFmt;
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });

  let meta = {};
  if (latexMode) {
    meta = await generateLatexPdf({ ...args, cwd }, dest);
  } else if (resolvedFmt === 'pdf') {
    meta = await generatePdfDocument({ ...args, cwd }, dest);
  } else if (resolvedFmt === 'docx') {
    meta = await generateDocxDocument({ ...args, cwd }, dest);
  } else if (resolvedFmt === 'xlsx' || resolvedFmt === 'csv') {
    meta = generateXlsxDocument({ ...args, cwd }, dest);
  } else if (resolvedFmt === 'pptx') {
    meta = await generatePptxDocument({ ...args, cwd }, dest);
  } else if (resolvedFmt === 'zip') {
    meta = await generateZipArchive({ ...args, cwd }, dest);
  } else {
    throw new Error(`Unsupported GenerateDocument format: ${fmt}`);
  }

  const stat = fs.statSync(dest);
  if (typeof ctx.emit === 'function') {
    ctx.emit({ type: 'mediaArtifact', kind: 'document', format: resolvedFmt, files: [dest], path: dest, size: stat.size, ...meta });
  }
  return {
    ok: true,
    format: resolvedFmt,
    path: dest,
    files: [dest],
    size: stat.size,
    ...meta,
    summary: `Generated ${resolvedFmt.toUpperCase()} document (${stat.size} bytes) → ${dest}`,
  };
}

async function extractAttachmentFile({ path: filePath, name, buffer } = {}) {
  const fname = name || (filePath ? path.basename(filePath) : 'attachment');
  if (!isExtractableAttachment(fname)) return null;
  const buf = buffer ? Buffer.from(buffer) : (filePath && fs.existsSync(filePath) ? fs.readFileSync(filePath) : null);
  if (!buf) return null;
  const lower = fname.toLowerCase();
  if (lower.endsWith('.csv') || lower.endsWith('.tsv')) {
    const parsed = readSpreadsheetDocument(buf, { csv: true });
    return { name: fname, isText: true, format: lower.slice(-3), content: parsed.markdown.slice(0, 120000), meta: { sheetCount: parsed.sheetNames.length } };
  }
  if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) {
    const res = await readArchiveDocument(buf, '.tar.gz', {});
    return { name: fname, isText: true, format: 'tar.gz', content: res.markdown.slice(0, 120000), meta: { entryCount: res.entryCount } };
  }
  const ext = path.extname(lower);
  let res = null;
  if (ext === '.pdf') res = await readPdfDocument(buf, {});
  else if (ext === '.docx') res = await readDocxDocument(buf);
  else if (['.xlsx', '.xls', '.ods'].includes(ext)) res = readSpreadsheetDocument(buf, {});
  else if (ext === '.pptx') res = await readPptxDocument(buf);
  else if (ext === '.zip') res = await readArchiveDocument(buf, '.zip', {});
  else if (ext === '.epub' || ext === '.odt') res = await readEpubOrOdt(buf, ext);
  else if (ext === '.rtf') res = readRtfDocument(buf);
  if (!res) return null;
  return {
    name: fname,
    isText: true,
    format: res.format || ext.slice(1),
    content: String(res.markdown || res.text || '').slice(0, 120000),
    meta: { pageCount: res.pageCount, slideCount: res.slideCount, entryCount: res.entryCount },
  };
}

module.exports = {
  isDocumentPath,
  isExtractableAttachment,
  readDocument,
  documentSizeProblem,
  generateDocument,
  extractArchive,
  extractAttachmentFile,
  assertSafeArchiveEntryPath,
  _pdf: { westernText, fitsFont, pdfHtml },
};
