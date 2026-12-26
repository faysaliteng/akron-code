'use strict';
/**
 * OpenAI: the chat-completions adapter at api.openai.com plus the Realtime API for the live path
 * (frames as image items, microphone audio as PCM16, tool calls back). The key is the host's.
 */
const { createOpenAICompatible } = require('./openai-compatible');
const { createRealtime } = require('./realtime');

function createOpenAI({ apiKey, model = 'gpt-5.5-mini', baseUrl = 'https://api.openai.com/v1', realtimeModel = 'gpt-realtime', fetch, WebSocketImpl, headers } = {}) {
  if (!apiKey) throw Object.assign(new Error('OpenAI needs an API key'), { code: 'config' });
  const p = createOpenAICompatible({ baseUrl, apiKey, model, kind: 'openai', fetch, headers });
  p.realtime = createRealtime({ backend: 'openai', apiKey, model: realtimeModel, WebSocketImpl });
  return p;
}

module.exports = { createOpenAI };
