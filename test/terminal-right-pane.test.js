'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Owner, 3 Dec 01:10 (screenshot of the Chat / Terminal switch): "the terminal should open on the right
// side and a button to open the terminal easily, same as Orca; otherwise chat vs terminal is not
// switching easily". The chat's agent now opens in a terminal in the right pane, beside the chat.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');

test('the right pane\'s Terminal tab is the agent terminal, without a chat switch', () => {
  const app = read('src', 'App.jsx');
  // Item 81 (4 Dec): the pane opens on the agents' live terminals; "Your terminal" is this agent terminal.
  assert.match(app, /sessionPane\.type === 'terminal' && \([\s\S]{0,800}<ConversationTerminals[\s\S]{0,1200}renderMine=\{\(\) => \(\n\s+<AgentTerminal\s+inPane/);
  assert.match(app, /<ChatView onOpenTerminal=\{\(\) => showSessionPane\('terminal'\)\}/, '"Open in terminal" opens it on the right');
  const term = read('src', 'components', 'chat', 'AgentTerminal.jsx');
  assert.match(term, /inPane = false \}\) \{/);
  assert.match(term, /\{!inPane && \(\n\s+<div className="agent-term-seg"/, 'no Chat / Terminal switch in the pane');
});

test('a terminal button in the chat\'s top bar opens and closes it', () => {
  const v = read('src', 'components', 'chat', 'WorkspaceViews.jsx');
  assert.match(v, /data-testid="chat-terminal-btn"/);
  assert.match(v, /onClick=\{\(\) => onTogglePane && onTogglePane\(sessionPaneType === 'terminal' \? null : 'terminal'\)\}/);
  assert.match(read('src', 'styles', 'agent-terminal.css'), /\.agent-term\.in-pane \{ height: 100%;/);
});
