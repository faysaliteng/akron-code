import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Icon, ModelLogo } from '../Icon.jsx';
import { CliLoginModal, useCliLogin } from '../CliLoginModal.jsx';
import { uniqueCustomProviderId } from '../../utils/r2-guards.js';

export function OrchPaidProvidersPanel({ orchestrator, saveOrch, onProvidersLoaded, onPoolMutated, onOpenAccounts }) {
  const [providers, setProviders] = useState([]);
  const [selectedId, setSelectedId] = useState('openrouter');
  const [draftName, setDraftName] = useState('');
  const [draftBase, setDraftBase] = useState('');
  const [draftKey, setDraftKey] = useState('');
  const [newModelId, setNewModelId] = useState('');
  const [newModelTier, setNewModelTier] = useState('heavy');
  const [busy, setBusy] = useState(false);
  const [fetching, setFetching] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [errMsg, setErrMsg] = useState('');
  const [creatingCustom, setCreatingCustom] = useState(false);
  const [oauthProviders, setOauthProviders] = useState([]);
  const [oauthBusy, setOauthBusy] = useState('');
  const [detectingAll, setDetectingAll] = useState(false);
  const keyInputRef = useRef(null);

  const loadOauthStatus = useCallback(async () => {
    if (!window.autobot || !window.autobot.providerStatus) return;
    try {
      const r = await window.autobot.providerStatus();
      if (r && r.ok && r.status && Array.isArray(r.status.providers)) {
        setOauthProviders(r.status.providers);
      }
    } catch (_) {}
  }, []);

  const loadProviders = useCallback(async () => {
    loadOauthStatus();
    if (!window.autobot || !window.autobot.orchPaidProvidersGet) return;
    try {
      const res = await window.autobot.orchPaidProvidersGet();
      if (res && res.ok && Array.isArray(res.providers)) {
        setProviders(res.providers);
        if (onProvidersLoaded) onProvidersLoaded(res.providers);
      }
    } catch (_) {}
  }, [onProvidersLoaded, loadOauthStatus]);

  const cliLogin = useCliLogin({
    onSuccess: async () => {
      await loadOauthStatus();
      if (onPoolMutated) onPoolMutated();
      setStatusMsg('Subscription connected — models refreshed.');
    },
    onNotice: (msg) => setErrMsg(String(msg || '')),
  });

  const handleOauthConnect = async (pv) => {
    if (!pv) return;
    setErrMsg('');
    setStatusMsg('');
    if (pv.id === 'zai' && !pv.zcodeInstalled) {
      setCreatingCustom(false);
      setSelectedId('zai_coding');
      setTimeout(() => { try { keyInputRef.current?.focus(); } catch (_) {} }, 40);
      await cliLogin.start('zai', { forceApiKey: true });
      return;
    }
    await cliLogin.start(pv.id);
  };

  const handleAutoDetectAll = async () => {
    setDetectingAll(true);
    setErrMsg('');
    setStatusMsg('');
    try {
      await loadOauthStatus();
      if (window.autobot && window.autobot.orchAutoDetectModels) {
        const res = await window.autobot.orchAutoDetectModels();
        if (res && res.ok && Array.isArray(res.providers)) {
          setProviders(res.providers);
          if (onProvidersLoaded) onProvidersLoaded(res.providers);
          const hitNames = (res.probed || []).filter((x) => x && x.count > 0 && !x.error).map((x) => `${x.name} (${x.count})`);
          setStatusMsg(hitNames.length ? `Auto-detected live models: ${hitNames.join(', ')}.` : 'Checked all configured endpoints & OAuth accounts.');
        } else if (res && res.error) {
          setErrMsg(res.error);
        }
      } else {
        await loadProviders();
      }
      if (onPoolMutated) onPoolMutated();
    } catch (e) {
      setErrMsg(String((e && e.message) || e));
    } finally {
      setDetectingAll(false);
    }
  };

  useEffect(() => {
    loadProviders();
  }, [loadProviders]);

  const selected = creatingCustom
    ? null
    : (providers.find((p) => p.id === selectedId) || providers[0] || null);

  // Hunt 59: the typed key is cleared only when another provider is chosen; a reload that changes the
  // provider's name or address refreshes those two fields and keeps the key being typed.
  useEffect(() => {
    if (creatingCustom) {
      setDraftName('');
      setDraftBase('https://');
      setDraftKey('');
      return;
    }
    if (selected) setDraftKey('');
  }, [creatingCustom, selected?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (creatingCustom || !selected) return;
    setDraftName(selected.name || '');
    setDraftBase(selected.baseURL || '');
  }, [creatingCustom, selected?.id, selected?.name, selected?.baseURL]); // eslint-disable-line react-hooks/exhaustive-deps

  // Hunt 61: the id a new custom provider got from "Fetch Live /models", so Save keeps using it.
  const fetchedCustomRef = useRef('');
  useEffect(() => { fetchedCustomRef.current = ''; }, [creatingCustom, draftName]);
  const newCustomId = () => fetchedCustomRef.current || uniqueCustomProviderId(draftName, providers.map((p) => p && p.id));
  // The selection as it is now (read after an await: the user may have picked another provider).
  const selNowRef = useRef({ selectedId, creatingCustom });
  selNowRef.current = { selectedId, creatingCustom };

  const handleSave = async ({ autoAdd = false } = {}) => {
    setBusy(true);
    setErrMsg('');
    setStatusMsg('');
    const startSel = { selectedId, creatingCustom };
    try {
      // A new custom provider never takes a built-in provider's id (it replaced that preset's address and key).
      const id = creatingCustom
        ? newCustomId()
        : (selected && selected.id);
      if (!id) {
        setErrMsg('Select or name a provider first.');
        return;
      }
      const fetchedModels = (creatingCustom && fetchedCustomRef.current && (providers.find((p) => p && p.id === id) || {}).models) || [];
      const modelsList = creatingCustom
        ? [...(newModelId.trim() ? [{ id: newModelId.trim(), label: newModelId.trim(), tier: newModelTier }] : []), ...fetchedModels.filter((m) => m && m.id !== newModelId.trim())]
        : ((selected && selected.models) || []);
      const res = await window.autobot.orchPaidProviderSave({
        id,
        ...(creatingCustom ? { custom: true } : {}),
        ...(creatingCustom && fetchedCustomRef.current ? { custom: false } : {}), // a fetched one is saved already: update it
        name: draftName.trim() || (selected && selected.name) || id,
        baseURL: draftBase.trim(),
        apiKey: draftKey.trim(),
        models: modelsList,
        autoAddModels: autoAdd ? modelsList.slice(0, 6) : undefined,
      });
      if (!res || !res.ok) {
        setErrMsg((res && res.error) || 'Failed to save provider');
        return;
      }
      if (Array.isArray(res.providers)) {
        setProviders(res.providers);
        if (onProvidersLoaded) onProvidersLoaded(res.providers);
      }
      if (res.orchestrator && saveOrch && autoAdd) {
        saveOrch(res.orchestrator);
      }
      const now = selNowRef.current;
      const sameSelection = now.creatingCustom === startSel.creatingCustom && now.selectedId === startSel.selectedId;
      if (sameSelection) {
        setCreatingCustom(false);
        if (res.savedId) setSelectedId(res.savedId);
        setDraftKey('');
        if (newModelId.trim() && creatingCustom) setNewModelId('');
      }
      setStatusMsg(res.keyDropped ? res.notice : (autoAdd ? 'Key saved & models added to Orchestrator pool.' : 'Provider configuration saved.'));
      if (onPoolMutated) onPoolMutated();
    } catch (e) {
      setErrMsg(String((e && e.message) || e));
    } finally {
      setBusy(false);
    }
  };

  const handleClearKey = async () => {
    if (!selected) return;
    setBusy(true);
    setErrMsg('');
    setStatusMsg('');
    try {
      const res = await window.autobot.orchPaidProviderSave({
        id: selected.id,
        name: selected.name,
        baseURL: selected.baseURL,
        clearKey: true,
        models: selected.models || [],
      });
      if (!res || !res.ok) {
        setErrMsg((res && res.error) || 'Failed to clear API key');
        return;
      }
      if (Array.isArray(res.providers)) {
        setProviders(res.providers);
        if (onProvidersLoaded) onProvidersLoaded(res.providers);
      }
      if (res.orchestrator && saveOrch) saveOrch(res.orchestrator);
      setDraftKey('');
      setStatusMsg('API key cleared & disabled from active pool.');
      if (onPoolMutated) onPoolMutated();
    } catch (e) {
      setErrMsg(String((e && e.message) || e));
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteCustom = async () => {
    if (!selected || !selected.custom) return;
    setBusy(true);
    setErrMsg('');
    setStatusMsg('');
    try {
      const res = await window.autobot.orchPaidProviderDelete({ id: selected.id });
      if (!res || !res.ok) {
        setErrMsg((res && res.error) || 'Failed to remove provider');
        return;
      }
      if (Array.isArray(res.providers)) {
        setProviders(res.providers);
        if (onProvidersLoaded) onProvidersLoaded(res.providers);
      }
      if (res.orchestrator && saveOrch) saveOrch(res.orchestrator);
      setSelectedId('openrouter');
      setStatusMsg('Custom provider removed.');
      if (onPoolMutated) onPoolMutated();
    } catch (e) {
      setErrMsg(String((e && e.message) || e));
    } finally {
      setBusy(false);
    }
  };

  const handleFetchModels = async () => {
    if (!selected && !creatingCustom) return;
    setFetching(true);
    setErrMsg('');
    setStatusMsg('');
    try {
      const id = creatingCustom
        ? newCustomId() // never a built-in provider's id: "DeepSeek" here replaced that preset's address
        : selected.id;
      const res = await window.autobot.orchPaidProviderFetchModels({
        id,
        name: draftName.trim() || (selected && selected.name) || id,
        baseURL: draftBase.trim(),
        apiKey: draftKey.trim(),
      });
      if (!res || !res.ok) {
        setErrMsg((res && res.error) || 'Could not fetch /models from endpoint');
        return;
      }
      if (Array.isArray(res.providers)) {
        setProviders(res.providers);
        if (onProvidersLoaded) onProvidersLoaded(res.providers);
      }
      if (creatingCustom) fetchedCustomRef.current = id;
      setStatusMsg(`Fetched ${res.fetchedCount || (res.models && res.models.length) || 0} live models from endpoint.`);
    } catch (e) {
      setErrMsg(String((e && e.message) || e));
    } finally {
      setFetching(false);
    }
  };

  const handleAddModel = async () => {
    const mid = newModelId.trim();
    if (!mid || !selected) return;
    setBusy(true);
    setErrMsg('');
    setStatusMsg('');
    try {
      const prevModels = Array.isArray(selected.models) ? selected.models : [];
      const exists = prevModels.some((m) => m.id === mid);
      const nextModels = exists
        ? prevModels
        : [{ id: mid, label: mid, tier: newModelTier, contextWindow: 0 }, ...prevModels];
      const res = await window.autobot.orchPaidProviderSave({
        id: selected.id,
        name: draftName.trim() || selected.name,
        baseURL: draftBase.trim() || selected.baseURL,
        apiKey: draftKey.trim(),
        models: nextModels,
        autoAddModels: selected.hasKey || draftKey.trim() ? [{ id: mid, label: mid, tier: newModelTier }] : undefined,
      });
      if (!res || !res.ok) {
        setErrMsg((res && res.error) || 'Could not add model');
        return;
      }
      if (Array.isArray(res.providers)) {
        setProviders(res.providers);
        if (onProvidersLoaded) onProvidersLoaded(res.providers);
      }
      if (res.orchestrator && saveOrch) saveOrch(res.orchestrator);
      setNewModelId('');
      setStatusMsg(`Added ${mid} (${newModelTier}).`);
      if (onPoolMutated) onPoolMutated();
    } catch (e) {
      setErrMsg(String((e && e.message) || e));
    } finally {
      setBusy(false);
    }
  };

  const configuredCount = providers.filter((p) => p.hasKey).length;

  return (
    <div className="orch-paid-box" data-testid="orch-paid-providers">
      <div className="orch-paid-head">
        <div>
          <div className="orch-paid-title">OAuth Accounts &amp; Paid / Custom API Providers</div>
          <div className="orch-paid-sub">
            Connect OAuth (Claude, ChatGPT, Google Antigravity, Grok) or add/auto-detect API keys for Grok/xAI, Z.ai/GLM, Kimi/Moonshot, DeepSeek, OpenAI, Anthropic, Gemini, OpenRouter, or any OpenAI-compatible endpoint.
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <button
            type="button"
            data-testid="orch-autodetect-btn"
            className="btn-mini primary"
            disabled={detectingAll}
            onClick={handleAutoDetectAll}
          >
            <Icon name="Refresh" size={11} /> {detectingAll ? 'Detecting…' : 'Auto-Detect All Models'}
          </button>
          <span className="orch-paid-badge">{configuredCount} keyed</span>
        </div>
      </div>

      {oauthProviders.length > 0 && (
        // Sign-in lives in one place (Settings → Models & Accounts); here we
        // only show where things stand and link there.
        <div className="orch-paid-pills orch-oauth-summary" data-testid="orch-oauth-quickbar" style={{ paddingBottom: 6, borderBottom: '1px solid var(--border)' }}>
          {(() => {
            const ready = oauthProviders.filter((pv) => (pv.accounts || []).some((a) => !a.needsSignIn && !a.expired));
            return (
              <span className="muted" style={{ fontSize: 12 }}>
                Subscriptions signed in: {ready.length ? ready.map((pv) => String(pv.label || pv.id).replace(/\bCLI\s+CLI\b/gi, 'CLI')).join(', ') : 'none'}
              </span>
            );
          })()}
          {onOpenAccounts && (
            <button type="button" className="btn-mini" onClick={onOpenAccounts}>Manage sign-ins in Models &amp; Accounts →</button>
          )}
        </div>
      )}

      <div className="orch-paid-pills">
        {providers.map((p) => {
          const isSel = !creatingCustom && selected && selected.id === p.id;
          return (
            <button
              key={p.id}
              type="button"
              className={'orch-paid-pill' + (isSel ? ' sel' : '') + (p.hasKey ? ' ready' : '')}
              onClick={() => { setCreatingCustom(false); setSelectedId(p.id); setErrMsg(''); setStatusMsg(''); }}
              title={p.hasKey ? `${p.name || p.label || p.id} · Key saved (${p.keyHint || ''})` : `${p.name || p.label || p.id} · Set API key`}
            >
              <span className={'orch-paid-dot' + (p.hasKey ? ' ok' : '')} />
              <span>{String(p.name || p.label || p.id || '').replace(/\s*\([^)]*\)/, '')}</span>
            </button>
          );
        })}
        <button
          type="button"
          className={'orch-paid-pill custom-btn' + (creatingCustom ? ' sel' : '')}
          onClick={() => { setCreatingCustom(true); setErrMsg(''); setStatusMsg(''); }}
        >
          <Icon name="Plus" size={11} /> Custom Provider
        </button>
      </div>

      {(selected || creatingCustom) && (
        <div className="orch-paid-editor">
          <div className="orch-paid-grid">
            <label className="orch-paid-field">
              <span>Provider Name</span>
              <input
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
                placeholder="e.g. GhostMetal Production"
                disabled={!creatingCustom && selected && !selected.custom && selected.id !== 'ghostmetal'}
              />
            </label>
            <label className="orch-paid-field">
              <span>Base URL (OpenAI-compatible /v1)</span>
              <input
                value={draftBase}
                onChange={(e) => setDraftBase(e.target.value)}
                placeholder="https://api.example.com/v1"
                spellCheck={false}
              />
            </label>
          </div>

          <label className="orch-paid-field">
            <span>API Key {selected && selected.hasKey ? `(saved ${selected.keyHint})` : '(encrypted in Secret Store)'}</span>
            <input
              ref={keyInputRef}
              data-testid="orch-paid-key-input"
              type="password"
              value={draftKey}
              onChange={(e) => setDraftKey(e.target.value)}
              placeholder={selected && selected.hasKey ? `Saved (${selected.keyHint}) — paste new key to replace` : 'sk-…'}
              autoComplete="off"
            />
          </label>

          {!creatingCustom && selected && (
            <div className="orch-paid-addmodel">
              <input aria-label="Add custom model ID"
                value={newModelId}
                onChange={(e) => setNewModelId(e.target.value)}
                placeholder="Add custom model ID (e.g. deepseek/deepseek-v4, glm-5, ghostmetal-pro)"
                spellCheck={false}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleAddModel(); } }}
              />
              <select value={newModelTier} onChange={(e) => setNewModelTier(e.target.value)} aria-label="Model tier">
                <option value="small">small</option>
                <option value="heavy">heavy</option>
                <option value="critical">critical</option>
              </select>
              <button type="button" className="btn-mini" disabled={busy || !newModelId.trim()} onClick={handleAddModel}>
                + Add Model
              </button>
            </div>
          )}

          <div className="orch-paid-actions">
            <button
              type="button"
              className="btn-mini primary"
              disabled={busy || (!draftKey.trim() && !(selected && selected.hasKey))}
              onClick={() => handleSave({ autoAdd: true })}
            >
              {busy ? 'Saving…' : 'Save Key & Add Models to Pool'}
            </button>
            <button
              type="button"
              className="btn-mini"
              disabled={busy}
              onClick={() => handleSave({ autoAdd: false })}
            >
              Save Endpoint / Key Only
            </button>
            <button
              type="button"
              className="btn-mini"
              disabled={fetching || (!draftKey.trim() && !(selected && selected.hasKey) && !/^https?:\/\/(localhost|127\.0\.0\.1)/i.test(draftBase))}
              onClick={handleFetchModels}
            >
              <Icon name="Refresh" size={11} /> {fetching ? 'Fetching…' : 'Fetch Live /models'}
            </button>
            {selected && selected.hasKey && !creatingCustom && (
              <button type="button" className="btn-mini danger" disabled={busy} onClick={handleClearKey}>
                Clear Key
              </button>
            )}
            {selected && selected.custom && !creatingCustom && (
              <button type="button" className="btn-mini danger" disabled={busy} onClick={handleDeleteCustom}>
                Delete
              </button>
            )}
          </div>

          {errMsg && <p className="orch-paid-msg err">{errMsg}</p>}
          {statusMsg && <p className="orch-paid-msg ok">{statusMsg}</p>}
        </div>
      )}
      <CliLoginModal controller={cliLogin} />
    </div>
  );
}
