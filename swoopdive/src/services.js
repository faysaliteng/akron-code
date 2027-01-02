'use strict';
/**
 * The AI services SwoopDive knows by name: whose key it is, where it is sent, and which of the two common formats the
 * service speaks (OpenAI chat, Anthropic messages). Every other address works too; its format is found by trying.
 */
const SERVICES = [
  { id: 'openai', name: 'OpenAI', live: true, key: /^sk-(?:proj|svcacct|admin)-/, get: 'https://platform.openai.com/api-keys' },
  { id: 'gemini', name: 'Google Gemini', live: true, key: /^(?:AIza|AQ\.)/, get: 'https://aistudio.google.com/apikey' },
  { id: 'anthropic', name: 'Anthropic', url: 'https://api.anthropic.com/v1', format: 'anthropic', key: /^sk-ant-/, model: 'claude-sonnet-5-6', get: 'https://platform.claude.com/settings/keys' },
  { id: 'openai-chat', name: 'OpenAI (chat models)', url: 'https://api.openai.com/v1', get: 'https://platform.openai.com/api-keys' },
  { id: 'gemini-chat', name: 'Google Gemini (chat models)', url: 'https://generativelanguage.googleapis.com/v1beta/openai', get: 'https://aistudio.google.com/apikey' },
  { id: 'openrouter', name: 'OpenRouter', url: 'https://openrouter.ai/api/v1', key: /^sk-or-/, get: 'https://openrouter.ai/settings/keys' },
  // How long a model thinks is said there in one way for all makers (`effort`), and a field that it does not know is refused.
  { id: 'perplexity', name: 'Perplexity', url: 'https://api.perplexity.ai/orchestrator/v1', key: /^pplx-/, effort: true, get: 'https://console.perplexity.ai' },
  { id: 'vercel', name: 'Vercel AI Gateway', url: 'https://ai-gateway.vercel.sh/v1', key: /^vck[_-]/, get: 'https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai-gateway%2Fapi-keys' },
  { id: 'trustedrouter', name: 'TrustedRouter', url: 'https://api.trustedrouter.com/v1', key: /^sk-tr-/, get: 'https://trustedrouter.com/console/api-keys' },
  { id: 'xai', name: 'xAI', url: 'https://api.x.ai/v1', key: /^xai-/, get: 'https://console.x.ai' },
  { id: 'groq', name: 'Groq', url: 'https://api.groq.com/openai/v1', key: /^gsk_/, get: 'https://console.groq.com/keys' },
  { id: 'mistral', name: 'Mistral', url: 'https://api.mistral.ai/v1', get: 'https://console.mistral.ai/api-keys' },
  { id: 'deepseek', name: 'DeepSeek', url: 'https://api.deepseek.com/v1', get: 'https://platform.deepseek.com/api_keys' },
  { id: 'together', name: 'Together AI', url: 'https://api.together.xyz/v1', key: /^tgp_/, get: 'https://api.together.ai/settings/api-keys' },
  { id: 'fireworks', name: 'Fireworks', url: 'https://api.fireworks.ai/inference/v1', key: /^fw_/, get: 'https://app.fireworks.ai/settings/users/api-keys' },
  { id: 'huggingface', name: 'Hugging Face', url: 'https://router.huggingface.co/v1', key: /^hf_/, get: 'https://huggingface.co/settings/tokens' },
  { id: 'nvidia', name: 'NVIDIA', url: 'https://integrate.api.nvidia.com/v1', key: /^nvapi-/, get: 'https://build.nvidia.com' },
  { id: 'cerebras', name: 'Cerebras', url: 'https://api.cerebras.ai/v1', key: /^csk-/, get: 'https://cloud.cerebras.ai' },
  { id: 'moonshot', name: 'Moonshot (Kimi)', url: 'https://api.moonshot.ai/v1', get: 'https://platform.moonshot.ai/console/api-keys' },
  { id: 'qwen', name: 'Alibaba (Qwen)', url: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', get: 'https://modelstudio.console.alibabacloud.com' },
  { id: 'zai', name: 'Z.ai (GLM)', url: 'https://api.z.ai/api/paas/v4', key: /^[0-9a-f]{32}\.\w{16}$/, get: 'https://z.ai/manage-apikey/apikey-list' },
  { id: 'minimax', name: 'MiniMax', url: 'https://api.minimax.io/v1', get: 'https://platform.minimax.io/console/keys' },
  { id: 'cohere', name: 'Cohere', url: 'https://api.cohere.ai/compatibility/v1', get: 'https://dashboard.cohere.com/api-keys' },
  { id: 'deepinfra', name: 'DeepInfra', url: 'https://api.deepinfra.com/v1/openai', get: 'https://deepinfra.com/dash/keys' },
  { id: 'sambanova', name: 'SambaNova', url: 'https://api.sambanova.ai/v1', get: 'https://cloud.sambanova.ai/apis' },
  { id: 'novita', name: 'Novita AI', url: 'https://api.novita.ai/openai/v1', get: 'https://novita.ai/settings/key-management' },
  { id: 'siliconflow', name: 'SiliconFlow', url: 'https://api.siliconflow.com/v1', get: 'https://cloud.siliconflow.com/account/ak' },
  { id: 'nebius', name: 'Nebius', url: 'https://api.tokenfactory.nebius.com/v1', get: 'https://tokenfactory.nebius.com' },
  { id: 'requesty', name: 'Requesty', url: 'https://router.requesty.ai/v1', get: 'https://app.requesty.ai' },
  // On this computer: nothing leaves it, and no key is needed.
  { id: 'ollama', name: 'Ollama', url: 'http://localhost:11434/v1', local: true, get: 'https://ollama.com' },
  { id: 'lmstudio', name: 'LM Studio', url: 'http://localhost:1234/v1', local: true, get: 'https://lmstudio.ai' },
  { id: 'jan', name: 'Jan', url: 'http://localhost:1337/v1', local: true, get: 'https://jan.ai' },
  { id: 'llamacpp', name: 'llama.cpp', url: 'http://localhost:8080/v1', local: true, get: 'https://github.com/ggml-org/llama.cpp' },
  { id: 'vllm', name: 'vLLM', url: 'http://localhost:8000/v1', local: true, get: 'https://docs.vllm.ai' },
];
const byId = (id) => SERVICES.find((s) => s.id === id) || null;

/** → { id, name, live?, url? }; `sure: false` when several companies make keys that look like this one; {} when nothing is known. */
function whose(key) {
  const k = String(key || '').trim(); const s = SERVICES.find((x) => x.key && x.key.test(k)); const out = (x, sure) => ({ id: x.id, name: x.name, ...(x.live ? { live: true } : { url: x.url }), sure });
  if (s) return out(s, true);
  return /^sk-/.test(k) ? out(byId('openai'), false) : {}; // OpenAI's old keys, and DeepSeek's, Moonshot's, Alibaba's and those of many small services
}

const HERE = /^(?:localhost|127\.0\.0\.1|\[::1\])$/;
/** The user's own network, by its number or its .local name: a computer in the next room has no certificate. */
const NEAR = /^(?:10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|[a-z0-9-]+\.local)$/i;
/** The address as the service gives it ("https://host/v1"), checked: encrypted, or in the user's own four walls; no password in it. */
function baseOf(url) {
  let u; try { u = new URL(String(url || '').trim()); } catch (_) { throw new Error('This is not a web address.'); }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && (HERE.test(u.hostname) || NEAR.test(u.hostname)))) throw new Error('The address must begin with https://.');
  if (u.username || u.password) throw new Error('Put the key into its own field, not into the address.');
  return `${u.origin}${u.pathname}`.replace(/\/+(?:(?:chat\/completions|messages|responses|models)\/*)?$/, '');
}
/** 'here' on this computer, 'near' without encryption in the own network, '' everywhere else. */
function where(url) { let u; try { u = new URL(baseOf(url)); } catch (_) { return ''; } return HERE.test(u.hostname) ? 'here' : u.protocol === 'http:' ? 'near' : ''; }
/** A model that Ollama lists on this computer but runs on its own servers: it says so itself, and its name ends in "cloud". */
const cloudy = (m, about) => !!(about && (about.remote_host || about.remote_model)) || /[:-]cloud$/i.test(String(m || ''));
/** Where the words and pictures end up: as `where`, and 'cloud' for a model that is only called through this computer. */
function runsAt(url, model) { const w = where(url); return w && cloudy(model) ? 'cloud' : w; }
/** What it is called, for a person. */
function nameOf(url) { let u; try { u = new URL(baseOf(url)); } catch (_) { return ''; } const s = SERVICES.find((x) => x.url && new URL(x.url).host === u.host); return s ? s.name : u.host; }

/** Does this service take `reasoning_effort` for the models of every maker, and nothing else for it? */
const byEffort = (base) => SERVICES.some((s) => s.effort && s.url === base);

/**
 * Where an address may answer, the likely place first: [{ format, base }]. The question goes to base + /chat/completions
 * or base + /messages. All of them are at the same address, so the key never goes anywhere else.
 */
function doors(url, key = '') {
  const base = baseOf(url); const said = String(url).trim().replace(/[?#].*$/, '').replace(/\/+$/, ''); const u = new URL(base);
  const known = SERVICES.find((s) => s.url && s.url === base); const v = /\/v\d+[a-z0-9]*(?:\/|$)/i.test(u.pathname); const with1 = v ? base : `${base}/v1`;
  const A = [{ format: 'anthropic', base: with1 }]; const O = [{ format: 'openai', base }]; if (!v) O[u.pathname === '/' ? 'unshift' : 'push']({ format: 'openai', base: with1 });
  if (/\/messages$/.test(said)) return A; if (/\/chat\/completions$/.test(said)) return [{ format: 'openai', base }];
  if (known) return known.format === 'anthropic' ? A : [{ format: 'openai', base }];
  return /anthropic|claude/i.test(u.hostname + u.pathname) || /^sk-ant-/.test(String(key).trim()) ? [...A, ...O] : [...O, ...A];
}

/** The AI servers that run on this computer now, with their models. Asked only when the user wants to know. */
async function findLocal({ fetchFn = (...a) => fetch(...a), ms = 1500, services = SERVICES.filter((s) => s.local) } = {}) {
  const ask = async (url, o = {}) => { const r = await fetchFn(url, { redirect: 'error', signal: AbortSignal.timeout(ms), ...o }); if (!r.ok) throw new Error(String(r.status)); return r.json(); };
  const all = await Promise.all(services.map(async (s) => {
    try {
      let cloud = []; const j = await ask(`${s.url}/models`); let models = (Array.isArray(j.data) ? j.data : []).map((m) => m && m.id).filter((x) => typeof x === 'string' && !/embed/i.test(x)).slice(0, 60);
      // Ollama says what each model can do: the seeing ones first, and of them those that call functions (a job needs only text, learning by watching needs functions).
      if (s.id === 'ollama') {
        const can = new Map(await Promise.all(models.map(async (m) => { try { const i = await ask(s.url.replace(/\/v1$/, '/api/show'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: m }) }); if (cloudy(m, i)) cloud.push(m); return [m, i.capabilities]; } catch (_) { if (cloudy(m)) cloud.push(m); return [m, null]; } })));
        const has = (m, c) => { const x = can.get(m); return !Array.isArray(x) || x.includes(c); }; const worth = (m) => (has(m, 'vision') ? 2 : 0) + (has(m, 'tools') ? 1 : 0); models = models.filter((m) => has(m, 'completion')).sort((a, b) => cloud.includes(a) - cloud.includes(b) || worth(b) - worth(a)); cloud = models.filter((m) => cloud.includes(m));
      }
      return { id: s.id, name: s.name, url: s.url, models, ...(cloud.length ? { cloud } : {}) };
    } catch (_) { return null; }
  }));
  return all.filter(Boolean);
}
module.exports = { SERVICES, byId, whose, baseOf, where, runsAt, nameOf, byEffort, doors, findLocal };
