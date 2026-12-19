// Item 52: plain-language lines for the plugin marketplaces panel (ClaudeMarketplaces.jsx).
/** Item 52: " 2 updates ready: a, b." after Refresh ('' when nothing was checked). */
export function updatesLine(c) {
  if (!c || !c.ok) return '';
  const n = (c.updates || []).length;
  const fail = (c.errors || []).length ? ` Could not check ${c.errors.length}.` : '';
  if (!n) return ` Installed plugins are up to date.${fail}`;
  return ` ${n} update${n === 1 ? '' : 's'} ready: ${c.updates.slice(0, 4).join(', ')}${n > 4 ? '…' : ''}.${fail}`;
}
