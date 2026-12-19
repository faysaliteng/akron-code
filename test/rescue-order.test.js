'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hand test 2 Dec 21:29: a free model out of credit was rescued by claude-fable-5-2 on the
// Claude plan (25.9k tokens for "PONG"). The rescue now costs no more than the failed model
// when anything can answer, and says so when a free turn moves onto a paid plan.
const test = require('node:test');
const assert = require('node:assert');
const ro = require('../electron/rescue-order');

const free = { baseURL: 'http://localhost:3001/v1', model: 'airforce/[次]gemini-3.8-flash' };
const freeB = { baseURL: 'http://127.0.0.1:31415/v1', model: 'llama-3.3-70b' };
const fable = { oauthProvider: 'claude:me', model: 'claude-fable-5-2' };
const opus = { oauthProvider: 'claude:me', model: 'claude-opus-5-5' };
const sonnet = { oauthProvider: 'claude:me', model: 'claude-sonnet-5-5' };
const haiku = { oauthProvider: 'claude:me', model: 'claude-haiku-5-5' };
const team = [fable, opus, sonnet, haiku, freeB];

test('free and tiers', () => {
  assert.strictEqual(ro.isFreeRow(free), true);
  assert.strictEqual(ro.isFreeRow({ model: 'meta/llama:free' }), true);
  assert.strictEqual(ro.isFreeRow(sonnet), false);
  assert.deepStrictEqual([fable, opus, sonnet, haiku].map((r) => ro.tierOf(r.model)), [3, 3, 2, 1]);
  assert.strictEqual(ro.tierOf('gemini-3.8-flash'), 1);
  assert.strictEqual(ro.tierOf('gpt-5.4'), 2);
});

test('a free model is rescued by another free model, else the cheapest paid one — never Fable first', () => {
  assert.strictEqual(ro.orderRescue(team, free)[0], freeB);
  const noFree = ro.orderRescue([fable, opus, sonnet, haiku], free);
  assert.strictEqual(noFree[0], haiku);
  assert.strictEqual(noFree[noFree.length - 1].model.includes('fable') || noFree[noFree.length - 1].model.includes('opus'), true);
});

test('a paid model is rescued within its cost: most capable first; over budget only if nothing fits', () => {
  assert.strictEqual(ro.orderRescue(team, sonnet)[0], sonnet, 'same tier, most capable within budget');
  assert.strictEqual(ro.orderRescue([fable, opus, haiku], sonnet)[0], haiku);
  assert.strictEqual(ro.orderRescue([fable, opus], haiku)[0].model, 'claude-fable-5-2', 'nothing fits: cheapest of the rest (same tier keeps order)');
  assert.strictEqual(ro.orderRescue(team, opus)[0].model, 'claude-fable-5-2', 'an Opus turn may go to another top model');
});

test('the notice says when a free turn lands on a paid plan', () => {
  assert.match(ro.rescueNotice(free, haiku, 'out of credit'), /\(free\) can't answer \(out of credit\)\. No other free model could, so claude-haiku-5-5 answers on another account: this one counts against that plan\./);
  assert.match(ro.rescueNotice(sonnet, haiku, 'out of credit'), /Continuing on claude-haiku-5-5 from another account\./);
});

test('wired into the failover', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'electron', 'llm.js'), 'utf8');
  assert.match(src, /ro\.orderRescue\(rescueRows\.filter/);
  assert.match(src, /emit\(\{ type: 'notice', kind: 'warning', text: ro\.rescueNotice\(deadRow, add\[0\], why\) \}\)/); // a rescue is a warning, not an error
});
