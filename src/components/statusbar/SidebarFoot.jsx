import React, { useRef, useState } from 'react';
import { Icon } from '../Icon.jsx';
import { Popover } from './Popover.jsx';
import { revealDisabledReason } from './corners.js';
import { tf } from '../../i18n-dom.js';
import '../../styles/statusbar-corners.css';
import { reloadPage } from '../../utils/reloadPage.js';

const RELEASES_URL = 'https://akroncode.dev/changelog';
const COMMUNITY_URL = 'https://akroncode.dev/community';
const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || '');
const mod = isMac ? '⌘' : 'Ctrl+';

// Item 69 (a): a row of four quiet icons above the account row: Settings, Help, Show current
// chat and the Mission board. Each reuses an action Akron already has (settings sections, the
// tour and guide, the changelog page, Runtimes & Updates, the Mission panel); "Restart Akron"
// is the one new call (autobot:relaunchApp).
export function SidebarFoot({ collapsed, activeId, panel, setPanel, openSettingsAt, openTutorial, running = 0, setNotice }) {
  const [helpOpen, setHelpOpen] = useState(false);
  const helpRef = useRef(null);
  const api = typeof window !== 'undefined' ? window.autobot : null;
  const reason = revealDisabledReason({ activeId });
  const missionOpen = panel === 'mission';

  const reveal = () => {
    if (reason) return;
    if (panel !== 'chats') setPanel('chats');
    // ProjectsSidebar unfolds the chat's project and branch, scrolls to the row and flashes it.
    setTimeout(() => {
      const detail = { id: activeId, found: false };
      window.dispatchEvent(new CustomEvent('akron:reveal-conv', { detail }));
      setTimeout(() => { if (!detail.found && setNotice) setNotice('The open chat is not in the sidebar list (it may be filtered out or archived).'); }, 400);
    }, panel !== 'chats' ? 60 : 0);
  };
  const go = (fn) => () => { setHelpOpen(false); fn(); };
  const restart = async () => {
    setHelpOpen(false);
    if (running > 0 && !window.confirm(running === 1 ? tf('An agent is working. Restart Akron anyway? Its turn stops.') : tf('{count} agents are working. Restart Akron anyway? Their turns stop.', { count: running }))) return;
    try { if (api && api.relaunchApp) await api.relaunchApp(); else reloadPage(); } catch (_) { reloadPage(); }
  };
  const help = [
    { icon: 'Keyboard', label: 'Keyboard shortcuts', keys: mod + '/', onClick: go(() => openSettingsAt('shortcuts')) },
    { icon: 'GraduationCap', label: 'Take the tour', onClick: go(() => openTutorial('tour')) },
    { icon: 'Book', label: 'Guide', onClick: go(() => openTutorial('guide')) },
    'sep',
    { icon: 'Bug', label: 'Send feedback', onClick: go(() => openSettingsAt('feedback')) },
    { icon: 'File', label: 'Changelog', onClick: go(() => { try { if (api && api.openExternal) api.openExternal(RELEASES_URL); else window.open(RELEASES_URL, '_blank'); } catch (_) {} }) },
    { icon: 'Users', label: 'Community', onClick: go(() => { try { if (api && api.openExternal) api.openExternal(COMMUNITY_URL); else window.open(COMMUNITY_URL, '_blank'); } catch (_) {} }) },
    { icon: 'Download', label: 'Check for updates', onClick: go(() => openSettingsAt('runtimes')) },
    'sep',
    { icon: 'ArrowClockwise', label: 'Restart Akron', onClick: restart },
  ];

  return (
    <div className="sbc-foot" role="toolbar" aria-label="Sidebar tools">
      <button type="button" className="sbc-foot-btn" title={`Settings (${mod},)`} aria-label="Settings" onClick={() => openSettingsAt('system')}>
        <Icon name="Settings" size={14} />
      </button>
      <span ref={helpRef} className="sbc-foot-anchor">
        <button type="button" className={'sbc-foot-btn' + (helpOpen ? ' on' : '')} title="Help" aria-label="Help" aria-haspopup="menu" aria-expanded={helpOpen} onClick={() => setHelpOpen((v) => !v)}>
          <Icon name="Help" size={14} />
        </button>
      </span>
      <button type="button" className="sbc-foot-btn" title={reason || 'Show current chat in the sidebar'} aria-label="Show current chat" disabled={Boolean(reason)} onClick={reveal}>
        <Icon name="Location" size={14} />
      </button>
      <button type="button" className={'sbc-foot-btn' + (missionOpen ? ' on' : '')} title={missionOpen ? 'Close the Mission board' : 'Open the Mission board (live session health)'} aria-label="Mission board" aria-pressed={missionOpen} onClick={() => setPanel(missionOpen ? 'chats' : 'mission')}>
        <Icon name="Grid" size={14} />
      </button>
      <Popover open={helpOpen} anchorRef={helpRef} onClose={() => setHelpOpen(false)} place={collapsed ? 'right' : 'above'} label="Help" className="sbc-pop-help">
        <div role="menu" aria-label="Help">
          {help.map((it, i) => (it === 'sep'
            ? <div key={'s' + i} className="account-menu-sep" />
            : (
              <button key={it.label} type="button" role="menuitem" className="account-menu-item" onClick={it.onClick}>
                <Icon name={it.icon} size={14} />
                <span className="account-menu-label">{it.label}</span>
                {it.keys && <kbd>{it.keys}</kbd>}
              </button>
            )))}
        </div>
      </Popover>
    </div>
  );
}
