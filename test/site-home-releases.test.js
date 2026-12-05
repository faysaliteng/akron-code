'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 86 F13 (site round 4 Dec, 15:54, 375 px): the homepage's "Recent releases" was hand-written and
// still started at 1.7.21 (2 December) while 1.7.45 was live; its link said "All releases on GitHub"
// and went to /changelog. scripts/site/build-changelog.mjs now makes the list from CHANGELOG.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const load = () => import(pathToFileURL(path.join(ROOT, 'scripts', 'site', 'build-changelog.mjs')).href);

const MD = [
  '# Changelog', '', '## [Unreleased]', '',
  '## [2.0.4] - 2027-01-09', '', '- **Not live yet.** Waiting to publish.', '',
  '## [2.0.3] - 2027-01-08', '',
  '2.0.2 was tagged but not published: the build server ran out of disk. Everything in 2.0.2 ships here.', '',
  '- **Readable `diff` text.** Plain code follows the theme.',
  '- **Every <b> teammate & bot.** Escaped.',
  '- **Opening a chat shows its latest message.**',
  '- **A third change:** not on the card.', '',
  '## [2.0.2] - 2027-01-07', '', '- **Teammates.** Helpers that stay.', '- **The terminal has the right size.**', '- **Signed updates.**', '',
  '## [2.0.1] - 2027-01-02', '', '### Fewer tokens', '', '- **Lean turns.** Only the tools a turn uses.', '',
  '## [1.9.9] - 2026-12-31', '', '1.9.6 to 1.9.8 were tagged but never published, each stopped by the build server.', '', '- **See the [guide](https://example.test/g).**', '',
  '## [1.9.7] - 2026-12-30', '', '- **Never shipped alone.**', '',
  '## [1.9.5] - 2026-12-29', '', 'Plain first line only.', '',
].join('\n');

test('the list is the newest published versions; one that never published is named by the release that ships it', async () => {
  const { changelogEntries, unpublishedVersions, homeReleases } = await load();
  const off = unpublishedVersions(MD);
  assert.deepEqual([...off].sort(), ['1.9.6', '1.9.7', '1.9.8', '2.0.2']);
  const cards = homeReleases(changelogEntries(MD, '2.0.3'), off, 3);
  assert.deepEqual(cards.map((c) => c.version), ['2.0.3', '2.0.1', '1.9.9'], 'not 2.0.4 (not live), not 2.0.2 (never published)');
  assert.deepEqual(cards[0], {
    version: '2.0.3', date: '8 January 2027', title: 'Readable diff text',
    text: 'Every <b> teammate & bot. Opening a chat shows its latest message. With all of 2.0.2: Teammates. The terminal has the right size.',
  });
  assert.equal(cards[1].title, 'Fewer tokens', 'a ### heading is the headline, as on the badge');
  assert.equal(cards[1].text, 'Lean turns.');
  assert.equal(cards[2].title, 'See the guide', 'a link in the headline is shown as its words');
  assert.equal(cards[2].text, 'With all of 1.9.7: Never shipped alone.', 'the headline is not repeated; 1.9.7 rides with 1.9.9');
  assert.equal(homeReleases(changelogEntries(MD, '2.0.3'), off).length, 4, 'fewer than five when fewer exist (1.9.5 included)');
});

test('the cards are written as the page draws them, escaped, and the link says where it goes', async () => {
  const { changelogEntries, unpublishedVersions, homeReleases, withHomeReleases } = await load();
  const cards = homeReleases(changelogEntries(MD, '2.0.3'), unpublishedVersions(MD), 1);
  const page = '<h2>Recent releases</h2>\n    <ol class="releases">\n      <li>old</li>\n    </ol>\n    <p class="more"><a class="text-link" href="/changelog" rel="noopener">All releases on GitHub</a></p>';
  const out = withHomeReleases(page, cards);
  assert.equal(out, [
    '<h2>Recent releases</h2>',
    '    <ol class="releases">',
    '      <li>',
    '        <p class="when"><a href="/changelog#v2.0.3" rel="noopener">2.0.3</a>8 January 2027</p>',
    '        <div><h3>Readable diff text</h3><p>Every &lt;b&gt; teammate &amp; bot. Opening a chat shows its latest message. With all of 2.0.2: Teammates. The terminal has the right size.</p></div>',
    '      </li>',
    '    </ol>',
    '    <p class="more"><a class="text-link" href="/changelog" rel="noopener">All releases</a></p>',
  ].join('\n'));
  assert.equal(withHomeReleases(out, cards), out, 'making it again changes nothing');
});

test('the homepage list is the one CHANGELOG.md gives for the version on its badge', async () => {
  const { changelogEntries, unpublishedVersions, homeReleases, homeReleasesHtml } = await load();
  const home = fs.readFileSync(path.join(ROOT, 'website', 'public', 'index.html'), 'utf8');
  const md = fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8');
  const live = /<a class="release-tag" href="\/changelog#v([\d.]+)"/.exec(home)[1];
  const list = /<ol class="releases">\n([\s\S]*?)\n {4}<\/ol>/.exec(home);
  assert.ok(list, 'the releases list is on the homepage');
  const want = homeReleasesHtml(homeReleases(changelogEntries(md, live), unpublishedVersions(md)));
  assert.equal(list[1], want, `run node scripts/site/build-changelog.mjs ${live}`);
  assert.match(list[1], new RegExp(`href="/changelog#v${live.replace(/\./g, '\\.')}"`), 'the newest card is the badge\'s version');
  assert.doesNotMatch(home, /All releases on GitHub/);
});

// Item 86 F14 (site round 4 Dec, 16:10, 320 px): a stray "## [1.7.0] - 2026-11-28" heading with nothing
// under it (left by the 1.7.9 release) made an empty section and a second id="v1.7.0" on /changelog.
test('a heading with no changes, or a version written twice, stops the build; the page has each id once', async () => {
  const { changelogEntries } = await load();
  assert.throws(() => changelogEntries('## [1.0.1] - 2027-01-02\n\n- **Fix.**\n\n## [1.0.0] - 2027-01-01\n\n## [0.9.0] - 2026-12-01\n\n- **First.**\n', '1.0.1'),
    /1\.0\.0 \(2027-01-01\) has a heading and no changes/);
  assert.throws(() => changelogEntries('## [1.0.0] - 2027-01-02\n\n- **B.**\n\n## [1.0.0] - 2027-01-01\n\n- **A.**\n', '1.0.0'), /1\.0\.0 is written twice/);
  const md = fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8');
  assert.ok(changelogEntries(md, '99.0.0').length > 50, 'CHANGELOG.md itself passes');
  const page = fs.readFileSync(path.join(ROOT, 'website', 'public', 'changelog.html'), 'utf8');
  const ids = [...page.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(ids.filter((id, i) => ids.indexOf(id) !== i), [], 'no id twice on /changelog');
  assert.doesNotMatch(page, /<h2 id="v[\d.]+">[^<]*<\/h2>\s*<h2 /, 'no heading without changes under it');
});
