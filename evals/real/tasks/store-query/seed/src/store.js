'use strict';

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
}

module.exports = { Store };
