'use strict';

/**
 * Least-recently-used cache.
 *
 * A Map gives O(1) key -> node lookup; a doubly linked list with sentinel
 * head/tail nodes keeps recency order (head.next = least recently used,
 * tail.prev = most recently used). Moving, inserting and evicting a node are
 * all pointer swaps, so get and set are O(1).
 *
 * (A Map-only design that re-inserts on access and evicts via
 * map.keys().next() is NOT O(1) in V8: the iterator has to skip deleted
 * slots at the front of the table, which degrades to O(n) per eviction.)
 */
class LRUCache {
  #capacity;
  #map = new Map();
  #head = { prev: null, next: null };
  #tail = { prev: null, next: null };

  constructor(capacity) {
    if (!Number.isInteger(capacity) || capacity <= 0) {
      throw new RangeError(
        `capacity must be a positive integer, got ${String(capacity)}`
      );
    }
    this.#capacity = capacity;
    this.#head.next = this.#tail;
    this.#tail.prev = this.#head;
  }

  get size() {
    return this.#map.size;
  }

  get(key) {
    const node = this.#map.get(key);
    if (node === undefined) return undefined;
    this.#unlink(node);
    this.#append(node);
    return node.value;
  }

  set(key, value) {
    let node = this.#map.get(key);
    if (node !== undefined) {
      node.value = value;
      this.#unlink(node);
    } else {
      node = { key, value, prev: null, next: null };
      this.#map.set(key, node);
    }
    this.#append(node);
    if (this.#map.size > this.#capacity) {
      const lru = this.#head.next;
      this.#unlink(lru);
      this.#map.delete(lru.key);
    }
    return this;
  }

  has(key) {
    return this.#map.has(key);
  }

  delete(key) {
    const node = this.#map.get(key);
    if (node === undefined) return false;
    this.#unlink(node);
    this.#map.delete(key);
    return true;
  }

  /** Keys ordered from least to most recently used. */
  keys() {
    const out = [];
    for (let n = this.#head.next; n !== this.#tail; n = n.next) out.push(n.key);
    return out;
  }

  #unlink(node) {
    node.prev.next = node.next;
    node.next.prev = node.prev;
  }

  #append(node) {
    const last = this.#tail.prev;
    last.next = node;
    node.prev = last;
    node.next = this.#tail;
    this.#tail.prev = node;
  }
}

module.exports = LRUCache;
module.exports.LRUCache = LRUCache;
module.exports.default = LRUCache;
