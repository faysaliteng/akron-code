// Item 52: plain-language lines for the plugin marketplaces panel (ClaudeMarketplaces.jsx).
// Hunt 59 (r1, item 17): whole sentences are templates; the panel passes tf()/tfCount() so each
// language keeps its own wording. Without them (tests, Node) the English template is filled in.
const fill = (tpl, vars) => String(tpl).replace(/\{(\w+)\}/g, (m, k) => (vars && vars[k] != null ? String(vars[k]) : m));
const EN = {
  tf: (tpl, vars) => fill(tpl, vars),
  tfCount: (n, forms, vars) => fill(Number(n) === 1 ? forms.one : forms.other, { ...(vars || {}), n }),
};
/** Item 52: " 2 updates ready: a, b." after Refresh ('' when nothing was checked). */
export function updatesLine(c, t = EN) {
  if (!c || !c.ok) return '';
  const { tf, tfCount } = t || EN;
  const n = (c.updates || []).length;
  const fail = (c.errors || []).length ? ' ' + tfCount(c.errors.length, { one: 'Could not check {n}.', other: 'Could not check {n}.' }) : '';
  if (!n) return ' ' + tf('Installed plugins are up to date.') + fail;
  return ' ' + tfCount(n, { one: '{n} update ready: {names}.', other: '{n} updates ready: {names}.' }, { names: c.updates.slice(0, 4).join(', ') + (n > 4 ? '…' : '') }) + fail;
}
