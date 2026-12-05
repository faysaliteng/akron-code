'use strict';

const clamp = (n, lo, hi) => Math.min(Math.max(n, lo), hi);

// A plain text buffer edited by position (0-based).
class TextBuffer {
  constructor(text = '') {
    this._text = String(text);
  }

  get text() {
    return this._text;
  }

  get length() {
    return this._text.length;
  }

  // Insert str at pos (pos is clamped to 0..length).
  insert(pos, str) {
    const p = clamp(pos, 0, this._text.length);
    this._text = this._text.slice(0, p) + String(str) + this._text.slice(p);
  }

  // Delete up to len characters from pos; stops at the end of the text.
  // Returns the removed text.
  delete(pos, len) {
    const p = clamp(pos, 0, this._text.length);
    const end = clamp(p + len, p, this._text.length);
    const removed = this._text.slice(p, end);
    this._text = this._text.slice(0, p) + this._text.slice(end);
    return removed;
  }

  // Replace len characters at pos with str.
  replace(pos, len, str) {
    this.delete(pos, len);
    this.insert(pos, str);
  }
}

module.exports = { TextBuffer };
