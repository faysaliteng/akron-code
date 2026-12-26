'use strict';
/**
 * A command that wipes a whole disk, computer or home folder is not refused: the person decides. Akron asks three
 * times, one question after the other, so that nobody does it by mistake (the owner's decision, 26 Dec 2026).
 * Stopping is always the first answer; closing a card, a free answer or no answer at all counts as stopping.
 * It holds in every mode, "Always allow everything" included, because the model may have misunderstood the person.
 */
const WHAT = { disk: 'erases a whole disk', all: 'deletes everything on this computer, or the whole home folder', bomb: 'starts copies of itself until this computer stands still' };
const STOP = 'Stop, do nothing';
const PART = 'Only a folder or a certain part';
// Whole sentences, so that the window can translate them (src/locales); the command stands apart, as `detail`.
const SECOND = 'Do you really want everything gone, or only one folder or a certain part? If it is only a part, choose that, and then say in the chat which one.';
const THIRD = 'Last question. This cannot be undone, and without a backup nobody can bring it back. Wipe it now?';
const ASK = {
  disk: ['Are you doing this by mistake? This command erases a whole disk. Every file on it is gone. If it is the disk of this computer, the computer does not start any more.', SECOND, THIRD],
  all: ['Are you doing this by mistake? This command wipes the whole computer or your whole home folder. Your documents, pictures, projects, settings and programs are gone.', SECOND, THIRD],
  bomb: [
    'Are you doing this by mistake? This command starts copies of itself until the computer stands still. What is not saved in open programs is lost, and the computer has to be switched off by force.',
    'Do you really want this computer to stand still? Save everything in your open programs first.',
    'Last question. Nobody can stop it once it runs. Run it now?',
  ],
};
const ON = { disk: ['No mistake, go on', 'Everything, go on to the last question', 'Yes, wipe it now'], all: ['No mistake, go on', 'Everything, go on to the last question', 'Yes, wipe it now'], bomb: ['No mistake, go on', 'Go on to the last question', 'Yes, run it now'] };

/** The three cards. The way on stands in another place each time, so three quick clicks on the same spot do not wipe anything. */
function questionsFor(wipe, command) {
  const kind = ASK[wipe.kind] ? wipe.kind : 'all';
  const line = String(command).trim();
  const detail = line.length > 600 ? `${line.slice(0, 600)}…` : line;
  const stop = { label: STOP, recommended: true }; const part = kind === 'bomb' ? [] : [{ label: PART }]; const on = ON[kind].map((label) => ({ label }));
  return [
    { header: '1 of 3: a mistake?', question: ASK[kind][0], detail, options: [stop, ...part, on[0]] },
    { header: '2 of 3: all of it?', question: ASK[kind][1], detail, options: [stop, on[1], ...part] },
    { header: '3 of 3: the last one', question: ASK[kind][2], detail, options: [stop, ...part, on[2]] },
  ];
}

/** What was picked on a card: the exact label, or '' for anything else (skipped, closed, cancelled, a free answer). */
function pickedOf(reply, question) {
  let given = '';
  if (reply && typeof reply === 'object') given = reply.answers ? Object.values(reply.answers)[0] : '';
  else { const m = /\{"answers":[\s\S]*\}\s*$/.exec(String(reply || '')); if (m) { try { given = Object.values(JSON.parse(m[0]).answers || {})[0]; } catch (_) { given = ''; } } }
  if (Array.isArray(given)) given = given.length === 1 ? given[0] : '';
  const said = String(given || '').replace(/\s*\(recommended\)\s*/i, '').trim();
  return { label: question.options.some((o) => o.label === said) ? said : '', said };
}

/** { ok: true } after three times yes; otherwise { ok: false, message } with what the model has to know. */
async function askThreeTimes({ command, wipe, ask, signal = null }) {
  const NOT = 'The command was not run.';
  if (typeof ask !== 'function') return { ok: false, message: `${NOT} It ${WHAT[wipe.kind] || WHAT.all}, and Akron Code asks the person three times before that. Nobody can be asked in this run. Say so; the person can order it in a chat. Do not try another way.` };
  const list = questionsFor(wipe, command); const kind = ON[wipe.kind] ? wipe.kind : 'all';
  for (const [i, q] of list.entries()) {
    if (signal && signal.aborted) return { ok: false, message: `${NOT} The run was stopped.` };
    let reply; try { reply = await ask({ questions: [{ id: `wipe${i + 1}`, multiSelect: false, ...q }] }); } catch (_) { reply = ''; }
    const { label, said } = pickedOf(reply, q);
    if (label === PART) return { ok: false, message: `${NOT} The person wants to delete only a folder or a certain part, not everything. Ask them in the chat which one, repeat its full path, and delete only that.` };
    if (label !== ON[kind][i]) return { ok: false, message: `${NOT} The person stopped it at question ${i + 1} of 3.${said && !label ? ` They wrote: "${said.slice(0, 400)}"` : ''} Do not try it again or in another way unless they ask for it anew.` };
  }
  return { ok: true };
}

module.exports = { askThreeTimes, questionsFor, pickedOf, STOP, PART };
