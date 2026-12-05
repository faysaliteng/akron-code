// Item 39 (Orca, Paradev, Cloudroom): hand a task to another model. The whole
// conversation goes to a file in the project; the new chat starts from a short
// seed (the goal, where things stand, the file), not from the full history, so
// the model that takes over pays for a few hundred tokens instead of all of it.
const clip = (s, n) => {
  const t = String(s || '').trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

const textOf = (m) => {
  if (!m) return '';
  if (typeof m.content === 'string') return m.content;
  if (Array.isArray(m.content)) return m.content.map((p) => (p && (p.text || '')) || '').join('\n');
  return String(m.text || '');
};

export function handoffFileName(now = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `.akron/handoff/${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}.md`;
}

export function handoffSeed(conv, file) {
  const msgs = (conv && Array.isArray(conv.messages)) ? conv.messages : [];
  const firstUser = msgs.find((m) => m && m.role === 'user' && textOf(m).trim());
  const lastAssistant = [...msgs].reverse().find((m) => m && m.role === 'assistant' && textOf(m).trim());
  const from = (lastAssistant && lastAssistant.model) || 'another model';
  return [
    `You are taking over this task from ${from}. The full conversation so far is in ${file}; read it only for details you need, and do not redo work that is already done.`,
    '',
    `The task: ${clip(textOf(firstUser), 1500) || '(see the file)'}`,
    '',
    `Where it stands (the last answer): ${clip(textOf(lastAssistant), 2500) || '(no answer yet)'}`,
    '',
    'Continue from here: ',
  ].join('\n');
}
