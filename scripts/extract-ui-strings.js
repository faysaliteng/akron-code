#!/usr/bin/env node
'use strict';
// Collect the English UI strings in src/ (JSX text, title / placeholder /
// aria-label / alt / label attributes, and label-like object fields) into
// src/locales/en.json. The runtime translator (src/i18n-dom.js) swaps those
// exact strings for the chosen language's catalog. Run after UI changes:
//   node scripts/extract-ui-strings.js                  (rewrites en.json)
//   node scripts/extract-ui-strings.js --out x.json     (writes elsewhere, for a diff)
// test/locales-in-sync.test.js runs extract() in memory and fails when a string
// is missing from en.json or from any language file.
const fs = require('fs');
const path = require('path');
const parser = require('@babel/parser');
const traverse = require('@babel/traverse').default;

const ROOT = path.join(__dirname, '..', 'src');
const ATTRS = new Set(['title', 'placeholder', 'aria-label', 'alt', 'label', 'tooltip', 'description', 'hint', 'sub', 'subtitle', 'emptyText', 'confirmText', 'heading']);
const FIELDS = new Set(['label', 'title', 'sub', 'subtitle', 'description', 'desc', 'hint', 'placeholder', 'tooltip', 'heading', 'help', 'name', 'text', 'caption', 'empty']);

function files(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) return d.name === 'locales' ? [] : files(p);
    return /\.(jsx|js|mjs)$/.test(d.name) && !/\.test\./.test(d.name) ? [p] : [];
  });
}

function keep(s) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  if (t.length < 2 || t.length > 400) return null;
  if (!/[A-Za-z]{2}/.test(t)) return null;
  if (/^[a-z0-9_.:/-]+$/.test(t)) return null; // ids, keys, paths, class names
  if (/^(https?:|\.|\/|#|--|\$\{|-|~\/)/.test(t)) return null; // URLs, paths, flags
  if (/^[A-Z0-9_]+$/.test(t) && t.length > 3 && t.includes('_')) return null; // CONSTANTS
  if (/^[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]*)+$/.test(t)) return null; // PascalCase identifiers (icon / component names)
  if (/[{}<>;=]|=>|\(\)|&&/.test(t)) return null; // code, shell commands
  if (/\b\d+(px|em|rem|ms|%)\b|var\(--|rgba?\(/.test(t)) return null; // CSS
  if (/^[a-z0-9]+(-[a-z0-9]+)*( [a-z0-9]+(-[a-z0-9]+)*)*$/.test(t) && /-/.test(t)) return null; // class lists
  if (/^[\w.+-]+@[\w-]+\.[\w.]+$/.test(t)) return null; // e-mail placeholders
  if (/^[a-z]+_…$/.test(t)) return null; // token-prefix placeholders (figd_…)
  if (/^((cmd|ctrl|shift|alt|option|meta)\+)+\w+$/i.test(t)) return null; // keyboard shortcuts
  return t;
}

/**
 * Scan `root` (src/ by default) and return the sorted list of English UI strings.
 * Writes nothing. With `where: true` it returns { list, where } where `where`
 * maps each string to the first "file:line" it was found at.
 */
function extract({ root = ROOT, where: wantWhere = false } = {}) {
  const out = new Set();
  const where = new Map();
  for (const f of files(root)) {
    const src = fs.readFileSync(f, 'utf8');
    const rel = path.relative(path.join(root, '..'), f);
    let ast;
    try { ast = parser.parse(src, { sourceType: 'module', plugins: ['jsx'], errorRecovery: true }); } catch (_) { continue; }
    const add = (s, node) => {
      const k = keep(s);
      if (!k) return;
      out.add(k);
      if (!where.has(k)) where.set(k, `${rel}:${node && node.loc ? node.loc.start.line : '?'}`);
    };
    // Fake terminal / code samples drawn in the UI (data-no-i18n): the translator skips them, so do we.
    const noI18n = (p) => Boolean(p.findParent((x) => x.isJSXElement() && x.node.openingElement.attributes.some((a) => a.type === 'JSXAttribute' && a.name && a.name.name === 'data-no-i18n')));
    traverse(ast, {
      JSXText(p) { if (!noI18n(p)) add(p.node.value, p.node); },
      JSXAttribute(p) {
        const n = p.node.name && p.node.name.name;
        if (!ATTRS.has(n) || !p.node.value) return;
        const v = p.node.value;
        if (v.type === 'StringLiteral') add(v.value, v);
        if (v.type === 'JSXExpressionContainer') {
          // A template with ${…} in it never equals the attribute's whole value, which is all the
          // translator matches, so only plain `text` templates count.
          p.traverse({ StringLiteral(q) { add(q.node.value, q.node); }, TemplateLiteral(q) { if (!q.node.expressions.length) add(q.node.quasis[0].value.cooked, q.node); } });
        }
      },
      JSXExpressionContainer(p) {
        if (p.parent.type !== 'JSXElement' && p.parent.type !== 'JSXFragment') return;
        p.traverse({ StringLiteral(q) {
          const attr = q.findParent((x) => x.isJSXAttribute());
          if (attr && !ATTRS.has(attr.node.name && attr.node.name.name)) return; // className, style, …
          const par = q.parent;
          if (par.type === 'CallExpression') return;
          // Object fields: only label-like keys are UI text, and the ObjectProperty visitor below
          // already takes those. Other values (icon: 'Clock', id: 'tutorial', kind: …) are code.
          if (par.type === 'ObjectProperty') return;
          if (par.type === 'BinaryExpression' && par.operator !== '+') return;
          if (noI18n(q)) return;
          add(q.node.value, q.node);
        } });
      },
      ObjectProperty(p) {
        const key = p.node.key && (p.node.key.name || p.node.key.value);
        if (!FIELDS.has(key) || p.node.value.type !== 'StringLiteral') return;
        add(p.node.value.value, p.node.value);
      },
      CallExpression(p) {
        const c = p.node.callee;
        const name = c.type === 'Identifier' ? c.name : (c.property && c.property.name);
        if (!/^(setNotice|setError|setStatus|showToast|toast|notify)$/.test(name || '')) return;
        const a = p.node.arguments[0];
        if (a && a.type === 'StringLiteral') add(a.value, a);
      },
    });
  }
  const list = [...out].sort();
  return wantWhere ? { list, where } : list;
}

/** The en.json text for a list, in the file's own layout (one string per line). */
function format(list) {
  return JSON.stringify(list, null, 0).replace(/","/g, '",\n"') + '\n';
}

module.exports = { extract, format, keep, ROOT };

if (require.main === module) {
  const i = process.argv.indexOf('--out');
  const target = i > 0 && process.argv[i + 1] ? path.resolve(process.argv[i + 1]) : path.join(ROOT, 'locales', 'en.json');
  const list = extract();
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, format(list));
  console.log(list.length + ' strings -> ' + target);
}
