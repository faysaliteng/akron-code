// Tokens a turn's team used beside the main agent: the swarm supervisor, the swarm workers
// and the task / cowork sub-agents. The answer's token chip (agentUsage) and the Mission
// Control "N tokens" pill already counted them; the Environment panel's "Now running ·
// Tokens" row read only the main agent, so a swarm turn showed "0 in · 0 out" there while
// its cards said 1.38M (owner's Windows 11 screenshots, 5 Dec 14:0x).
//
// `src` is a running session run ({ swarmInfo, subAgents, live: { subUsage } }) or a saved
// answer ({ swarmInfo, subAgents, subUsage }). `estimate(model, prompt, completion, provider)` prices a
// row that did not report its own cost (item 61: a model served on this computer is free). Pure.
export function teamUsage(src, estimate) {
  const out = { prompt: 0, completion: 0, total: 0, costUsd: 0, agents: 0 };
  if (!src || typeof src !== 'object') return out;
  const add = (model, prompt, completion, total, costUsd, provider = '') => {
    let p = Number(prompt) || 0;
    const c = Number(completion) || 0;
    const t = Number(total) || p + c;
    if (!(t > 0)) return;
    if (!p && !c) p = t; // a runner that gave only a total still counts (shown as input)
    out.prompt += p;
    out.completion += c;
    out.total += t;
    out.agents += 1;
    const known = Number(costUsd) || 0;
    out.costUsd += known > 0 ? known : (typeof estimate === 'function' ? Number(estimate(model, p, c, provider)) || 0 : 0);
  };
  const sup = src.swarmInfo && src.swarmInfo.supervisor;
  if (sup) add(sup.model, sup.prompt, sup.completion, sup.tokens, sup.costUsd, sup.provider || sup.oauthProvider);
  for (const a of Array.isArray(src.subAgents) ? src.subAgents : []) {
    if (a) add(a.model, a.prompt, a.completion, a.tokens, a.costUsd, a.provider);
  }
  const subUsage = src.subUsage || (src.live && src.live.subUsage) || null;
  for (const s of Object.values(subUsage || {})) {
    if (s) add(s.model, s.prompt, s.completion, s.total, 0, s.provider);
  }
  return out;
}
