// Akron Remote's native side (plan item 9b, owner 3 Dec: "make the android and ios app for
// Remote control, same like the Claude app does … cross platform"). The app runs the same
// remote.js as akroncode.dev/remote; this file gives it what a phone app has and a browser
// tab does not, through window.AkronNative:
//   relayOrigin   the relay at akroncode.dev (the app's own page is not on that host)
//   store         the pairing secret in the Keychain (iPhone) / Keystore (Android)
//   scan()        the QR code in Settings → Server & Pairing, read by the camera in the app (Android: Google's
//                 scanner through ML Kit; iPhone: ios/App/App/QrScanner.swift)
//   unlock()      Face ID / Touch ID / fingerprint, or the phone's passcode, before chats show
//   notify()      a notification when a turn finishes or Akron asks for approval while the
//                 app is in the background; tapping it opens that chat
//   pushToken()   the phone's push token (APNs on iPhone, FCM on Android) for real pushes from
//                 akroncode.dev when the app is closed (roadmap Phase 8). Android asks for it
//                 only when the build has Firebase's google-services.json (mobile/README.md)
//   Synced chats  the chats your devices sync to your own Akron Server, end-to-end encrypted, read on
//                 the phone also when the computer is off (sync-ui.mjs, sync-client.mjs, sync-crypto.mjs)
//   allowSend()   iPhone only: asks once before what is typed goes on to the AI service (privacy-ui.mjs)
// Bundled by scripts/build-www.mjs into www/native.js, loaded before remote.js.
import { Capacitor, CapacitorHttp, registerPlugin } from '@capacitor/core';
import { SecureStorage } from '@aparajita/capacitor-secure-storage';
import { BarcodeScanner, BarcodeFormat } from '@capacitor-mlkit/barcode-scanning';
import { BiometricAuth } from '@aparajita/capacitor-biometric-auth';
import { LocalNotifications } from '@capacitor/local-notifications';
import { PushNotifications } from '@capacitor/push-notifications';
import { StatusBar, Style } from '@capacitor/status-bar';
import { App } from '@capacitor/app';
import { installSync } from './sync-ui.mjs';
import { installPrivacy } from './privacy-ui.mjs';

const IosQrScanner = registerPlugin('AkronQrScanner'); // ios/App/App/QrScanner.swift

// Set by scripts/build-www.mjs: true when android/app/google-services.json is there. Without it the
// Android app has no Firebase, and asking for a push token would stop the app.
/* global __AKRON_FCM_READY__ */
const FCM_READY = typeof __AKRON_FCM_READY__ !== 'undefined' && __AKRON_FCM_READY__ === true;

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

// The push token: asked once (the permission prompt shows while the app is open, after pairing),
// then kept for this run of the app. Null when push is not possible or not allowed.
let pushWaiters = [];
let pushValue = null;
let pushAsking = null;
const pushPlatform = () => (Capacitor.getPlatform() === 'ios' ? 'apns' : 'fcm');
const settlePush = (v) => { pushValue = v; const w = pushWaiters; pushWaiters = []; w.forEach((fn) => fn(v)); };
if (Capacitor.getPlatform() === 'ios' || (Capacitor.getPlatform() === 'android' && FCM_READY)) {
  PushNotifications.addListener('registration', (t) => settlePush(t && t.value ? { platform: pushPlatform(), token: String(t.value) } : null)).catch(() => {});
  PushNotifications.addListener('registrationError', () => settlePush(null)).catch(() => {});
}
async function pushToken() {
  const plat = Capacitor.getPlatform();
  if (!(plat === 'ios' || (plat === 'android' && FCM_READY))) return null;
  if (pushValue) return pushValue;
  if (pushAsking) return pushAsking;
  pushAsking = (async () => {
    let p = await PushNotifications.checkPermissions();
    if (p.receive === 'prompt' || p.receive === 'prompt-with-rationale') p = await PushNotifications.requestPermissions();
    if (p.receive !== 'granted') return null;
    const got = new Promise((resolve) => { pushWaiters.push(resolve); setTimeout(() => resolve(null), 20000); });
    await PushNotifications.register();
    return got;
  })().catch(() => null).finally(() => { pushAsking = null; });
  return pushAsking;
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
    if (Capacitor.getPlatform() === 'ios') return String((await IosQrScanner.scan()).value || '');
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
  pushToken,
  async notify(title, body, extra = {}) {
    if (!(await canNotify())) return;
    await LocalNotifications.schedule({ notifications: [{ id: Math.floor(Date.now() % 2147483647), title: String(title).slice(0, 80), body: String(body || '').slice(0, 240), extra }] });
  },
};

// A pairing link opened on the phone (akronremote://pair#i=…&k=…, or the akroncode.dev/remote link from
// the QR code once the app is installed) is handed to the page, which waits for the unlock, accepts only
// a one-time invite (#i=) and asks "Pair this phone with a new computer?" before it pairs. A lasting
// #r=&k= link is passed on too so the page can tell the owner to scan or paste it inside the app.
const pairFrom = (url) => { if (url && /#(?:r|i)=/.test(url)) window.dispatchEvent(new CustomEvent('akron-pair-link', { detail: { url } })); };
App.addListener('appUrlOpen', (ev) => pairFrom(ev && ev.url)).catch(() => {});
window.AkronNative.launchUrl = async () => { try { const r = await App.getLaunchUrl(); return (r && r.url) || ''; } catch (_) { return ''; } };

// A tapped notification opens its chat. Hunt 53: the chat is kept on AkronNative too, so a tap that arrives before the page
// listens (a cold start) is taken when the page starts; the page clears it once it has it.
LocalNotifications.addListener('localNotificationActionPerformed', (ev) => {
  const extra = ev && ev.notification && ev.notification.extra;
  if (!(extra && extra.convId)) return;
  window.AkronNative.pendingOpenChat = String(extra.convId);
  window.dispatchEvent(new CustomEvent('akron-open-chat', { detail: { convId: extra.convId } }));
}).catch(() => {});

// Coming back to the app asks for Face ID / fingerprint again after five minutes away.
let leftAt = 0;
App.addListener('appStateChange', async ({ isActive }) => {
  window.dispatchEvent(new CustomEvent('akron-app-state', { detail: { active: isActive } })); // the relay learns the app left / came back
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

// iPhone and iPad: the question before the first message, and "Privacy and support" in the menu.
let privacy = null;
if (Capacitor.getPlatform() === 'ios') {
  privacy = installPrivacy({ native: window.AkronNative });
  window.AkronNative.allowSend = privacy.allowSend;
  window.AkronNative.forgetAllowSend = privacy.withdraw;
}

// Synced chats (encrypted session sync, read only): a menu entry and its screen, once the page is there.
// Hunt 53: the page's "Forget this computer" (remote.js forgetAll) also calls sync.forget(), so the group key, device token
// and the synced chats' cache go with the pairing.
const startSync = () => { try { window.AkronNative.sync = installSync({ native: window.AkronNative, CapacitorHttp }).sync; } catch (e) { console.error('sync screen', e); } if (privacy) privacy.mount(); };
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startSync, { once: true });
else startSync();
