'use strict';
// A tiny template engine: {{ var }}, {{{ raw }}}, {{#if}}/{{else}}, {{#each}}.

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => ESCAPES[c]);
const TAG = /\{\{\{\s*([^{}]*?)\s*\}\}\}|\{\{\s*([^{}]*?)\s*\}\}/g;

// Build a tree: text, var, raw, if (children + elseChildren), each (children).
function parse(src) {
  const root = { type: 'root', children: [] };
  const stack = [root];
  const open = () => stack[stack.length - 1];
  const target = () => (open().elseChildren || open().children);
  let last = 0;
  for (const m of src.matchAll(TAG)) {
    if (m.index > last) target().push({ type: 'text', value: src.slice(last, m.index) });
    last = m.index + m[0].length;
    if (m[1] !== undefined) {
      target().push({ type: 'raw', path: m[1] });
      continue;
    }
    const body = m[2];
    if (body.startsWith('#')) {
      const [kind, path, extra] = body.slice(1).trim().split(/\s+/);
      if (kind !== 'if' && kind !== 'each') throw new SyntaxError(`unknown block: ${kind}`);
      if (!path || extra) throw new SyntaxError(`bad block tag: {{${body}}}`);
      const node = { type: kind, path, children: [], elseChildren: null };
      target().push(node);
      stack.push(node);
    } else if (body.startsWith('/')) {
      const kind = body.slice(1).trim();
      if (stack.length === 1 || open().type !== kind) throw new SyntaxError(`unexpected {{/${kind}}}`);
      stack.pop();
    } else if (body === 'else') {
      if (open().type !== 'if' || open().elseChildren) throw new SyntaxError('{{else}} outside an if');
      open().elseChildren = [];
    } else {
      target().push({ type: 'var', path: body });
    }
  }
  if (stack.length > 1) throw new SyntaxError(`unclosed {{#${open().type}}}`);
  if (last < src.length) root.children.push({ type: 'text', value: src.slice(last) });
  return root.children;
}

// scopes: innermost last; each is { value, index }.
function lookup(path, scopes) {
  const inner = scopes[scopes.length - 1];
  if (path === '@index') return inner.index;
  const [first, ...rest] = path.split('.');
  let value;
  if (first === 'this') value = inner.value;
  else {
    for (let i = scopes.length - 1; i >= 0; i--) {
      const v = scopes[i].value;
      if (v !== null && typeof v === 'object' && first in v) {
        value = v[first];
        break;
      }
    }
  }
  for (const key of rest) value = value === null || value === undefined ? undefined : value[key];
  return value;
}

const show = (v) => (v === null || v === undefined ? '' : String(v));
const truthy = (v) => (Array.isArray(v) ? v.length > 0 : Boolean(v));

function renderNodes(nodes, scopes) {
  let out = '';
  for (const n of nodes) {
    if (n.type === 'text') out += n.value;
    else if (n.type === 'var') out += escapeHtml(show(lookup(n.path, scopes)));
    else if (n.type === 'raw') out += show(lookup(n.path, scopes));
    else if (n.type === 'if') {
      const branch = truthy(lookup(n.path, scopes)) ? n.children : n.elseChildren || [];
      out += renderNodes(branch, scopes);
    } else if (n.type === 'each') {
      const list = lookup(n.path, scopes);
      if (!Array.isArray(list)) continue;
      list.forEach((item, index) => {
        out += renderNodes(n.children, [...scopes, { value: item, index }]);
      });
    }
  }
  return out;
}

function render(template, data) {
  return renderNodes(parse(String(template)), [{ value: data, index: undefined }]);
}

module.exports = { render };
