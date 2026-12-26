'use strict';
// Plan item 46j: desktop Record & Replay (Customizations › Installed › Skills › "Record desktop workflow").
// Recording and replay both wait for Akron's own "Allow Computer Use?" card first
// (bridge-approval.ensureComputerGrant): recording reads the screen's accessibility
// tree (access), replay clicks and types (full control). Secrets typed at replay stay
// in this call's memory only.
const ds = require('../desktop-skills');
const recorderMod = require('../desktop-recorder');
const { replayByName } = require('../desktop-skill-tools');

function register({ ipcMain, electron, computer, computeruse, pendingComputerUseRef, broadcast, store }) {
  const send = (evt) => { try { broadcast(evt); } catch (_) {} };
  const recorder = recorderMod.createRecorder({ computer, electron, onChange: (state) => send({ type: 'desktopRecorder', state }) });
  const autoApprove = () => { try { return !!store.getFeatures().autoApproveAgentTools; } catch (_) { return false; } };
  const grant = (tool) => require('../bridge-approval').ensureComputerGrant({ computeruse, computer, pendingComputerUseRef, send, autoApprove }, tool, {});
  const refreshSkills = () => { try { store.invalidateSkillsCache(); } catch (_) {} };
  const err = (e) => ({ ok: false, error: String((e && e.message) || e) });
  let running = null;

  ipcMain.handle('autobot:desktopRec', async (_e, op, payload) => {
    try {
      if (op === 'status') return { ok: true, state: recorder.status() };
      if (op === 'start') {
        if (process.platform !== 'darwin') return { ok: false, error: ds.MAC_ONLY, state: recorder.status() };
        if (!(await grant('computer_desktop_record'))) return { ok: false, error: 'Recording needs Computer Use access. You did not allow it.' };
        return recorder.start();
      }
      if (op === 'stop') return recorder.stop();
      if (op === 'removeLast') return recorder.removeLast();
      if (op === 'clear') return recorder.clear();
      if (op === 'addManual') return recorder.addManual(payload || {});
      // The button fallback for a shortcut another app has taken: wait, then read the app under the pointer.
      if (op === 'captureIn') {
        const ms = Math.max(1000, Math.min(Number(payload && payload.delayMs) || 3000, 6000));
        await new Promise((r) => setTimeout(r, ms));
        return await recorder.capture(String((payload && payload.action) || 'click'));
      }
      return { ok: false, error: `Unknown recorder action "${op}".` };
    } catch (e) { return err(e); }
  });

  ipcMain.handle('autobot:desktopSkills', async (_e, op, payload) => {
    const p = payload || {};
    try {
      if (op === 'list') return { ok: true, platform: process.platform, macOnly: process.platform !== 'darwin', skills: ds.listDesktopSkills() };
      if (op === 'load') {
        const skill = ds.loadDesktopSkill(p.name);
        return skill ? { ok: true, skill } : { ok: false, error: `No desktop workflow called "${p.name}".` };
      }
      // Plain words for each step as the review screen edits them; nothing is written.
      if (op === 'preview') {
        const words = [];
        const errors = [];
        (Array.isArray(p.steps) ? p.steps : []).forEach((s, i) => {
          try { words.push(ds.describeStep(ds.normalizeStep(s))); } catch (e) { words.push(''); errors.push(`Step ${i + 1}: ${e.message}`); }
        });
        let params = [];
        try { params = ds.paramNames(ds.normalizeSteps(p.steps)); } catch (_) {}
        return { ok: !errors.length, words, errors, params, slug: ds.slugify(p.title) };
      }
      if (op === 'save') {
        const r = ds.saveDesktopSkill({ title: p.title, description: p.description, steps: p.steps }, { overwrite: !!p.overwrite, previousName: p.previousName || '' });
        if (r.ok) refreshSkills();
        return r.ok ? { ok: true, name: r.name, file: r.file } : r;
      }
      if (op === 'delete') {
        const r = ds.deleteDesktopSkill(p.name);
        if (r.ok) refreshSkills();
        return r;
      }
      if (op === 'stopRun') {
        if (running) running.abort();
        return { ok: true };
      }
      if (op === 'run') {
        if (process.platform !== 'darwin') return { ok: false, error: ds.MAC_ONLY };
        if (running) return { ok: false, error: 'A workflow is already replaying.' };
        const skill = ds.loadDesktopSkill(p.name);
        if (!skill) return { ok: false, error: `No desktop workflow called "${p.name}".` };
        const plan = ds.planReplay(skill, { params: p.params || {} });
        if (!plan.ok) return plan;
        const secrets = p.secrets && typeof p.secrets === 'object' ? p.secrets : {};
        const missingSecret = plan.secretSteps.find((s) => !secrets[s.id]);
        if (missingSecret) return { ok: false, needsSecret: missingSecret.id, error: `Step ${missingSecret.index + 1} types a secret: fill it in before running.` };
        // Hunt 53 fix: `running` is taken before the approval card is awaited, so a second Run during the card is
        // refused instead of a second replay clicking and typing on the desktop at the same time.
        const ac = new AbortController();
        running = ac;
        try {
          if (!(await grant('computer_replay_desktop_skill'))) return { ok: false, error: 'Replay needs Computer Use full control. You did not allow it.' };
          if (ac.signal.aborted) return { ok: false, error: 'The replay was stopped before it started.' };
          const r = await replayByName({ name: p.name, params: p.params || {} }, {
            computer,
            signal: ac.signal,
            secretFor: (op2) => secrets[op2.step.id] || null,
            onProgress: (pr) => send({ type: 'desktopReplay', name: skill.name, ...pr }),
          });
          send({ type: 'desktopReplay', name: skill.name, done: true, ok: !!r.ok, error: r.error || '' });
          return r;
        } finally {
          running = null;
          for (const k of Object.keys(secrets)) secrets[k] = '';
        }
      }
      return { ok: false, error: `Unknown desktop skills action "${op}".` };
    } catch (e) { return err(e); }
  });

  // Voice: typing by voice, answers read aloud, the talk and the standby (Settings → Voice & Dictation).
  let voice = null;
  try { voice = require('./ipc-voice').register({ ipcMain, electron, broadcast }); } catch (e) { console.error('voice ipc failed:', e && e.message); }

  // SwoopDive, the live computer agent (Settings → Permissions & Privacy). What it says goes through the same voice.
  try { require('./ipc-swoopdive').register({ ipcMain, electron, computer, computeruse, pendingComputerUseRef, broadcast, store, speaker: voice && voice.speaker }); } catch (e) { console.error('swoopdive ipc failed:', e && e.message); }

  return { recorder };
}

module.exports = { register };
