'use strict';
require('./helpers/seal'); const test = require('node:test'); const assert = require('node:assert/strict');
const { program } = require('../src/small-js');
const run = async (src, gives = {}, o = {}) => program(src, { gives, ...o }).run();

test('a program as an AI writes it is carried out', async () => {
  assert.equal(await run('let s = 0; for (let i = 1; i <= 10; i++) { if (i % 2) continue; s += i; } return s;'), 30);
  assert.deepEqual(await run('const a = [3, 1, 2].sort((x, y) => x - y).map(x => x * 2).filter(x => x > 2); return { a, last: a.at(-1), n: a.length };'), { a: [4, 6], last: 6, n: 2 });
  assert.equal(await run('function f(n) { return n < 2 ? n : f(n - 1) + f(n - 2); }\nreturn f(12)'), 144);
  assert.equal(await run('const {x, y: {z = 5} = {}, ...rest} = {x: 1, q: 7}; let [a, , b = 3] = [1, 2]; [a, b] = [b, a]; return `${x} ${z} ${rest.q} ${a} ${b}`'), '1 5 7 3 1');
  assert.equal(await run('const m = new Map(); m.set("a", 1); m.set("b", 2); let t = ""; for (const [k, v] of m) t += k + v; const s = new Set([1, 1, 2]); return t + s.size'), 'a1b22');
  assert.equal(await run('let n = 0; do { n++; if (n > 5) break; } while (true); let w = 10; while (w > 3) w -= 2; switch (w) { case 1: n = 0; break; case 2: n += 100; default: n += 1; } return n + w'), 109);
  assert.equal(await run('const o = {a: {b: [1, 2]}}; o.a.b[1] += 5; o["c"] = o?.x?.y ?? "none"; delete o.a.z; return o.a.b[1] + o.c + (o.q?.() === undefined)'), '7nonetrue');
  assert.equal(await run('let out = []; for (const k in {a: 1, b: 2}) out.push(k); try { throw new Error("no") } catch (e) { out.push(e.message) } finally { out.push("end") } return out.join("-")'), 'a-b-no-end');
  assert.equal(await run('const f = []; for (let i = 0; i < 3; i++) f.push(() => i); return f.map(g => g()).join()'), '0,1,2');
  assert.equal(await run('// a note\n/* and\none more */ const abs = v => Math.abs(v)\nreturn Math.round(Math.hypot(3, 4)) + abs(-2) + 2 ** 3 ** 0 + (5 / 2 | 0) + parseInt("7px")'), 18);
  assert.equal(await run('async function a() { await wait(1); return 4 } return (await a()) + 1', { wait: () => Promise.resolve() }), 5);
});

test('it waits in the middle of a line, and what it is given comes back', async () => {
  const said = []; let n = 0; const next = () => new Promise((r) => { setTimeout(() => r({ n: ++n, list: [{ x: n * 10 }] }), 1); });
  assert.equal(await run('let sum = 0; while (true) { const p = next(); sum += p.list[0].x; say("at", p); if (p.n >= 4) return sum }', { next, say: (...a) => { said.push(a); } }), 100); assert.deepEqual(said[1], ['at', { n: 2, list: [{ x: 20 }] }]);
  assert.deepEqual(await run('return [1, 2, 3].map(x => next().n * x)', { next }), [5, 12, 21]);
});

test('nothing but what it is given can be reached', async () => {
  for (const s of ['return process', 'return require("fs")', 'return globalThis', 'return this', 'return eval("1")', 'return Function', 'return fetch', 'import x from "fs"']) await assert.rejects(run(s), /there is no|is not expected|is not known/, s);
  for (const s of ['return [].constructor', 'return "".constructor', 'return (5).constructor', 'return ({}).constructor', 'return (() => 1).constructor', 'return say.constructor', 'return Math.abs.constructor', 'return ({}).__proto__', 'return [].__proto__', 'return Number.constructor', 'return next().constructor']) assert.equal(await run(s, { say() {}, next: async () => ({ a: 1 }) }), undefined, s);
  await assert.rejects(run('const o = {}; o.__proto__ = {a: 1}; return o.a'), /taken/); await assert.rejects(run('return ({})["constructor"]["constructor"]("return 1")()'), /nothing there|not known/); await assert.rejects(run('Math.abs = 1'), /cannot be put/);
  assert.equal(({}).polluted, undefined); await run('const o = JSON.parse(\'{"__proto__": {"polluted": 1}}\'); const c = {...o}; return 1').catch(() => {}); assert.equal(({}).polluted, undefined);
});

test('one that never waits is ended, and any can be ended at once', async () => {
  await assert.rejects(run('while (true) {}', {}, { most: 2e4 }), /without waiting/); await assert.rejects(run('const f = () => f(); f()'), /without an end/); await assert.rejects(run('const a = []; while (true) a.push(...a, 1)'), /too long/);
  const p = program('while (true) { next() }', { gives: { next: () => new Promise((r) => { setTimeout(r, 5); }) } }); const done = p.run(); setTimeout(() => p.stop('enough'), 30); const t = Date.now(); await assert.rejects(done, /enough/); assert.ok(Date.now() - t < 300);
  const q = program('try { wait() } catch (e) { say("caught") } say("on")', { gives: { wait: () => new Promise(() => {}), say: () => assert.fail('it went on') } }); const end = q.run(); setTimeout(() => q.stop('off'), 10); await assert.rejects(end, /off/);
});

test('what is wrong is said with its line', async () => {
  await assert.rejects(run('let a = 1;\nlet b = a +;'), /line 2: ";" is not expected/); await assert.rejects(run('let a = 1;\n\nfoo(a)'), /line 3: there is no "foo"/); await assert.rejects(run('const t = things().find(x => x.a);\nreturn t.x', { things: () => [] }), /line 2: undefined has no x/);
  await assert.rejects(run('if (1) {\n next()'), /missing at the end/); await assert.rejects(run('const x = 1; x = 2'), /const/); await assert.rejects(run('return "a".match(/b/)'), /regular expressions/);
});

test('its values can be changed from outside while it goes on', async () => {
  const seen = []; const p = program('let red = "A"; const bins = {blue: 1}; while (true) { say(red + bins.blue); next() }', { gives: { say: (t) => { seen.push(t); }, next: () => new Promise((r) => { setTimeout(r, 2); }) } }); const done = p.run().catch(() => {}); await new Promise((r) => { setTimeout(r, 10); });
  await p.change('red = "C"'); await p.change('let bins.blue = 3'.replace('let ', '')); await new Promise((r) => { setTimeout(r, 10); }); await assert.rejects(p.change('green = 1'), /there is no "green"/); p.stop(); await done; assert.equal(seen[0], 'A1'); assert.equal(seen.at(-1), 'C3'); assert.deepEqual(p.names(), ['red', 'bins']); assert.equal(p.value('red'), 'C');
});

test('it is quick enough for every picture', async () => {
  const things = Array.from({ length: 60 }, (_, i) => ({ x: i * 7, y: i * 3, w: 10, h: 10, color: i % 2 ? 'red' : 'blue' })); let n = 0; const t = Date.now();
  await run('while (next()) { const r = things().filter(t => t.color === "red" && t.x > 100).sort((a, b) => a.x - b.x); let best = null; for (const t of r) { const d = Math.hypot(t.x - 200, t.y - 90); if (!best || d < best.d) best = {d, t} } move(best.t.x, best.t.y) }', { next: async () => ++n < 100, things: () => things, move() {} });
  const per = (Date.now() - t) / 100; assert.ok(per < 12, `${per} ms for one picture`);
});
test('a program begins with a value from outside, once, and only for a name of its first row', async () => {
  const src = 'let given = "a"\nconst more = given + "!"\nfunction f() { let given = "own"; return given }\nreturn given + more + f()';
  assert.equal(await run(src), 'aa!own'); assert.equal(await run(src, {}, { first: 'given = "b"' }), 'bb!own'); assert.equal(await run('const n = 1, k = 2; return n + k', {}, { first: 'k = [3, 4].length * 5' }), 11);
  for (const first of ['other = 1', 'given.x = 1', 'f()']) assert.throws(() => program(src, { first }), /write let \w+ = … as a line of its own/, first);
});
test('who only reckons may go on for as long as it minds the clock; who does not is stopped', async () => {
  let t = 0; const now = () => ++t; assert.equal(await run('let n = 0; while (now() < 3000) n++; return n', { now }, { most: 500 }), 2999);
  await assert.rejects(run('let n = 0; while (n < 3000) n++; return n', { now }, { most: 500 }), /turns round without waiting/);
});
