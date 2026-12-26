'use strict';
/** One mouse, one job: who has the turn, and what is left behind of it after a crash or a power cut. */
const test = require('node:test'); const assert = require('node:assert'); const fs = require('fs'); const os = require('os'); const path = require('path');
const { takeTurn } = require('../src/one-at-a-time');
const place = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'turn-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return path.join(d, 'x.turn'); };
/** A clock that only goes on while somebody waits; `meanwhile` is what the other program does in that time. */
const clock = (meanwhile = () => {}) => { const base = Date.now(); let off = 0; const now = () => base + off; return { now, sleep: async (ms) => { off += ms; meanwhile(now()); }, spent: () => off }; };
const left = (file, o, ageMs) => { fs.writeFileSync(file, JSON.stringify({ pid: process.ppid, id: 'x', until: Date.now() + 12 * 3600000, ...o })); const d = new Date(Date.now() - ageMs); fs.utimesSync(file, d, d); };

test('turn: a file nobody touches any more is left behind, also when its number now belongs to another program', async (t) => {
  const file = place(t); left(file, { beat: 1 }, 3 * 3600000); const c = clock(); const back = await takeTurn({ file, ...c, up: () => 30 * 86400 }); assert.equal(typeof back, 'function', 'refused because of a program that has the number of the dead one'); assert.ok(c.spent() >= 4000 && c.spent() < 6000, String(c.spent()));
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).pid, process.pid); back(); assert.ok(!fs.existsSync(file));
});

test('turn: one that is touched belongs to somebody at work, also right after the computer slept', async (t) => {
  const file = place(t); left(file, { beat: 1 }, 1000); const touch = (at) => { const d = new Date(at); fs.utimesSync(file, d, d); }; assert.equal(await takeTurn({ file, ...clock(touch), up: () => 30 * 86400 }), null);
  left(file, { beat: 1 }, 3 * 3600000); let n = 0; assert.equal(await takeTurn({ file, ...clock((at) => { if (++n === 12) touch(at); }), up: () => 30 * 86400 }), null, 'its first sign after the sleep came after 1.8 s'); assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).id, 'x');
});

test('turn: what is older than the start of the computer counts for nothing, also from a version that touched no file', async (t) => {
  const file = place(t); left(file, {}, 600000); const c = clock(); const back = await takeTurn({ file, ...c, up: () => 60 }); assert.equal(typeof back, 'function'); assert.equal(c.spent(), 0); back();
  left(file, {}, 600000); assert.equal(await takeTurn({ file, ...clock(), up: () => 30 * 86400 }), null, 'an older version at work is still respected');
});

test('turn: whoever has it touches the file, and stops when it is given back', async (t) => {
  const file = place(t); const back = await takeTurn({ file, beatMs: 15 }); const old = new Date(Date.now() - 600000); fs.utimesSync(file, old, old); const age = () => Date.now() - fs.statSync(file).mtimeMs;
  for (let i = 0; i < 200 && age() > 60000; i++) await new Promise((r) => setTimeout(r, 15)); assert.ok(age() < 60000, 'touched'); back(); assert.ok(!fs.existsSync(file));
  left(file, { beat: 1 }, 600000); await new Promise((r) => setTimeout(r, 80)); assert.ok(age() > 500000, 'the file of somebody else is left alone');
});
