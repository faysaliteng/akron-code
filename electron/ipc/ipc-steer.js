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
      entry.pauseCtrl.resume(note);
      if (entry.send) entry.send({ type: 'paused', paused: false, steeringNote: note });
      return { ok: true, to: 'main' };
    }
    if (typeof entry.pauseCtrl.steerTo !== 'function' || !entry.pauseCtrl.steerTo(to, note)) return { ok: false, error: 'This agent is not taking notes now.' };
    return { ok: true, to };
  });
};
