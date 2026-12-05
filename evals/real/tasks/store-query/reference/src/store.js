'use strict';

const OPS = {
  eq: (v, x) => v === x,
  ne: (v, x) => v !== x,
  gt: (v, x) => v > x,
  gte: (v, x) => v >= x,
  lt: (v, x) => v < x,
  lte: (v, x) => v <= x,
  in: (v, x) => Array.isArray(x) && x.includes(v),
  contains: (v, x) => typeof v === 'string' && v.toLowerCase().includes(String(x).toLowerCase()),
};

const isOperatorObject = (c) => c !== null && typeof c === 'object' && !Array.isArray(c);
const isMissing = (v) => v === undefined || v === null;

// Turn a `where` object into a predicate; unknown operators fail up front.
function compileWhere(where = {}) {
  const checks = [];
  for (const [field, cond] of Object.entries(where)) {
    if (!isOperatorObject(cond)) {
      checks.push((r) => r[field] === cond);
      continue;
    }
    for (const [op, arg] of Object.entries(cond)) {
      if (!Object.prototype.hasOwnProperty.call(OPS, op)) throw new TypeError(`unknown operator: ${op}`);
      checks.push((r) => OPS[op](r[field], arg));
    }
  }
  return (r) => checks.every((check) => check(r));
}

// Missing values go last in either direction; Array#sort is stable, so ties keep insertion order.
function compileSort(sort) {
  const keys = (Array.isArray(sort) ? sort : [sort]).map((k) => (k.startsWith('-') ? { field: k.slice(1), dir: -1 } : { field: k, dir: 1 }));
  return (a, b) => {
    for (const { field, dir } of keys) {
      const va = a[field];
      const vb = b[field];
      if (isMissing(va) || isMissing(vb)) {
        if (isMissing(va) && isMissing(vb)) continue;
        return isMissing(va) ? 1 : -1;
      }
      if (va < vb) return -dir;
      if (va > vb) return dir;
    }
    return 0;
  };
}

// A small in-memory store of plain records. Each record gets a numeric id.
// Records handed out are copies, so callers cannot change the store by accident.
class Store {
  constructor(records = []) {
    this.records = new Map();
    this.nextId = 1;
    for (const r of records) this.add(r);
  }

  add(record) {
    const saved = { ...record, id: this.nextId++ };
    this.records.set(saved.id, saved);
    return { ...saved };
  }

  get(id) {
    const r = this.records.get(id);
    return r ? { ...r } : undefined;
  }

  update(id, changes) {
    const r = this.records.get(id);
    if (!r) return undefined;
    Object.assign(r, changes, { id });
    return { ...r };
  }

  remove(id) {
    return this.records.delete(id);
  }

  // All records in the order they were added.
  all() {
    return [...this.records.values()].map((r) => ({ ...r }));
  }

  get size() {
    return this.records.size;
  }

  find({ where, sort, limit, offset = 0 } = {}) {
    let rows = [...this.records.values()].filter(compileWhere(where));
    if (sort !== undefined) rows.sort(compileSort(sort));
    rows = rows.slice(offset, limit === undefined ? undefined : offset + limit);
    return rows.map((r) => ({ ...r }));
  }

  count(where) {
    return [...this.records.values()].filter(compileWhere(where)).length;
  }
}

module.exports = { Store };
