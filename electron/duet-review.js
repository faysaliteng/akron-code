'use strict';

const git = require('./git');
const checkpoints = require('./checkpoints');

const SEVERITY_RANK = { critical: 4, high: 3, medium: 2, low: 1, info: 0 };

function modelLabel(p) {
  if (!p) return 'unknown';
  if (typeof p === 'string') return p;
  return String(p.label || p.model || p.name || p.provider || 'primary');
}

function detectModelFamily(providerOrModel) {
  const s = (typeof providerOrModel === 'string'
    ? providerOrModel
    : [
        providerOrModel && providerOrModel.model,
        providerOrModel && providerOrModel.provider,
        providerOrModel && providerOrModel.id,
        providerOrModel && providerOrModel.label,
      ].filter(Boolean).join(' ')
  ).toLowerCase();

  if (/claude|anthropic/.test(s)) return 'claude';
  if (/gpt|chatgpt|codex|openai|\bo1\b|\bo3\b|\bo4\b/.test(s)) return 'openai';
  if (/gemini|google|vertex/.test(s)) return 'gemini';
  if (/deepseek/.test(s)) return 'deepseek';
  if (/qwen/.test(s)) return 'qwen';
  if (/llama|meta/.test(s)) return 'llama';
  if (/mistral|mixtral/.test(s)) return 'mistral';
  // Hunt 61: these were all "other", so Grok, Kimi and GLM counted as one vendor: Best-of-N took one of them
  // at most, and a Kimi judge of a Grok candidate was called "the same vendor".
  if (/grok|\bxai\b/.test(s)) return 'grok';
  if (/kimi|moonshot/.test(s)) return 'kimi';
  if (/\bglm\b|\bzai\b|z\.ai|zhipu/.test(s)) return 'glm';
  return 'other';
}

function sameProvider(a, b) {
  if (!a || !b) return false;
  if (a.id && b.id && a.id === b.id) return true;
  return (a.model || '') === (b.model || '') && (a.baseUrl || '') === (b.baseUrl || '');
}

function pickSecondOpinionProvider({ primary, orchestrator, withSpec = '' } = {}) {
  const pool = Array.isArray(orchestrator && orchestrator.providers)
    ? orchestrator.providers.filter((p) => p && p.enabled !== false)
    : [];
  const primaryFamily = detectModelFamily(primary);
  const spec = String(withSpec || '').trim();

  if (spec) {
    const low = spec.toLowerCase();
    const exact = pool.find((p) =>
      String(p.id || '').toLowerCase() === low ||
      String(p.model || '').toLowerCase() === low ||
      String(p.label || '').toLowerCase() === low
    );
    const partial = exact || pool.find((p) =>
      String(p.model || '').toLowerCase().includes(low) ||
      String(p.label || '').toLowerCase().includes(low) ||
      String(p.provider || '').toLowerCase().includes(low)
    );
    if (partial) {
      const fam = detectModelFamily(partial);
      return {
        provider: partial,
        differentFamily: fam !== primaryFamily,
        sameModelFallback: sameProvider(partial, primary),
        requestedWith: spec,
      };
    }
    const synthetic = { ...(primary || {}), id: 'with-' + low.replace(/[^a-z0-9._-]+/g, '-'), model: spec, label: spec };
    const fam = detectModelFamily(synthetic);
    return {
      provider: synthetic,
      differentFamily: fam !== primaryFamily,
      sameModelFallback: sameProvider(synthetic, primary),
      requestedWith: spec,
    };
  }

  const diffFam = pool.find((p) => !sameProvider(p, primary) && detectModelFamily(p) !== primaryFamily);
  if (diffFam) {
    return { provider: diffFam, differentFamily: true, sameModelFallback: false, requestedWith: '' };
  }
  const other = pool.find((p) => !sameProvider(p, primary));
  if (other) {
    return { provider: other, differentFamily: false, sameModelFallback: false, requestedWith: '' };
  }
  return { provider: primary || {}, differentFamily: false, sameModelFallback: true, requestedWith: '' };
}

function loadProjectGuidelines(cwd) {
  if (!cwd) return '';
  const fs = require('fs');
  const path = require('path');
  const candidates = [
    path.join(cwd, 'CLAUDE.md'),
    path.join(cwd, 'AKRON.md'),
    path.join(cwd, '.claude', 'CLAUDE.md'),
  ];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p) && fs.statSync(p).isFile()) {
        const cc = require('./claudeconfig');
        if (!cc.projectFileAllowed(p, cwd)) continue;
        const info = cc.readTextInfo(p, 64 * 1024);
        const txt = info ? String(info.text).trim() : '';
        if (txt) return `Project guidelines (${path.basename(p)}):\n` + txt.slice(0, 3500);
      }
    } catch (_) {}
  }
  return '';
}

function collectCallerAndFileContext(cwd, files = [], maxChars = 8000) {
  if (!cwd || !Array.isArray(files) || !files.length) {
    return { callerText: '', fileContextText: '', callersCount: 0, fileContextsCount: 0 };
  }
  const fs = require('fs');
  const path = require('path');
  const symbolSet = new Set();
  const fileContextParts = [];
  let ctxChars = 0;

  for (const f of files.slice(0, 8)) {
    const rel = f.relPath || f.path || '';
    const abs = path.isAbsolute(rel) ? rel : path.join(cwd, rel);
    for (const ln of (Array.isArray(f.lines) ? f.lines : [])) {
      if (!ln || ln.type === 'context' || typeof ln.text !== 'string') continue;
      const m = /(?:function|class|async\s+function|def|export\s+(?:async\s+)?function|const)\s+([A-Za-z_][A-Za-z0-9_]{2,})/.exec(ln.text);
      if (m && m[1]) symbolSet.add(m[1]);
    }
    try {
      if (fs.existsSync(abs) && fs.statSync(abs).isFile() && fs.statSync(abs).size <= 6000 && ctxChars < Math.floor(maxChars * 0.6)) {
        const full = fs.readFileSync(abs, 'utf8');
        const snippet = `--- Full context: ${rel} ---\n${full.slice(0, 2200)}\n`;
        fileContextParts.push(snippet);
        ctxChars += snippet.length;
      }
    } catch (_) {}
  }

  const callerHits = [];
  const symbols = [...symbolSet].slice(0, 6);
  if (symbols.length) {
    const walk = (dir, depth = 0) => {
      if (depth > 3 || callerHits.length >= 24) return;
      let entries = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
      for (const ent of entries) {
        if (callerHits.length >= 24) break;
        if (ent.name === 'node_modules' || ent.name === '.git' || ent.name === 'dist' || ent.name === 'release') continue;
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) walk(full, depth + 1);
        else if (/\.(js|jsx|ts|tsx|mjs|cjs|py|go)$/i.test(ent.name)) {
          try {
            const st = fs.statSync(full);
            if (st.size > 80000) continue;
            const raw = fs.readFileSync(full, 'utf8');
            for (const sym of symbols) {
              if (!raw.includes(sym)) continue;
              const lines = raw.split('\n');
              for (let i = 0; i < lines.length; i++) {
                if (lines[i].includes(sym) && callerHits.length < 24) {
                  callerHits.push(`${path.relative(cwd, full)}:${i + 1}: ${lines[i].trim().slice(0, 120)}`);
                }
              }
            }
          } catch (_) {}
        }
      }
    };
    walk(cwd, 0);
  }

  return {
    callerText: callerHits.length ? `Referenced symbol callers (${callerHits.length}):\n` + callerHits.join('\n') : '',
    fileContextText: fileContextParts.join('\n').slice(0, maxChars),
    callersCount: callerHits.length,
    fileContextsCount: fileContextParts.length,
  };
}

function buildDuetBundle({ cwd, convId, target = null, diffFiles = null, maxFiles = 24, maxChars = 55000 } = {}) {
  let files = Array.isArray(diffFiles) ? diffFiles : null;
  if (!files) {
    if (target && target.checkpointId && convId) {
      try {
        files = checkpoints.computeTurnDiffs(convId, target.checkpointId, cwd);
      } catch (_) {
        files = [];
      }
    }
    if (!files || !files.length) {
      try {
        files = cwd ? git.gitDiffFiles(cwd) : [];
      } catch (_) {
        files = [];
      }
    }
  }

  const list = (Array.isArray(files) ? files : []).slice(0, maxFiles);
  let totalAdded = 0;
  let totalRemoved = 0;
  const parts = [];
  let chars = 0;
  let truncated = (Array.isArray(files) ? files.length : 0) > list.length;
  const guidelinesText = loadProjectGuidelines(cwd);
  const extraCtx = collectCallerAndFileContext(cwd, list);

  for (const f of list) {
    const rel = f.relPath || f.path || 'file';
    const added = Number(f.added) || 0;
    const removed = Number(f.removed) || 0;
    totalAdded += added;
    totalRemoved += removed;

    const header = `=== ${rel} (+${added} -${removed}, ${f.status || 'modified'}) ===\n`;
    const bodyLines = [];
    const lines = Array.isArray(f.lines) ? f.lines : [];
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i];
      if (!ln) continue;
      if (ln.type === 'context' && i > 2 && i < lines.length - 3) {
        const prevChg = (lines[i - 1] && lines[i - 1].type !== 'context') || (lines[i - 2] && lines[i - 2].type !== 'context');
        const nextChg = (lines[i + 1] && lines[i + 1].type !== 'context') || (lines[i + 2] && lines[i + 2].type !== 'context');
        if (!prevChg && !nextChg) continue;
      }
      const mark = ln.type === 'add' ? '+' : ln.type === 'del' ? '-' : ' ';
      const num = ln.newLine != null ? ln.newLine : (ln.oldLine != null ? ln.oldLine : '');
      bodyLines.push(`L${num}: ${mark} ${ln.text != null ? ln.text : ''}`);
    }
    const block = header + bodyLines.join('\n') + '\n';
    if (chars + block.length > maxChars) {
      const remain = Math.max(0, maxChars - chars);
      if (remain > 200) parts.push(block.slice(0, remain) + '\n... [truncated]');
      truncated = true;
      break;
    }
    parts.push(block);
    chars += block.length;
  }

  // Hunt 53: everything here leaves the machine for the second-opinion model (the chat export
  // already masked secrets; this path did not): keys, tokens and passwords in the diff, in the
  // changed files' text, in caller lines and in the project guidelines are masked first.
  const { scrubSecrets } = require('./secret-scrub');
  return {
    files: list,
    diffText: scrubSecrets(parts.join('\n')),
    guidelinesText: scrubSecrets(guidelinesText),
    callerText: scrubSecrets(extraCtx.callerText),
    fileContextText: scrubSecrets(extraCtx.fileContextText),
    guidelinesIncluded: !!guidelinesText,
    callersCount: extraCtx.callersCount,
    fileContextsCount: extraCtx.fileContextsCount,
    fileCount: list.length,
    added: totalAdded,
    removed: totalRemoved,
    truncated,
  };
}

// Hunt 53: a reply that is not JSON (a refusal, a limit notice, an empty answer) used to come back as
// {findings: []} and the run ended "Verified 0 issues". It is now marked `unanswered`, with the head
// of the raw text, and runDuetReview reports it instead of a clean bill.
function parseJsonResponse(raw) {
  const txt = String(raw || '').trim();
  if (!txt) return { unanswered: true, raw: '' };
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(txt);
  // Hunt 61: the whole reply first, the fenced part last. A finding whose "fix" holds a ``` code block was cut
  // at that block, and a good review ended as "the reviewer did not answer".
  for (const candidate of [txt, ...(fence ? [fence[1].trim()] : [])]) {
    for (const part of [candidate, candidate.slice(Math.max(0, candidate.indexOf('{')), candidate.lastIndexOf('}') + 1)]) {
      try {
        const j = JSON.parse(part);
        if (j && typeof j === 'object') return j;
      } catch (_) {}
    }
  }
  return { unanswered: true, raw: txt.slice(0, 300) };
}

/** Why a pass gave no usable answer, for the summary and the log. */
function unansweredReason(who, json) {
  const head = json && json.raw ? String(json.raw).replace(/\s+/g, ' ').trim() : '';
  return `${who} did not answer${head ? ` (reply began: "${head.slice(0, 160)}")` : ' (empty reply)'}`;
}

function normalizeFinding(raw, idx, passTag) {
  if (!raw || typeof raw !== 'object') return null;
  const title = String(raw.title || raw.issue || raw.message || '').trim();
  if (!title) return null;
  const sev = String(raw.severity || 'medium').toLowerCase();
  const severity = SEVERITY_RANK[sev] != null ? sev : 'medium';
  const confRaw = Number(raw.confidence);
  const confidence = Number.isFinite(confRaw) ? Math.max(0, Math.min(100, Math.round(confRaw))) : 75;
  return {
    // Our own id (never the model's: both passes answer "f1" and the verifier's verdicts hit the wrong finding).
    id: `${passTag}_${idx + 1}`,
    modelId: raw.id != null ? String(raw.id) : '',
    severity,
    category: String(raw.category || (passTag === 'adv' ? 'adversarial' : 'bug')).toLowerCase(),
    file: String(raw.file || '').trim(),
    line: raw.line != null && raw.line !== '' ? Number(raw.line) || raw.line : null,
    title,
    detail: String(raw.detail || raw.description || raw.why || '').trim(),
    fix: String(raw.fix || raw.suggestedFix || raw.fixPrompt || '').trim(),
    evidence: String(raw.evidence || raw.quote || '').trim(),
    confidence,
    pass: passTag,
  };
}

function mergeCandidateFindings(listA, listB) {
  const seen = new Set();
  const out = [];
  for (const item of [...listA, ...listB]) {
    if (!item) continue;
    const key = `${item.file.toLowerCase()}:${item.line || ''}:${item.title.toLowerCase().slice(0, 64)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

async function runDuetReview({
  cwd,
  convId,
  target = null,
  primaryProvider,
  secondProvider,
  orchestrator = null,
  withSpec = '',
  adversarial = false,
  diffFiles = null,
  chatFn = null,
  blind = false,
  goal = '',
  runAgentFn = null,
  blindFn = null,
} = {}) {
  const startedAt = Date.now();
  const bundle = buildDuetBundle({ cwd, convId, target, diffFiles });
  const pick = secondProvider
    ? {
        provider: secondProvider,
        differentFamily: detectModelFamily(secondProvider) !== detectModelFamily(primaryProvider),
        sameModelFallback: sameProvider(secondProvider, primaryProvider),
      }
    : pickSecondOpinionProvider({ primary: primaryProvider, orchestrator, withSpec });

  const primaryLabel = modelLabel(primaryProvider);
  const reviewerLabel = modelLabel(pick.provider);

  if (!bundle.files.length) {
    return {
      ok: true,
      empty: true,
      primaryLabel,
      reviewerLabel,
      differentFamily: pick.differentFamily,
      sameModelFallback: pick.sameModelFallback,
      adversarial: !!adversarial,
      passesRun: 0,
      summary: 'No uncommitted diffs or turn changes found to review.',
      findings: [],
      openQuestions: [],
      bundleMeta: { fileCount: 0, added: 0, removed: 0, truncated: false },
      durationMs: Date.now() - startedAt,
    };
  }

  const invokeChat = chatFn || require('./helper-lane').chatFnFor('duet-review');
  let passesRun = 0;

  const contextBlocks = [
    bundle.guidelinesText,
    bundle.callerText,
    bundle.fileContextText,
  ].filter(Boolean).join('\n\n');

  // Pass 1: Precision + GAP code review on second opinion model
  const pass1Prompt = [
    'You are the independent second-opinion code reviewer in a Duet Review.',
    'Analyze the diff for: (1) correctness bugs & regressions, (2) security/injection/auth gaps, (3) missing edge cases & unhandled errors (GAPs).',
    'Cite exact file paths, line numbers, and evidence from the diff. Do NOT invent code not in the diff.',
    'Return strict JSON ONLY:',
    '{"summary":"concise 1-2 sentence overview","findings":[{"id":"f1","severity":"critical|high|medium|low","category":"bug|security|gap|performance","file":"path","line":12,"title":"short title","detail":"why it breaks","fix":"concrete fix","evidence":"diff line quote","confidence":0-100}]}',
    contextBlocks ? '\nPROJECT CONTEXT & CALLERS:\n' + contextBlocks : '',
    '',
    'DIFF BUNDLE:',
    bundle.diffText,
  ].filter((x) => x !== '').join('\n');

  const p1Res = await invokeChat({
    provider: pick.provider,
    messages: [{ role: 'user', content: pass1Prompt }],
    maxTokens: 3200,
  });
  passesRun++;
  const p1Json = parseJsonResponse(p1Res && p1Res.content);
  const warnings = [];
  if (p1Json.unanswered || !Array.isArray(p1Json.findings)) {
    // Not a review: the reviewer refused, hit a limit or answered prose. Never "0 issues".
    const reason = unansweredReason('reviewer', p1Json.unanswered ? p1Json : { raw: JSON.stringify(p1Json) });
    return {
      ok: false,
      error: 'reviewer did not answer',
      empty: false,
      primaryLabel,
      reviewerLabel,
      differentFamily: pick.differentFamily,
      sameModelFallback: pick.sameModelFallback,
      adversarial: !!adversarial,
      passesRun,
      summary: `Review not done: the ${reason}.`,
      findings: [],
      openQuestions: [],
      bundleMeta: { fileCount: bundle.fileCount, added: bundle.added, removed: bundle.removed, truncated: bundle.truncated },
      durationMs: Date.now() - startedAt,
    };
  }
  const pass1Findings = (Array.isArray(p1Json.findings) ? p1Json.findings : [])
    .map((f, i) => normalizeFinding(f, i, 'p1'))
    .filter(Boolean);

  // Pass 2: Optional Adversarial pass
  let pass2Findings = [];
  if (adversarial) {
    const pass2Prompt = [
      'You are an adversarial red-team reviewer challenging the changed code below.',
      'Assume bad inputs, concurrent execution, partial failures, race conditions, malformed payloads, and trust-boundary bypasses.',
      'Focus on failure modes missed by standard happy-path review. Do not duplicate these already-noted titles:',
      pass1Findings.map((f) => `- ${f.title}`).join('\n') || '(none)',
      'Return strict JSON ONLY:',
      '{"findings":[{"id":"adv1","severity":"critical|high|medium|low","category":"adversarial|security|race|resilience","file":"path","line":12,"title":"short title","detail":"attack/failure scenario","fix":"concrete hardening","evidence":"diff line quote","confidence":0-100}]}',
      '',
      'DIFF BUNDLE:',
      bundle.diffText,
    ].join('\n');

    const p2Res = await invokeChat({
      provider: pick.provider,
      messages: [{ role: 'user', content: pass2Prompt }],
      maxTokens: 2800,
    });
    passesRun++;
    const p2Json = parseJsonResponse(p2Res && p2Res.content);
    if (p2Json.unanswered || !Array.isArray(p2Json.findings)) warnings.push(unansweredReason('adversarial reviewer', p2Json.unanswered ? p2Json : { raw: JSON.stringify(p2Json) }));
    pass2Findings = (Array.isArray(p2Json.findings) ? p2Json.findings : [])
      .map((f, i) => normalizeFinding(f, i, 'adv'))
      .filter(Boolean);
  }

  const candidates = mergeCandidateFindings(pass1Findings, pass2Findings);

  // Blind pass: the reviewer's model, without the diff, runs a throwaway copy of
  // the project and tries to show the goal is not met. What it saw happen is
  // reported as is (with the command that shows it), not re-scored against the diff.
  let blindResult = null;
  if (blind) {
    const runBlind = blindFn || require('./blind-tester').runBlindTest;
    blindResult = await runBlind({ cwd, goal, provider: pick.provider, runAgent: runAgentFn });
    passesRun++;
  }

  // Pass 3: Primary Verification Pass (verifies against diff & assigns 0-100 confidence)
  let verifiedList = candidates;
  let finalSummary = String(p1Json.summary || '').trim();

  if (candidates.length > 0) {
    const verifyPrompt = [
      'You are the Primary Model verifying candidate review findings from the second-opinion reviewer.',
      'Check each candidate against the actual diff. Score confidence 0-100 (use >= 70 ONLY if concrete and verified against the code; use < 70 if speculative, minor nitpick, or unverified).',
      'Return strict JSON ONLY preserving every candidate id (never silently drop items):',
      '{"summary":"verified review summary","verified":[{"id":"...","verified":true,"confidence":0-100,"verificationNote":"why confirmed or uncertain","fixPrompt":"clean actionable instruction"}]}',
      '',
      'CANDIDATE FINDINGS:',
      JSON.stringify(candidates, null, 2),
      '',
      'DIFF BUNDLE:',
      // Hunt 53: the same span the reviewer saw (it was cut to 32000 of 55000 chars, so a finding
      // past the cut could never be verified and silently became an "open question").
      bundle.diffText,
    ].join('\n');

    const p3Res = await invokeChat({
      provider: primaryProvider || pick.provider,
      messages: [{ role: 'user', content: verifyPrompt }],
      maxTokens: 3000,
    });
    passesRun++;
    const p3Json = parseJsonResponse(p3Res && p3Res.content);
    if (p3Json.unanswered || !Array.isArray(p3Json.verified)) warnings.push(unansweredReason('verifier', p3Json.unanswered ? p3Json : { raw: JSON.stringify(p3Json) }) + '; the candidates below are unverified');
    if (p3Json.summary) finalSummary = String(p3Json.summary).trim();

    const byId = new Map();
    for (const v of (Array.isArray(p3Json.verified) ? p3Json.verified : [])) {
      if (v && v.id) byId.set(String(v.id), v);
    }
    verifiedList = candidates.map((c) => {
      const v = byId.get(c.id);
      if (!v) return c;
      const vConf = Number(v.confidence);
      const confidence = Number.isFinite(vConf) ? Math.max(0, Math.min(100, Math.round(vConf))) : c.confidence;
      return {
        ...c,
        verified: v.verified !== false,
        confidence,
        verificationNote: String(v.verificationNote || '').trim(),
        fix: String(v.fix || v.fixPrompt || c.fix || '').trim(),
        fixPrompt: String(v.fixPrompt || v.fix || c.fixPrompt || c.fix || '').trim(),
      };
    });
  }

  verifiedList.sort((a, b) => {
    const sr = (SEVERITY_RANK[b.severity] || 0) - (SEVERITY_RANK[a.severity] || 0);
    if (sr !== 0) return sr;
    return (b.confidence || 0) - (a.confidence || 0);
  });

  const blindFindings = blindResult && blindResult.ok ? blindResult.findings : [];
  // Reported only when the verifier confirmed it; one it rejected is dropped; one it never answered is a question.
  const live = verifiedList.filter((f) => f.verified !== false);
  const isFinding = (f) => f.verified === true && f.confidence >= 70;
  const findings = blindFindings.concat(live.filter(isFinding));
  const openQuestions = live.filter((f) => !isFinding(f));

  return {
    ok: true,
    empty: false,
    primaryLabel,
    reviewerLabel,
    differentFamily: pick.differentFamily,
    sameModelFallback: pick.sameModelFallback,
    adversarial: !!adversarial,
    blind: blindResult ? { ok: blindResult.ok, summary: blindResult.summary || '', checked: blindResult.checked || [], error: blindResult.error || '', count: blindFindings.length, mutation: blindResult.mutation || null } : null,
    // [falsify]: the blind findings as one message back to the writer (blind-tester.js).
    falsify: (blindResult && blindResult.falsify) || '',
    passesRun,
    summary: (finalSummary || `Verified ${findings.length} actionable issue(s) and ${openQuestions.length} open question(s).`) + (warnings.length ? ` Note: ${warnings.join('; ')}.` : ''),
    warnings,
    findings,
    openQuestions,
    bundleMeta: {
      fileCount: bundle.fileCount,
      added: bundle.added,
      removed: bundle.removed,
      truncated: bundle.truncated,
      guidelinesIncluded: !!bundle.guidelinesIncluded,
      callersCount: Number(bundle.callersCount) || 0,
      fileContextsCount: Number(bundle.fileContextsCount) || 0,
    },
    durationMs: Date.now() - startedAt,
  };
}

module.exports = {
  detectModelFamily,
  pickSecondOpinionProvider,
  buildDuetBundle,
  runDuetReview,
  parseJsonResponse,
  loadProjectGuidelines,
};
