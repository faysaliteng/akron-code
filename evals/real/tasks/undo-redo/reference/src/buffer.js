'use strict';

const clamp = (n, lo, hi) => Math.min(Math.max(n, lo), hi);

// A plain text buffer edited by position (0-based), with undo and redo.
// History is a list of steps; each step is a list of { type, pos, text } ops
// recording exactly what was inserted or removed.
class TextBuffer {
  constructor(text = '', { maxHistory = 100 } = {}) {
    this._text = String(text);
    this._maxHistory = maxHistory;
    this._undo = [];
    this._redo = [];
    this._open = null; // ops of the running transaction
  }

  get text() {
    return this._text;
  }

  get length() {
    return this._text.length;
  }

  // Insert str at pos (pos is clamped to 0..length).
  insert(pos, str) {
    const s = String(str);
    const p = clamp(pos, 0, this._text.length);
    if (!s) return;
    this._rawInsert(p, s);
    this._record({ type: 'insert', pos: p, text: s });
  }

  // Delete up to len characters from pos; stops at the end of the text.
  // Returns the removed text.
  delete(pos, len) {
    const p = clamp(pos, 0, this._text.length);
    const end = clamp(p + len, p, this._text.length);
    const removed = this._text.slice(p, end);
    if (removed) {
      this._rawDelete(p, removed);
      this._record({ type: 'delete', pos: p, text: removed });
    }
    return removed;
  }

  // Replace len characters at pos with str (one undo step).
  replace(pos, len, str) {
    this.transaction(() => {
      this.delete(pos, len);
      this.insert(pos, str);
    });
  }

  transaction(fn) {
    if (this._open) return fn(this);
    this._open = [];
    let result;
    try {
      result = fn(this);
    } catch (err) {
      const ops = this._open;
      this._open = null;
      this._revert(ops);
      throw err;
    }
    const ops = this._open;
    this._open = null;
    if (ops.length) this._commit(ops);
    return result;
  }

  undo() {
    const step = this._undo.pop();
    if (!step) return false;
    this._revert(step);
    this._redo.push(step);
    return true;
  }

  redo() {
    const step = this._redo.pop();
    if (!step) return false;
    for (const op of step) this._apply(op);
    this._undo.push(step);
    return true;
  }

  canUndo() {
    return this._undo.length > 0;
  }

  canRedo() {
    return this._redo.length > 0;
  }

  _record(op) {
    if (this._open) this._open.push(op);
    else this._commit([op]);
  }

  _commit(step) {
    this._undo.push(step);
    if (this._undo.length > this._maxHistory) this._undo.shift();
    this._redo = [];
  }

  _apply(op) {
    if (op.type === 'insert') this._rawInsert(op.pos, op.text);
    else this._rawDelete(op.pos, op.text);
  }

  _revert(ops) {
    for (let i = ops.length - 1; i >= 0; i--) {
      const op = ops[i];
      if (op.type === 'insert') this._rawDelete(op.pos, op.text);
      else this._rawInsert(op.pos, op.text);
    }
  }

  _rawInsert(p, s) {
    this._text = this._text.slice(0, p) + s + this._text.slice(p);
  }

  _rawDelete(p, s) {
    this._text = this._text.slice(0, p) + this._text.slice(p + s.length);
  }
}

module.exports = { TextBuffer };
