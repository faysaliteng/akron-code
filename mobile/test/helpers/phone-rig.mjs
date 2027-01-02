// The whole app in Node: src/native.js as it is bundled for the phone, with made-up plugins instead of the phone's own, and
// the page of page-rig.mjs on top.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { openPage } from './page-rig.mjs';

const MOBILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const NAMES = ['Capacitor', 'CapacitorHttp', 'registerPlugin', 'SecureStorage', 'BarcodeScanner', 'BarcodeFormat', 'BiometricAuth', 'LocalNotifications', 'PushNotifications', 'StatusBar', 'Style', 'App'];
const bundles = new Map();
async function bundle(entry) {
  if (!bundles.has(entry)) {
    const r = await build({
      entryPoints: [entry], bundle: true, write: false, format: 'iife', target: 'es2022', define: { __AKRON_FCM_READY__: 'false' }, logLevel: 'silent',
      plugins: [{ name: 'made-up-phone', setup(b) { b.onResolve({ filter: /^@/ }, () => ({ path: 'phone', namespace: 'phone' })); b.onLoad({ filter: /.*/, namespace: 'phone' }, () => ({ contents: `const p = globalThis.__phone; export const { ${NAMES.join(', ')} } = p;` })); } }],
    });
    bundles.set(entry, r.outputFiles[0].text);
  }
  return bundles.get(entry);
}

/** A phone: `says` is what its owner answers to each question ('granted' | 'denied'), `did` what was asked and called, in order. */
export function makePhone({ platform = 'android', says = {}, screenLock = true, reader = 'ready', speech = true, code = 'scanned' } = {}) {
  const did = []; const heard = {}; const kept = new Map(); const has = { camera: 'prompt', microphone: 'prompt', notifications: 'prompt' };
  const listen = (name) => async (ev, fn) => { (heard[`${name}:${ev}`] ||= []).push(fn); return { remove() {} }; };
  const ask = (what) => { did.push(`ask ${what}`); if (has[what] === 'prompt') has[what] = says[what] || 'granted'; return has[what]; };
  const phone = {
    did, kept, has, says, tell: (what, data) => (heard[what] || []).forEach((fn) => fn(data)), hears: (what) => Boolean(heard[what]),
    Capacitor: { getPlatform: () => platform }, CapacitorHttp: { request: async () => ({ status: 404, data: {} }) },
    registerPlugin: (n) => phone.plugins[n],
    SecureStorage: { get: async (k) => kept.get(k) ?? null, set: async (k, v) => { kept.set(k, String(v)); }, remove: async (k) => { kept.delete(k); } },
    BarcodeFormat: { QrCode: 'QR_CODE' },
    BarcodeScanner: {
      requestPermissions: async () => ({ camera: ask('camera') }), isGoogleBarcodeScannerModuleAvailable: async () => { if (reader === 'none') throw new Error('no Play services'); return { available: reader === 'ready' }; },
      installGoogleBarcodeScannerModule: async () => { did.push('fetch the reader'); }, scan: async () => { did.push('scan'); return { barcodes: [{ rawValue: code }] }; },
    },
    BiometricAuth: { checkBiometry: async () => ({ isAvailable: screenLock, deviceIsSecure: screenLock }), authenticate: async () => { did.push('unlock'); const a = typeof phone.says.lock === 'function' ? await phone.says.lock() : phone.says.lock; if (a === 'denied') throw new Error('cancelled'); } },
    LocalNotifications: { checkPermissions: async () => ({ display: has.notifications }), requestPermissions: async () => ({ display: ask('notifications') }), addListener: listen('notes'), schedule: async (n) => {
      // As the plugin does on Android 12 and later: what is not marked as inexact opens the phone's "Alarms & reminders" first, and behind another app that page cannot open.
      if (platform === 'android' && n.notifications.some((x) => x.isExactNotification !== false)) { did.push('open the alarm settings'); if (globalThis.document.hidden) await new Promise(() => {}); }
      did.push(`note ${n.notifications[0].title}`);
    } },
    PushNotifications: { addListener: listen('push'), checkPermissions: async () => ({ receive: has.notifications }), requestPermissions: async () => ({ receive: ask('notifications') }), register: async () => { did.push('push'); } },
    StatusBar: { setStyle: async () => {} }, Style: { Dark: 'DARK', Light: 'LIGHT' },
    App: { addListener: listen('app'), getLaunchUrl: async () => null, minimizeApp: async () => { did.push('left'); } },
    plugins: {
      AkronQrScanner: { scan: async () => { did.push('scan'); return { value: code }; }, status: async () => ({ camera: has.camera }), ask: async () => ({ camera: ask('camera') }) },
      AkronSpeech: {
        status: async () => ({ available: speech, permission: has.microphone }), ask: async () => ({ available: speech, permission: ask('microphone') }), openSettings: async () => { did.push('settings'); },
        start: async (o) => { did.push(`listen ${o.lang}`); phone.turn = (phone.turn || 0) + 1; return { turn: phone.turn }; }, stop: async () => { did.push('stop listening'); }, addListener: listen('speech'),
      },
    },
  };
  return phone;
}

/** The app on that phone. `entry`: another native.js, to see how an older one did. */
export async function openApp(phone, { entry = path.join(MOBILE, 'src', 'native.js'), asked = true, ...more } = {}) {
  globalThis.__phone = phone; const code = await bundle(entry);
  return openPage({ browser: true, secure: phone.kept, before: (rig) => { if (asked) rig.local.setItem('akron-remote-asked', '1'); (0, eval)(code); rig.native = rig.win.AkronNative; }, ...more });
}
