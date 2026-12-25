import React, { useEffect, useRef, useState } from 'react';
import { Icon } from '../Icon.jsx';
import { useDismiss } from '../../utils/appHelpers.jsx';
import { reloadPage } from '../../utils/reloadPage.js';

const RELEASES_URL = 'https://akroncode.dev/changelog';
const DOCS_URL = 'https://akroncode.dev/readme';
const PRICING_URL = 'https://akroncode.dev/pricing.html';
const PRO_PITCH = 'Every feature of Akron Code is free. Pro ($10/month or $96/year) adds Akron’s hosted decision maker, which picks the model for each message on Akron’s server.';

const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || '');
const mod = isMac ? '⌘' : 'Ctrl+';

/**
 * Sidebar account row, as in the Claude app: one button (avatar, name, plan)
 * that raises the account menu: Settings ⌘,,
 * Keyboard shortcuts ⌘/, Usage, Language, Get help, Diagnose & repair
 * (Akron Doctor in Settings → General), Send feedback,
 * View changelog, Get API keys, Sign-ins. Each item opens the matching
 * settings section (ids from the section list in App.jsx).
 */
export function AccountMenu({ label, openSettingsAt, onOpenGuide, onOpenSetup }) {
  const [open, setOpen] = useState(false);
  const [who, setWho] = useState({ name: '', version: '' });
  const ref = useRef(null);
  useEffect(() => {
    let alive = true;
    const api = typeof window !== 'undefined' ? window.autobot : null;
    if (api && api.getVersion) api.getVersion().then((v) => { if (alive && v) setWho({ name: v.user || '', version: v.app || '' }); }).catch(() => {});
    return () => { alive = false; };
  }, []);
  // Akron account (akroncode.dev): plan, days left, manage, sign out.
  const [acct, setAcct] = useState(null);
  const [acctChecked, setAcctChecked] = useState(false);
  useEffect(() => {
    const api = typeof window !== 'undefined' ? window.autobot : null;
    if (api && api.licenseStatus) api.licenseStatus().then((s) => setAcct(s && s.gate && s.email ? s : null)).catch(() => {}).finally(() => setAcctChecked(true));
    else setAcctChecked(true);
  }, [open]);
  // Plans (owner, 19 Dec 2026): every feature is free. Pro adds only Akron's hosted decision maker, so the
  // "Get Pro" link shows only without it and names what it adds.
  const planLabel = planLabelFor(acct);
  const offerPro = Boolean(acct && !acct.serverKey);
  // Item 103: the signed-in account's name, never the computer's login name while signed in (a shared
  // screenshot or recording showed the Mac's user name). The login name is only for a build without sign-in.
  const name = accountNameFor(acct, acctChecked ? who.name : '');
  useDismiss(open, [ref], () => setOpen(false));

  // ⌘/ (Ctrl+/) opens the keyboard shortcuts list from anywhere.
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') { setOpen(false); return; }
      if ((e.metaKey || e.ctrlKey) && e.key === '/') { // with Shift too: "/" is Shift+7 on a German keyboard
        e.preventDefault();
        openSettingsAt('shortcuts');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openSettingsAt]);

  // Hunt 60: Pro is bought on akroncode.dev, and the app only checked the licence at start and every 6 hours, so a
  // new Pro account kept "Get Pro" and Auto without Akron's hosted decision maker for hours. After "Get Pro" or
  // "Manage account & billing", coming back to this window checks the licence (LicenseGate's akron-license-check).
  const planCheck = useRef(planReturnCheck());
  useEffect(() => {
    const onFocus = () => { if (planCheck.current.onFocus()) { try { window.dispatchEvent(new Event('akron-license-check')); } catch (_) {} } };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);

  const go = (fn) => () => { setOpen(false); fn(); };
  const external = (url) => () => {
    setOpen(false);
    try { window.autobot && window.autobot.openExternal ? window.autobot.openExternal(url) : window.open(url, '_blank'); } catch (_) {}
  };
  const billing = (url) => () => { planCheck.current.arm(); external(url)(); };
  const items = [
    { icon: 'Settings', label: 'Settings', keys: mod + ',', onClick: go(() => openSettingsAt('system')) },
    { icon: 'Keyboard', label: 'Keyboard shortcuts', keys: mod + '/', onClick: go(() => openSettingsAt('shortcuts')) },
    { icon: 'Activity', label: 'Usage & limits', onClick: go(() => openSettingsAt('providers')) },
    { icon: 'Globe', label: 'Language', onClick: go(() => openSettingsAt('system')) },
    'sep',
    { icon: 'Info', label: 'Get help', onClick: onOpenGuide ? go(onOpenGuide) : external(DOCS_URL) },
    ...(onOpenSetup ? [{ icon: 'Sparkles', label: 'Set up Akron again', onClick: go(onOpenSetup) }] : []),
    { icon: 'Activity', label: 'Diagnose & repair', onClick: go(() => { try { sessionStorage.setItem('akron:openDoctor', '1'); } catch (_) {} openSettingsAt('system'); }) },
    { icon: 'Bug', label: 'Send feedback', onClick: go(() => openSettingsAt('feedback')) },
    { icon: 'File', label: 'View changelog', onClick: external(RELEASES_URL) },
    'sep',
    { icon: 'Key', label: 'Get API keys', onClick: go(() => openSettingsAt('providers')) },
    { icon: 'Lock', label: 'Sign-ins & accounts', onClick: go(() => openSettingsAt('providers')) },
    ...(acct ? ['sep',
      // Owner, 2 Dec 22:27: a long address ran outside the menu → it truncates (full address on hover), the plan is a badge.
      { icon: 'User', label: acct.email, title: acct.email + (planLabel ? ' · ' + planLabel : ''), badge: planLabel || '', onClick: external(acct.accountUrl) },
      ...(offerPro ? [{ icon: 'Sparkles', label: 'Get Pro: Akron’s hosted decision maker', title: PRO_PITCH, onClick: billing(acct.pricingUrl || PRICING_URL) }] : []),
      // Hunt 53: the licence lease could not be renewed (server unreachable): the tier stays on for a few days, say so.
      ...(acct.notice ? [{ icon: 'Warning', label: 'Licence renewal pending', title: acct.notice, onClick: external(acct.accountUrl) }] : []),
      { icon: 'CreditCard', label: 'Manage account & billing', onClick: billing(acct.billingUrl) },
      { icon: 'Logout', label: 'Sign out of Akron', onClick: go(async () => { try { await window.autobot.licenseSignOut(); } catch (_) {} reloadPage(); }) },
    ] : []),
  ];

  return (
    <div className="account-menu" ref={ref}>
      <button type="button" className={'sidebar-settings-btn account-row' + (open ? ' active' : '')} title={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className="account-avatar" aria-hidden="true">{name.charAt(0)}</span>
        <span className="label account-name"><span className="account-who">{name}</span><span className="account-plan"> · Akron{who.version ? ' ' + who.version : ''}</span></span>
        <Icon name={open ? 'CaretDown' : 'CaretUp'} size={12} className="account-caret" />
      </button>
      {open && (
        <div className="account-menu-pop" role="menu">
          {/* Item 103 F1: the head named the computer's login name above the account's own rows. */}
          <div className="account-menu-head">{name}</div>
          {items.map((it, i) => (it === 'sep'
            ? <div key={'s' + i} className="account-menu-sep" />
            : (
              <button key={it.label} type="button" role="menuitem" className="account-menu-item" title={it.title || undefined} onClick={it.onClick}>
                <Icon name={it.icon} size={14} />
                <span className="account-menu-label">{it.label}</span>
                {it.badge && <span className="account-menu-badge">{it.badge}</span>}
                {it.keys && <kbd>{it.keys}</kbd>}
              </button>
            )))}
        </div>
      )}
    </div>
  );
}

/**
 * Hunt 60: after the billing pages were opened, each return to the window (focus) may check the licence: at most
 * once a minute, for 30 minutes (paying can take a while). Pure apart from the clock; tested.
 */
export function planReturnCheck({ windowMs = 30 * 60 * 1000, gapMs = 60 * 1000, clock = () => Date.now() } = {}) {
  let until = 0;
  let last = 0;
  return {
    arm() { until = clock() + windowMs; last = 0; },
    onFocus() {
      const t = clock();
      if (t > until || t - last < gapMs) return false;
      last = t;
      return true;
    },
  };
}

/**
 * The name on the account row (item 103). Signed in: the account's name, else the part of its email
 * before the @. Signed out (a build without sign-in): the computer's login name. Else "Akron Code".
 */
export function accountNameFor(acct, loginName) {
  const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
  if (acct && acct.email) {
    const n = String(acct.name || '').trim();
    if (n) return n;
    const local = String(acct.email).split('@')[0].trim();
    return local ? cap(local) : 'Akron Code';
  }
  const u = String(loginName || '').trim();
  return u ? cap(u) : 'Akron Code';
}

/**
 * The plan badge in the account menu: Free · Pro (monthly) · Pro (yearly) · Lifetime (sold before 19 Dec 2026).
 * A running trial from before then shows as Free (every feature is free now). The Pro period comes from the
 * signed licence (`proPeriod`), else the cached licence's plan.
 */
const PERIOD_LABEL = { monthly: 'Pro (monthly)', quarterly: 'Pro (quarterly)', yearly: 'Pro (yearly)', org_monthly: 'Pro (monthly)' };
export function planLabelFor(acct) {
  const l = acct && acct.license;
  if (!acct || !l) return '';
  switch (acct.tier) {
    case 'trial':
    case 'free': return 'Free';
    case 'lifetime': return acct.serverKey ? 'Lifetime + Pro' : 'Lifetime';
    case 'pro': return l.plan === 'comp' || l.plan === 'org_comp' ? 'Pro (gift)' : (PERIOD_LABEL[acct.proPeriod] || PERIOD_LABEL[l.plan] || 'Pro');
    default: break;
  }
  if (l.status === 'lifetime' || l.plan === 'lifetime') return 'Lifetime';
  if (l.status === 'active' && l.active) return PERIOD_LABEL[l.plan] || 'Pro';
  return 'Free';
}
