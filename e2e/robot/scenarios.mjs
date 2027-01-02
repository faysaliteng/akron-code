// Akron robot scenarios. Each one acts like a user and then checks the result
// in a way that does not depend on the agent's own words: accessibility values,
// files on disk, Akron's local API, or another app's on-screen state.
//
// The same scenarios run on macOS, Windows and Linux: roles are written as macOS accessibility roles
// and keys as Mac combos, and e2e/robot/platform.mjs maps both for UI Automation and AT-SPI. Opening the
// app, a deep link or a window close goes through ctx (ctx.launchApp, ctx.openUrl, ctx.closeWindow).
// A scenario that cannot run on an OS says why in skipOn; the reason is printed and reported.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const AI_TIMEOUT = 240000;
// Item 7: the app's data folder is the robot's own (ctx.dataHome, set as AUTOBOT_HOME when the robot starts the
// app), never the owner's real ~/.autobot unless AKRON_E2E_AUTOBOT_HOME names it on purpose.
const autobot = (ctx, ...p) => path.join(ctx.dataHome, ...p);
/** Item 8: a clone folder the robot may remove carries this file; one without it is someone's own work. */
export const ROBOT_CLONE_MARKER = '.akron-robot-clone';
/** Item 10: the exact text the custom tool must print (never a bare number that can appear anywhere on screen). */
export const toolMarker = (ctx) => `ROBOT-TOOL-${ctx.rand}`;
// The website (account server, its dev/test-account.env) lives outside this repository: in the folder named
// by AKRON_WEBSITE, else ../akron-website next to this one.
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const websiteRoot = () => path.resolve(process.env.AKRON_WEBSITE || path.join(REPO_ROOT, '..', 'akron-website'));
export const testAccountFile = () => process.env.AKRON_E2E_ACCOUNT_FILE || path.join(websiteRoot(), 'website', 'app', 'dev', 'test-account.env');
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { return null; } };
const digits = (s) => String(s).replace(/[^\d]/g, '');
/** Removes a clone folder only when the robot made it (its marker is inside); refuses to touch anything else. */
export function removeRobotClone(dest, fsMod = fs) {
  if (!dest || !fsMod.existsSync(dest)) return false;
  if (!fsMod.existsSync(path.join(dest, ROBOT_CLONE_MARKER))) throw new Error(`${dest} exists and was not made by the robot (no ${ROBOT_CLONE_MARKER} inside): refusing to remove it. Move it away first.`);
  fsMod.rmSync(dest, { recursive: true, force: true });
  return true;
}

export const SETTINGS_PANELS = [
  'General', 'Appearance', 'Notifications', 'Shortcuts', 'Models & Accounts', 'Orchestrator & Swarm',
  'Images & Video APIs', 'Memory & Notebooks', 'AGENTS.md', 'Capabilities & Tools', 'Skills & Plugins',
  'MCP Connectors', 'Project & Budget', 'Worktrees', 'Environments', 'Import & Migrate', 'Git accounts',
  'Browser Extension', 'Server & Pairing', 'Voice & Dictation', 'Reverse Engineering', 'Permissions & Privacy',
  'Storage', 'Runtimes & Updates', 'About & License',
];

export const scenarios = [
  {
    name: 'launch',
    title: 'App launches, its local API answers, and a window is on screen',
    async run(ctx) {
      await ctx.step('open the app with the robot\'s own data folder', async () => {
        // A copy that is already running was started with some other data folder (maybe the real one):
        // close it, so the app starts with AUTOBOT_HOME = ctx.dataHome (item 7).
        if (ctx.windows().length > 0 || !(await ctx.appGone())) {
          ctx.quitApp();
          await ctx.waitFor('the running copy to quit', async () => ctx.windows().length === 0 && (await ctx.appGone()), { timeout: 30000 });
        }
        ctx.launchApp();
        await ctx.waitFor('the app window', () => ctx.windows().length > 0, { timeout: 30000 });
        return `${ctx.windows().length} window(s), data folder ${ctx.dataHome}`;
      });
      await ctx.step('local API is healthy', async () => {
        const h = await ctx.waitFor('GET /health ok', () => ctx.health(), { timeout: 30000 });
        return `port ${h.port}, mode ${h.mode}`;
      });
    },
  },
  {
    // Release builds open on the Akron sign-in screen. The robot never uses a real account:
    // it relaunches the app against the local account server (the website's `website/app` `dev:mem`
    // with dev/test-account.env, see websiteRoot) and signs in like a person, through the screen.
    // Without that folder on this machine the scenario is skipped with the reason, not failed.
    name: 'sign-in',
    title: 'Sign-in screen gates the app; signing in opens the Agent view',
    async run(ctx) {
      const onGate = () => ctx.texts().some((t) => /Sign in to Akron Code/.test(t));
      const agentView = () => ctx.exists({ role: 'AXButton', title: 'New chat' });
      await ctx.waitFor('sign-in screen or Agent view', () => onGate() || agentView(), { timeout: 30000 });
      // Item 3: neither outcome below is a pass. "Already signed in" means the gate was never exercised (reported as
      // skipped); a missing account file is a skip on a developer's machine and a failure in CI, where the gate
      // must be proven (set AKRON_E2E_ACCOUNT_OPTIONAL=1 in CI to allow the skip on purpose).
      if (!onGate()) ctx.skip('already signed in: the sign-in gate was not exercised (start the app with an empty data folder to test it)');
      const api = process.env.AKRON_E2E_ACCOUNT_API || 'http://127.0.0.1:8787';
      const credFile = testAccountFile();
      if (!fs.existsSync(credFile)) ctx.skip(`no test account file: the website folder is not on this machine (set AKRON_WEBSITE or AKRON_E2E_ACCOUNT_FILE); looked for ${credFile}`, { requiredInCI: process.env.AKRON_E2E_ACCOUNT_OPTIONAL !== '1' });
      const cred = Object.fromEntries(fs.readFileSync(credFile, 'utf8').split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
      await ctx.step('the app does nothing else while signed out', async () => {
        if (agentView()) throw new Error('Agent view reachable without signing in');
        return 'only the sign-in screen is shown';
      });
      await ctx.step('relaunch against the local account server', async () => {
        const ok = await fetch(api + '/healthz').then((r) => r.ok).catch(() => false);
        if (!ok) throw new Error(`local account server not running at ${api} (cd ${path.join(websiteRoot(), 'website', 'app')} && node --env-file=dev/test-account.env dev/mem-server.mjs)`);
        ctx.quitApp();
        // Item 9: wait for the process to be gone (its local API down), not a fixed pause after the windows close.
        await ctx.waitFor('the app to quit', async () => ctx.windows().length === 0 && (await ctx.appGone()), { timeout: 20000 });
        ctx.launchApp({ AKRON_ACCOUNT_API: api });
        await ctx.waitFor('the sign-in screen', onGate, { timeout: 30000 });
      });
      await ctx.step('type email and password, press Sign in', async () => {
        ctx.activate();
        ctx.click({ role: 'AXTextField', contains: 'Email' });
        await ctx.sleep(200); ctx.type(cred.DEV_TEST_EMAIL); await ctx.sleep(200);
        // Password fields block synthetic typing (macOS Secure Input): set it via Accessibility.
        ctx.setValue({ role: 'AXTextField', subrole: 'AXSecureTextField' }, cred.DEV_TEST_PASSWORD);
        await ctx.sleep(300);
        ctx.click({ role: 'AXButton', title: 'Sign in' });
        await ctx.waitFor('the Agent view after sign-in', agentView, { timeout: 30000 });
        return 'signed in';
      });
    },
  },
  {
    name: 'new-chat',
    title: 'New chat opens an empty conversation',
    async run(ctx) {
      await ctx.step('click New chat', async () => { await ctx.newChat(); });
      await ctx.step('greeting and empty composer are shown', async () => {
        await ctx.waitForText(/What can I do for you/);
        const box = ctx.find({ role: 'AXTextArea' }).matches[0];
        // Only the placeholder ("Ask anything…") may be there, no typed text.
        const typed = box.label.split(' | ').filter((p) => p && !/^Ask anything/.test(p));
        if (typed.length) throw new Error(`composer is not empty: ${typed.join(' / ')}`);
      });
    },
  },
  {
    name: 'plan-build',
    title: 'Plan / Build pill switches modes when clicked',
    async run(ctx) {
      await ctx.newChat();
      const state = (name) => (ctx.find({ role: 'AXRadioButton', contains: name }).matches[0] || {}).label || '';
      await ctx.step('click Plan', async () => {
        ctx.click({ role: 'AXRadioButton', contains: 'Plan' });
        await ctx.waitFor('Plan selected', () => /\| 1$/.test(state('Plan')));
        return state('Plan');
      });
      await ctx.step('click Build', async () => {
        ctx.click({ role: 'AXRadioButton', contains: 'Build' });
        await ctx.waitFor('Build selected', () => /\| 1$/.test(state('Build')));
        return state('Build');
      });
    },
  },
  {
    name: 'plus-menu',
    title: 'The + menu lists its actions, and Actions opens the command list',
    async run(ctx) {
      await ctx.newChat();
      await ctx.step('open the + menu', async () => {
        ctx.click({ role: 'AXPopUpButton', contains: 'Add Context' });
        await ctx.waitFor('menu items', () => ctx.exists({ role: 'AXMenuItem', contains: 'Add files or photos' }));
        const items = ctx.find({ role: 'AXMenuItem', all: true }).matches.map((m) => m.label.split(' | ')[0]);
        for (const want of ['Folder', 'Actions', 'Browser']) if (!items.some((i) => i.includes(want))) throw new Error(`missing "${want}" in ${items.join(', ')}`);
        return items.join(', ');
      });
      await ctx.step('Actions opens the slash command list', async () => {
        ctx.click({ role: 'AXMenuItem', contains: 'Actions' });
        await ctx.waitForText(/Toggle plan mode/);
      });
    },
    async cleanup(ctx) { ctx.key('escape'); ctx.key('escape'); await ctx.newChat().catch(() => {}); },
  },
  {
    name: 'deep-links',
    title: 'akron:// and helio:// links open the right screen',
    async run(ctx) {
      await ctx.step('akron://search opens Search', async () => {
        ctx.openUrl('akron://search');
        await ctx.waitFor('the Search screen', () => ctx.exists({ role: 'AXButton', contains: 'Instant Search' }));
      });
      await ctx.step('helio://settings opens Settings', async () => {
        ctx.openUrl('helio://settings');
        await ctx.waitFor('Settings', () => ctx.exists({ role: 'AXButton', contains: 'Back to app' }));
      });
    },
    async cleanup(ctx) { await ctx.closeSettings(); },
  },
  {
    name: 'settings-panels',
    title: `Every Settings panel opens (${SETTINGS_PANELS.length} panels)`,
    async run(ctx) {
      await ctx.openSettings();
      for (const panel of SETTINGS_PANELS) {
        await ctx.step(panel, async () => {
          ctx.click({ role: 'AXTextField', contains: 'Search settings' });
          ctx.key('cmd+a');
          ctx.type(panel);
          await ctx.sleep(350);
          // The sidebar entry, not a same-named button elsewhere (e.g. the Notifications bell).
          const win = ctx.windows()[0];
          const btn = ctx.find({ role: 'AXButton', contains: panel, all: true }).matches.find((m) => m.x < win.x + 300 && m.y > win.y + 100);
          if (!btn) throw new Error(`no sidebar entry for "${panel}"`);
          ctx.clickAt(btn);
          await ctx.waitFor(`the "${panel}" heading`, () => ctx.find({ role: 'AXHeading', contains: panel }).matches.length > 0, { timeout: 15000 });
        });
      }
    },
    async cleanup(ctx) {
      if (ctx.exists({ role: 'AXTextField', contains: 'Search settings' })) { ctx.click({ role: 'AXTextField', contains: 'Search settings' }); ctx.key('cmd+a'); ctx.key('delete'); }
      await ctx.closeSettings();
    },
  },
  {
    // Roadmap Phase 2 (full keyboard navigation): the everyday path with keys only. After the app is
    // brought to the front, nothing is clicked: the command palette (cmd+K) reaches each place, focus
    // moves into what opens, arrow keys move inside it and Escape closes it.
    name: 'keyboard-only',
    ai: true, // it sends one real chat message (the reply is not waited for)
    title: 'Keyboard only: send a chat, open the model picker, open Settings, switch a section, close',
    async run(ctx) {
      const tag = `KEYS-${ctx.rand}`;
      const palette = async (command) => {
        ctx.key('cmd+k');
        await ctx.waitFor('the command palette', () => ctx.exists({ role: 'AXTextField', contains: 'Type a command' }));
        ctx.type(command);
        await ctx.sleep(250);
        ctx.key('return');
      };
      const composerText = () => ((ctx.find({ role: 'AXTextArea' }).matches[0] || {}).label || '').split(' | ').filter((p) => p && !/^Ask anything/.test(p)).join(' ');
      const headings = () => ctx.find({ role: 'AXHeading', all: true }).matches.map((m) => m.label.split(' | ')[0]).join(' / ');
      ctx.activate();
      ctx.key('escape');
      await ctx.step('cmd+K → "New chat" opens an empty chat with the caret in the message box', async () => {
        await palette('New chat');
        await ctx.waitFor('an empty message box', () => ctx.exists({ role: 'AXTextArea' }) && !composerText());
        await ctx.sleep(300);
      });
      await ctx.step('type a message and press Return: it is sent', async () => {
        ctx.type(`Keyboard check ${tag}: reply with OK.`);
        await ctx.sleep(300);
        ctx.key('return');
        await ctx.waitFor('the message in the chat and an empty message box', () => !composerText().includes(tag) && ctx.texts().some((t) => t.includes(tag)), { timeout: 15000 });
      });
      await ctx.step('cmd+K → "Choose model" opens the model picker; Escape closes it', async () => {
        await palette('Choose model');
        await ctx.waitFor('the model picker search box', () => ctx.exists({ role: 'AXTextField', contains: 'Search models' }));
        ctx.key('escape');
        await ctx.waitFor('the model picker to close', () => !ctx.exists({ role: 'AXTextField', contains: 'Search models' }));
      });
      await ctx.step('cmd+K → "Settings" opens Settings', async () => {
        await palette('Settings');
        await ctx.waitFor('Settings', () => ctx.exists({ role: 'AXButton', contains: 'Back to app' }));
      });
      await ctx.step('Down arrow opens the next Settings section', async () => {
        await ctx.sleep(400); // focus lands on the current section in the list
        const before = headings();
        ctx.key('down');
        await ctx.waitFor('a different section heading', () => headings() !== before, { timeout: 8000 });
        return `${before} → ${headings()}`;
      });
      await ctx.step('Escape closes Settings', async () => {
        ctx.key('escape');
        await ctx.waitFor('Settings to close', () => !ctx.exists({ role: 'AXButton', contains: 'Back to app' }));
      });
    },
    async cleanup(ctx) { ctx.key('escape'); await ctx.closeSettings(); },
  },
  {
    name: 'split-view',
    title: 'A conversation opens in split view (two windows side by side)',
    async run(ctx) {
      ctx.activate();
      await ctx.closeSettings();
      await ctx.step('conversation options → Open in split view', async () => {
        ctx.click({ role: 'AXButton', contains: 'Conversation options', nth: 0 });
        await ctx.waitFor('menu entry', () => ctx.exists({ role: 'AXMenuItem', contains: 'Open in split view' }));
        ctx.splitBefore = ctx.windows().map((x) => x.id);
        ctx.click({ role: 'AXMenuItem', contains: 'Open in split view' });
        await ctx.waitFor('a second window', () => ctx.windows().length >= 2, { timeout: 15000 });
        const w = ctx.windows();
        return w.map((x) => `${x.w}x${x.h}@${x.x}`).join(' + ');
      });
    },
    async cleanup(ctx) {
      const wins = ctx.windows();
      if (wins.length >= 2) {
        // Close the window the split opened (it may sit left or right of the main one).
        const before = new Set(ctx.splitBefore || []);
        const added = wins.find((w) => !before.has(w.id)) || wins.slice().sort((a, b) => a.w - b.w)[0];
        ctx.closeWindow(added);
      }
    },
  },
  {
    name: 'ai-reply',
    ai: true,
    title: 'A chat message gets a real model reply',
    async run(ctx) {
      const token = `ROBOT-OK-${ctx.rand}`;
      await ctx.newChat();
      await ctx.step('send a message', async () => { await ctx.send(`Reply with exactly this text and nothing else: ${token}`); });
      await ctx.step('the reply contains the token', async () => {
        const hits = await ctx.waitFor('the token twice (question + answer)', () => {
          const n = ctx.texts().filter((t) => t.includes(token)).length;
          return n >= 2 ? n : null;
        }, { timeout: AI_TIMEOUT, every: 2000 });
        return `${hits} matches`;
      });
    },
  },
  {
    name: 'memory',
    ai: true,
    title: 'Long-term memory: add and delete (checked in the data folder\'s memory.json)',
    async run(ctx) {
      ctx.requireOwnHome('the memory scenario');
      const code = `ROBOT-MEM-${ctx.rand}`;
      const has = () => JSON.stringify(readJson(autobot(ctx, 'memory.json')) || {}).includes(code);
      await ctx.newChat();
      await ctx.step('ask Akron to remember', async () => {
        await ctx.send(`Save this to my Akron long-term memory with memory_add: "Robot codeword is ${code}". Then confirm.`);
        await ctx.waitFor('the entry in memory.json', has, { timeout: AI_TIMEOUT, every: 2000 });
      });
      await ctx.step('ask Akron to forget', async () => {
        await ctx.send(`Delete the memory that contains ${code} from my Akron memory with memory_delete, then confirm.`);
        await ctx.waitFor('the entry gone from memory.json', () => !has(), { timeout: AI_TIMEOUT, every: 2000 });
      });
    },
  },
  {
    name: 'custom-tool',
    ai: true,
    title: 'Akron creates its own tool and runs it (6 × 7, printed with a one-off marker)',
    async run(ctx) {
      ctx.requireOwnHome('the custom-tool scenario');
      const name = `robot_mul_${ctx.rand.toLowerCase()}`;
      const file = autobot(ctx, 'custom-tools', `${name}.json`);
      const marker = toolMarker(ctx);
      ctx._toolFile = file;
      await ctx.newChat();
      await ctx.step('ask for a new tool', async () => {
        await ctx.send(`Use CreateCustomTool to make a bash tool named ${name} whose script is: echo "${marker}=$((a * b))". Then run it with a=6 b=7 and tell me the exact output.`);
        await ctx.waitFor('the tool file on disk', () => fs.existsSync(file), { timeout: AI_TIMEOUT, every: 2000 });
        const spec = readJson(file);
        if (spec.runtime !== 'bash') throw new Error(`runtime is ${spec.runtime}, expected bash`);
        return `runtime ${spec.runtime}`;
      });
      await ctx.step('the tool ran and printed the marker with 42', async () => {
        // Item 10: a bare "42" appears in timestamps, counters and the question itself; only the tool prints this.
        const want = `${marker}=42`;
        await ctx.waitFor(`"${want}" in the reply`, () => ctx.texts().some((t) => t.includes(want)), { timeout: AI_TIMEOUT, every: 2000 });
      });
    },
    async cleanup(ctx) { try { fs.unlinkSync(ctx._toolFile); } catch (_) {} },
  },
  {
    name: 'computer-use',
    ai: true,
    shotApp: 'com.apple.calculator',
    // The check reads macOS Calculator's own display. Akron's Computer Use on Windows and Linux arrives with
    // Phase 3 (UI Automation / AT-SPI helper, docs/ROADMAP-10.md); the scenario gets a calc.exe / gnome-calculator
    // variant then.
    skipOn: {
      win32: 'reads macOS Calculator; Windows Computer Use (UI Automation helper) is Phase 3',
      linux: 'reads macOS Calculator; Linux Computer Use (AT-SPI helper) is Phase 3',
    },
    title: 'Computer Use: Akron works Calculator (1234 × 5678 − 19753 + 4321 = 6,991,220)',
    async run(ctx) {
      spawnSync('/usr/bin/osascript', ['-e', 'quit app "Calculator"']);
      await ctx.sleep(1000);
      await ctx.newChat();
      await ctx.step('ask Akron to use the computer', async () => {
        await ctx.send('Use my computer: open the Calculator app, clear it, and compute 1234 × 5678 − 19753 + 4321 by pressing the Calculator\'s own buttons. Then tell me exactly what the display shows.');
      });
      await ctx.step('Calculator itself shows 6,991,220', async () => {
        const shown = await ctx.waitFor('6991220 on the Calculator display', () => {
          if (!ctx.windows('com.apple.calculator').length) return null;
          return ctx.texts('com.apple.calculator', 50).find((t) => digits(t).endsWith('6991220') && !/[×+−-]/.test(t.split(' | ')[0]));
        }, { timeout: AI_TIMEOUT, every: 3000 });
        return `display: ${shown}`;
      });
    },
    async cleanup(ctx) {
      // Akron shrinks to a small "Using your computer" window during Computer Use and grows back
      // 60 s after the last action; wait for the full window before the next scenario.
      ctx.activate();
      // The scenario passes as soon as Calculator shows the result, but the agent may still be
      // finishing its reply; the compact window is wider than 600 pt, so wait for its label to go.
      await ctx.waitFor('Akron back at full size', () => !ctx.texts().some((t) => /Using your computer/.test(t)) && ctx.windows().some((w) => w.w >= 900), { timeout: 180000, every: 3000 }).catch(() => {});
    },
  },
  {
    name: 'image',
    ai: true,
    title: 'Image generation writes a real image to the media cache',
    async run(ctx) {
      ctx.requireOwnHome('the image scenario');
      const start = Date.now();
      const fresh = (exts) => () => {
        const dir = autobot(ctx, 'media-cache');
        return (fs.existsSync(dir) ? fs.readdirSync(dir) : []).find((f) => exts.test(f) && fs.statSync(path.join(dir, f)).mtimeMs > start);
      };
      await ctx.newChat();
      await ctx.step('ask for an image', async () => { await ctx.send('Generate an image with GenerateImage: a small green cactus in a terracotta pot, studio light.'); });
      await ctx.step('a new image file exists', async () => ctx.waitFor('a new png/jpg/webp', fresh(/\.(png|jpe?g|webp)$/i), { timeout: AI_TIMEOUT, every: 3000 }));
    },
  },
  {
    name: 'video',
    ai: true,
    title: 'Video generation writes a real video to the media cache',
    async run(ctx) {
      ctx.requireOwnHome('the video scenario');
      const start = Date.now();
      await ctx.newChat();
      await ctx.step('ask for a video', async () => { await ctx.send("Generate a short video with Akron's GenerateVideo tool: a red ball bouncing on a wooden floor, 4 seconds."); });
      await ctx.step('a new video file exists', async () => ctx.waitFor('a new mp4/webm/mov', () => {
        const dir = autobot(ctx, 'media-cache');
        return (fs.existsSync(dir) ? fs.readdirSync(dir) : []).find((f) => /\.(mp4|webm|mov)$/i.test(f) && fs.statSync(path.join(dir, f)).mtimeMs > start);
      }, { timeout: 480000, every: 4000 }));
    },
  },
  {
    name: 'git-clone',
    title: 'IDE › Source Control › Clone Repository clones a public repo',
    async run(ctx) {
      // The app clones into its own default folder; the robot only ever removes a copy it made (item 8).
      const dest = path.join(ctx.home, 'Akron Bot', 'Hello-World');
      ctx._clone = dest;
      removeRobotClone(dest);
      await ctx.step('open the IDE and Source Control', async () => {
        await ctx.newChat();
        ctx.click({ role: 'AXButton', title: 'IDE' });
        await ctx.waitFor('Source Control', () => ctx.exists({ role: 'AXButton', contains: 'Source Control (Git)' }));
        // The activity-bar button toggles the panel: only click it when the panel is closed. Item 9: decide once
        // the IDE has finished rendering (the panel state stays the same for a moment), not after a fixed pause.
        const panelOpen = () => ctx.exists({ role: 'AXButton', contains: 'Clone Repository' }) || ctx.exists({ role: 'AXButton', contains: 'Initialize Repository' }) || ctx.exists({ role: 'AXButton', contains: 'Commit' });
        const open = await ctx.waitSettled('the Source Control panel state', panelOpen, { timeout: 15000 });
        if (!open) ctx.click({ role: 'AXButton', contains: 'Source Control (Git)' });
        await ctx.waitFor('the Source Control panel', panelOpen, { timeout: 10000 });
        if (!ctx.exists({ role: 'AXButton', contains: 'Clone Repository' })) throw new Error('this workspace is already a Git repository, so Clone is not offered — start from a new chat');
      });
      await ctx.step('clone octocat/Hello-World', async () => {
        await ctx.waitFor('Clone Repository', () => ctx.exists({ role: 'AXButton', contains: 'Clone Repository' }));
        ctx.click({ role: 'AXButton', contains: 'Clone Repository' });
        await ctx.waitFor('the URL field', () => ctx.find({ role: 'AXTextField' }).matches.some((m) => m.w > 300));
        const field = ctx.find({ role: 'AXTextField', all: true }).matches.find((m) => m.w > 300 && !/Host|Token|Terminal/.test(m.label));
        ctx.clickXY(field.x + 40, field.y + field.h / 2);
        ctx.type('octocat/Hello-World');
        ctx.key('return');
        await ctx.waitFor('a .git folder on disk', () => fs.existsSync(path.join(dest, '.git')), { timeout: 90000, every: 1000 });
        fs.writeFileSync(path.join(dest, ROBOT_CLONE_MARKER), `made by the Akron robot ${new Date().toISOString()}\n`);
        return dest;
      });
    },
    async cleanup(ctx) {
      removeRobotClone(ctx._clone);
      ctx.key('escape');
      if (ctx.exists({ role: 'AXButton', title: 'Agent' })) ctx.click({ role: 'AXButton', title: 'Agent' });
    },
  },
  {
    name: 'ide-terminal-agent',
    ai: true,
    title: 'IDE: terminal profiles menu, Themes, and the agent sees a failed terminal command',
    async run(ctx) {
      const missing = `akron-robot-missing-${ctx.rand}`;
      await ctx.step('open the IDE', async () => {
        await ctx.newChat();
        ctx.click({ role: 'AXButton', title: 'IDE' });
        await ctx.waitFor('the IDE', () => ctx.exists({ role: 'AXButton', contains: 'Source Control (Git)' }));
        // The bottom panel may be closed in this folder's saved layout: open it with its activity-bar button.
        // Item 9: wait for the IDE to finish rendering, then for the terminal after each click, no fixed pauses.
        const terminalShown = () => ctx.exists({ contains: 'New terminal with' });
        let shown = await ctx.waitSettled('the IDE layout', terminalShown, { timeout: 15000 });
        for (let i = 0; i < 2 && !shown; i++) {
          ctx.click({ role: 'AXButton', contains: 'Toggle Terminal / Problems' });
          shown = await ctx.waitFor('the terminal', terminalShown, { timeout: 5000 }).catch(() => false);
        }
        await ctx.waitFor('the terminal', terminalShown, { timeout: 10000 });
      });
      await ctx.step('the shell profiles menu opens fully (not clipped) and closes on Esc', async () => {
        ctx.click({ contains: 'New terminal with' });
        await ctx.waitFor('Split terminal in the menu', () => ctx.exists({ role: 'AXMenuItem', contains: 'Split terminal' }), { timeout: 15000 });
        const item = ctx.find({ role: 'AXMenuItem', contains: 'Split terminal' }).matches[0];
        if (!item || item.h < 12) throw new Error('the menu item is clipped (height ' + (item && item.h) + ')');
        // An accessibility press does not always make the window key, so the first Esc can land elsewhere.
        for (let i = 0; i < 3 && ctx.exists({ role: 'AXMenuItem', contains: 'Split terminal' }); i++) { ctx.key('escape'); await ctx.sleep(700); }
        await ctx.waitFor('the menu closed', () => !ctx.exists({ role: 'AXMenuItem', contains: 'Split terminal' }), { timeout: 5000 });
      });
      await ctx.step('IDE › Themes shows the colour theme picker', async () => {
        ctx.click({ role: 'AXButton', contains: 'Themes (colour' });
        await ctx.waitFor('Color Theme', () => ctx.texts().some((t) => /Color Theme/.test(t)), { timeout: 15000 });
        ctx.click({ role: 'AXButton', contains: 'Themes (colour' });
      });
      await ctx.step('run a failing command in the terminal', async () => {
        // Click inside the terminal region (xterm's own input is not in the accessibility tree).
        const term = ctx.find({ role: 'AXGroup', contains: 'Terminal', all: true }).matches.find((m) => m.w > 200 && m.h > 60);
        if (!term) throw new Error('the terminal region is not on screen');
        ctx.clickXY(term.x + term.w / 2, term.y + term.h - 15);
        await ctx.sleep(400);
        ctx.type(`ls ${missing}`);
        ctx.key('return');
        await ctx.sleep(2500); // the IDE snapshot reaches the agent within 1.5 s
      });
      await ctx.step('the agent names the failed command without being told', async () => {
        // The terminal's own text already shows the path: count it first, then wait for the reply to add one more.
        const count = () => ctx.texts().filter((t) => t.includes(missing)).length;
        const before = count();
        ctx.click({ role: 'AXTextArea', contains: 'Ask anything' });
        await ctx.sleep(200);
        ctx.type('Which command just failed in my terminal? Reply with only the command.');
        ctx.key('return');
        const n = await ctx.waitFor('the reply naming the command', () => (count() > before ? count() : null), { timeout: AI_TIMEOUT, every: 2000 });
        return `${n - before} new mention(s) in the reply`;
      });
    },
    async cleanup(ctx) {
      ctx.key('escape');
      if (ctx.exists({ role: 'AXButton', title: 'Agent' })) ctx.click({ role: 'AXButton', title: 'Agent' });
    },
  },
];
