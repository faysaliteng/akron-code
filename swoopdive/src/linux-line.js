'use strict';
/**
 * SwoopDive's voice as a microphone on Linux, for calls. PulseAudio and PipeWire can make one without any rights and without a driver: a loudspeaker that nobody
 * hears, and a microphone that carries what is played there. Both are there only while a call goes on. The same words as the Mac's helper (`line`).
 */
const cp = require('child_process');
const SINK = 'swoopdive_voice'; const MIC = 'swoopdive_mic'; const NAME = 'SwoopDive Voice';
const runs = (bin, args, ms = 4000) => new Promise((yes) => { cp.execFile(bin, args, { timeout: ms, env: { ...process.env, LC_ALL: 'C' } }, (e, out) => yes({ ok: !e, out: String(out || '').trim(), gone: !!e && e.code === 'ENOENT' })); });
function createLinuxLine({ run = runs, spawn = cp.spawn } = {}) {
  let mods = []; let before = ''; let on = false; const now = new Set(); let turn = Promise.resolve();
  const source = async () => { const r = await run('pactl', ['get-default-source']); if (r.ok) return r.out; const i = await run('pactl', ['info']); return (/^Default Source: (.+)$/m.exec(i.out) || [])[1] || ''; };
  const rows = async (what) => { const r = await run('pactl', ['list', 'short', what]); return r.ok ? r.out.split('\n').filter(Boolean).map((l) => l.split('\t')) : []; };
  /** What a start that was killed has left behind goes first. */
  const sweep = async () => { for (const m of await rows('modules')) if (/swoopdive_(?:voice|mic)/.test(m[2] || '') && !mods.includes(m[0])) await run('pactl', ['unload-module', m[0]]); };
  async function open() {
    if (on && (await rows('sources')).some((r) => r[1] === MIC)) { if ((await source()) !== MIC) await run('pactl', ['set-default-source', MIC]); return { ok: true, there: true, on: true }; }
    const probe = await run('pactl', ['info']); if (!probe.ok) return { ok: false, there: false, error: probe.gone ? 'the program pactl is missing (package pulseaudio-utils)' : 'no sound server is running' };
    mods = []; const was = await source(); await sweep(); before = was && was !== MIC ? was : ((await rows('sources')).find((r) => r[1] && !/\.monitor$/.test(r[1]) && r[1] !== MIC) || [])[1] || '';
    for (const args of [['module-null-sink', `sink_name=${SINK}`, 'rate=48000', 'channels=1', 'sink_properties=device.description=SwoopDive-Voice-Way'], ['module-remap-source', `master=${SINK}.monitor`, `source_name=${MIC}`, `source_properties="device.description='${NAME}'"`]]) { const r = await run('pactl', ['load-module', ...args]); if (!r.ok) { await close(); return { ok: false, there: false, error: `the sound server does not allow a microphone of its own (${args[0]})` }; } mods.push(r.out.split(/\s/)[0]); }
    const r = await run('pactl', ['set-default-source', MIC]); on = r.ok; if (!r.ok) await close(); return { ok: r.ok, there: r.ok, on: r.ok };
  }
  async function close() { on = false; hush(); if (before && (await source()) === MIC) await run('pactl', ['set-default-source', before]); for (const m of mods.splice(0).reverse()) await run('pactl', ['unload-module', m]); return { ok: true }; }
  function hush() { for (const c of now) { try { c.kill('SIGKILL'); } catch (_) { /* is over */ } } now.clear(); return { ok: true }; }
  const say = ({ pcm, rate }) => new Promise((yes) => {
    if (!on) return yes({ ok: false, error: 'the line is not open' }); const t = Date.now(); const b = Buffer.from(String(pcm || ''), 'base64'); const c = spawn('pacat', ['--playback', `--device=${SINK}`, `--rate=${Number(rate) || 24000}`, '--format=s16le', '--channels=1', '--latency-msec=40', '--client-name=SwoopDive', '--stream-name=voice'], { stdio: ['pipe', 'ignore', 'ignore'] });
    now.add(c); let told = false; const end = (r) => { if (!told) { told = true; yes(r); } }; c.once('error', (e) => { now.delete(c); end({ ok: false, error: e.code === 'ENOENT' ? 'the program pacat is missing (package pulseaudio-utils)' : e.message }); }); c.once('exit', (code) => { now.delete(c); end({ ok: code === 0, ms: Date.now() - t }); }); c.stdin.on('error', () => {}); c.stdin.end(b, () => setTimeout(() => end({ ok: true, ms: Date.now() - t }), 30));
  });
  /** `uses`: the microphones that this program has open; left out when none can be told to be its own. */
  async function state({ pid = 0 } = {}) {
    const mic = await source(); const out = { ok: true, on: on && mic === MIC, there: !!mic, mic }; if (!pid) return out; const r = await run('pactl', ['list', 'source-outputs']); const names = Object.fromEntries((await rows('sources')).map((x) => [x[0], x[1]]));
    const uses = r.out.split(/\n(?=Source Output #)/).filter((x) => new RegExp(`application\\.process\\.id = "${Number(pid)}"`).test(x)).map((x) => names[(/^\s*Source: (\d+)/m.exec(x) || [])[1]] || '').filter(Boolean).map((n) => (n === MIC || n === `${SINK}.monitor` ? NAME : n)); return uses.length ? { ...out, uses } : out;
  }
  const does = { open, close, state, hush: async () => hush(), say, fresh: async () => ({ ok: true, restarted: [] }), dress: async () => ({ ok: true }) };
  return { line: (a) => { const f = does[a && a.do]; if (!f) return Promise.resolve({ ok: false }); if (['say', 'hush', 'state'].includes(a.do)) return f(a); const p = turn.then(() => f(a)); turn = p.catch(() => {}); return p; } };
}
module.exports = { createLinuxLine, NAME };
