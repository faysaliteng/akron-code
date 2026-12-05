'use strict';

/**
 * Parse CSV text per RFC 4180.
 * @param {string} text
 * @param {{ header?: boolean }} [options]
 * @returns {Array<Object<string,string>> | string[][]}
 */
function parseCsv(text, { header = true } = {}) {
  if (typeof text !== 'string') {
    throw new TypeError('parseCsv expects a string');
  }

  const rows = [];
  let row = [];
  let field = '';
  let i = 0;
  const n = text.length;

  while (i < n) {
    const ch = text[i];

    if (ch === '"' && field === '') {
      // Quoted field
      const start = i;
      i++;
      let closed = false;
      while (i < n) {
        const c = text[i];
        if (c === '"') {
          if (text[i + 1] === '"') {
            field += '"';
            i += 2;
          } else {
            i++;
            closed = true;
            break;
          }
        } else {
          field += c;
          i++;
        }
      }
      if (!closed) {
        throw new SyntaxError(`Unclosed quoted field starting at offset ${start}`);
      }
      // After the closing quote: anything other than a separator or line end
      // is kept literally (lenient), e.g. "a"b -> ab.
      continue;
    }

    if (ch === ',') {
      row.push(field);
      field = '';
      i++;
    } else if (ch === '\n' || (ch === '\r' && text[i + 1] === '\n')) {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i += ch === '\r' ? 2 : 1;
    } else {
      field += ch;
      i++;
    }
  }

  // Final record (unless text was empty or ended with a line break).
  if (field !== '' || row.length > 0 || (n > 0 && text[n - 1] === '"')) {
    row.push(field);
    rows.push(row);
  }

  if (!header) return rows;
  if (rows.length === 0) return [];

  const keys = rows[0];
  return rows.slice(1).map((r) => {
    const obj = {};
    keys.forEach((k, idx) => {
      obj[k] = idx < r.length ? r[idx] : '';
    });
    return obj;
  });
}

module.exports = { parseCsv };
