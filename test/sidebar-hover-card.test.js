require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hand test of plan item 82, 4 Dec 06:06: after a restart a chat's preview card ("Juno", its folder,
// its last message) stayed over the composer for minutes. The row under the pointer was removed when
// the list re-sorted, and a removed row never gets "pointer left", so nothing closed the card.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'sidebar', 'ProjectsSidebar.jsx'), 'utf8');

test('the chat preview remembers its row and closes once the row is gone or no longer hovered', () => {
  assert.match(src, /setHoverInfo\(\{\s*el: e\.currentTarget,/, 'the card keeps the row it belongs to');
  const effect = src.slice(src.indexOf('const el = hoverInfo && hoverInfo.el;'), src.indexOf('}, [hoverInfo]);'));
  assert.ok(effect.length > 0, 'a check runs while a card shows');
  assert.match(effect, /el\.isConnected && el\.matches\(':hover'\)/);
  assert.match(effect, /if \(!still\) setHoverInfo\(null\)/);
  assert.match(effect, /return \(\) => clearInterval\(t\)/, 'the check stops with the card');
});

test('the check closes a card for a removed row and keeps one for a hovered row', () => {
  // The same rule as the effect, run against stand-ins for the row element.
  const still = (el) => { try { return el.isConnected && el.matches(':hover'); } catch (_) { return el.isConnected; } };
  assert.strictEqual(still({ isConnected: false, matches: () => true }), false, 'removed row: closes');
  assert.strictEqual(still({ isConnected: true, matches: () => false }), false, 'pointer moved away: closes');
  assert.strictEqual(still({ isConnected: true, matches: () => true }), true, 'still hovered: stays');
  assert.strictEqual(still({ isConnected: true, matches: () => { throw new Error('no :hover'); } }), true, 'no :hover support: kept while the row exists');
});
