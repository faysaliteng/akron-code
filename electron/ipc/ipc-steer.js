'use strict';
// Item 81: a note typed into one agent's terminal (src/components/chat/AgentTerminals.jsx) reaches
// that agent only: the chat's own agent takes it like a message sent while it works; a Swarm worker
// (by its id) or the Supervisor through the team's note hub (electron/swarm.js, steer-receipts.js).
module.exports = function registerSteerIpc({ ipcMain, runs }) {
  ipcMain.handle('autobot:steerAgent', async (event, runId, agent, steeringNote) => {
    const entry = runs.get(runId);
    if (!entry || !entry.pauseCtrl) return { ok: false, error: 'This chat is not working right now.' };
    const note = String(steeringNote || '').trim().slice(0, 4000);
    if (!note) return { ok: false, error: 'Type a note first.' };
    const to = String(agent || '').trim().slice(0, 120);
    if (!to || to === 'main') {
      require('../tiny-dataset').noteSteer(entry, note);
      entry.pauseCtrl.resume(note, true);
      if (entry.send) entry.send({ type: 'paused', paused: false, steeringNote: note });
      if (entry.busy) { try { entry.busy.reply(note); } catch (_) {} } // owner, 7 Dec: a note during a long step gets an answer at once
      return { ok: true, to: 'main' };
    }
    if (typeof entry.pauseCtrl.steerTo !== 'function' || !entry.pauseCtrl.steerTo(to, note)) return { ok: false, error: 'This agent is not taking notes now.' };
    if (entry.busy) { try { entry.busy.reply(note, { member: true }); } catch (_) {} } // a note to one team member is answered at once too
    return { ok: true, to };
  });
  // Owner, 7 Dec 2026: "i typed update?" with a plain Enter while it worked, and it was only queued.
  // A status question is answered at once (and not queued); any other queued message gets an answer too.
  ipcMain.handle('autobot:busyNote', async (event, runId, note) => {
    const entry = runs.get(runId);
    const text = String(note || '').trim().slice(0, 4000);
    if (!entry || !entry.busy || !text) return { ok: false, status: false };
    const status = require('../busy-reply').isStatusQuestion(text);
    if (status && entry.send) entry.send({ type: 'statusAsk', text });
    const answer = entry.busy.reply(text, status ? { answerOnly: true } : { queued: true });
    return { ok: Boolean(answer), status: status && Boolean(answer) };
  });
};
