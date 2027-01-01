'use strict';
/** Every page of the window, measured in the real page (`window-page.js`). The work is shared out over the files app-window-measure*.test.js, one line each. */
const test = require('node:test'); const assert = require('node:assert'); const { measured, skip } = require('./measure'); const PARTS = 5; const LIMIT = 230000;
const TONGUE = process.platform === 'linux' && process.env.CI ? { TONGUE: 'en,ar' } : {}; // a Linux machine for tests has no graphics card and draws all of it with the processor; in the cloud it takes two of the five languages, and Mac and Windows take all
const pages = (n) => test(`window: every page from 340 to 1400 wide, letters of 100 % and 130 %, a wider font and scroll bars that stay, in English, German, Arabic, Hindi and Bengali, with empty and with very full lists: nothing over an edge, on each other, cut or pale, every field has a name, and every line runs the way it is written (${n} of ${PARTS})`, { skip, timeout: LIMIT + 5000 }, async () => {
  const list = await measured('window-page.js', { share: `${n}/${PARTS}`, env: TONGUE, limit: LIMIT }); if (!TONGUE.TONGUE) assert.ok(list.length >= 1000 / PARTS, `${list.length} measured`); assert.ok(list.some((x) => x.tight && x.bar === 15), 'the bars that stay really are there'); assert.deepStrictEqual(list.filter((x) => Math.abs(x.real - x.wide / x.letters) > 2).map((x) => `${x.wide} became ${x.real}`), [], 'the pages really are that wide');
  const bad = list.filter((x) => x.bad.length).map((x) => `${x.page}${x.kind ? `, ${x.kind}` : ''}, ${x.lang} ${x.much}, ${x.wide} wide, ${x.letters * 100} %${x.tight ? ', wide letters and bars that stay' : ''}: ${x.bad.slice(0, 6).join('; ')}`); assert.deepStrictEqual(bad, []);
});
module.exports = { pages, PARTS };
