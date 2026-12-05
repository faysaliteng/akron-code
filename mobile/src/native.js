// Akron Remote's native side (plan item 9b, owner 3 Dec: "make the android and ios app for
// Remote control, same like the Claude app does … cross platform"). The app runs the same
// remote.js as akroncode.dev/remote; this file gives it what a phone app has and a browser
// tab does not, through window.AkronNative:
//   relayOrigin   the relay at akroncode.dev (the app's own page is not on that host)
//   store         the pairing secret in the Keychain (iPhone) / Keystore (Android)
//   scan()        the QR code in Settings → Server & Pairing, read by the camera in the app
//   unlock()      Face ID / Touch ID / fingerprint, or the phone's passcode, before chats show
//   notify()      a notification when a turn finishes or Akron asks for approval while the
//                 app is in the background; tapping it opens that chat
// Bundled by scripts/build-www.mjs into www/native.js, loaded before remote.js.
import { Capacitor } from '@capacitor/core';
import { SecureStorage } from '@aparajita/capacitor-secure-storage';
import { BarcodeScanner, BarcodeFormat } from '@capacitor-mlkit/barcode-scanning';
import { BiometricAuth } from '@aparajita/capacitor-biometric-auth';
import { LocalNotifications } from '@capacitor/local-notifications';
import { StatusBar, Style } from '@capacitor/status-bar';
import { App } from '@capacitor/app';

const LOCK_KEY = 'akron-remote-lock'; // '0' turns the lock off (menu → App lock)

async function lockWanted() {
  try { return (await SecureStorage.get(LOCK_KEY)) !== '0'; } catch (_) { return true; }
}

let notifyAsked = false;
async function canNotify() {
  try {
    let p = await LocalNotifications.checkPermissions();
    if (p.display !== 'granted' && !notifyAsked) { notifyAsked = true; p = await LocalNotifications.requestPermissions(); }
    return p.display === 'granted';
  } catch (_) { return false; }
}

window.AkronNative = {
  platform: Capacitor.getPlatform(),
  relayOrigin: 'wss://akroncode.dev',
  store: {
    get: async (k) => { const v = await SecureStorage.get(k); return v == null ? null : String(v); },
    set: (k, v) => SecureStorage.set(k, String(v)),
    remove: (k) => SecureStorage.remove(k),
  },
  async scan() {
    const perm = await BarcodeScanner.requestPermissions();
    if (perm.camera !== 'granted' && perm.camera !== 'limited') throw new Error('Akron needs the camera to read the pairing code. Allow it in the phone’s Settings.');
    if (Capacitor.getPlatform() === 'android') {
      // Android reads codes through Google's scanner module; the first time it is fetched by Play services.
      const { available } = await BarcodeScanner.isGoogleBarcodeScannerModuleAvailable();
      if (!available) {
        await BarcodeScanner.installGoogleBarcodeScannerModule();
        throw new Error('Getting the code reader ready. Tap Scan again in a moment.');
      }
    }
    let barcodes = [];
    try { ({ barcodes } = await BarcodeScanner.scan({ formats: [BarcodeFormat.QrCode] })); }
    catch (e) { if (/cancel/i.test(String((e && e.message) || e))) return ''; throw e; } // closing the scanner is not an error
    return (barcodes && barcodes[0] && (barcodes[0].rawValue || barcodes[0].displayValue)) || '';
  },
  async unlock() {
    if (!(await lockWanted())) return;
    const b = await BiometricAuth.checkBiometry();
    if (!b.isAvailable && !b.deviceIsSecure) return; // nothing to unlock with: no lock
    await BiometricAuth.authenticate({
      reason: 'Unlock Akron Remote',
      cancelTitle: 'Cancel',
      allowDeviceCredential: true,
      androidTitle: 'Unlock Akron Remote',
      androidSubtitle: 'Your chats with Akron Code',
      androidConfirmationRequired: false,
    });
  },
  async setLock(on) { await SecureStorage.set(LOCK_KEY, on ? '1' : '0'); },
  lockWanted,
  // Asked once while the app is open (after pairing): a prompt cannot show from the background.
  prepareNotify: () => canNotify(),
  async notify(title, body, extra = {}) {
    if (!(await canNotify())) return;
    await LocalNotifications.schedule({ notifications: [{ id: Math.floor(Date.now() % 2147483647), title: String(title).slice(0, 80), body: String(body || '').slice(0, 240), extra }] });
  },
};

// A pairing link opened on the phone (akronremote://pair#r=…&k=…, or the akroncode.dev/remote
// link from the QR code once the app is installed) pairs the app without the camera.
const pairFrom = (url) => { if (url && /#r=/.test(url)) window.dispatchEvent(new CustomEvent('akron-pair-link', { detail: { url } })); };
App.addListener('appUrlOpen', (ev) => pairFrom(ev && ev.url)).catch(() => {});
window.AkronNative.launchUrl = async () => { try { const r = await App.getLaunchUrl(); return (r && r.url) || ''; } catch (_) { return ''; } };

// A tapped notification opens its chat.
LocalNotifications.addListener('localNotificationActionPerformed', (ev) => {
  const extra = ev && ev.notification && ev.notification.extra;
  if (extra && extra.convId) window.dispatchEvent(new CustomEvent('akron-open-chat', { detail: { convId: extra.convId } }));
}).catch(() => {});

// Coming back to the app asks for Face ID / fingerprint again after five minutes away.
let leftAt = 0;
App.addListener('appStateChange', async ({ isActive }) => {
  if (!isActive) { leftAt = Date.now(); return; }
  // The page shows its lock screen and asks; quitting the app is not allowed on iPhone.
  if (leftAt && Date.now() - leftAt > 5 * 60 * 1000 && (await lockWanted())) window.dispatchEvent(new CustomEvent('akron-lock'));
}).catch(() => {});

// The status bar follows the page's light or dark look, also when the phone switches.
try {
  const mq = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)');
  const apply = () => StatusBar.setStyle({ style: mq && mq.matches ? Style.Dark : Style.Light }).catch(() => {});
  apply();
  if (mq && mq.addEventListener) mq.addEventListener('change', apply);
} catch (_) {}
