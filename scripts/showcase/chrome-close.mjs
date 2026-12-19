// Shuts the headless Chrome of a showcase capture down cleanly (owner, 7 Dec 2026: the Mac
// had 32 GB of Chrome "code_sign_clone" copies in /var/folders plus an orphan Chrome).
// macOS makes a ~750 MB copy of Chrome for every launch and removes it only when Chrome
// quits on its own; chrome.kill() followed by an immediate exit of this script left them.
// So: ask Chrome to quit over CDP, wait for the process to end (kill only as a fallback),
// then remove the temporary profile. guardChrome() kills Chrome if the script dies early.
import fs from 'node:fs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function guardChrome(chrome) {
  const stop = () => { if (chrome.exitCode === null && chrome.signalCode === null) { try { chrome.kill('SIGKILL'); } catch {} } };
  process.on('exit', stop);
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { stop(); process.exit(130); });
  return chrome;
}

export async function closeChrome({ call, ws, chrome, dir }) {
  const done = () => chrome.exitCode !== null || chrome.signalCode !== null;
  const exited = new Promise((r) => { if (done()) r(); else chrome.once('exit', r); });
  const waitExit = (ms) => Promise.race([exited, sleep(ms)]);
  try { if (call) call('Browser.close'); } catch {}
  await waitExit(8000);
  if (!done()) { chrome.kill('SIGTERM'); await waitExit(4000); }
  if (!done()) { chrome.kill('SIGKILL'); await waitExit(2000); }
  try { ws?.close(); } catch {}
  if (dir) { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {} }
}
