'use strict';
// A small INI parser: sections (dotted names nest), key = value, key[] arrays,
// quoted strings, comments, and typed booleans and numbers.

function fail(lineNo, why) {
  throw new SyntaxError(`line ${lineNo}: ${why}`);
}

function sectionFor(root, name) {
  let node = root;
  for (const part of name.split('.')) {
    if (typeof node[part] !== 'object' || node[part] === null || Array.isArray(node[part])) node[part] = {};
    node = node[part];
  }
  return node;
}

function readQuoted(raw, lineNo) {
  let out = '';
  for (let i = 1; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '\\' && (raw[i + 1] === '"' || raw[i + 1] === '\\')) {
      out += raw[++i];
    } else if (ch === '"') {
      const rest = raw.slice(i + 1).trim();
      if (rest && !/^[;#]/.test(rest)) fail(lineNo, 'text after closing quote');
      return out;
    } else {
      out += ch;
    }
  }
  return fail(lineNo, 'missing closing quote');
}

function readValue(raw, lineNo) {
  if (raw.startsWith('"')) return readQuoted(raw, lineNo);
  const value = raw.replace(/[ \t][;#].*$/, '').trim();
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value);
  return value;
}

function parse(text) {
  const result = {};
  let section = result;
  String(text).split(/\r?\n/).forEach((rawLine, i) => {
    const lineNo = i + 1;
    const line = rawLine.trim();
    if (!line || line.startsWith(';') || line.startsWith('#')) return;
    if (line.startsWith('[')) {
      if (!line.endsWith(']')) fail(lineNo, 'missing ]');
      const name = line.slice(1, -1).trim();
      if (!name) fail(lineNo, 'empty section name');
      section = sectionFor(result, name);
      return;
    }
    const eq = line.indexOf('=');
    if (eq === -1) fail(lineNo, `expected key = value, got "${line}"`);
    let key = line.slice(0, eq).trim();
    const value = readValue(line.slice(eq + 1).trim(), lineNo);
    const isArray = key.endsWith('[]');
    if (isArray) key = key.slice(0, -2).trim();
    if (!key) fail(lineNo, 'empty key');
    if (isArray) {
      if (!Array.isArray(section[key])) section[key] = [];
      section[key].push(value);
    } else {
      section[key] = value;
    }
  });
  return result;
}

module.exports = { parse };
