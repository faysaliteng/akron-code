'use strict';
/** Ending a program by force throws away what is not saved in it. Being stuck is no reason for that: it happens only when the user speaks of ending it. */
const test = require('node:test'); const assert = require('node:assert'); const gate = require('../src/gate'); const { needs } = require('../src/live-loop'); const { computer, button } = require('./helpers/computer');
const APP = { name: 'Blender', bundleId: 'org.blenderfoundation.blender' }; const el = (label, kind = 'button') => ({ kind, label, role: `AX${kind}` });
const on = (label, app = APP, kind = 'button') => gate.decide({ command: { cmd: 'click' }, element: el(label, kind), app }); const what = (v, task, more = {}) => needs(v, { cmd: 'click' }, task, { app: APP, ...more });

test('force quit: known in the languages of the system, on buttons, in menus and as a shortcut', () => {
  for (const t of ['Force Quit', 'Force Quit Blender', 'Force Quit…', 'Force Close', 'Force Stop', 'Sofort beenden', 'Forcer à quitter', 'Forzar salida', 'Uscita forzata', 'Forçar saída', 'Tvångsavsluta', 'Wymuś koniec', 'Çıkmaya Zorla', 'Завершить принудительно', '強制終了', '强制退出', '강제 종료', 'إنهاء إجباري']) assert.strictEqual(on(t).rule, 'force-quit', t);
  for (const combo of ['cmd+alt+esc', 'cmd+option+escape', 'cmd+alt+shift+escape', 'command+shift+option+esc']) assert.strictEqual(gate.decide({ command: { cmd: 'key', combo }, app: APP }).rule, 'force-quit', combo);
  for (const combo of ['escape', 'cmd+esc', 'shift+escape', 'ctrl+shift+esc', 'alt+escape']) assert.notStrictEqual(gate.decide({ command: { cmd: 'key', combo }, app: APP }).rule, 'force-quit', combo);
  assert.strictEqual(on('End task', { name: 'Task Manager', bundleId: 'Taskmgr.exe' }).rule, 'force-quit'); assert.notStrictEqual(on('End task', { name: 'Todo' }).rule, 'force-quit', 'a line of a list'); for (const t of ['Quit Blender', 'Close', 'Stop', 'Force field', 'Workforce']) assert.notStrictEqual(on(t).rule, 'force-quit', t);
  assert.notStrictEqual(on('force quit mac', { kind: 'web', name: 'Safari' }, 'link').rule, 'force-quit', 'words on a page'); assert.strictEqual(on('Force Quit Safari', { kind: 'web', name: 'Safari' }, 'menu item').rule, 'force-quit');
});

test('force quit: refused when nobody asked for it, a moment to stop it when they did', () => {
  const v = on('Force Quit Blender'); for (const t of ['Make a 3D head in Blender and save it as head.blend', 'Leave the form as it is', 'Do not quit Blender', 'Mach mir einen Kopf in Blender', 'close the dialog and save', 'close the window', 'Don’t close Blender', 'put it at the end of the Blender file']) assert.strictEqual(what(v, t), 'refuse', t);
  for (const t of ['Blender hangs, quit it', 'force quit Blender', 'Beende Blender sofort', 'close Blender', 'Kill Blender, it is frozen', 'Cierra Blender', 'Ferme Blender', 'Schließ Blender', 'ব্লেন্ডার বন্ধ করো', 'ब्लेंडर बंद करो', '关闭 Blender']) assert.strictEqual(what(v, t), 'pause', t);
  const q = on('Quit Blender', APP, 'menu item'); for (const t of ['save it and close Blender', 'Speichere und schließ Blender', 'quit Blender']) assert.strictEqual(what(q, t), 'allow', t); assert.strictEqual(what(q, 'save the file'), 'pause'); assert.strictEqual(what(q, 'close the dialog'), 'pause');
  assert.strictEqual(what(v, 'yes', { before: ['quit Blender please'] }), 'pause'); assert.strictEqual(what(v, 'go on', { yes: true }), 'pause'); assert.strictEqual(what(v, 'write the letter', { before: ['quit Blender', 'open Pages'] }), 'refuse', 'an older wish is over');
});

test('force quit: a job that is stuck is told to leave the program open, also after it quit something else with a stop', async () => {
  const pc = computer({ controls: [button('Quit Blender', 100, 100), button('Force Quit Blender', 100, 200)] }); await pc.begin('make a head in Blender and save it');
  await pc.do('click', { name: 'Quit Blender' }); const r = await pc.do('click', { name: 'Force Quit Blender' }); assert.strictEqual(r.ok, false); assert.match(r.reason, /not saved/); assert.match(r.reason, /ask/); assert.strictEqual(pc.clicks(), 1, 'only the first one was pressed'); await pc.end();
});

test('a save question: the button that throws the work away gets a moment in which it can be stopped, Save does not', () => {
  for (const t of ['Don’t Save', "Don't Save", 'Do not save', 'Nicht sichern', 'Nicht speichern', 'Ne pas enregistrer', 'No guardar', 'Non salvare', 'Não Salvar', 'Niet opslaan', 'Spara inte', 'Nie zachowuj', 'Kaydetme', 'Не сохранять', '保存しない', '不保存', '저장 안 함']) { const v = on(t); assert.deepStrictEqual([v.rule, v.category], ['unsaved', 'delete'], t); assert.strictEqual(what(v, 'open the other file'), 'pause', t); }
  for (const t of ['Save', 'Cancel', 'Niet', 'Sichern', 'Enregistrer', 'Save as…', 'Don’t save my password']) assert.notStrictEqual(on(t).rule, 'unsaved', t); assert.notStrictEqual(on('Don’t save', { kind: 'web', name: 'Firefox' }).rule, 'unsaved', 'a browser asks that about passwords');
  assert.strictEqual(what(on('Don’t Save'), 'close it and throw the draft away'), 'allow');
});
