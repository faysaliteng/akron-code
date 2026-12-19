// Item 46c: what the Specs pane's buttons ask the chat's agent to do. Each step works on one file of
// the spec and leaves the code alone until Implement; Implement does one task (or all, in order) and
// ticks it in tasks.md, so the pane shows progress as the agent goes.

const rel = (spec, file) => `${spec.rel || `.akron/specs/${spec.slug}`}/${file}`.replace(/\\/g, '/');

export function specDraftPrompt(spec, step) {
  if (!spec || !spec.slug) return '';
  const name = spec.title || spec.slug;
  if (step === 'requirements') {
    return [
      `Draft the requirements of the spec "${name}" in ${rel(spec, 'requirements.md')}.`,
      `Keep its "Idea" section. Read the code this touches first. Write user stories ("As a …, I want …, so that …"), each with numbered acceptance criteria in the form "WHEN … THEN the system SHALL …", including edge cases and errors. Add a short "Out of scope" list.`,
      'Only edit that file; do not change any code. Then tell me in two lines what I should check before the design.',
    ].join('\n');
  }
  if (step === 'design') {
    return [
      `Draft the design of the spec "${name}" in ${rel(spec, 'design.md')}, from ${rel(spec, 'requirements.md')}.`,
      'Read the code it touches first. Cover: how it fits the current architecture, the components and files to add or change, data and interfaces, error handling, and how it is tested. Name the requirement numbers each part meets.',
      'Only edit design.md; do not change any code. Then tell me in two lines what I should check before the tasks.',
    ].join('\n');
  }
  if (step === 'tasks') {
    return [
      `Draft the tasks of the spec "${name}" in ${rel(spec, 'tasks.md')}, from ${rel(spec, 'requirements.md')} and ${rel(spec, 'design.md')}.`,
      'Write an ordered checkbox list, one line per small step that can be built and tested on its own: "- [ ] 1. <what to do> (requirements 1.2, 2.1)". Put writing tests in the steps, not at the end. Sub-steps may be indented checkboxes.',
      'Only edit tasks.md; do not change any code. Then tell me how many tasks there are.',
    ].join('\n');
  }
  return '';
}

export function specReviewPrompt(spec, step) {
  if (!spec || !spec.slug) return '';
  const file = `${step}.md`;
  const before = step === 'design' ? ` and ${rel(spec, 'requirements.md')}` : step === 'tasks' ? `, ${rel(spec, 'requirements.md')} and ${rel(spec, 'design.md')}` : '';
  return [
    `Review ${rel(spec, file)} of the spec "${spec.title || spec.slug}" against the code${before}.`,
    'List what is missing, wrong, vague or not testable, and anything that disagrees with the code or the earlier files. Then fix those points in that file only (no code changes) and tell me what you changed.',
  ].join('\n');
}

export function specImplementPrompt(spec, task) {
  if (!spec || !spec.slug) return '';
  const files = `${rel(spec, 'requirements.md')} and ${rel(spec, 'design.md')}`;
  if (task) {
    return [
      `Implement task "${task.text}" of the spec "${spec.title || spec.slug}" (${rel(spec, 'tasks.md')}, line ${task.line + 1}).`,
      `Follow ${files}. Do only this task, with its tests, and run the tests.`,
      `When it works, change that line from "- [ ]" to "- [x]" in tasks.md. Then tell me in a few lines what you changed.`,
    ].join('\n');
  }
  return [
    `Implement the open tasks of the spec "${spec.title || spec.slug}" from ${rel(spec, 'tasks.md')}, one at a time, in order.`,
    `Follow ${files}. For each task: make the change with its tests, run the tests, then tick its line ("- [x]") in tasks.md before the next one. Stop and ask me if a task is unclear or a test keeps failing.`,
    'At the end, tell me which tasks are done.',
  ].join('\n');
}

/** The first task that is not ticked yet. */
export function nextTask(tasks) {
  return (Array.isArray(tasks) ? tasks : []).find((t) => !t.done) || null;
}
