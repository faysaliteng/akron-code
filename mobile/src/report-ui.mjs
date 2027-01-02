// Akron Remote: "Report a harmful answer", inside the app (Google Play's AI-Generated Content policy asks for a way to report
// without leaving the app; the contact page is a way outside it). The report goes to the website's own problem reports
// (POST /api/crash, kind "report"), which keeps no account, address or device id, for 90 days.
import { version } from '../package.json';

export const REPORT_URL = 'https://akroncode.dev/api/crash';
export const REPORT_MAX = 1500; // what the website keeps of a report; more would be cut there
const WHAT = 'Akron Logic gets what stands in this box, with the app’s version and whether this is an iPhone or an Android phone. Nothing else goes with it. It is kept for 90 days.';
const LOST = 'akroncode.dev did not answer, so the report may not have arrived. Try again, or use the contact page.';

/** Sends one report: { ref } when the website took it, else { error } with the words for the person. */
export async function sendReport(http, platform, text) {
  let r;
  try { r = await http.request({ method: 'POST', url: REPORT_URL, headers: { 'Content-Type': 'application/json' }, data: { kind: 'report', source: 'phone', type: 'Harmful answer', appVersion: version, os: { platform }, summary: text }, connectTimeout: 15000, readTimeout: 30000 }); } catch (_) { return { error: LOST }; }
  if (r && r.status === 200 && r.data && r.data.ok && r.data.ref) return { ref: String(r.data.ref) };
  if (r && r.status === 429) return { error: 'Too many reports came from this connection in the last hour. Try again later, or use the contact page.' };
  return { error: r && r.status >= 400 ? 'The report was not taken by akroncode.dev. Try again later, or use the contact page.' : LOST };
}

/** The last answer of the open chat, without the line under it; '' when no chat is open. */
export function lastAnswer(doc) {
  const chat = doc.getElementById('chat'); if (!chat || chat.hidden) return '';
  const all = [...doc.querySelectorAll('#msgs .msg.assistant')]; const d = all[all.length - 1];
  return d ? [...d.childNodes].filter((n) => !(n.classList && n.classList.contains('msg-foot'))).map((n) => n.textContent).join('\n').trim() : '';
}

/** Opens the form. `sheet`, `button` and `el` are those of privacy-ui.mjs; `addMic` puts a microphone under the box. */
export function openReport({ http, platform, sheet, button, el, addMic = null, doc = document }) {
  const last = lastAnswer(doc);
  sheet('Report a harmful answer', (body, head, close) => {
    head.appendChild(button('sheet-close', 'Close', close));
    const what = el('p', 'muted', WHAT); what.style.margin = '0';
    const part = el('section'); const box = el('textarea'); box.placeholder = 'What did the answer say, and what is harmful about it?'; box.setAttribute('aria-label', 'Your report');
    const said = el('p', ''); said.setAttribute('role', 'status'); said.style.margin = '0'; part.appendChild(box);
    let going = false;
    const send = button('primary', 'Send report', async () => {
      const text = box.value.trim(); if (going) return;
      if (!text) { said.textContent = 'Write what was wrong with the answer first.'; return; }
      if (text.length > REPORT_MAX) { said.textContent = `A report holds 1,500 characters; this one has ${text.length.toLocaleString('en-US')}. Shorten it, then send it.`; return; }
      going = true; send.disabled = true; said.textContent = 'Sending…';
      const r = await sendReport(http, platform, text); going = false; send.disabled = false;
      if (r.error) { said.textContent = r.error; return; }
      for (const n of [what, part, add, send]) if (n) n.remove();
      said.textContent = `Thank you. Akron Logic has your report ${r.ref}. Name this number if you write to us about it.`;
    });
    const add = last ? button('new-chat', 'Add the last answer', () => { box.value = [box.value.trim(), last].filter(Boolean).join('\n\n'); }) : null;
    body.append(what, part, ...(add ? [add] : []), said, send);
    if (addMic) addMic(box);
  });
}
