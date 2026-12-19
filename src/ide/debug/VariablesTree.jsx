import React, { useState } from 'react';
import { onActivateKey } from '../../utils/a11y.js';

// One expandable variable. Children load lazily through loadChildren(ref).
export function VariableNode({ name, value, type, variablesReference, depth = 0, loadChildren, initialChildren, defaultOpen = false, trailing }) {
  const expandable = variablesReference > 0 || Array.isArray(initialChildren);
  const [open, setOpen] = useState(defaultOpen);
  const [children, setChildren] = useState(initialChildren || null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const toggle = async () => {
    if (!expandable) return;
    const next = !open;
    setOpen(next);
    if (next && !children && variablesReference > 0 && loadChildren) {
      setLoading(true);
      try { setChildren(await loadChildren(variablesReference)); setError(''); } catch (err) { setError(err.message || String(err)); }
      setLoading(false);
    }
  };

  return (
    <div className="ide-dap-var">
      <div
        className={'ide-dap-var-row' + (expandable ? ' expandable' : '')}
        style={{ paddingInlineStart: 6 + depth * 12 }}
        onClick={toggle}
        title={type ? `${name}: ${type}` : name}
        role={expandable ? 'button' : undefined}
        tabIndex={expandable ? 0 : undefined}
        onKeyDown={expandable ? onActivateKey(toggle) : undefined}
        aria-expanded={expandable ? open : undefined}
      >
        <span className="ide-dap-twisty">{expandable ? (open ? '▾' : '▸') : ''}</span>
        <span className="ide-dap-var-name">{name}</span>
        {value !== undefined && value !== null && value !== '' && <span className="ide-dap-var-sep">=</span>}
        <span className="ide-dap-var-value">{value}</span>
        {trailing}
      </div>
      {open && (
        <div>
          {loading && <div className="ide-dap-var-note" style={{ paddingInlineStart: 18 + depth * 12 }}>Loading…</div>}
          {error && <div className="ide-dap-var-note err" style={{ paddingInlineStart: 18 + depth * 12 }}>{error}</div>}
          {(children || []).map((c, i) => (
            <VariableNode
              key={`${c.name}#${i}`}
              name={c.name}
              value={c.value}
              type={c.type}
              variablesReference={c.variablesReference}
              depth={depth + 1}
              loadChildren={loadChildren}
            />
          ))}
          {children && !children.length && !loading && !error && <div className="ide-dap-var-note" style={{ paddingInlineStart: 18 + depth * 12 }}>(empty)</div>}
        </div>
      )}
    </div>
  );
}

// Scopes of the selected frame. The first scope comes with its variables.
export function ScopesTree({ scopes = [], loadChildren, resetKey }) {
  if (!scopes.length) return null;
  return (
    <div key={resetKey}>
      {scopes.map((s, i) => (
        <VariableNode
          key={`${resetKey}:${s.name}:${i}`}
          name={s.name}
          value=""
          variablesReference={s.variablesReference}
          initialChildren={Array.isArray(s.variables) ? s.variables : undefined}
          defaultOpen={Array.isArray(s.variables)}
          loadChildren={loadChildren}
        />
      ))}
    </div>
  );
}
