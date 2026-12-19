#!/usr/bin/env node
'use strict';
// Accessibility lint for the renderer (roadmap Phase 2: "an AX tree that exposes every control").
// It parses every .jsx file in src/ with @babel/parser (already used by scripts/extract-ui-strings.js)
// and reports four kinds of problem:
//   click-div     onClick on a plain element (div, span, li, an <a> without href, …) without role + tabIndex + a key handler,
//                 so a keyboard or screen-reader user cannot reach or press it. Use a <button> instead.
//   img-alt       <img> without an alt (use alt="" for a purely decorative picture).
//   button-name   a <button> (or role="button") whose only content is an icon and that has no
//                 aria-label / aria-labelledby / title, so a screen reader reads just "button".
//   input-label   <input> / <textarea> / <select> without aria-label, aria-labelledby, title, an id
//                 named by a <label htmlFor> in the same file, or a wrapping <label>.
// test/a11y-lint.test.js runs it and fails on any finding not in ALLOW below. Every ALLOW entry
// carries a written reason. Run `node scripts/a11y-lint.js` to print the findings.
const fs = require('fs');
const path = require('path');
const parser = require('@babel/parser');

const ROOT = path.join(__dirname, '..', 'src');

// Plain elements that have no keyboard behaviour of their own.
const STATIC = new Set(['div', 'span', 'li', 'p', 'section', 'article', 'header', 'footer', 'td', 'tr', 'th', 'img', 'i', 'b', 'strong', 'em', 'small', 'ul', 'ol', 'aside', 'main', 'nav', 'figure', 'pre', 'code', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'svg']);
// Components that only ever draw a picture (no text): a button holding just these needs a name.
const ICONS = new Set(['Icon', 'svg', 'ModelLogo', 'ConnectorLogo', 'img', 'path', 'circle', 'rect', 'line', 'polyline', 'polygon', 'g', 'Spinner', 'ProviderLogo', 'BrandLogo', 'Logo']);
const INTERACTIVE_ROLES = new Set(['button', 'link', 'menuitem', 'menuitemradio', 'menuitemcheckbox', 'option', 'tab', 'checkbox', 'radio', 'switch', 'treeitem', 'gridcell', 'row', 'slider', 'combobox', 'textbox']);

/**
 * Findings that are right as they are. Each one names the file, a snippet that appears in the
 * element's opening tag (its source text, so a className or a handler name), and the reason.
 */
const ALLOW = [
  // Backdrops: a click outside a dialog closes it, and Esc does the same from the keyboard, so the
  // backdrop itself must not be a tab stop (it would be a second, unlabelled "close" control).
  { kind: 'click-div', file: '*', snippet: /className="[^"]*(?:backdrop|overlay|scrim)[^"]*"/, reason: 'dialog backdrop: Esc closes the dialog from the keyboard; the backdrop is not a control' },
  { kind: 'click-div', file: 'src/components/MediaDocCard.jsx', snippet: /className="media-doc-lightbox"/, reason: 'image lightbox (a modal dialog): a click anywhere closes it; Escape and its Close button do the same from the keyboard' },
  // Close glyphs inside a tab: a control inside a tab (or a <button>) is invalid, so the glyph is
  // aria-hidden and the focused tab itself closes with Delete.
  { kind: 'click-div', file: 'src/App.jsx', snippet: /className="ws-tab-x" aria-hidden="true"/, reason: 'close glyph inside a chat tab: Delete/Backspace on the focused tab closes it' },
  { kind: 'click-div', file: 'src/ide/TerminalPanel.jsx', snippet: /className="ide-term-x" aria-hidden="true"/, reason: 'close glyph inside the terminal tab button: Delete on the focused tab closes it' },
  { kind: 'click-div', file: 'src/components/chat/LibraryViews.jsx', snippet: /className="term-close" aria-hidden="true"/, reason: 'close glyph inside the terminal tab button: Delete on the focused tab closes it' },
  // Click catchers that are not controls.
  { kind: 'click-div', file: 'src/components/PermissionDock.jsx', snippet: /perm-dock-opt-deny/, reason: 'the "No" row only forwards a click to its own text field, which Tab reaches directly' },
  { kind: 'click-div', file: 'src/components/chat/WorkspaceViews.jsx', snippet: /className="chat"\s+ref=\{chatRootRef\}/, reason: 'event delegation for the Copy/Apply <button>s inside rendered Markdown; Enter on those buttons bubbles here' },
  { kind: 'click-div', file: 'src/ide/FileTree.jsx', snippet: /className="ide-panel"\s+onClick=\{\(\) => ctxMenu && setCtxMenu\(null\)\}/, reason: 'closes the context menu on a click elsewhere; Escape closes it from the keyboard' },
  // Never rendered: source-text anchors that older tests read from App.jsx (pickerContract).
  { kind: 'button-name', file: 'src/App.jsx', snippet: /^<button (className=\{'model-opt'|onClick=\{\(\) => \{ send\(\); \}\} \/>|className="send( stop)?" \/>)/, reason: 'source-text contract in pickerContract(), never rendered' },
];

function files(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) return d.name === 'locales' ? [] : files(p);
    return /\.jsx$/.test(d.name) && !/\.test\./.test(d.name) ? [p] : [];
  });
}

const nameOf = (n) => {
  if (!n) return '';
  if (n.type === 'JSXIdentifier') return n.name;
  if (n.type === 'JSXMemberExpression') return nameOf(n.object) + '.' + nameOf(n.property);
  if (n.type === 'JSXNamespacedName') return n.namespace.name + ':' + n.name.name;
  return '';
};

function attrs(open) {
  const map = new Map();
  let spread = false;
  for (const a of open.attributes) {
    if (a.type === 'JSXSpreadAttribute') { spread = true; continue; }
    map.set(nameOf(a.name), a);
  }
  return { map, spread };
}

const attrString = (a) => {
  if (!a) return null;
  if (!a.value) return true; // boolean attribute
  if (a.value.type === 'StringLiteral') return a.value.value;
  if (a.value.type === 'JSXExpressionContainer') {
    const e = a.value.expression;
    if (e.type === 'StringLiteral') return e.value;
    if (e.type === 'TemplateLiteral' && !e.expressions.length) return e.quasis[0].value.cooked;
    if (e.type === 'NumericLiteral') return String(e.value);
    return undefined; // dynamic
  }
  return undefined;
};

// A click handler that only stops the click reaching an outer element (a dialog body inside its
// backdrop, a menu inside a row) is not a control.
function onlyStopsPropagation(a) {
  const e = a && a.value && a.value.type === 'JSXExpressionContainer' && a.value.expression;
  if (!e || (e.type !== 'ArrowFunctionExpression' && e.type !== 'FunctionExpression')) return false;
  const stmts = e.body.type === 'BlockStatement' ? e.body.body.map((s) => s.type === 'ExpressionStatement' ? s.expression : s) : [e.body];
  return stmts.length > 0 && stmts.every((s) => s && s.type === 'CallExpression' && s.callee.type === 'MemberExpression'
    && /^(stopPropagation|preventDefault)$/.test(s.callee.property && s.callee.property.name));
}

// Does this JSX subtree hold something a screen reader would read as text?
function hasText(node) {
  if (!node) return false;
  if (node.type === 'JSXText') return /\S/.test(node.value);
  if (node.type === 'JSXExpressionContainer') {
    const e = node.expression;
    if (e.type === 'JSXEmptyExpression') return false;
    if (e.type === 'JSXElement' || e.type === 'JSXFragment') return hasText(e);
    // {cond && <Icon/>} or {a ? <Icon/> : <Icon/>}: look inside; anything else may be text.
    if (e.type === 'LogicalExpression') return hasText({ type: 'JSXExpressionContainer', expression: e.right });
    if (e.type === 'ConditionalExpression') return hasText({ type: 'JSXExpressionContainer', expression: e.consequent }) || hasText({ type: 'JSXExpressionContainer', expression: e.alternate });
    return true;
  }
  if (node.type === 'JSXFragment') return node.children.some(hasText);
  if (node.type === 'JSXElement') {
    const n = nameOf(node.openingElement.name);
    if (ICONS.has(n)) {
      const { map } = attrs(node.openingElement);
      return Boolean(map.get('aria-label') || (n === 'img' && attrString(map.get('alt'))));
    }
    const { map } = attrs(node.openingElement);
    if (map.has('aria-hidden') && attrString(map.get('aria-hidden')) !== 'false') return false;
    if (/^[A-Z]/.test(n) && node.children.length === 0) return true; // a component may draw its own text
    if (map.has('aria-label')) return true;
    return node.children.some(hasText);
  }
  return false;
}

function hasName(map) {
  return ['aria-label', 'aria-labelledby', 'title'].some((k) => {
    const a = map.get(k);
    if (!a) return false;
    const v = attrString(a);
    return v === undefined || (typeof v === 'string' && v.trim() !== '');
  });
}

function walk(node, visit, parents) {
  if (!node || typeof node.type !== 'string') return;
  visit(node, parents);
  parents.push(node);
  for (const k of Object.keys(node)) {
    if (k === 'loc' || k === 'start' || k === 'end' || k === 'leadingComments' || k === 'trailingComments' || k === 'extra') continue;
    const v = node[k];
    if (Array.isArray(v)) for (const c of v) { if (c && typeof c.type === 'string') walk(c, visit, parents); }
    else if (v && typeof v.type === 'string') walk(v, visit, parents);
  }
  parents.pop();
}

function lintSource(src, rel) {
  const out = [];
  let ast;
  try { ast = parser.parse(src, { sourceType: 'module', plugins: ['jsx'], errorRecovery: true }); } catch (e) {
    return [{ kind: 'parse', file: rel, line: 0, snippet: '', message: String(e.message) }];
  }
  // ids named by a <label htmlFor="…"> in this file
  const labelled = new Set();
  walk(ast.program, (n) => {
    if (n.type !== 'JSXOpeningElement' || nameOf(n.name) !== 'label') return;
    const v = attrString(attrs(n).map.get('htmlFor'));
    if (typeof v === 'string') labelled.add(v);
  }, []);
  walk(ast.program, (n, parents) => {
    if (n.type !== 'JSXElement') return;
    const open = n.openingElement;
    const tag = nameOf(open.name);
    const { map, spread } = attrs(open);
    const line = open.loc.start.line;
    const snippet = src.slice(open.start, Math.min(open.end, open.start + 400));
    const add = (kind, message) => out.push({ kind, file: rel, line, snippet, message });
    const role = attrString(map.get('role'));

    // 1. onClick on a plain element (an <a> without href is one too: it is not focusable)
    const plain = STATIC.has(tag) || (tag === 'a' && !map.has('href'));
    if (plain && map.has('onClick') && !onlyStopsPropagation(map.get('onClick'))) {
      const keyed = map.has('onKeyDown') || map.has('onKeyUp') || map.has('onKeyPress');
      const okRole = role === undefined ? map.has('role') : (typeof role === 'string' && INTERACTIVE_ROLES.has(role));
      if (!(okRole && map.has('tabIndex') && keyed) && !spread) {
        add('click-div', `<${tag} onClick> needs to be a <button> (or role + tabIndex + Enter/Space handling)`);
      }
    }
    // 2. img alt
    if (tag === 'img' && !map.has('alt') && !spread) add('img-alt', '<img> without alt (alt="" when it is decorative)');
    // 3. icon-only buttons
    if ((tag === 'button' || role === 'button') && !spread && !hasName(map) && !n.children.some(hasText)) {
      add('button-name', 'icon-only button without aria-label / title');
    }
    // 4. form fields
    if ((tag === 'input' || tag === 'textarea' || tag === 'select') && !spread) {
      const type = attrString(map.get('type'));
      if (type === 'hidden' || type === 'submit' || type === 'button' || type === 'reset' || type === 'image') return;
      if (map.get('aria-hidden')) return;
      const id = attrString(map.get('id'));
      const inLabel = parents.some((p) => p.type === 'JSXElement' && nameOf(p.openingElement.name) === 'label');
      if (!hasName(map) && !inLabel && !(typeof id === 'string' && labelled.has(id)) && !(id === undefined && map.has('id'))) {
        add('input-label', `<${tag}> without a label (aria-label, a <label>, or title)`);
      }
    }
  }, []);
  return out;
}

function allowed(f) {
  return ALLOW.find((a) => a.kind === f.kind && (a.file === '*' || a.file === f.file) && a.snippet.test(f.snippet));
}

/** Lint every .jsx file under root. Returns { findings, allowedFindings }. */
function lint({ root = ROOT } = {}) {
  const findings = [];
  const allowedFindings = [];
  for (const f of files(root)) {
    const rel = path.relative(path.join(root, '..'), f).split(path.sep).join('/');
    for (const x of lintSource(fs.readFileSync(f, 'utf8'), rel)) (allowed(x) ? allowedFindings : findings).push(x);
  }
  return { findings, allowedFindings };
}

module.exports = { lint, lintSource, ALLOW, ROOT };

if (require.main === module) {
  const { findings, allowedFindings } = lint();
  const byKind = {};
  for (const f of findings) {
    byKind[f.kind] = (byKind[f.kind] || 0) + 1;
    console.log(`${f.kind}\t${f.file}:${f.line}\t${f.snippet.replace(/\s+/g, ' ').slice(0, 160)}`);
  }
  console.log(JSON.stringify(byKind), findings.length, 'findings,', allowedFindings.length, 'allowed');
  process.exitCode = findings.length ? 1 : 0;
}
