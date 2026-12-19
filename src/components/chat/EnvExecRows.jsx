import React from 'react';
import { Icon } from '../Icon.jsx';
import { containerChoices, wslChoices } from '../../utils/envSwitch.js';
import { dirGlyph } from '../../utils/r1-hunt59.js';

// The chat environment picker's Dev Containers and WSL rows (1.8.1). Each opens a flyout listing what
// Settings › Environments set up (dev containers by project; WSL distros on Windows only). Picking one
// makes the chat's shell tool and terminals run inside it; its files stay on this computer.

export const EXEC_ROW_TEXT = {
  containers: { title: 'Dev Containers', sub: "Runs inside the project's container", empty: 'Set one up in Settings › Environments' },
  wsl: { title: 'WSL', sub: 'Runs inside a Linux distro on Windows', empty: 'No WSL distros installed.' },
  sect: { containers: { title: 'Dev Containers' }, wsl: { title: 'WSL Distros' } },
  add: { label: 'Set up a dev container…' },
};

function FlyoutRow({ row, onPick }) {
  return (
    <button
      type="button"
      className={'env-menu-row' + (row.on ? ' on' : '')}
      onClick={() => onPick(row)}
      data-testid={`env-${row.kind}-row`}
    >
      <Icon name={row.icon} size={13} />
      <div className="env-menu-row-meta">
        <span className="env-menu-row-title">{row.label}</span>
        {row.sub ? <span className="env-menu-row-sub">{row.sub}</span> : null}
      </div>
      {row.on && <Icon name="Check" size={12} />}
    </button>
  );
}

/**
 * openKind: '' | 'container' | 'wsl' (which flyout is open); onToggle(kind) opens / closes one;
 * onPick(spec) switches; onOpenEnvironments() opens Settings › Environments.
 */
export function EnvExecRows({ envState, openKind, onToggle, onPick, onOpenEnvironments }) {
  const active = (envState && envState.active) || { kind: 'local' };
  const containers = containerChoices(envState);
  const distros = wslChoices(envState);
  const wslAvailable = Boolean(envState && envState.wsl && envState.wsl.available);
  const pick = (row) => onPick && onPick({ kind: row.kind, id: row.id, cwd: row.cwd || '' });
  return (
    <>
      <button
        type="button"
        className={'env-menu-row' + (active.kind === 'container' || openKind === 'container' ? ' on' : '')}
        onClick={() => onToggle('container')}
        aria-expanded={openKind === 'container'}
        data-testid="env-containers"
      >
        <Icon name="Box" size={14} />
        <div className="env-menu-row-meta">
          <span className="env-menu-row-title">{EXEC_ROW_TEXT.containers.title}</span>
          <span className="env-menu-row-sub">{containers.length ? EXEC_ROW_TEXT.containers.sub : EXEC_ROW_TEXT.containers.empty}</span>
        </div>
        <span style={{ opacity: 0.65 }} aria-hidden="true">{dirGlyph('next') /* hunt 59 (r1, item 18): mirrored in right-to-left */}</span>
      </button>

      {wslAvailable && (
        <button
          type="button"
          className={'env-menu-row' + (active.kind === 'wsl' || openKind === 'wsl' ? ' on' : '')}
          onClick={() => onToggle('wsl')}
          aria-expanded={openKind === 'wsl'}
          data-testid="env-wsl"
        >
          <Icon name="CommandLinePrompt" size={14} />
          <div className="env-menu-row-meta">
            <span className="env-menu-row-title">{EXEC_ROW_TEXT.wsl.title}</span>
            <span className="env-menu-row-sub">{distros.length ? EXEC_ROW_TEXT.wsl.sub : EXEC_ROW_TEXT.wsl.empty}</span>
          </div>
          <span style={{ opacity: 0.65 }} aria-hidden="true">{dirGlyph('next') /* hunt 59 (r1, item 18): mirrored in right-to-left */}</span>
        </button>
      )}

      {openKind === 'container' && (
        <div className="env-flyout">
          <div className="env-flyout-sect">{EXEC_ROW_TEXT.sect.containers.title}</div>
          {containers.map((row) => <FlyoutRow key={row.id} row={row} onPick={pick} />)}
          <div className="env-sep" />
          <button type="button" className="env-menu-row" onClick={() => onOpenEnvironments && onOpenEnvironments()} data-testid="env-add-container">
            <Icon name="Add" size={13} />
            <span className="env-menu-row-title">{EXEC_ROW_TEXT.add.label}</span>
          </button>
        </div>
      )}

      {openKind === 'wsl' && wslAvailable && (
        <div className="env-flyout">
          <div className="env-flyout-sect">{EXEC_ROW_TEXT.sect.wsl.title}</div>
          {distros.map((row) => <FlyoutRow key={row.id} row={row} onPick={pick} />)}
          {!distros.length && <div className="env-menu-row-sub" style={{ padding: '6px 10px' }}>{EXEC_ROW_TEXT.wsl.empty}</div>}
        </div>
      )}
    </>
  );
}

export default EnvExecRows;
