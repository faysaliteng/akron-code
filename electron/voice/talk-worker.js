'use strict';
/** The natural voices in a process of their own: text comes in, sound goes out. Nothing is written to disk and nothing goes to a network. */
const { loadEngine } = require('./engine');
const port = process.parentPort; let tts = null; let from = 0; let left = 0; let chain = Promise.resolve();
const broken = (e) => port.postMessage({ kind: 'broken', text: String((e && e.message) || e).split('\n')[0].slice(0, 200) });
async function load({ dir, model }) {
  const cpus = require('os').cpus().length;
  tts = await loadEngine(dir).OfflineTts.createAsync({ model: { ...model, numThreads: Math.max(1, Math.min(4, Math.floor(cpus / 2))), provider: 'cpu', debug: 0 }, maxNumSentences: 1 });
}
/** An answer comes sentence by sentence. The first one is made in fewer rounds, so that it is heard at once; the others have the time while it is heard. */
async function say({ id, pieces, lang, sid, speed, first, style }) {
  for (let i = 0; i < pieces.length; i++) {
    if (id < from) return; const a = await tts.generateAsync({ text: pieces[i], sid, speed, enableExternalBuffer: false, generationConfig: { sid, speed, numSteps: first && !i ? 5 : 8, extra: { lang, ...style } } }); if (id < from) return;
    port.postMessage({ kind: 'sound', id, samples: a.samples, rate: a.sampleRate, last: i === pieces.length - 1 });
  }
}
port.on('message', ({ data: m }) => {
  if (m.op === 'load') chain = chain.then(() => load(m)).catch(broken); else if (m.op === 'hush') from = m.from;
  else if (m.op === 'say') { const first = !left; left++; chain = chain.then(() => say({ ...m, first })).catch(broken).then(() => { left--; }); }
});
