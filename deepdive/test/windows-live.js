'use strict';
/**
 * Deepdive on a real Windows desktop: every part of the Windows helper against real apps, then whole jobs through the
 * MCP tools. It takes over the mouse and keyboard, so it is no unit test: CI runs it on a Windows machine
 * (.github/workflows/windows.yml), or run it by hand: node test/windows-live.js [folder for the pictures]
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { createWinNative } = require('../src/native');
const { scriptPath, spawnWin, powershell } = require('../src/win-helper');
const { createMonitor } = require('../src/monitor');
const { createBadge } = require('../src/badge');
const { askWithDialog } = require('../src/dialog');
const { buildSnapshot } = require('../src/ax-snapshot');
const { createDeepdiveTools } = require('../src/mcp');

if (process.platform !== 'win32') { console.error('This check needs Windows.'); process.exit(2); }
const OUT = path.resolve(process.argv[2] || 'windows-pictures'); fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = []; let shot = 0; let tools = null;
const native = createWinNative();
const save = (name, f) => { if (f && f.jpeg) fs.writeFileSync(path.join(OUT, `${String(++shot).padStart(2, '0')}-${name}.jpg`), Buffer.from(f.jpeg, 'base64')); };
async function check(name, fn) {
  const t = Date.now();
  try { const note = await fn(); results.push([true, name]); console.log(`ok   ${name} (${Date.now() - t} ms)${note ? `: ${note}` : ''}`); }
  catch (e) { results.push([false, name]); console.log(`FAIL ${name} (${Date.now() - t} ms): ${(e && e.message) || e}`); try { await native.watchStart({}); save(`failed-${name.replace(/\W+/g, '-').slice(0, 40)}`, await native.frame({ quality: 0.6 })); } catch (_) {} if (tools) { try { await tools.call('deepdive_stop', {}); } catch (_) {} } }
}
const must = (ok, why) => { if (!ok) throw new Error(why); };
async function until(fn, ms, why) { const t = Date.now(); let last; while (Date.now() - t < ms) { last = await fn(); if (last) return last; await sleep(80); } throw new Error(why); }
const view = async (app) => buildSnapshot(await native.tree({ app }), {});
const words = (s) => s.elements.map((e) => `${e.label} ${e.value}`).join(' | ');
/** A program of this test's own, in PowerShell (5.1): the user, or a window with a password field. */
const ps = (code, wait = true, hidden = true) => { const c = spawn(powershell(), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', code], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: hidden }); let out = ''; c.stdout.on('data', (d) => { out += d; }); return wait ? new Promise((r) => c.on('close', () => r(out))) : c; };
/** The screen as a person sees it, with the mouse pointer and with what stays out of captures left out. */
const person = (name) => ps(`Add-Type -AssemblyName System.Windows.Forms,System.Drawing; Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public class C{[StructLayout(LayoutKind.Sequential)]public struct I{public int s;public int f;public IntPtr h;public int x;public int y;}[DllImport("user32.dll")]public static extern bool GetCursorInfo(ref I i);[DllImport("user32.dll")]public static extern bool DrawIconEx(IntPtr d,int x,int y,IntPtr h,int w,int g,int s,IntPtr b,int f);}'; $b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $m=New-Object System.Drawing.Bitmap $b.Width,$b.Height; $g=[System.Drawing.Graphics]::FromImage($m); $g.CopyFromScreen(0,0,0,0,$b.Size); $i=New-Object C+I; $i.s=[Runtime.InteropServices.Marshal]::SizeOf([type][C+I]); [void][C]::GetCursorInfo([ref]$i); $d=$g.GetHdc(); [void][C]::DrawIconEx($d,$i.x-4,$i.y-4,$i.h,0,0,0,[IntPtr]::Zero,3); $g.ReleaseHdc($d); $m.Save('${path.join(OUT, `${name}.png`).replace(/'/g, "''")}'); $k=New-Object System.Drawing.Bitmap 48,48; $q=[System.Drawing.Graphics]::FromImage($k); $d=$q.GetHdc(); [void][C]::DrawIconEx($d,2,2,$i.h,0,0,0,[IntPtr]::Zero,3); $q.ReleaseHdc($d); $n=0; for($x=0;$x -lt 48;$x++){for($y=0;$y -lt 48;$y++){ $c=$k.GetPixel($x,$y); if($c.G -gt $c.R+50){$n++} }}; Write-Output $n`).then((o) => Number(o.trim()));

(async () => {
  console.log(`node ${process.version} ${process.arch}, ${require('os').version()} ${require('os').release()}`);
  await check('the helper starts', async () => { const t = Date.now(); const r = await native.ping(); must(r, 'no answer'); return `${JSON.stringify(r)} after ${Date.now() - t} ms`; });
  await check('the screen stream starts', async () => { const w = await native.watchStart({ fps: 15 }); must(w.width > 300, JSON.stringify(w)); const t = Date.now(); const f = await native.frame({ quality: 0.7 }); const first = Date.now() - t; save('desktop', f); const t2 = Date.now(); for (let i = 0; i < 5; i++) await native.frame({ quality: 0.7, shortSide: 768 }); return `${w.width}x${w.height}, first picture ${first} ms, then ${Math.round((Date.now() - t2) / 5)} ms each at 768`; });

  await check('Notepad opens by its name', async () => { const r = await native.open('Notepad'); must(r.app && /notepad/i.test(r.app.name), JSON.stringify(r)); const f = await native.front(); must(/notepad/i.test(f.front.name) && f.front.pid > 0, JSON.stringify(f)); return JSON.stringify(r); });
  const TEXT = 'Deepdive on Windows: 12 + 30 = 42 \u20ac, \u00e4\u00f6\u00fc \u4f60\u597d "quotes" {x} @#%\nsecond line';
  await check('typing arrives letter by letter', async () => {
    const before = (await native.watchStatus()).frameId; const t = Date.now(); await native.type({ text: TEXT, keyDelayMs: 8 }); const ms = Date.now() - t; await sleep(300);
    const s = await native.tree({ app: 'Notepad' }); const e = s.nodes.find((n) => /AXText(Field|Area)/.test(n.role) && n.w > 100); must(e, `no text field: ${JSON.stringify(s.nodes.slice(0, 12))}`);
    const got = (await native.node({ snap: s.snap, index: e.i, action: 'text' })).text.replace(/\r\n?/g, '\n'); must(got.trim() === TEXT, `read back: ${JSON.stringify(got)}`);
    must((await native.watchStatus()).frameId > before, 'the stream did not notice'); save('notepad', await native.frame({ quality: 0.7 }));
    return `${TEXT.length} characters in ${ms} ms; tree of ${s.nodes.length} in ${s.elapsedMs} ms`; });
  await check('the control under a point', async () => { const s = await view('Notepad'); const w = s.windowFrame; must(w, 'no window frame'); const h = await native.hit({ x: Math.round(w.x + w.w / 2), y: Math.round(w.y + w.h / 2) }); must(h.hit && /AXText/.test(h.node.role), JSON.stringify(h)); must(/notepad/i.test(h.app.name) && h.pid === s.app.pid, 'another app'); return `${h.node.role} "${h.node.title || ''}"`; });
  await check('shortcuts: select all and type over it', async () => { await native.key({ combo: 'cmd+a' }); await native.type({ text: 'gone and new', keyDelayMs: 8 }); await sleep(200); must(/gone and new/.test(await textOf('Notepad')) && !/second line/.test(await textOf('Notepad')), await textOf('Notepad')); await native.key({ combo: 'ctrl+z' }); });
  await check('dragging moves a window', async () => { const a = (await view('Notepad')).windowFrame; const x = a.x + Math.round(a.w * 0.45), y = a.y + 14; await native.drag({ x, y, x2: x + 60, y2: y + 45 }); await sleep(400); const b = (await view('Notepad')).windowFrame; must(Math.abs(b.x - a.x - 60) <= 12 && Math.abs(b.y - a.y - 45) <= 12, `${JSON.stringify(a)} -> ${JSON.stringify(b)}`); });
  await check('scrolling', async () => { await native.key({ combo: 'ctrl+a' }); await native.type({ text: Array.from({ length: 80 }, (_, i) => `line ${i + 1}`).join('\n'), keyDelayMs: 0 }); const w = (await view('Notepad')).windowFrame; await native.move({ x: Math.round(w.x + w.w / 2), y: Math.round(w.y + w.h / 2) }); await sleep(300); const c0 = (await native.watchStatus()).frameId; await native.scroll({ dy: 30 }); await sleep(400); must((await native.watchStatus()).frameId > c0, 'nothing moved'); save('scrolled-up', await native.frame({ quality: 0.7 })); });
  async function textOf(app) { const s = await native.tree({ app }); const e = s.nodes.find((n) => /AXText(Field|Area)/.test(n.role) && n.w > 100); return e ? (await native.node({ snap: s.snap, index: e.i, action: 'text' })).text : ''; }

  await check('pictures: mask, region, grid', async () => {
    const w = await native.watchStatus(); const m = await native.frame({ quality: 0.7, mask: [{ x: 100, y: 100, w: 300, h: 200 }] }); save('masked', m);
    const r = await native.frame({ quality: 0.7, region: { x: 200, y: 150, w: 240, h: 240 }, shortSide: 768 }); must(r.width === 768 && r.originX === 200 && r.originY === 150 && Math.abs(r.scale - 3.2) < 0.01, JSON.stringify({ ...r, jpeg: 0 })); save('region', r);
    const g = await native.frame({ quality: 0.7, shortSide: 768, grid: 100 }); must(Math.min(g.width, g.height) === 768, 'size'); save('grid', g); return `${w.width}x${w.height} -> ${g.width}x${g.height}`; });

  await check('Calculator: keys', async () => { await native.open('Calculator'); await sleep(500); await native.type({ text: '12*34=', keyDelayMs: 25 }); const s = await until(async () => { const v = await view('Calculator'); return /\b408\b/.test(words(v)) ? v : null; }, 4000, `no 408: ${words(await view('Calculator')).slice(0, 400)}`); save('calculator', await native.frame({ quality: 0.7 })); return `${s.app.name}, window ${JSON.stringify(s.windowFrame)}`; });
  await check('Calculator: clicks on its keys', async () => {
    await native.key({ combo: 'escape' }); const s = await view('Calculator'); const key = (re) => { const e = s.elements.find((x) => x.kind === 'button' && re.test(x.label)); must(e, `no key ${re} in ${words(s).slice(0, 500)}`); return e.center; };
    const t = Date.now(); for (const re of [/^(7|seven)$/i, /^multiply( by)?$|^\*$/i, /^(8|eight)$/i, /^equals$|^=$/i]) { const p = key(re); const h = await native.hit(p); must(h.hit && re.test(h.node.title), `${re} -> ${JSON.stringify(h.node || h)}`); await native.clickAt(p); }
    const ms = Date.now() - t; await until(async () => /\b56\b/.test(words(await view('Calculator'))), 3000, 'no 56'); return `4 clicks in ${ms} ms`; });

  await check('the user is noticed, Deepdive is not', async () => {
    const m = createMonitor({ binPath: native.monitorBin(), spawnFn: native.monitorSpawn }); const ev = []; m.on((e) => ev.push(e)); m.start(); const t0 = Date.now(); await until(() => m.status().ready, 20000, `monitor: ${m.status().error}`); const up = Date.now() - t0; await sleep(200);
    ev.length = 0; await native.move({ x: 300, y: 300 }); await native.key({ combo: 'escape' }); await native.key({ combo: 'escape' }); await native.type({ text: '1' }); await sleep(300); must(!ev.length, `own input was reported: ${JSON.stringify(ev)}`);
    await ps(`Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public class U{[DllImport("user32.dll")]public static extern void mouse_event(int f,int x,int y,int d,IntPtr e);[DllImport("user32.dll")]public static extern void keybd_event(byte k,byte s,int f,IntPtr e);}'; [U]::mouse_event(1,40,30,0,[IntPtr]::Zero); foreach($i in 1,2){ [U]::keybd_event(27,0,0,[IntPtr]::Zero); [U]::keybd_event(27,0,2,[IntPtr]::Zero); Start-Sleep -Milliseconds 120 }`);
    await sleep(200); const kinds = ev.map((e) => e.kind || e.type); m.stop(); must(kinds.includes('mouse') && kinds.includes('key') && kinds.includes('stop'), JSON.stringify(ev)); const a = await native.activity({ windowMs: 5000 }); return `ready in ${up} ms; saw ${kinds.join(', ')}; activity ${JSON.stringify(a)}`; });

  await check('a password field: known, never read', async () => {
    const c = ps(`Add-Type -AssemblyName System.Windows.Forms; $f=New-Object Windows.Forms.Form; $f.Text='Sign in test'; $f.StartPosition='CenterScreen'; $t=New-Object Windows.Forms.TextBox; $t.UseSystemPasswordChar=$true; $t.Text='hunter2'; $t.Left=40; $t.Top=40; $t.Width=180; $f.Controls.Add($t); $f.Add_Shown({ $f.Activate(); $t.Focus() }); $q=New-Object Windows.Forms.Timer; $q.Interval=25000; $q.Add_Tick({ $f.Close() }); $q.Start(); [Windows.Forms.Application]::Run($f)`, false, false);
    try { const s = await until(async () => { try { await native.activate('Sign in test'); const v = await view('Sign in test'); return v.focus && v.focus.secure ? v : null; } catch (_) { return null; } }, 15000, 'the field was not seen as secure'); must(s.secureFrames.length >= 1, 'no place to black out'); save('password-masked', await native.frame({ quality: 0.7, mask: s.secureFrames })); const raw = await native.tree({ app: 'Sign in test' }); const out = raw.nodes.concat([raw.focus]).filter((n) => n && n.role !== 'AXWindow' && /hunter2/.test(JSON.stringify(n))); must(!out.length, `the text of the field left the helper: ${JSON.stringify(out).slice(0, 600)}`); const i = raw.nodes.find((n) => n.role === 'AXSecureTextField').i; let no = ''; try { await native.node({ snap: raw.snap, index: i, action: 'text' }); } catch (e) { no = e.code; } must(no === 'secure', `text was given: ${no}`); }
    finally { c.kill(); } });

  await check('the sign and the pointer, and that they stay out of the pictures', async () => {
    const before = await native.frame({ quality: 0.95, region: { x: 0, y: 0, w: 1000, h: 60 } }); const cur0 = await person('00-before-the-sign');
    const b = createBadge(); b.show('Press Esc twice to stop'); must(await until(() => true, 10), ''); await sleep(4000); b.pointer(); b.click(420, 330); await sleep(500); b.click(700, 420); await sleep(120); await person('sign-as-others-capture-it'); const cur1 = await person('sign-as-others-capture-it');
    const during = await native.frame({ quality: 0.95, region: { x: 0, y: 0, w: 1000, h: 60 } }); const strip = [before, during].map((f) => f.jpeg.length); b.done(300); await sleep(1500); const cur2 = await person('after-the-sign'); must(cur0 < 20 && cur1 > 60 && cur2 < 20, `teal in the pointer before, during, after: ${cur0}, ${cur1}, ${cur2}`);
    process.env.DEEPDIVE_SHOW_IN_CAPTURE = '1'; const c = createBadge(); c.show('Press Esc twice to stop'); await sleep(4000); c.pointer(); c.click(420, 330); await sleep(400); c.click(900, 420); await sleep(110); strip.push((await native.frame({ quality: 0.95, region: { x: 0, y: 0, w: 1000, h: 60 } })).jpeg.length); save('sign-gliding', await native.frame({ quality: 0.9 })); await sleep(130); save('sign-wave', await native.frame({ quality: 0.9 })); await person('sign-as-the-user-sees-it'); c.done(200); await sleep(1500); delete process.env.DEEPDIVE_SHOW_IN_CAPTURE;
    const own = Math.abs(strip[1] - strip[0]), shown = Math.abs(strip[2] - strip[0]); must(own * 4 < shown, `the sign is in the picture: ${strip}`); // the third picture is taken with the sign let in
    return `teal in the pointer before, during, after: ${cur0}, ${cur1}, ${cur2}; the strip without, with (kept out), with (let in): ${strip} characters`; });

  await check('the approval window', async () => {
    const press = async (re) => { const s = await until(async () => { try { const v = await view('Deepdive test question'); return v.elements.some((e) => re.test(e.label)) ? v : null; } catch (_) { return null; } }, 15000, 'no window'); save('question', await native.frame({ quality: 0.8 })); await native.clickAt(s.elements.find((e) => e.kind === 'button' && re.test(e.label)).center); };
    let a = askWithDialog({ title: 'Deepdive test question', lines: ['Send this message?', 'To: "nobody" & <none>'] }); await press(/^Allow$/); must((await a) === true, 'Allow was not a yes'); a = askWithDialog({ title: 'Deepdive test question', lines: ['Delete it?'] }); await press(/^No$/); must((await a) === false, 'No was not a no');
    const ac = new AbortController(); a = askWithDialog({ title: 'Deepdive test question', lines: ['Stopped'], signal: ac.signal }); setTimeout(() => ac.abort(), 2500); must((await a) === false, 'a stopped question was a yes'); });

  await check('a terminal window of its own', async () => { const r = await native.open('Terminal', { fresh: true }); must(r.app && /powershell/i.test(r.app.name), JSON.stringify(r)); await sleep(2500); await native.type({ text: 'echo ("dd" + (6*7))\n', keyDelayMs: 10 }); await until(async () => { const s = await native.tree({ app: 'Terminal' }); for (const n of s.nodes) if (/Text/.test(n.role)) { try { if (/dd42/.test((await native.node({ snap: s.snap, index: n.i, action: 'text' })).text)) return true; } catch (_) {} } return false; }, 8000, 'no output').catch(async (e) => { const s = await native.tree({ app: 'Terminal' }); throw new Error(`${e.message}: ${JSON.stringify({ ...s, nodes: s.nodes.slice(0, 14) }).slice(0, 2500)}`); }); save('terminal', await native.frame({ quality: 0.7 })); await native.type({ text: 'exit\n' }); return JSON.stringify(r); });
  await check('what is not there is said so', async () => { const code = async (p) => { try { await p; return 'ok'; } catch (e) { return e.code; } }; const got = [await code(native.open('No Such App 123')), await code(native.open('C:\\Windows\\notepad.exe')), await code(native.activate('No Such App 123')), await code(native.key({ combo: 'cmd+nokey' })), await code(native.tree({ app: 'No Such App 123' }))]; must(got.join() === 'not_found,bad_target,not_running,bad_key,no_app', got.join()); });
  await native.watchStop(); native.stop();

  // Whole jobs, the way Claude does them: MCP tools, the real loop, the safety rules, the pictures.
  tools = createDeepdiveTools({ createAgent: require('..').createAgent });
  const say = (r) => r.content.filter((c) => c.type === 'text').map((c) => c.text).join(' '); const pic = (n, r) => { const i = r.content.find((c) => c.type === 'image'); if (i) save(n, { jpeg: i.data }); };
  await check('job: a sum in Calculator, one call', async () => { const t = Date.now(); const r = await tools.call('deepdive_start', { task: 'compute 125*8 in Calculator', app: 'Calculator', steps: [{ action: 'key', combo: 'escape' }, { action: 'type', text: '125*8=' }], expect: '1000' }); pic('job-calculator', r); must(!r.isError && /Job ended \(done\)/.test(say(r)), say(r)); return `${Date.now() - t} ms; ${say(r)}`; });
  await check('job: clicks on what the picture shows', async () => {
    const r0 = await tools.call('deepdive_start', { task: 'press 9 + 6 = in Calculator', app: 'Calculator' }); pic('job-clicks-start', r0); must(!r0.isError, say(r0)); const helper = createWinNative(); const s = buildSnapshot(await helper.tree({ app: 'Calculator' }), {}); const st = await helper.watchStart({}); helper.stop();
    const size = /(\d+)\u00d7(\d+) pixels/.exec(say(r0)); const k = Number(size[1]) / st.width; const at = (re) => { const e = s.elements.find((x) => x.kind === 'button' && re.test(x.label)); must(e, `no ${re}`); return { action: 'click', x: Math.round((e.center.x - st.originX) * k), y: Math.round((e.center.y - st.originY) * k), target: e.label }; };
    const t = Date.now(); const r = await tools.call('deepdive_steps', { steps: [{ action: 'key', combo: 'escape' }, at(/^(9|nine)$/i), at(/^(plus|add|\+)$/i), at(/^(6|six)$/i), at(/^(equals|=)$/i)], expect: '15' }); pic('job-clicks', r); must(!r.isError && /Job ended \(done\)/.test(say(r)), say(r)); return `${Date.now() - t} ms for the clicks; ${say(r)}`; });
  await check('job: a note in Notepad with a shortcut', async () => { const r = await tools.call('deepdive_start', { task: 'write a note in Notepad', app: 'Notepad', steps: [{ action: 'key', combo: 'cmd+a' }, { action: 'type', text: 'Shopping: milk, 6 eggs, bread.\nTotal 11.40' }], expect: 'Total 11.40' }); pic('job-notepad', r); must(!r.isError && /Job ended \(done\)/.test(say(r)), say(r)); return say(r); });
  await check('job: a page in Edge', async () => {
    const page = path.join(OUT, 'page.html'); fs.writeFileSync(page, '<!doctype html><title>Deepdive test page</title><h1>Order 7788</h1><form onsubmit="document.body.innerHTML=\'<h1>Found: \'+q.value.toUpperCase()+\'</h1>\';return false"><label>Search <input id=q autofocus></label><button>Search</button></form>');
    let r = await tools.call('deepdive_start', { task: 'search for blue shoes on the test page', app: 'Microsoft Edge' }); pic('job-edge-start', r); must(!r.isError, say(r)); await sleep(2500);
    r = await tools.call('deepdive_steps', { steps: [{ action: 'key', combo: 'cmd+l' }, { action: 'type', text: `file:///${page.replace(/\\/g, '/')}\n` }, { action: 'wait', ms: 1500 }] }); pic('job-edge-page', r); must(!r.isError, say(r));
    r = await tools.call('deepdive_steps', { steps: [{ action: 'type', text: 'blue shoes\n' }], expect: 'Found: BLUE SHOES' }); pic('job-edge', r); must(!r.isError && /Job ended \(done\)/.test(say(r)), say(r)); return say(r); });
  await check('job: a command in a terminal of its own', async () => { const r = await tools.call('deepdive_start', { task: 'print the sum of 40 and 2 in a terminal', app: 'Terminal', steps: [{ action: 'type', text: 'echo ("sum=" + (40+2))\n' }, { action: 'wait', ms: 800 }], expect: 'sum=42' }); pic('job-terminal', r); must(!r.isError && /Job ended \(done\)/.test(say(r)), say(r)); return say(r); });
  await tools.close();
  native.stop();
  const bad = results.filter((r) => !r[0]); console.log(`\n${results.length - bad.length} of ${results.length} checks passed${bad.length ? `; failed: ${bad.map((r) => r[1]).join('; ')}` : ''}`);
  process.exit(bad.length ? 1 : 0);
})();
