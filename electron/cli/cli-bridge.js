'use strict';
// Akron's own tools (image, video, memory, Automations, verify_ui…) reach a subscription CLI
// (Claude Code, Codex, Antigravity) through the local tool bridge (electron/tool-bridge.js).
// The app starts it at boot; `akron -p` never did, so on those routes the model searched for
// GenerateImage and found nothing (item 74d, 5 Dec 2026). The CLI now starts its own bridge
// for the run: its own state folder, never the CLIs' global "akron" entries, no computer
// control, and the run's own approval rule.
const fs = require('fs');
const os = require('os');
const path = require('path');

// The bridge's approver is whatever the CLI run passes (its own permission mode). Without one it denies:
// the default is never looser than `ask`, and never bypass.
const denyApprove = async () => false;

async function startCliBridge({ cwd, approve = denyApprove, version } = {}) {
  const bridge = require('../tool-bridge');
  if (bridge._state()) return { bridge, owned: false };
  try { bridge.setPrimaryCopy(false); } catch (_) {}
  const { runTool, toolDefinitions } = require('../tools');
  const home = path.join(process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot'), 'cli-bridge');
  try { fs.mkdirSync(home, { recursive: true }); } catch (_) {}
  // headless: no Electron window here, so verify_ui and the in-app browser tools are not offered.
  const started = await bridge.start({ home, runTool, toolDefinitions, version, cwd, allowComputer: () => false, headless: true });
  if (!started) return null;
  if (typeof approve === 'function') bridge.bindApprover('akron-cli', approve, cwd);
  return { bridge, owned: true };
}

function stopCliBridge(handle) {
  if (!handle || !handle.owned) return;
  try { handle.bridge.unbindApprover('akron-cli'); } catch (_) {}
  try { handle.bridge.stop(); } catch (_) {}
}

module.exports = { startCliBridge, stopCliBridge, denyApprove };
