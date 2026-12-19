'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 92 F3 (5 Dec 2026, recording the IDE clip): in the IDE, the docked agent answered with a
// link "[report.js](file:///…/report.js#L2)". Clicking it did nothing: the link router opened the
// document preview, a pane of the Agent view that is not on screen in the IDE. A file link clicked
// inside the IDE now opens in the IDE's editor at its line; outside the IDE it still previews.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { pathToFileURL } = require('url');

const helpersUrl = pathToFileURL(path.join(__dirname, '..', 'src', 'utils', 'linkAndFileHelpers.js')).href;

function fakeTarget({ inIde, chip = null, href = null }) {
  return {
    closest(sel) {
      if (sel === '.ide-workbench') return inIde ? {} : null;
      if (sel === '[data-akron-file]') return chip ? { getAttribute: (k) => (k === 'data-akron-file' ? chip.file : String(chip.line || '')) } : null;
      if (sel === 'a[href]') return href ? { getAttribute: () => href, dataset: {}, closest: () => null } : null;
      return null;
    },
  };
}

async function withRouter(fn) {
  const { attachDocumentLinkRouter } = await import(helpersUrl);
  let handler = null;
  const prev = global.document;
  global.document = { addEventListener: (_t, h) => { handler = h; }, removeEventListener: () => {} };
  const calls = [];
  const detach = attachDocumentLinkRouter({
    openSessionDeepLink: () => calls.push(['session']),
    openDocPreview: (fp, ln) => calls.push(['preview', fp, ln]),
    openInIde: (fp, opts) => calls.push(['ide', fp, opts && opts.line]),
    openPreview: () => calls.push(['browser']),
    openExternal: () => calls.push(['external']),
  });
  const click = (target, extra = {}) => handler({ target, altKey: false, preventDefault() {}, stopPropagation() {}, ...extra });
  try { await fn(click, calls); } finally { detach(); global.document = prev; }
}

test('a file:// link clicked in the IDE opens in the IDE editor at its #L line', async () => {
  await withRouter((click, calls) => {
    click(fakeTarget({ inIde: true, href: 'file:///Users/Shared/video-tip/report.js#L2' }));
    assert.deepStrictEqual(calls, [['ide', 'file:///Users/Shared/video-tip/report.js#L2', 2]]);
  });
});

test('a file chip clicked in the IDE opens in the IDE editor too', async () => {
  await withRouter((click, calls) => {
    click(fakeTarget({ inIde: true, chip: { file: 'report.js', line: 7 } }));
    assert.deepStrictEqual(calls, [['ide', 'report.js', 7]]);
  });
});

test('outside the IDE a file link still opens the preview (with its line); Alt still goes to the IDE', async () => {
  await withRouter((click, calls) => {
    click(fakeTarget({ inIde: false, href: 'file:///tmp/a.md#L12' }));
    click(fakeTarget({ inIde: false, chip: { file: 'notes.md', line: 0 } }));
    click(fakeTarget({ inIde: false, href: 'file:///tmp/b.js' }), { altKey: true });
    assert.deepStrictEqual(calls, [['preview', 'file:///tmp/a.md#L12', 12], ['preview', 'notes.md', null], ['ide', 'file:///tmp/b.js', null]]);
  });
});

test('fileLinkLine reads #L2, #L2C25 and #L2-L9, and nothing else', async () => {
  const { fileLinkLine } = await import(helpersUrl);
  assert.strictEqual(fileLinkLine('file:///a/report.js#L2'), 2);
  assert.strictEqual(fileLinkLine('file:///a/report.js#L2C25'), 2);
  assert.strictEqual(fileLinkLine('file:///a/report.js#L2-L9'), 2);
  assert.strictEqual(fileLinkLine('file:///a/report.js'), null);
  assert.strictEqual(fileLinkLine(''), null);
});
