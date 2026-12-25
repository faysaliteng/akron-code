import React, { useState, useMemo, useRef, useEffect } from 'react';
import { searchKey, canReplaceAll } from '../utils/r2-guards.js';
import { tf } from '../i18n-dom.js';

const foundLine = (n, files) => (n === 1 ? tf('1 result in 1 file') : files === 1 ? tf('{n} results in 1 file', { n }) : tf('{n} results in {files} files', { n, files }));

export function SearchPanel({ cwd, onOpenMatch, onNotify, onFilesMutated, Icon, excludeGlobs = [] }) {
  const [query, setQuery] = useState('');
  const [replacement, setReplacement] = useState('');
  const [showReplace, setShowReplace] = useState(false);
  const [isRegex, setIsRegex] = useState(false);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [includeGlob, setIncludeGlob] = useState('');
  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState({ matches: [], engine: '', truncated: false, key: '' });
  // Hunt 59: each search is numbered and only the newest answer is shown; the results remember the
  // query they belong to, and Replace All runs only while that is still the query in the box.
  const seqRef = useRef(0);
  useEffect(() => () => { seqRef.current += 1; }, []);
  const currentKey = searchKey({ cwd, query, isRegex, caseSensitive, includeGlob, excludeGlobs });

  const runSearch = async (e) => {
    if (e) e.preventDefault();
    if (!query.trim() || !cwd) return;
    const mine = ++seqRef.current;
    const key = currentKey;
    setLoading(true);
    try {
      const r = await window.autobot.ideSearch({
        cwd,
        query: query.trim(),
        isRegex,
        caseSensitive,
        includeGlob: includeGlob.trim() || undefined,
        excludeGlobs: excludeGlobs && excludeGlobs.length ? excludeGlobs : undefined, // search.exclude
      });
      if (mine !== seqRef.current) return;
      if (r && r.ok) setResults({ ...r, key });
      else onNotify && onNotify('❌ Search error: ' + (r?.error || 'failed'));
    } catch (err) {
      if (mine === seqRef.current && onNotify) onNotify('❌ Search error: ' + ((err && err.message) || String(err)));
    } finally {
      if (mine === seqRef.current) setLoading(false);
    }
  };

  const replaceReady = canReplaceAll(results, currentKey);
  const runReplaceAll = async () => {
    if (!query.trim() || !cwd) return;
    if (!replaceReady) { onNotify && onNotify('Search first: Replace All works on the results shown for this exact query.'); return; }
    const fileCount = new Set((results.matches || []).map((m) => m.relPath || m.file)).size;
    const ask = tf('Replace {matches} matches in {files} files with "{replacement}"? Files are changed on disk at once.', { matches: (results.matches || []).length + (results.truncated ? '+' : ''), files: fileCount, replacement });
    if (!window.confirm(ask)) return;
    seqRef.current += 1; // a search still running belongs to the text before the replace
    setLoading(true);
    try {
      const r = await window.autobot.ideReplace({
        cwd,
        query: query.trim(),
        replacement,
        isRegex,
        caseSensitive,
        includeGlob: includeGlob.trim() || undefined,
        excludeGlobs: excludeGlobs && excludeGlobs.length ? excludeGlobs : undefined,
      });
      if (r && r.ok) {
        const sk = Array.isArray(r.skipped) ? r.skipped : [];
        const skNote = sk.length
          ? ` Skipped ${sk.length} file(s): ${sk.slice(0, 5).map((x) => `${String(x.file || '').split(/[\\/]/).pop()} (${x.reason || 'skipped'})`).join(', ')}${sk.length > 5 ? `, +${sk.length - 5} more` : ''}.`
          : '';
        onNotify && onNotify(!r.replacements && sk.length
          ? `⚠️ Nothing replaced.${skNote}`
          : `✅ Replaced ${r.replacements} occurrence(s) across ${r.filesChanged} file(s).${skNote}`);
        onFilesMutated && onFilesMutated();
        await runSearch();
      } else {
        onNotify && onNotify('❌ Replace error: ' + (r?.error || 'failed'));
      }
    } catch (err) {
      onNotify && onNotify('❌ Replace error: ' + ((err && err.message) || String(err)));
    } finally {
      setLoading(false);
    }
  };

  const grouped = useMemo(() => {
    const map = new Map();
    for (const m of results.matches || []) {
      const arr = map.get(m.relPath) || [];
      arr.push(m);
      map.set(m.relPath, arr);
    }
    return [...map.entries()];
  }, [results.matches]);

  return (
    <div className="ide-panel">
      <div className="ide-panel-head">
        <span className="ide-panel-title">Search</span>
        <button
          type="button"
          className="ide-icon-btn"
          title="Toggle Replace"
          onClick={() => setShowReplace((v) => !v)}
        >
          <Icon name={showReplace ? 'CaretUp' : 'CaretDown'} size={13} />
        </button>
      </div>
      <form className="ide-search-form" onSubmit={runSearch}>
        <div className="ide-search-box">
          <input aria-label="Search in project (Enter)…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search in project (Enter)…"
          />
          <button type="button" className={'ide-flag-btn' + (caseSensitive ? ' on' : '')} title="Match Case" onClick={() => setCaseSensitive((v) => !v)}>Aa</button>
          <button type="button" className={'ide-flag-btn' + (isRegex ? ' on' : '')} title="Use Regular Expression" onClick={() => setIsRegex((v) => !v)}>.*</button>
        </div>
        {showReplace && (
          <div className="ide-search-box">
            <input aria-label="Replace with…"
              value={replacement}
              onChange={(e) => setReplacement(e.target.value)}
              placeholder="Replace with…"
            />
            <button type="button" className="ide-mini-action" title={replaceReady ? 'Replace all results shown' : 'Search first: Replace All works on the results shown for this exact query.'} onClick={runReplaceAll} disabled={loading || !query.trim() || !replaceReady}>All</button>
          </div>
        )}
        <input aria-label="Files to include"
          className="ide-glob-in"
          value={includeGlob}
          onChange={(e) => setIncludeGlob(e.target.value)}
          placeholder="files to include (e.g. *.jsx)"
        />
      </form>

      <div className="ide-search-meta">
        {loading ? 'Searching…' : foundLine((results.matches || []).length, grouped.length) + (results.engine ? ` · ${results.engine}` : '')}
      </div>

      <div className="ide-tree-scroll">
        {grouped.map(([rel, list]) => (
          <div key={rel} className="ide-search-group">
            <div className="ide-search-file">
              <span>{rel}</span>
              <span className="ide-search-cnt">{list.length}</span>
            </div>
            {list.map((m, idx) => (
              <button
                key={`${rel}:${m.line}:${m.column}:${idx}`}
                type="button"
                className="ide-search-hit"
                onClick={() => onOpenMatch && onOpenMatch(m.file, m.line, m.column)}
              >
                <span className="ide-hit-ln">{m.line}</span>
                <span className="ide-hit-txt">{m.text.trim()}</span>
              </button>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
