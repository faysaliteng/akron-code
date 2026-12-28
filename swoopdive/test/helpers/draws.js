'use strict';
/** Draws on the real screen of a test machine, looks at it, and wipes it again. For windows-live.js and linux-live.js. */
const { createBadge } = require('../../src/badge'); const { readDraw } = require('../../src/drawing');
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
module.exports = async ({ native, save, must }) => {
  const size = async () => (await native.frame({ quality: 0.95, region: { x: 100, y: 150, w: 800, h: 450 } })).jpeg.length; const lines = (b) => {
    const say = (t, rect) => { const d = readDraw(t); must(d, `not read: ${t}`); must(b.draw(d, d.points, rect), `not drawn: ${t}`); };
    say('arrow 150 180 > 330 280 | Click here'); say('green circle X | This is the sum', { x: 360, y: 260, w: 120, h: 32 }); say('blue dashed box 560 180 > 840 320 | Step 1: choose the size'); say('curve 130 480 > 230 420 > 330 500 > 430 380 > 540 440'); say('highlight 560 400 > 840 430');
    say('text 130 540 | Buy below this line, sell above it. \u098F\u0996\u09BE\u09A8\u09C7'); say('purple underline Name', { x: 580, y: 480, w: 160, h: 24 }); say('cross 880 220'); say('check 880 320 | Good'); };
  const before = await size(); const was = process.env.SWOOPDIVE_SHOW_IN_CAPTURE; delete process.env.SWOOPDIVE_SHOW_IN_CAPTURE;
  const a = createBadge(); a.show('Press Esc twice to stop'); await a.ready(); lines(a); await sleep(2500); const own = await size(); a.draw(null); a.done(100); await sleep(700); a.hide(); await sleep(500);
  process.env.SWOOPDIVE_SHOW_IN_CAPTURE = '1'; const b = createBadge(); b.show('Press Esc twice to stop'); const t0 = Date.now(); must(await b.ready(), 'the sign did not come'); const ready = Date.now() - t0; lines(b); await sleep(2500); const full = await size(); save('drawing', await native.frame({ quality: 0.92 }));
  const under = await native.hit({ x: 700, y: 180 }).catch((e) => ({ code: e.code })); b.done(200); await sleep(1500); const after = await size(); save('drawing-after-the-job', await native.frame({ quality: 0.92 })); must(b.drawn().length === 9, `still drawn: ${b.drawn().length}`);
  b.draw(null); await sleep(700); const gone = await size(); b.hide(); if (was === undefined) delete process.env.SWOOPDIVE_SHOW_IN_CAPTURE; else process.env.SWOOPDIVE_SHOW_IN_CAPTURE = was; await sleep(400);
  const told = `the picture before ${before}, with it but kept out ${own}, let in ${full}, after the job ${after}, wiped ${gone}; the sign was ready after ${ready} ms; under the drawing: ${JSON.stringify(under).slice(0, 160)}`;
  must(full > before * 1.15 && after > before * 1.15, `nothing is drawn: ${told}`); must(Math.abs(gone - before) * 5 < full - before, `something stays: ${told}`); return { told, kept: Math.abs(own - before) * 5 < full - before };
};
