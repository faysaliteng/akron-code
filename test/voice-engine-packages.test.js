'use strict';
require('./helpers/seal-home');
// The speech engine that goes into each built app (scripts/speech-engine.js): only the pinned packages, only for the
// processor the app is built for. Nothing is fetched here and nothing is signed.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const engine = require('../scripts/speech-engine');

const macho = (cpu) => { const b = Buffer.alloc(64); b.writeUInt32LE(0xfeedfacf, 0); b.writeUInt32LE(cpu, 4); return b; };
const ARM = macho(0x0100000c); const INTEL = macho(0x01000007);
function tgz(files) {
  const out = [];
  for (const [name, body] of Object.entries(files)) { const h = Buffer.alloc(512); h.write(name, 0); h.write(`${body.length.toString(8).padStart(11, '0')}\0`, 124); h[156] = 48; out.push(h, body, Buffer.alloc((512 - (body.length % 512)) % 512)); }
  return zlib.gzipSync(Buffer.concat([...out, Buffer.alloc(1024)]));
}
/** The pinned checksums are those of the stand-in packages while `work` runs. */
async function pinned(packages, work) {
  const was = { ...engine.SHA512 }; const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-engine-'));
  for (const [n, b] of Object.entries(packages)) engine.SHA512[n] = crypto.createHash('sha512').update(b).digest('base64');
  const asked = []; const get = async (url) => { asked.push(url); const n = Object.keys(packages).find((k) => url.includes(`/${k}/`)); return { ok: true, status: 200, arrayBuffer: async () => packages[n] }; };
  try { return await work({ dir, asked, o: { store: path.join(dir, 'store'), get, log() {} } }); } finally { Object.assign(engine.SHA512, was); fs.rmSync(dir, { recursive: true, force: true }); }
}
const MAIN = tgz({ 'package/addon.js': Buffer.from('// addon'), 'package/../outside.js': Buffer.from('x') });

test('a download with another checksum never gets into the app', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-engine-'));
  try {
    const get = async () => ({ ok: true, status: 200, arrayBuffer: async () => Buffer.from('something else') });
    await assert.rejects(engine.put({ to: path.join(dir, 'to'), platform: 'darwin', arch: 'arm64', store: path.join(dir, 'store'), get, log() {} }), /another checksum/);
    assert.ok(!fs.existsSync(path.join(dir, 'to'))); assert.ok(!fs.existsSync(path.join(dir, 'store')));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the engine for this processor is put in and signed file by file; the store saves the second download', () =>
  pinned({ [engine.MAIN]: MAIN, 'sherpa-onnx-darwin-arm64': tgz({ 'package/sherpa-onnx.node': ARM, 'package/libonnxruntime.dylib': ARM, 'package/README.md': Buffer.from('r') }) }, async ({ dir, asked, o }) => {
    await engine.intoPackage({ electronPlatformName: 'darwin', arch: 3 }, dir, o); assert.strictEqual(asked.length, 2);
    const at = path.join(dir, 'speech-engine'); assert.ok(fs.existsSync(path.join(at, engine.MAIN, 'addon.js'))); assert.ok(!fs.existsSync(path.join(dir, 'outside.js')) && !fs.existsSync(path.join(at, 'outside.js')));
    const signed = []; engine.sign(dir, 'me', (cmd, args) => signed.push([cmd, args[2], path.basename(args[3])]));
    assert.deepStrictEqual(signed.sort((a, b) => a[2].localeCompare(b[2])), [['codesign', 'me', 'libonnxruntime.dylib'], ['codesign', 'me', 'sherpa-onnx.node']]);
    await engine.intoPackage({ electronPlatformName: 'darwin', arch: 3 }, dir, o); assert.strictEqual(asked.length, 2, 'taken from the store');
  }));

test('a file for another processor stops the build, and so does a universal one', () =>
  pinned({ [engine.MAIN]: MAIN, 'sherpa-onnx-darwin-arm64': tgz({ 'package/sherpa-onnx.node': INTEL }) }, async ({ dir, o }) => {
    await assert.rejects(engine.intoPackage({ electronPlatformName: 'darwin', arch: 3 }, dir, o), /is for x64, not arm64/);
    await assert.rejects(engine.intoPackage({ electronPlatformName: 'darwin', arch: 4 }, dir, o), /One processor at a time/);
  }));

test('every platform the app is built for has a pinned package', () => {
  const { nameFor } = require('../electron/voice/engine');
  for (const p of ['darwin', 'win32', 'linux']) for (const a of ['arm64', 'x64']) assert.match(engine.SHA512[nameFor(p, a)] || '', /^[\w+/]{86}==$/, `${p} ${a}`);
});
