'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

test('phone sync: an edit event replaces a message first sent mid-stream; the newest edit wins', async () => {
  const { chatFromEvents } = await import(pathToFileURL(path.join(__dirname, '..', 'mobile', 'src', 'sync-client.mjs')).href);
  const ev = [
    { chatId: 'c', type: 'chat', createdAt: 1 },
    { chatId: 'c', type: 'message', ts: 10, message: { id: 'm1', role: 'assistant', content: 'Hal', ts: 10 } },
    { chatId: 'c', type: 'message', edit: true, ts: 30, message: { id: 'm1', role: 'assistant', content: 'Hello there, final.' } },
    { chatId: 'c', type: 'message', edit: true, ts: 20, message: { id: 'm1', role: 'assistant', content: 'Hello th' } },
  ];
  const chat = chatFromEvents('c', ev);
  assert.equal(chat.messages.length, 1);
  assert.equal(chat.messages[0].content, 'Hello there, final.');
});
