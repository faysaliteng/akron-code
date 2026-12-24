'use strict';
/** A local Ollama (or any local OpenAI-compatible server): no key, the server's OpenAI endpoint. */
const { createOpenAICompatible } = require('./openai-compatible');

function createOllama({ baseUrl = 'http://127.0.0.1:11434/v1', model, apiKey = '', fetch, headers } = {}) {
  return createOpenAICompatible({ baseUrl, apiKey, model, kind: 'ollama', fetch, headers, timeoutMs: 120000 });
}

module.exports = { createOllama };
