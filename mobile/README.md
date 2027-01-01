# Akron Remote (Android and iPhone)

The phone app for Akron Code's Remote Control. It runs the same page as
`akroncode.dev/remote` (built into `www/` by `scripts/build-www.mjs`) inside Capacitor, and adds
what a browser tab cannot: the pairing secret in the Keychain / Keystore, the QR scanner, the
Face ID / fingerprint lock, speaking a message, and notifications.

The QR scanner is two things: Google's ML Kit on Android, and `ios/App/App/QrScanner.swift` on
iPhone and iPad, because the ML Kit plugin does not support Swift packages (`cap sync` warns about
it; that is expected). On iPhone and iPad the app also asks once, before the first message, whether
what is typed may go to the AI service chosen on the computer, and has *Privacy and support* in the
menu (`src/privacy-ui.mjs`; App Review Guidelines 5.1.1, 5.1.2 and 1.5). Android has *Privacy and
support*, too, without the question. `test/store.test.mjs` keeps both. *Report a harmful answer* is
in the same place (`src/report-ui.mjs`; Google Play asks for it inside the app): what stands in the box
goes to the website's problem reports (`POST /api/crash`), with the version and the kind of phone.

- **First start** (`src/permissions-ui.mjs`): one page says what the app may use and why; *Continue*
  then lets the phone ask for everything in one go (iPhone: camera, microphone and speech
  recognition, notifications, Face ID; Android: microphone, notifications, fingerprint). Android is
  not asked for the camera, because Google's code reader brings its own. After a no the page says
  what to use instead and the app opens: the stores do not allow an app to insist. The same list and
  the app lock's switch are in the menu under *Permissions and app lock*.
- **Speaking** (`src/speech-ui.mjs`, `ios/App/App/Speech.swift`, `AkronSpeechPlugin.java`): the
  phone's own speech recognition, on the phone itself where it can. The page gets text only, and
  nothing is sent before the person presses Send.
- **Demo** (`src/demo.mjs`): *Try the demo* on the first screen starts a made-up computer inside the
  app, for people who have no computer with Akron Code at hand. It makes no connection, and a bar on
  every screen says that it is a demo.

```sh
npm ci
npm test            # the page and the app in Node, build checks (no device needed)
npm run sync        # build www/ and copy it into android/ and ios/
npm run android:debug
npm run ios:sim
```

## Synced chats (encrypted session sync, read only)

Menu → **Synced chats** reads the chats your computers sync to your own Akron Server, also when the
computer is off. The phone joins like another Mac: it shows its sync key (an X25519 public key kept in
the Keychain / Keystore); on the computer, **Settings → Your server → Encrypted chat sync → Add a
device** takes it and gives an invitation (`akron-sync:1:…`) to paste or scan on the phone. Events are
decrypted on the phone only (`src/sync-crypto.mjs`: WebCrypto, the exact format of
`electron/cloud-crypto.js`); the local cache holds ciphertext only. Requests go through CapacitorHttp
(the server sends no CORS headers), so the server address must be `https://` for the phone.
Tests: `test/sync.test.mjs` (desktop ↔ phone crypto both ways, and a join and read against the real
server routes on a loopback port).

## Push notifications

When Akron finishes a run, or needs an approval or an answer, while the app is in the background
or closed, the phone gets a push that says only **"Akron finished"** or **"Akron needs your
answer"**. No chat title, text or file name ever goes into a push: the chat stays end-to-end
encrypted between your computer and your phone.

How it works:

1. After pairing, the app gets a push token (permission was asked at the first start) (APNs on iPhone, FCM on
   Android) through `@capacitor/push-notifications` (`src/native.js`, `pushToken()`).
2. The page sends the token to the relay at `akroncode.dev` over its TLS socket. The relay stores
   it encrypted, under a hash of the pairing room (`website/app/lib/push.js`,
   table `push_devices`). Pairing again moves the token to the new room; *Forget this computer*
   removes it.
3. The app tells the relay when it leaves the screen and comes back. A phone with the app open
   on screen gets no push, since it shows the event itself.
4. When a run ends or asks something, Akron Code on the computer sends the relay a one-word
   request (`finished` or `question`). The relay sends the fixed line to the room's phones that
   are not on screen. At most ten requests a minute per room are accepted.

While pushes are on, the app's own background notices stay quiet so nothing shows twice. With no
push credentials (below), everything works as before, and the in-app notices are used.

### What the owner needs to provide

None of these files are in the repository, and none may be committed. `mobile/.gitignore`
ignores them.

**Android (Firebase Cloud Messaging)**

1. In the [Firebase console](https://console.firebase.google.com/), create a project (or use an
   existing one) and add an Android app with the package name **`dev.akroncode.remote`**.
2. Download **`google-services.json`** and put it at `mobile/android/app/google-services.json`.
   The Gradle build applies the Google services plugin only when this file is there, and
   `scripts/build-www.mjs` turns on the push request in the app only when it is there. Without
   it, the Android app never asks for a token, so a build without Firebase cannot crash.
3. For the server: in *Project settings → Service accounts*, create a key for a service account
   that may send messages (*Firebase Cloud Messaging API* enabled). That JSON key goes on the
   server only (below), never in the app or the repository.

**iPhone (APNs)**

1. In the Apple Developer account, under *Certificates, Identifiers & Profiles → Keys*, create a
   key with **Apple Push Notifications service (APNs)** enabled. Download the **`.p8`** file
   (it can be downloaded only once) and note its **Key ID** and your **Team ID**.
2. In Xcode, open `ios/App/App.xcodeproj`, select the *App* target, and under *Signing &
   Capabilities* choose your team. The `aps-environment` entitlement is already in
   `App/App.entitlements`; Xcode turns on **Push Notifications** for the App ID when it signs. The
   simulator build (`npm run ios:sim`) needs no team.
3. `AppDelegate.swift` already passes the device token to Capacitor.

**Server (`/etc/akroncode/app.env`, see `website/app/.env.example`)**

| Variable | Value |
|---|---|
| `FCM_SERVICE_ACCOUNT_FILE` | path to the service-account JSON on the server (or `FCM_SERVICE_ACCOUNT_JSON` with the JSON, raw or base64) |
| `FCM_PROJECT_ID` | optional; overrides the project in the JSON |
| `APNS_KEY_FILE` | path to the `.p8` on the server (or `APNS_KEY_P8` with its text, raw or base64) |
| `APNS_KEY_ID` | the key's Key ID |
| `APNS_TEAM_ID` | the Apple Developer Team ID |
| `APNS_TOPIC` | optional; defaults to `dev.akroncode.remote` |
| `APNS_SANDBOX` | `true` only while testing a development build from Xcode |

A platform whose values are missing or unreadable is simply off: its phones are told push is
unavailable, and the server logs one warning at start.

### Testing push

- `npm test` here checks the plugin wiring, the token request and the build flag.
- `website/app/test/push.test.mjs` checks FCM HTTP v1 and APNs token auth against fakes, the
  encrypted registry and the relay end to end. `test/phone-push.test.js` (desktop suite) checks
  when the computer asks for a push.
- A real push needs a signed build on a device or a cloud device (Autosana), with the owner's
  credentials installed on the server.
