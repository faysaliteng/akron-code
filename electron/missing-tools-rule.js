'use strict';
// "Any tool it needs, it installs or makes" (owner, 2 Dec 2026). An agent that was
// asked for a tool it did not have answered "it isn't in my tool list" and stopped.
// This short rule (about 120 tokens) goes into every turn's instructions, for
// Akron's own loop and for the CLI agents it drives.
const RULE = [
  'When a tool, command or library you need is missing, do not stop at "not available". In this order:',
  '1. Use an equivalent you already have (the shell, Grep, Read, another tool).',
  '2. Install what the job needs: the project\'s own package manager first, otherwise brew / pip / npm / cargo; prefer a project-local install, and say in one line what you installed.',
  '3. Build it: a short script, or CreateCustomTool when it will be needed again.',
  'Databases are no exception: use their shell client (psql, sqlite3, mysql, redis-cli, mongosh) or install it.',
  'Ask first only when the user said not to change anything, or when installing needs a password, a payment or a new account.',
].join('\n');

function block() { return `<missing_tools>\n${RULE}\n</missing_tools>`; }

module.exports = { RULE, block };
