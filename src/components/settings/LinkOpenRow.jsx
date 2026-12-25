import React, { useEffect, useState } from 'react';
import { linkPreference, setLinkPreference } from '../../utils/linkOpen.js';
import { platformKeys } from '../../ide/shortcuts.js';

// Settings → General: where web links open. The same choice the first link
// click asks for; ⌘-click always opens a link the other way.
export function LinkOpenRow() {
  const [pref, setPref] = useState(() => linkPreference() || 'app');
  useEffect(() => {
    const on = () => setPref(linkPreference() || 'app');
    window.addEventListener('akron:link-open-changed', on);
    return () => window.removeEventListener('akron:link-open-changed', on);
  }, []);
  return (
    <div className="row" data-testid="link-open-row">
      <label>Open links
        <select value={pref} onChange={(e) => { setPref(e.target.value); setLinkPreference(e.target.value); }}>
          <option value="app">In Akron, beside the chat (the agent can see the page)</option>
          <option value="browser">In my default browser</option>
        </select>
        <span className="muted" style={{ display: 'block', marginTop: 4, fontSize: 12 }}>{platformKeys('⌘-click')} a link to open it the other way.</span>
      </label>
    </div>
  );
}
