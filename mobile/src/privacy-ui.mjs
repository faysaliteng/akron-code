// Akron Remote: "Privacy and support", and the question before the first message (that one on iPhone and iPad only).
//
// The App Store rules ask for three things the page did not have (App Review Guidelines, 16 Oct 2026):
//   5.1.2(i)  say clearly that personal data goes to a third-party AI, and get permission before it does
//   5.1.1(i)  a link to the privacy policy inside the app; 5.1.1(ii) an easy way to take permission back
//   1.5       an easy way to reach us
// remote.js asks allowSend() before it sends a message or an answer; nothing typed leaves the phone before a yes.

export const ALLOW_KEY = 'akron-remote-ai-allowed'; // the time of the yes, in the secure store
export const PRIVACY_URL = 'https://akroncode.dev/app-privacy.html';
export const CONTACT_URL = 'https://akroncode.dev/app-contact.html';
/** What is shared, with whom, and by which program. Shown before the first message and in the menu. */
export const DISCLOSURE = [
  'What you write here goes, end-to-end encrypted, to Akron Code on your computer. Akron Code then sends it, with the files and results the task needs, to the AI service you chose there, for example Anthropic, OpenAI or Google. That service handles it under its own terms. A model that runs on your computer sends nothing to such a service.',
  'If Akron Tiny or Auto routing by Akron is on there, Akron Code also sends short texts to akroncode.dev; Auto routing passes them to DeepSeek to pick the model.',
];

export const SPEECH = 'When you speak a message, the phone’s own speech recognition turns it into text, on the phone itself where the phone can do that; otherwise the phone’s speech service (Apple’s on an iPhone, for example Google’s on Android) gets the sound. Akron Remote gets the text only and keeps no sound.';

/** `native` is window.AkronNative (its secure store); `asks`: whether the app asks before the first message; `report` opens the form of report-ui.mjs. Returns { allowSend, withdraw, open, mount }. */
export function installPrivacy({ native, asks = true, report = null, doc = document, now = () => new Date() } = {}) {
  const el = (tag, cls, text) => { const n = doc.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; return n; };
  const button = (cls, text, onclick) => { const b = el('button', cls, text); b.type = 'button'; b.onclick = onclick; return b; };
  const allowedAt = async () => { try { return (await native.store.get(ALLOW_KEY)) || ''; } catch (_) { return ''; } };
  const withdraw = async () => { try { await native.store.remove(ALLOW_KEY); } catch (_) {} };

  // A sheet over everything else on the page, also over New chat (z-index 31 in remote.css).
  function sheet(title, build) {
    const back = el('div', 'sheet-back'); back.style.zIndex = '40';
    const box = el('div', 'sheet'); box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-label', title);
    const head = el('div', 'sheet-head'); head.appendChild(el('b', '', title));
    const body = el('div', 'sheet-body');
    build(body, head, () => back.remove());
    box.append(head, body); back.appendChild(box); doc.body.appendChild(back);
  }
  const link = (href, text) => { const a = el('a', '', text); a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.style.color = 'var(--accent)'; return a; };
  const disclosure = (body) => DISCLOSURE.forEach((t) => { const p = el('p', '', t); p.style.margin = '0'; body.appendChild(p); });

  let asking = null;
  /** True when the person has allowed it, now or before. One question at a time. */
  async function allowSend() {
    if (await allowedAt()) return true;
    asking = asking || new Promise((resolve) => {
      sheet('Send this to your AI service?', (body, _head, close) => {
        const answer = async (yes) => { close(); if (yes) { try { await native.store.set(ALLOW_KEY, now().toISOString()); } catch (_) {} } resolve(yes); };
        disclosure(body);
        body.append(
          link(PRIVACY_URL, 'Privacy policy'),
          button('primary', 'Allow and send', () => answer(true)),
          button('sheet-close', 'Don’t allow', () => answer(false)),
        );
      });
    }).finally(() => { asking = null; });
    return asking;
  }

  async function open() {
    const menu = doc.getElementById('menu'); if (menu) menu.hidden = true;
    const at = await allowedAt();
    sheet('Privacy and support', (body, head, close) => {
      head.appendChild(button('sheet-close', 'Done', close));
      disclosure(body);
      const state = el('p', 'muted', at ? `You allowed this on ${new Date(at).toLocaleDateString()}.` : 'You have not allowed this yet. The app asks before your first message.');
      state.style.margin = '0';
      if (asks) body.appendChild(state);
      if (at) {
        const b = button('new-chat', 'Withdraw permission', async () => { await withdraw(); b.remove(); state.textContent = 'Withdrawn. The app asks again before your next message.'; });
        body.appendChild(b);
      }
      const kept = el('p', 'muted', 'If you allow notifications, akroncode.dev keeps this device’s notification address to send them. “Forget this computer” in the menu, while connected, removes it there.');
      kept.style.margin = '0';
      const speech = el('p', 'muted', SPEECH); speech.style.margin = '0';
      body.append(speech, kept, link(PRIVACY_URL, 'Privacy policy'), link(CONTACT_URL, 'Contact us'));
      if (report) body.appendChild(button('new-chat', 'Report a harmful answer', () => { close(); report({ sheet, button, el }); }));
    });
  }

  /** The menu entry (top right, on every screen, paired or not). */
  function mount() {
    const menu = doc.getElementById('menu');
    if (!menu || doc.getElementById('privacyMenu')) return;
    const b = button('', 'Privacy and support', open); b.id = 'privacyMenu';
    menu.insertBefore(b, doc.getElementById('forget') || null);
  }
  return { allowSend, withdraw, open, mount };
}
