import React, { useState, useEffect, useRef } from 'react';
import { Icon, ModelLogo } from '../Icon.jsx';
import { PlanUsageList } from './PlanUsagePanel.jsx';
import { DEFAULT_TYPOGRAPHY, normalizeTypography } from '../../typography.js';
import { LOOK_ACCENTS } from '../firstrun/firstRun.js';
import { SIDEBAR_MIN, SIDEBAR_MAX, clampSidebar } from '../../utils/sidebarWidth.js';
import { surfaceFinishOf, bgPatternOf } from '../../utils/surfaceFinish.js';
import { setVisibleInterval, clearVisibleInterval } from '../../utils/visibilityTimers.js';
import { takeSettingsFocus } from '../../utils/settingsFocus.js';
import { ErrorState, LoadingState } from '../common/States.jsx';
import { isComposingEvent } from '../../utils/imeGuard.js';
import { fmtDateTime, fmtNumber } from '../../utils/intl.js';
import { tr, tfCount } from '../../utils/r1-i18n.js';
import { copyText, settleConfig, clearBuiltInBrowser } from '../../utils/r1-hunt59.js';

export const ACCENT_PRESETS = [
  { id: 'emerald', label: 'Emerald', hex: '#10b981' },
  { id: 'cyan', label: 'Cyan', hex: '#06b6d4' },
  { id: 'blue', label: 'Blue', hex: '#3b82f6' },
  { id: 'violet', label: 'Violet', hex: '#8b5cf6' },
  { id: 'amber', label: 'Amber', hex: '#f59e0b' },
  { id: 'rose', label: 'Rose', hex: '#f43f5e' },
];

export const UI_DESIGN_PREFS_KEY = 'akron.uiDesignPrefs';

export const DEFAULT_APPEARANCE_SETTINGS = {
  theme: 'dark',
  surfaceFinish: 'emerald-carbon',
  keepEmerald: false,
  keepClean: false,
  keepSolid: false,
  accentColor: '#10b981',
  bgPattern: 'carbon-weave',
  uiDensity: 'comfortable',
  chatWidth: 'standard',
  chatCustomWidth: 768,
  outputWidthMode: 'match',
  outputCustomWidth: 768,
  chatSidePadding: 64,
  outputSidePadding: 12,
  chatAlignment: 'centered',
  userPromptAlign: 'antigravity',
  messageGap: 16,
  codeBlockMaxHeight: 0,
  messageStyle: 'editorial',
  borderRadius: 'balanced',
  chatFontSize: 14,
  codeFontSize: 12.5,
  lineHeight: 1.58,
  uiFontFamily: 'inter',
  sidebarWidth: 256,
  actionButtonScale: 'compact',
  messageTimestamps: 'both',
  showTimestamps: true,
  timestampFormat: 'date-time',
  actionBarStyle: 'compact',
  accentGlow: 'subtle',
  glassBlur: 'standard',
  showModelBadge: true,
  showAvatars: true,
  showFloatingToolbar: false,
};

function hexToRgb(hex) {
  const clean = String(hex || '').trim().replace(/^#/, '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return [16, 185, 129];
  return [
    parseInt(full.slice(0, 2), 16),
    parseInt(full.slice(2, 4), 16),
    parseInt(full.slice(4, 6), 16),
  ];
}

function shadeHex(hex, factor) {
  const [r, g, b] = hexToRgb(hex);
  const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));
  const mix = (c) => (factor >= 0 ? c + (255 - c) * factor : c * (1 + factor));
  return '#' + [clamp(mix(r)), clamp(mix(g)), clamp(mix(b))].map((v) => v.toString(16).padStart(2, '0')).join('');
}

/** The text on a button in the accent colour: white, or the dark ink where white cannot be read (4.5:1) and the ink reads better. */
export function textOnColor(hex) {
  const [r, g, b] = hexToRgb(hex).map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const white = 1.05 / (l + 0.05);
  const ink = (l + 0.05) / 0.0552; // #04130c
  return white >= 4.5 || white >= ink ? '#ffffff' : '#04130c';
}

// The finish and pattern drawn (item 91): src/utils/surfaceFinish.js, shared with the phone's settings page.
export { surfaceFinishOf, bgPatternOf };

export function computeAppearanceVars(settings = {}, systemPrefersLight = false) {
  const theme = settings.theme === 'auto'
    ? (systemPrefersLight ? 'light' : 'dark')
    : (settings.theme === 'light' ? 'light' : 'dark');
  const surface = surfaceFinishOf(settings);
  const bgPattern = bgPatternOf(settings);
  const density = settings.uiDensity || 'comfortable';
  const chatWidth = settings.chatWidth || 'standard';
  const msgStyle = settings.messageStyle || 'editorial';
  const borderRadius = settings.borderRadius || 'balanced';
  const pickedAccent = /^#[0-9a-fA-F]{3,6}$/.test(String(settings.accentColor || '')) ? settings.accentColor : '#10b981';
  // Items 62/65: a look's accent is darker in light mode (Nord's pale frost is unreadable on white),
  // unless the user picked their own accent after choosing the look.
  const lookAccent = settings.look ? LOOK_ACCENTS[settings.look] : null;
  const accent = (theme === 'light' && lookAccent && String(pickedAccent).toLowerCase() === lookAccent.dark.toLowerCase()) ? lookAccent.light : pickedAccent;
  const [r, g, b] = hexToRgb(accent);
  const chatWidthMap = {
    narrow: '680px',
    focused: '740px',
    standard: '768px',
    spacious: '900px',
    wide: '1080px',
    ultra: '1320px',
    full: '100%',
  };
  const customW = Math.max(600, Math.min(1800, Number(settings.chatCustomWidth) || 768));
  const resolvedChatMaxW = chatWidth === 'custom'
    ? `${customW}px`
    : (chatWidthMap[chatWidth] || '768px');
  const outCustomW = Math.max(600, Math.min(1800, Number(settings.outputCustomWidth) || 768));
  const resolvedOutputMaxW = settings.outputWidthMode === 'custom'
    ? `${outCustomW}px`
    : resolvedChatMaxW;
  const sidePad = settings.chatSidePadding != null
    ? Math.max(16, Math.min(220, Number(settings.chatSidePadding)))
    : 64;
  const outPad = settings.outputSidePadding != null
    ? Math.max(0, Math.min(48, Number(settings.outputSidePadding)))
    : 12;
  const chatAlign = settings.chatAlignment === 'left' ? 'left' : 'centered';
  const userPromptAlign = settings.userPromptAlign === 'left' ? 'left' : 'antigravity';
  const densityPadMap = { compact: 10, comfortable: 16, spacious: 24 };
  const msgPadY = settings.messageGap != null
    ? Math.max(6, Math.min(36, Number(settings.messageGap)))
    : (densityPadMap[density] || 16);
  const codeMaxH = Number(settings.codeBlockMaxHeight) > 0
    ? `${Math.max(200, Number(settings.codeBlockMaxHeight))}px`
    : 'none';
  const radiusMap = {
    sharp: { md: '4px', lg: '5px', card: '6px', composer: '8px' },
    balanced: { md: '7px', lg: '9px', card: '12px', composer: '14px' },
    rounded: { md: '12px', lg: '14px', card: '16px', composer: '18px' },
  };
  const rad = radiusMap[borderRadius] || radiusMap.balanced;
  const chatFs = Math.max(12, Math.min(18, Number(settings.chatFontSize) || 14));
  const codeFs = Math.max(11, Math.min(16, Number(settings.codeFontSize) || 12.5));
  const lineH = Number(settings.lineHeight) || 1.58;
  const sidebarW = clampSidebar(settings.sidebarWidth); // 200–560 px, dragged from the sidebar's edge
  const fontMap = {
    inter: "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif",
    jakarta: "'Plus Jakarta Sans', 'Inter', -apple-system, system-ui, sans-serif",
    mono: "'JetBrains Mono', 'SF Mono', 'Cascadia Code', ui-monospace, monospace",
  };
  const btnScaleMap = {
    'ultra-compact': { gap: '0px', pad: '1.5px 3.5px', fs: '10.5px' },
    compact: { gap: '1px', pad: '2px 4.5px', fs: '11px' },
    standard: { gap: '4px', pad: '3px 7px', fs: '11.5px' },
  };
  const btnScale = btnScaleMap[settings.actionButtonScale || 'compact'] || btnScaleMap.compact;
  const accentGlow = settings.accentGlow || 'subtle';
  const glassBlur = settings.glassBlur || 'standard';
  const blurMap = { off: '0px', standard: '10px', deep: '20px' };

  return {
    theme,
    surface,
    bgPattern,
    density,
    chatWidth,
    chatAlign,
    userPromptAlign,
    msgStyle,
    borderRadius,
    accent,
    accentGlow,
    glassBlur,
    style: {
      '--accent': accent,
      '--on-accent': textOnColor(accent),
      '--accent-ink': theme === 'light' ? shadeHex(accent, -0.45) : accent, // words and signs in the accent colour
      '--accent-strong': shadeHex(accent, -0.22),
      '--accent-soft': `rgba(${r}, ${g}, ${b}, ${accentGlow === 'vibrant' ? '0.24' : (accentGlow === 'none' ? '0.08' : '0.16')})`,
      '--accent-text': theme === 'light' ? shadeHex(accent, -0.45) : shadeHex(accent, 0.58),
      '--chat-max-w': resolvedChatMaxW,
      '--output-max-w': resolvedOutputMaxW,
      '--chat-side-pad': `${sidePad}px`,
      '--output-body-pad-x': `${outPad}px`,
      '--chat-margin-l': chatAlign === 'left' ? '0px' : 'auto',
      '--chat-margin-r': 'auto',
      '--msg-pad-y': `${msgPadY}px`,
      '--code-max-h': codeMaxH,
      '--radius-md': rad.md,
      '--radius-lg': rad.lg,
      '--radius-card': rad.card,
      '--radius-composer': rad.composer,
      '--fs-body': `${chatFs}px`,
      '--fs-code': `${codeFs}px`,
      '--ui-line-height': String(lineH),
      // Hunt 61: only a picked family is set here. This style sits on the app's root element, so the
      // default ('inter') used to hide the Typography & Fonts family from every heading.
      ...(settings.uiFontFamily && settings.uiFontFamily !== 'inter' && fontMap[settings.uiFontFamily] ? { '--sans': fontMap[settings.uiFontFamily] } : {}),
      '--sidebar-w': `${sidebarW}px`,
      '--ui-action-btn-gap': btnScale.gap,
      '--ui-action-btn-pad': btnScale.pad,
      '--ui-action-btn-fs': btnScale.fs,
      '--ui-glass-blur': blurMap[glassBlur] || '10px',
    },
  };
}

/**
 * Hunt 61: the Typography & Fonts card and the Design Studio set the same things in two places. The
 * studio's values sit on the app's root element and always won, so "UI & Chat Size", "Code & Editor
 * Size" and the font family of the card changed neither messages nor code blocks. A change in the
 * card now moves the studio's value with it: the settings to save besides `typography`.
 */
export function linkedAppearance(prevTypo, nextTypo) {
  const next = normalizeTypography(nextTypo);
  if (Object.keys(DEFAULT_TYPOGRAPHY).every((k) => (nextTypo || {})[k] === DEFAULT_TYPOGRAPHY[k])) {
    return { chatFontSize: DEFAULT_APPEARANCE_SETTINGS.chatFontSize, codeFontSize: DEFAULT_APPEARANCE_SETTINGS.codeFontSize, uiFontFamily: 'inter' };
  }
  const prev = normalizeTypography(prevTypo);
  const out = {};
  if (next.uiSize !== prev.uiSize) out.chatFontSize = Math.min(18, next.uiSize);
  if (next.monoSize !== prev.monoSize) out.codeFontSize = Math.min(16, next.monoSize);
  if (next.uiPreset !== prev.uiPreset || next.uiCustomFont !== prev.uiCustomFont) out.uiFontFamily = 'inter';
  return out;
}

const STUDIO_FONTS = { inter: { uiPreset: 'system' }, jakarta: { uiPreset: 'custom', uiCustomFont: 'Plus Jakarta Sans' }, mono: { uiPreset: 'custom', uiCustomFont: 'JetBrains Mono' } };

export function AppearanceStudioSection({ settings, setSettings, setNotice }) {
  const patch = (next) => {
    const updated = { ...settings, ...next };
    setSettings(updated);
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(UI_DESIGN_PREFS_KEY, JSON.stringify({
          theme: updated.theme,
          surfaceFinish: updated.surfaceFinish,
          accentColor: updated.accentColor,
          bgPattern: updated.bgPattern,
          uiDensity: updated.uiDensity,
          chatWidth: updated.chatWidth,
          chatCustomWidth: updated.chatCustomWidth,
          outputWidthMode: updated.outputWidthMode,
          outputCustomWidth: updated.outputCustomWidth,
          chatSidePadding: updated.chatSidePadding,
          outputSidePadding: updated.outputSidePadding,
          chatAlignment: updated.chatAlignment,
          userPromptAlign: updated.userPromptAlign,
          messageGap: updated.messageGap,
          codeBlockMaxHeight: updated.codeBlockMaxHeight,
          messageStyle: updated.messageStyle,
          borderRadius: updated.borderRadius,
          chatFontSize: updated.chatFontSize,
          codeFontSize: updated.codeFontSize,
          lineHeight: updated.lineHeight,
          uiFontFamily: updated.uiFontFamily,
          sidebarWidth: updated.sidebarWidth,
          actionButtonScale: updated.actionButtonScale,
          messageTimestamps: updated.messageTimestamps,
          showTimestamps: updated.showTimestamps,
          timestampFormat: updated.timestampFormat,
          actionBarStyle: updated.actionBarStyle,
          accentGlow: updated.accentGlow,
          glassBlur: updated.glassBlur,
        }));
      }
    } catch (_) {}
  };
  const resetDefaults = () => {
    patch({
      ...DEFAULT_APPEARANCE_SETTINGS,
      typography: { ...DEFAULT_TYPOGRAPHY },
    });
    if (setNotice) setNotice('Reset Appearance & UI Design Studio to factory defaults.');
  };
  const activeAccent = settings.accentColor || '#10b981';
  const liveVars = computeAppearanceVars(settings, false).style;
  const effChatW = liveVars['--chat-max-w'] || '768px';
  const effOutW = liveVars['--output-max-w'] || effChatW;
  const effSidePad = settings.chatSidePadding ?? 64;
  const effOutPad = settings.outputSidePadding ?? 12;
  const parsedChatPx = parseInt(effChatW, 10) || Number(settings.chatCustomWidth) || 768;
  const parsedOutPx = parseInt(effOutW, 10) || Number(settings.outputCustomWidth) || parsedChatPx;

  return (
    <div data-testid="appearance-studio-section">
      <div className="settings-card">
        <h3><Icon name="Grid" size={14} /> 📐 Chat UI, Output Width &amp; Side Spacing (Antigravity Layout)</h3>
        <div className="presets" style={{ marginBottom: 10 }}>
          <button
            type="button"
            className={(settings.chatWidth || 'standard') === 'standard' && (settings.outputWidthMode || 'match') === 'match' && effSidePad === 64 ? 'on' : ''}
            onClick={() => patch({ chatWidth: 'standard', chatCustomWidth: 768, outputWidthMode: 'match', outputCustomWidth: 768, chatSidePadding: 64, outputSidePadding: 12, chatAlignment: 'centered', userPromptAlign: 'antigravity' })}
          >
            Antigravity Default (768px · Centered)
          </button>
          <button
            type="button"
            className={settings.chatWidth === 'spacious' ? 'on' : ''}
            onClick={() => patch({ chatWidth: 'spacious', chatCustomWidth: 900, outputWidthMode: 'match', chatSidePadding: 48 })}
          >
            Spacious (900px)
          </button>
          <button
            type="button"
            className={settings.chatWidth === 'wide' ? 'on' : ''}
            onClick={() => patch({ chatWidth: 'wide', chatCustomWidth: 1080, outputWidthMode: 'match', chatSidePadding: 40 })}
          >
            Wide Coding (1080px)
          </button>
          <button
            type="button"
            className={settings.chatWidth === 'full' ? 'on' : ''}
            onClick={() => patch({ chatWidth: 'full', outputWidthMode: 'match', chatSidePadding: 36 })}
          >
            Full Width (100%)
          </button>
        </div>

        <div className="row">
          <label>
            Chat &amp; Composer Width Preset
            <select value={settings.chatWidth || 'standard'} onChange={(e) => patch({ chatWidth: e.target.value })}>
              <option value="narrow">Narrow (680px)</option>
              <option value="focused">Focused (740px)</option>
              <option value="standard">Antigravity Default (768px)</option>
              <option value="spacious">Spacious (900px)</option>
              <option value="wide">Wide Coding (1080px)</option>
              <option value="ultra">Ultra-Wide (1320px)</option>
              <option value="full">Full Width (100%)</option>
              <option value="custom">Custom ({settings.chatCustomWidth || 768}px)</option>
            </select>
          </label>
          <label>
            Chat Width Slider ({effChatW})
            <input
              type="range"
              min="600"
              max="1800"
              step="16"
              value={parsedChatPx}
              onChange={(e) => patch({ chatWidth: 'custom', chatCustomWidth: Number(e.target.value) })}
            />
          </label>
        </div>

        <div className="row">
          <label>
            Chat Output Width Mode
            <select value={settings.outputWidthMode || 'match'} onChange={(e) => patch({ outputWidthMode: e.target.value })}>
              <option value="match">Match Chat Width ({effChatW} · Default)</option>
              <option value="custom">Custom Output Width ({settings.outputCustomWidth || 768}px)</option>
            </select>
          </label>
          <label>
            Chat Output Width Slider ({effOutW})
            <input
              type="range"
              min="600"
              max="1800"
              step="16"
              value={settings.outputWidthMode === 'custom' ? (Number(settings.outputCustomWidth) || 768) : parsedChatPx}
              onChange={(e) => patch({ outputWidthMode: 'custom', outputCustomWidth: Number(e.target.value) })}
            />
          </label>
        </div>

        <div className="row">
          <label>
            Left &amp; Right Side Spacing ({effSidePad}px)
            <input
              type="range"
              min="16"
              max="220"
              step="4"
              value={effSidePad}
              onChange={(e) => patch({ chatSidePadding: Number(e.target.value) })}
            />
          </label>
          <label>
            Output Inner Padding ({effOutPad}px)
            <input
              type="range"
              min="0"
              max="48"
              step="2"
              value={effOutPad}
              onChange={(e) => patch({ outputSidePadding: Number(e.target.value) })}
            />
          </label>
        </div>

        <div className="row">
          <label>
            User Prompt Style
            <select value={settings.userPromptAlign || 'antigravity'} onChange={(e) => patch({ userPromptAlign: e.target.value })}>
              <option value="antigravity">Antigravity Right Bubble (Default)</option>
              <option value="left">Left-Aligned Editorial</option>
            </select>
          </label>
          <label>
            Wide-Screen Alignment
            <select value={settings.chatAlignment || 'centered'} onChange={(e) => patch({ chatAlignment: e.target.value })}>
              <option value="centered">Centered on Wide Screens (Default)</option>
              <option value="left">Left-Aligned</option>
            </select>
          </label>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 6, padding: '6px 10px', borderRadius: 8, border: '1px dashed var(--border-strong)', fontSize: 11.5, color: 'var(--text-300)' }}>
          <span>[ Side: {effSidePad}px+ ]</span>
          <span style={{ color: 'var(--accent-text)', fontWeight: 600 }}>[ Chat: {effChatW} · Output: {effOutW} ]</span>
          <span>[ Side: {effSidePad}px+ ]</span>
        </div>
      </div>

      <div className="settings-card">
        <h3><Icon name="Palette" size={14} /> 🎛️ UI &amp; Design Studio · Typography, Surface &amp; Accent</h3>
        <div className="row">
          <label>
            Theme Mode
            <select value={settings.theme || 'dark'} onChange={(e) => patch({ theme: e.target.value })}>
              <option value="dark">Dark</option>
              <option value="light">Light</option>
              <option value="auto">Auto (System)</option>
            </select>
          </label>
          <label>
            Surface Finish
            <select value={surfaceFinishOf(settings)} onChange={(e) => patch({ surfaceFinish: e.target.value, keepClean: e.target.value === 'clean', keepEmerald: e.target.value === 'emerald-carbon' })}>
              <option value="emerald-carbon">Glossy Emerald Carbon (Default)</option>
              <option value="clean">Clean (Flat)</option>
              <option value="matte-obsidian">Matte Obsidian (Pure Flat Dark)</option>
              <option value="midnight-glass">Midnight Glass (Translucent Blur)</option>
              <option value="minimal-slate">Minimal Slate (High-Contrast Clean)</option>
            </select>
          </label>
        </div>

        <div className="row">
          <label>
            Chat Font Size ({settings.chatFontSize || 14}px)
            <input type="range" min="12" max="18" step="0.5" value={settings.chatFontSize || 14} onChange={(e) => patch({ chatFontSize: Number(e.target.value) })} />
          </label>
          <label>
            Code Block Font Size ({settings.codeFontSize || 12.5}px)
            <input type="range" min="11" max="16" step="0.5" value={settings.codeFontSize || 12.5} onChange={(e) => patch({ codeFontSize: Number(e.target.value) })} />
          </label>
        </div>

        <div className="row">
          <label>
            Line Height
            <select value={String(settings.lineHeight || 1.58)} onChange={(e) => patch({ lineHeight: Number(e.target.value) })}>
              <option value="1.4">Compact (1.4)</option>
              <option value="1.58">Balanced (1.58 · Default)</option>
              <option value="1.75">Relaxed (1.75)</option>
            </select>
          </label>
          <label>
            UI Font Family
            <select value={settings.uiFontFamily || 'inter'} onChange={(e) => patch({ uiFontFamily: e.target.value, typography: normalizeTypography({ ...settings.typography, ...STUDIO_FONTS[e.target.value] }) })}>
              <option value="inter">Inter / System Sans</option>
              <option value="jakarta">Plus Jakarta Sans</option>
              <option value="mono">JetBrains Mono</option>
            </select>
          </label>
        </div>

        <div className="row">
          <label>
            {/* 91 F1: with Clean the pattern read "Carbon Stripes" over a plain background, and "Off" snapped back. */}
            {surfaceFinishOf(settings) === 'clean' ? 'Background Pattern (none with Clean)' : 'Background Pattern'}
            <select value={bgPatternOf(settings)} disabled={surfaceFinishOf(settings) === 'clean'} onChange={(e) => patch({ bgPattern: e.target.value, keepSolid: e.target.value === 'solid' })}>
              <option value="carbon-weave">Diagonal Carbon Stripe Pattern (Default)</option>
              <option value="ambient-glow">Soft Radial Top Glow</option>
              <option value="solid">Off (Pure Solid Background)</option>
            </select>
          </label>
          <div className="accent-swatch-field">
            <span className="accent-field-label">Accent Color</span>
            <div className="accent-swatch-row">
              {ACCENT_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={'accent-swatch-pill' + (activeAccent.toLowerCase() === p.hex.toLowerCase() ? ' on' : '')}
                  title={p.label}
                  onClick={() => patch({ accentColor: p.hex })}
                >
                  <span className="accent-swatch-dot" style={{ background: p.hex }} />
                  <span>{p.label}</span>
                </button>
              ))}
              <label className="accent-custom-picker" title="Pick custom accent color">
                <input
                  type="color"
                  value={/^#[0-9a-fA-F]{6}$/.test(activeAccent) ? activeAccent : '#10b981'}
                  onChange={(e) => patch({ accentColor: e.target.value })}
                />
                <span>{activeAccent}</span>
              </label>
            </div>
          </div>
        </div>
      </div>

      <div className="settings-card">
        <h3><Icon name="Grid" size={14} /> Layout, Message Geometry &amp; Surface Effects</h3>
        <div className="row">
          <label>
            Message Density
            <select value={settings.uiDensity || 'comfortable'} onChange={(e) => patch({ uiDensity: e.target.value })}>
              <option value="compact">Compact</option>
              <option value="comfortable">Comfortable (Default)</option>
              <option value="spacious">Spacious</option>
            </select>
          </label>
          <label>
            Vertical Message Spacing ({settings.messageGap ?? 16}px)
            <input
              type="range"
              min="8"
              max="32"
              step="2"
              value={settings.messageGap ?? 16}
              onChange={(e) => patch({ messageGap: Number(e.target.value) })}
            />
          </label>
        </div>
        <div className="row">
          <label>
            Code Block Max Height
            <select value={String(settings.codeBlockMaxHeight || 0)} onChange={(e) => patch({ codeBlockMaxHeight: Number(e.target.value) })}>
              <option value="0">Unlimited (Default)</option>
              <option value="360">Compact (360px)</option>
              <option value="520">Balanced (520px)</option>
              <option value="720">Tall (720px)</option>
            </select>
          </label>
          <div />
        </div>
        <div className="row">
          <label>
            Bubble Corner Radius
            <select value={settings.borderRadius || 'balanced'} onChange={(e) => patch({ borderRadius: e.target.value })}>
              <option value="sharp">Sharp (6px)</option>
              <option value="balanced">Modern (12px · Default)</option>
              <option value="rounded">Pill (18px)</option>
            </select>
          </label>
          <label>
            Sidebar Width ({clampSidebar(settings.sidebarWidth)}px)
            <input type="range" min={SIDEBAR_MIN} max={SIDEBAR_MAX} step="4" value={clampSidebar(settings.sidebarWidth)} onChange={(e) => patch({ sidebarWidth: Number(e.target.value) })} />
          </label>
        </div>
        <div className="row">
          <label>
            Message Layout Style
            <select value={settings.messageStyle || 'editorial'} onChange={(e) => patch({ messageStyle: e.target.value })}>
              <option value="editorial">Clean Open Rows (Default)</option>
              <option value="bubbles">Framed Chat Cards</option>
            </select>
          </label>
          <label>
            Accent Glow &amp; Glass Blur
            <div style={{ display: 'flex', gap: 6 }}>
              <select aria-label="Accent glow" value={settings.accentGlow || 'subtle'} onChange={(e) => patch({ accentGlow: e.target.value })} style={{ flex: 1 }}>
                <option value="none">Glow: None</option>
                <option value="subtle">Glow: Subtle</option>
                <option value="vibrant">Glow: Vibrant</option>
              </select>
              <select aria-label="Glass blur" value={settings.glassBlur || 'standard'} onChange={(e) => patch({ glassBlur: e.target.value })} style={{ flex: 1 }}>
                <option value="off">Blur: Off</option>
                <option value="standard">Blur: Standard</option>
                <option value="deep">Blur: Deep</option>
              </select>
            </div>
          </label>
        </div>
      </div>

      <div className="settings-card">
        <h3><Icon name="Clock" size={14} /> Action Buttons, Per-Message Timestamps &amp; Reset</h3>
        <div className="row">
          <label>
            Message Timestamps
            <select
              value={settings.messageTimestamps || (settings.showTimestamps === false ? 'hidden' : 'both')}
              onChange={(e) => patch({ messageTimestamps: e.target.value, showTimestamps: e.target.value !== 'hidden' })}
            >
              <option value="both">Input &amp; Output (Default)</option>
              <option value="output">Output Only</option>
              <option value="hover">Show on Hover Only</option>
              <option value="hidden">Hidden</option>
            </select>
          </label>
          <label>
            Timestamp Format
            <select value={settings.timestampFormat || 'date-time'} onChange={(e) => patch({ timestampFormat: e.target.value })}>
              <option value="date-time">Date + Time (Today · 02:39)</option>
              <option value="12h">12-hour (Nov 27 · 2:39 AM)</option>
              <option value="24h">24-hour (27 Nov · 15:15)</option>
              <option value="relative">Relative + Time (5m ago · 02:34)</option>
              <option value="iso">ISO (2026-11-27 02:39:12)</option>
            </select>
          </label>
        </div>
        <div className="row">
          <label>
            Action Button Scale &amp; Spacing
            <select value={settings.actionButtonScale || 'compact'} onChange={(e) => patch({ actionButtonScale: e.target.value })}>
              <option value="ultra-compact">Ultra-Compact (10.5px · 2px gap)</option>
              <option value="compact">Compact (11px · 3px gap · Default)</option>
              <option value="standard">Standard (11.5px · 5px gap)</option>
            </select>
          </label>
          <label>
            Action Button Style
            <select value={settings.actionBarStyle || 'compact'} onChange={(e) => patch({ actionBarStyle: e.target.value })}>
              <option value="compact">Icon + Label (Default)</option>
              <option value="icons-only">Icon Only (Ultra-Compact)</option>
              <option value="hover">Hover Only</option>
            </select>
          </label>
        </div>
        <label className="check">
          <input type="checkbox" checked={settings.showModelBadge !== false} onChange={(e) => patch({ showModelBadge: e.target.checked })} />
          Show Model Attribution Badge &amp; Worked Time
        </label>
        <label className="check">
          <input type="checkbox" checked={settings.showAvatars !== false} onChange={(e) => patch({ showAvatars: e.target.checked })} />
          Show Message Avatars
        </label>
        <label className="check">
          <input type="checkbox" checked={Boolean(settings.boxedOutput)} onChange={(e) => patch({ boxedOutput: e.target.checked })} />
          Boxed Tool Cards (older look)
        </label>
        <label className="check">
          <input type="checkbox" checked={!!settings.showFloatingToolbar} onChange={(e) => patch({ showFloatingToolbar: e.target.checked })} />
          Show Legacy Top-Right Floating Message Toolbar
        </label>
        <div style={{ marginTop: 10 }}>
          <button type="button" className="btn-mini" data-testid="reset-appearance-btn" onClick={resetDefaults}>
            <Icon name="Refresh" size={12} /> Reset Appearance to Default
          </button>
        </div>
      </div>
    </div>
  );
}

const DISPATCH_SOURCE_META = {
  openrouter_free: {
    id: 'openrouter_free',
    title: 'Option A — OpenRouter Free API',
    badge: '$0.00 forever · Recommended',
    endpoint: 'https://openrouter.ai/api/v1/chat/completions',
    placeholder: 'sk-or-v1-... (OpenRouter API Key)',
    pinnedModel: 'deepseek/deepseek-v4.1-flash:free (fallback :free only)',
    linkUrl: 'https://openrouter.ai/keys',
    linkLabel: 'Get Free OpenRouter Key ↗',
  },
  deepseek_api: {
    id: 'deepseek_api',
    title: 'Option B — DeepSeek Platform API',
    badge: '$1 ≈ 40,000+ decisions',
    endpoint: 'https://api.deepseek.com/v1/chat/completions',
    placeholder: 'sk-... (DeepSeek Platform API Key)',
    pinnedModel: 'deepseek-v4-flash (fallback deepseek-chat)',
    linkUrl: 'https://platform.deepseek.com/top_up',
    linkLabel: 'Top Up on platform.deepseek.com ↗',
  },
  freellmapi: {
    id: 'freellmapi',
    title: 'Option C — FreeLLMAPI Unified Key',
    badge: 'Local :31415 / :3001 Router',
    endpoint: 'http://127.0.0.1:31415/v1/chat/completions',
    placeholder: 'flm_... (Optional Unified Key · loopback works out of the box)',
    pinnedModel: 'deepseek-v4-flash / @cf/deepseek-ai/deepseek-v4.1-flash-1017',
    linkUrl: '',
    linkLabel: '',
  },
  selected_model: {
    id: 'selected_model',
    title: 'Option D — Any connected model',
    badge: 'Subscription, CLI or API model',
    endpoint: 'the model you pick below (same path as a chat turn)',
    placeholder: '',
    pinnedModel: 'your choice',
    linkUrl: '',
    linkLabel: '',
  },
};

// Identity of a connected model row, never its credentials.
const ROUTER_ROW_FIELDS = ['model', 'label', 'oauthProvider', 'transport', 'baseURL', 'cliKind', 'cliId', 'account', 'reasoningLevel', 'id'];
function routerRowIdentity(row) {
  if (!row || !row.model || String(row.model).toLowerCase() === 'auto') return null;
  const out = {};
  for (const k of ROUTER_ROW_FIELDS) if (row[k] != null && String(row[k]).trim()) out[k] = String(row[k]).trim();
  if (row.oauth === true) out.oauth = true;
  return out;
}
function routerRowKey(row) {
  return row ? [row.model, row.oauthProvider || '', row.baseURL || ''].join('|') : '';
}
function routerRowLabel(row) {
  const via = row.oauthProvider ? String(row.oauthProvider).split(':')[0]
    : (row.transport === 'cli' ? (row.cliKind || 'CLI') : (row.baseURL ? String(row.baseURL).replace(/^https?:\/\//, '').split('/')[0] : ''));
  return `${row.label || row.model}${via ? ` · ${via}` : ''}`;
}
// Akron Tiny: the small model on Akron's server (nothing downloaded here); answers small
// talk and reply recaps at zero token cost from a scrubbed copy of the text.
// Training data for Akron Tiny: a switch, the count, the folder, the export.
function TinyDataBlock({ setNotice }) {
  const [d, setD] = useState(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [confirmUnshare, setConfirmUnshare] = useState(false);
  const call = (action) => (window.autobot && window.autobot.tinyData ? window.autobot.tinyData(action).catch(() => null) : Promise.resolve(null));
  useEffect(() => {
    let alive = true;
    const tick = () => call('status').then((r) => { if (alive && r && r.ok) setD(r); });
    tick();
    const t = setVisibleInterval(tick, 8000, { idleMs: 30000 });
    return () => { alive = false; clearVisibleInterval(t); };
  }, []);
  if (!d) return null;
  const act = async (action) => {
    const r = await call(action);
    if (r && r.ok) setD(r);
    if (r && r.ok === false && r.error && setNotice) setNotice(r.error);
    if (r && r.imported && setNotice) setNotice(`Learned from ${r.imported.added} past turn${r.imported.added === 1 ? '' : 's'} in your chat history.`);
    if (r && typeof r.deleted === 'number' && setNotice) setNotice(`Deleted the ${r.deleted} example${r.deleted === 1 ? '' : 's'} you shared from akroncode.dev. Sharing is off.`);
    if (action === 'share-now' && r && r.ok && r.share && setNotice) setNotice(r.share.pending ? `Sent what it could; ${r.share.pending} still to send.` : 'All your examples are shared.');
    if (r && r.exported && setNotice) setNotice(`Wrote ${r.exported.total} training lines (routing ${r.exported.counts.route}, tools ${r.exported.counts.tools}, mid-run ${r.exported.counts.triage}, summaries ${r.exported.counts.recap}).`);
  };
  const mb = (Number(d.bytes || 0) / 1048576).toFixed(d.bytes > 10485760 ? 0 : 2);
  const mem = d.learn && d.learn.memory;
  const live = d.learn && d.learn.live;
  return (
    <div className="akron-tiny-data" data-testid="akron-tiny-data" style={{ marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--border-300, rgba(255,255,255,0.08))' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <b style={{ fontSize: 13 }}>Training data</b>
        <span className={'deepseek-status-pill ' + (d.collecting ? 'ready' : 'muted')} data-testid="akron-tiny-data-status">
          {d.collecting ? (d.full ? 'Full · not recording' : 'Collecting') : 'Off'}
        </span>
        <span className="muted" style={{ fontSize: 12 }} data-testid="akron-tiny-data-count">
          {d.count} example{d.count === 1 ? '' : 's'} · {mb} MB
          {d.count ? ` (turns ${d.byKind.turn}, mid-run messages ${d.byKind.triage}, summaries ${d.byKind.recap})` : ''}
        </span>
      </div>
      <p className="muted" style={{ margin: '6px 0 10px', fontSize: 12 }}>
        Akron Tiny learns from your own work, on this computer. While this is on, Akron saves one short record per turn: your request (first 2,000 characters, with keys, emails and home folders removed), which model and tools were used, and how it ended. Nothing leaves this computer unless you turn on sharing below. Each record is an example it compares new requests with, so it improves with every turn; the same records are the material for a later training run.
      </p>
      {mem && mem.examples >= 20 && (
        <p style={{ margin: '0 0 10px', fontSize: 12 }} data-testid="akron-tiny-learned">
          <b>What it has learned so far</b> (each past request predicted from the other {mem.examples - 1}; no training run involved):
          {' '}needs tools right {mem.needsTools}% of the time (always guessing the usual answer: {mem.baseline.needsTools}%),
          {' '}size of the job {mem.tier}% ({mem.baseline.tier}%),
          {' '}needs a team {mem.team}% ({mem.baseline.team}%).
          {live && live.turns >= 5 ? ` Guesses made before live turns: ${live.turns}, needs tools right ${live.needsTools}%.` : ''}
          {' '}It only watches for now: nothing is routed by these guesses yet.
        </p>
      )}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button type="button" className="btn-mini" data-testid="akron-tiny-data-toggle" onClick={() => act(d.collecting ? 'off' : 'on')}>
          {d.collecting ? 'Stop collecting' : 'Start collecting'}
        </button>
        {d.collecting && <button type="button" className="btn-mini" data-testid="akron-tiny-data-import" onClick={() => act('import')}>Learn from my past chats</button>}
        <button type="button" className="btn-mini" data-testid="akron-tiny-data-open" onClick={() => act('open')}>Show folder</button>
        {d.count > 0 && <button type="button" className="btn-mini" data-testid="akron-tiny-data-export" onClick={() => act('export')}>Export training file</button>}
        {d.count > 0 && (confirmClear
          ? <button type="button" className="btn-mini" data-testid="akron-tiny-data-clear-confirm" onClick={() => { setConfirmClear(false); act('clear'); }}>Really delete {d.count}?</button>
          : <button type="button" className="btn-mini" data-testid="akron-tiny-data-clear" onClick={() => setConfirmClear(true)}>Delete all</button>)}
      </div>
      {d.share && (
        <div className="akron-tiny-share" data-testid="akron-tiny-share" style={{ marginTop: 12 }}>
          <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 12.5, cursor: d.collecting ? 'pointer' : 'default' }}>
            <input type="checkbox" data-testid="akron-tiny-share-toggle" checked={Boolean(d.share.share)} disabled={!d.collecting && !d.share.share} onChange={(e) => act(e.target.checked ? 'share-on' : 'share-off')} style={{ marginTop: 3, width: 'auto', flex: 'none' }} />
            <span>
              <b>Share my examples to help train Akron Tiny</b>
              <span className="muted" style={{ display: 'block', marginTop: 2 }}>
                Sends those of these requests that you wrote yourself (already without keys, emails and home folders) to akroncode.dev under your Akron account, a few at a time. They are used only to train Akron Tiny, on rented GPU time, never sold or shown to anyone. You can delete everything you shared at any moment.{!d.collecting ? ' Turn on collecting first.' : ''}
              </span>
            </span>
          </label>
          {(d.share.share || d.share.sharedTotal > 0) && (
            <p className="muted" style={{ marginBlock: '6px 8px', marginInline: '24px 0', fontSize: 12 }} data-testid="akron-tiny-share-status">
              {d.share.sharedTotal} shared{d.share.share ? ` · ${d.share.pending} waiting to be sent` : ''}
              {d.share.lastUploadAt ? ` · last sent ${fmtDateTime(d.share.lastUploadAt)}` : ''}
              {d.share.lastError ? ` · ${d.share.lastError}` : ''}
            </p>
          )}
          {(d.share.share || d.share.sharedTotal > 0) && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginInlineStart: 24 }}>
              {d.share.share && d.share.pending > 0 && <button type="button" className="btn-mini" data-testid="akron-tiny-share-now" onClick={() => act('share-now')}>Send now</button>}
              {confirmUnshare
                ? <button type="button" className="btn-mini" data-testid="akron-tiny-share-delete-confirm" onClick={() => { setConfirmUnshare(false); act('share-delete'); }}>Really delete what I shared?</button>
                : <button type="button" className="btn-mini" data-testid="akron-tiny-share-delete" onClick={() => setConfirmUnshare(true)}>Delete what I shared</button>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function AkronTinyCard({ setNotice }) {
  const [st, setSt] = useState(null);
  const [busy, setBusy] = useState(false);
  const call = (action) => (window.autobot && window.autobot.akronTiny ? window.autobot.akronTiny(action).catch(() => null) : Promise.resolve(null));
  useEffect(() => {
    let alive = true;
    const tick = () => call('status').then((r) => { if (alive && r) setSt(r); });
    tick();
    const t = setVisibleInterval(tick, 10000, { idleMs: 30000 });
    return () => { alive = false; clearVisibleInterval(t); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!st) return null;
  const act = async (action) => {
    setBusy(true);
    const r = await call(action);
    setBusy(false);
    if (r) setSt(r);
    if (r && r.ok === false && r.error && setNotice) setNotice(r.error);
  };
  // Owner, 9 Dec 2026: Akron Tiny lives on Akron's server; nothing to download or run here.
  const state = !st.enabled ? 'Off'
    : !st.signedIn ? 'Sign in to use'
      : st.networkAllowed === false ? 'Off in Network & Privacy'
        : st.pausedUntil ? 'Server not reachable · retrying'
          : "On · Akron's server";
  const router = st.router;
  return (
    <div className="settings-card akron-tiny-card" data-testid="akron-tiny-card">
      <div className="deepseek-card-head">
        <h3 style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}><Icon name="Box" size={18} /> Akron Tiny — free helper model</h3>
        <span className={'deepseek-status-pill ' + (st.ready ? 'ready' : 'muted')} data-testid="akron-tiny-status">{state}</span>
      </div>
      <p className="muted" style={{ margin: '6px 0 10px' }}>
        A small model on Akron&apos;s server that costs you no tokens. It answers greetings and small talk and writes the summary and suggested prompts under each reply. Everything else still goes to the models you chose.
      </p>
      <p className="muted" style={{ margin: '0 0 10px', fontSize: 12 }} data-testid="akron-tiny-where">
        Nothing to download and no memory used on this computer. Akron does not keep the text it answers. Its routing model learns from the examples people choose to share below{router && router.version ? ` (this computer has the version trained on ${router.examples} examples)` : ''}. Base model: {st.base}.
      </p>
      {st.lastError && st.pausedUntil ? <p className="muted" style={{ fontSize: 12, margin: '0 0 10px' }}>Last attempt: {st.lastError}. Until it answers, small talk gets the built-in reply and your selected model writes the recaps.</p> : null}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button type="button" className="btn-mini" data-testid="akron-tiny-toggle" disabled={busy} onClick={() => act(st.enabled ? 'disable' : 'enable')}>
          {st.enabled ? 'Turn off' : 'Turn on'}
        </button>
      </div>
      <TinyDataBlock setNotice={setNotice} />
    </div>
  );
}

export function connectedRouterRows(orchestrator, provider) {
  const rows = [];
  const seen = new Set();
  const add = (r) => {
    const id = routerRowIdentity(r);
    const k = routerRowKey(id);
    if (!id || seen.has(k)) return;
    seen.add(k);
    rows.push(id);
  };
  add(provider);
  for (const r of ((orchestrator && Array.isArray(orchestrator.providers)) ? orchestrator.providers : [])) {
    if (r && r.enabled !== false) add(r);
  }
  return rows;
}

export function AutoSwitchBrainSection({ settings, setSettings, provider, setProvider, orchestrator = null, setNotice, onOpenBrowserUrl }) {
  const savedSwitch = (settings && settings.autoSwitch) || {};
  const savedCfg = (settings && settings.autoRouter) || {};
  const [source, setSource] = useState(savedSwitch.source || 'openrouter_free');
  const [defaultForNewSessions, setDefaultForNewSessions] = useState(Boolean(savedSwitch.defaultForNewSessions));
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [model, setModel] = useState(savedCfg.model || 'deepseek-v4-flash');
  const [baseURL, setBaseURL] = useState(savedCfg.baseURL || 'https://api.deepseek.com/v1');
  const [snapshot, setSnapshot] = useState(null);
  const [busy, setBusy] = useState(false);
  const [testResult, setTestResult] = useState(null);
  const [routerModel, setRouterModel] = useState(routerRowIdentity(savedSwitch.routerModel));
  const [ownKeyOpen, setOwnKeyOpen] = useState(false);
  const [focused, setFocused] = useState(false);
  const cardRef = useRef(null);
  const routerRows = connectedRouterRows(orchestrator, provider);
  if (routerModel && !routerRows.some((r) => routerRowKey(r) === routerRowKey(routerModel))) routerRows.unshift(routerModel);

  const applySnapshot = (res) => {
    if (!res || !res.ok) return;
    setSnapshot(res);
    if (res.source) setSource(res.source);
    if (res.routerModel !== undefined) setRouterModel(routerRowIdentity(res.routerModel));
    if (res.defaultForNewSessions !== undefined) setDefaultForNewSessions(Boolean(res.defaultForNewSessions));
    const dsMeta = (res.sources && res.sources.deepseek_api) || {};
    if (dsMeta.model) setModel(dsMeta.model);
    if (dsMeta.baseURL) setBaseURL(dsMeta.baseURL);
    if (setSettings) {
      setSettings((prev) => ({
        ...(prev || {}),
        autoSwitch: {
          source: res.source || 'openrouter_free',
          defaultForNewSessions: Boolean(res.defaultForNewSessions),
          ...(res.routerModel ? { routerModel: res.routerModel } : {}),
        },
        autoRouter: {
          hasKey: Boolean(res.hasKey),
          keyHint: res.keyHint || '',
          model: dsMeta.model || res.model || 'deepseek-v4-flash',
          baseURL: dsMeta.baseURL || res.baseURL || 'https://api.deepseek.com/v1',
        },
      }));
    }
  };

  // Item 46p: "Add a key" (the Auto notice) and "Use a routing key" (the model picker) land here,
  // with the key settings unfolded and the card scrolled into view.
  useEffect(() => {
    const focusCard = () => {
      setOwnKeyOpen(true);
      setFocused(true);
      setTimeout(() => { try { cardRef.current && cardRef.current.scrollIntoView({ block: 'start', behavior: 'smooth' }); } catch (_) {} }, 60);
    };
    if (takeSettingsFocus('deepseek-router')) focusCard();
    const onFocus = () => { if (takeSettingsFocus('deepseek-router')) focusCard(); };
    window.addEventListener('akron:settings-focus', onFocus);
    return () => window.removeEventListener('akron:settings-focus', onFocus);
  }, []);

  useEffect(() => {
    let alive = true;
    if (window.autobot && typeof window.autobot.autoRouterGet === 'function') {
      window.autobot.autoRouterGet().then((res) => {
        if (alive && res && res.ok) applySnapshot(res);
      }).catch(() => {});
    }
    return () => { alive = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const activeSourceInfo = (snapshot && snapshot.sources && snapshot.sources[source]) || {};
  const hasKey = Boolean(
    source === 'openrouter_free'
      ? (activeSourceInfo.hasKey || (snapshot && snapshot.source === 'openrouter_free' && snapshot.hasKey))
      : source === 'deepseek_api'
        ? (activeSourceInfo.hasKey || savedCfg.hasKey)
        : source === 'selected_model'
          ? Boolean(routerModel && routerModel.model)
          : true
  );
  const isSelected = source === 'selected_model';
  // Signed in with no key of your own: akroncode.dev routes with Akron's key (item 12). Owner,
  // 2 Dec (Windows): "the auto switcher DeepSeek API … why ask, it is supposed to come from akroncode.dev".
  const managed = Boolean(snapshot && snapshot.managed) && !hasKey;
  // Signed in: the source choices and key fields are folded away (owner: Settings looked cluttered).
  const showKeyUi = !managed || ownKeyOpen;
  // Item 46p: signed in without Pro and with no key of their own: Akron's hosted decision maker is Pro only.
  const paidOnly = Boolean(snapshot && snapshot.paidOnly) && !hasKey && !managed;
  const readyLabel = isSelected
    ? `${(routerModel && (routerModel.label || routerModel.model)) || 'Selected model'} Ready`
    : 'DeepSeek V4.1 Flash Ready';
  const keyHint = activeSourceInfo.keyHint || (source === 'deepseek_api' ? savedCfg.keyHint : '') || '';
  const srcMeta = DISPATCH_SOURCE_META[source] || DISPATCH_SOURCE_META.openrouter_free;
  const telemetry = (testResult && testResult.telemetry) || (snapshot && snapshot.telemetry) || { decisionsCount: 0, estimatedCostUsd: 0, lastLatencyMs: 0 };

  const handleSave = async (override = {}) => {
    setBusy(true);
    setTestResult(null);
    const nextSource = override.source || source;
    const nextDefault = override.defaultForNewSessions !== undefined ? override.defaultForNewSessions : defaultForNewSessions;
    const nextModel = String(override.model != null ? override.model : model).trim() || 'deepseek-v4-flash';
    const nextBase = String(override.baseURL != null ? override.baseURL : baseURL).trim() || 'https://api.deepseek.com/v1';
    try {
      if (window.autobot && typeof window.autobot.autoRouterSave === 'function') {
        const res = await window.autobot.autoRouterSave({
          source: nextSource,
          defaultForNewSessions: nextDefault,
          apiKey: apiKeyInput.trim() || undefined,
          model: nextModel,
          baseURL: nextBase,
          routerModel: override.routerModel !== undefined ? override.routerModel : (routerModel || undefined),
        });
        if (res && res.ok) {
          applySnapshot(res);
          setApiKeyInput('');
          if (setNotice && override.silent !== true) {
            setNotice(`Auto-Switch Brain saved (${DISPATCH_SOURCE_META[nextSource]?.title || nextSource})`);
          }
          return;
        }
        if (res && res.error) setTestResult({ ok: false, error: res.error });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleClear = async () => {
    setBusy(true);
    setTestResult(null);
    try {
      if (window.autobot && typeof window.autobot.autoRouterClear === 'function') {
        const res = await window.autobot.autoRouterClear({ source });
        if (res && res.ok === false) { setTestResult({ ok: false, error: res.error }); return; }
        applySnapshot(res);
      }
      setApiKeyInput('');
      if (setNotice) setNotice(`Cleared ${srcMeta.title} key (offline 0ms heuristic router remains active)`);
    } finally {
      setBusy(false);
    }
  };

  const handleTest = async () => {
    setBusy(true);
    setTestResult(null);
    try {
      if (window.autobot && typeof window.autobot.autoRouterTest === 'function') {
        const res = await window.autobot.autoRouterTest({
          source,
          apiKey: apiKeyInput.trim() || undefined,
          model,
          baseURL,
          routerModel: routerModel || undefined,
        });
        setTestResult(res);
        if (res && res.ok && setNotice) {
          setNotice(`${readyLabel} · via ${srcMeta.title.replace(/^Option [A-D] — /, '')} · ${res.latencyMs}ms`);
        }
      }
    } finally {
      setBusy(false);
    }
  };

  const autoEnabled = Boolean(provider && provider.routingMode === 'auto');
  const toggleComposerAuto = (checked) => {
    if (!setProvider) return;
    setProvider((v) => ({ ...(v || {}), routingMode: checked ? 'auto' : ((orchestrator && orchestrator.enabled) ? 'orchestrator' : 'direct') }));
    if (setNotice) setNotice(checked ? 'Auto-Switch Mode active in composer' : 'Switched back to Direct model mode');
  };

  const openUrl = (url) => {
    if (!url) return;
    if (window.autobot && window.autobot.openExternal) window.autobot.openExternal(url);
  };

  return (
    <div ref={cardRef} className={'settings-card deepseek-brain-card' + (focused ? ' is-focused' : '')} id="deepseek-auto-switch-brain" data-testid="deepseek-auto-brain-card">
      <div className="deepseek-card-head">
        <h3 style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}><ModelLogo model="deepseek" size={18} /> Auto-Switch Brain (DeepSeek V4.1 Flash Dispatcher)</h3>
        <span className={'deepseek-status-pill ' + (hasKey || managed ? 'ready' : 'muted')} data-testid="deepseek-status-badge">
          {hasKey ? `● ${readyLabel} · ${source === 'openrouter_free' ? 'OpenRouter Free' : (source === 'freellmapi' ? 'FreeLLMAPI' : (isSelected ? 'Selected model' : 'DeepSeek API'))}${telemetry.lastLatencyMs ? ` · ${telemetry.lastLatencyMs}ms` : ''}` : (managed ? '● Ready · by Akron (akroncode.dev)' : 'Built-in rules (offline)')}
        </span>
      </div>

      <div className="deepseek-telemetry-strip" data-testid="deepseek-telemetry-pill">
        <span>Decisions made: <strong>{telemetry.decisionsCount || 0}</strong></span>
        <span>·</span>
        <span>Est. dispatcher cost: <strong>${Number(telemetry.estimatedCostUsd || 0).toFixed(4)}</strong></span>
        <span>·</span>
        <span>Endpoint: <code>{srcMeta.endpoint}</code></span>
      </div>

      {managed && (
        <div className="deepseek-managed-note" data-testid="autoswitch-managed-note">
          <p>Akron routes Auto mode for you through akroncode.dev. There is nothing to set up. A key of your own is optional: with one, routing goes straight to that provider.</p>
          <button type="button" className="btn-mini" data-testid="autoswitch-own-key-toggle" aria-expanded={ownKeyOpen} onClick={() => setOwnKeyOpen((v) => !v)}>
            {ownKeyOpen ? 'Hide own key settings' : 'Use your own key instead'}
          </button>
        </div>
      )}

      {paidOnly && (
        <div className="deepseek-managed-note" data-testid="autoswitch-paid-only-note">
          <p>Akron&apos;s hosted decision maker is part of Pro ($10/month or $96/year). On your plan, Akron Tiny and the built-in rules pick the model, or a key of your own: choose DeepSeek, OpenRouter Free or FreeLLMAPI below and add its key, or pick a model you are signed in to. Every other feature is free.</p>
        </div>
      )}

      {showKeyUi && (<>
      <div className="deepseek-source-tabs" role="radiogroup" aria-label="Dispatcher Backend Source">
        {Object.values(DISPATCH_SOURCE_META).map((opt) => (
          <button
            key={opt.id}
            type="button"
            data-testid={`autoswitch-source-${opt.id}`}
            className={'deepseek-source-tab' + (source === opt.id ? ' on' : '')}
            onClick={() => {
              setSource(opt.id);
              setApiKeyInput('');
              setTestResult(null);
              handleSave({ source: opt.id, silent: true });
            }}
          >
            <span className="deepseek-source-title">{opt.title}</span>
            <span className="deepseek-source-badge">{opt.badge}</span>
          </button>
        ))}
      </div>

      {isSelected && (
        <div className="row" style={{ marginTop: 8 }}>
          <label>
            Router model — any connected subscription, CLI or API model
            <select
              data-testid="autoswitch-router-model-select"
              value={routerRowKey(routerModel)}
              onChange={(e) => {
                const next = routerRows.find((r) => routerRowKey(r) === e.target.value) || null;
                setRouterModel(next);
                setTestResult(null);
                handleSave({ routerModel: next, silent: true });
              }}
            >
              <option value="">Pick a model…</option>
              {routerRows.map((r) => (
                <option key={routerRowKey(r)} value={routerRowKey(r)}>{routerRowLabel(r)}</option>
              ))}
            </select>
          </label>
          <p className="muted" style={{ margin: '4px 0 0', fontSize: 12 }}>
            It reads a short summary of each request and picks the model for the turn (and the Swarm supervisor). A reply slower than 3.5s falls back to the instant offline heuristic, so a fast model (Haiku, Flash, mini) works best.
          </p>
          <div className="deepseek-key-row" style={{ marginTop: 6 }}>
            <button type="button" className="btn-mini" data-testid="autoswitch-router-model-test-btn" disabled={busy || !hasKey} onClick={handleTest}>
              {busy ? 'Testing…' : 'Test Router Model'}
            </button>
          </div>
        </div>
      )}

      {!isSelected && <label>
        <span>
          {managed ? `Your own ${srcMeta.title} key (optional)` : `${srcMeta.title} Key`} {keyHint ? <span className="muted">(Saved: <code>{keyHint}</code>)</span> : null}
          <span className="muted" style={{ marginInlineStart: 8 }}>Pinned model: <code>{srcMeta.pinnedModel}</code></span>
        </span>
        <div className="deepseek-key-row">
          <input
            type="password"
            data-testid="deepseek-apikey-input"
            autoComplete="off"
            spellCheck={false}
            placeholder={hasKey && keyHint ? `Saved (${keyHint}) — enter new key to replace` : srcMeta.placeholder}
            value={apiKeyInput}
            onChange={(e) => setApiKeyInput(e.target.value)}
          />
          <button
            type="button"
            className="btn-mini primary"
            data-testid="deepseek-save-key-btn"
            disabled={busy || (!apiKeyInput.trim() && source !== 'freellmapi')}
            onClick={() => handleSave()}
          >
            Save Key
          </button>
          <button
            type="button"
            className="btn-mini"
            data-testid="deepseek-test-btn"
            disabled={busy}
            onClick={handleTest}
          >
            {busy ? 'Testing…' : 'Test Dispatcher'}
          </button>
          <button
            type="button"
            className="btn-mini"
            data-testid="deepseek-clear-key-btn"
            disabled={busy || !hasKey}
            onClick={handleClear}
          >
            Clear
          </button>
        </div>
      </label>}

      <div className="deepseek-quick-links">
        {srcMeta.linkUrl && (
          <button type="button" className="btn-mini" onClick={() => openUrl(srcMeta.linkUrl)}>
            {srcMeta.linkLabel}
          </button>
        )}
        {source === 'openrouter_free' && onOpenBrowserUrl && (
          <button
            type="button"
            className="btn-mini"
            data-testid="autoswitch-webbot-openrouter-btn"
            onClick={() => onOpenBrowserUrl('https://openrouter.ai/keys')}
          >
            🤖 Auto-Create with Akron Web Bot
          </button>
        )}
      </div>

      </>)}

      <details className="deepseek-how-box">
        <summary>How it works</summary>
        <p style={{ margin: '0 0 6px' }}>
          <strong>How the DeepSeek V4.1 Flash Auto-Switch Brain Works:</strong> DeepSeek V4.1 Flash <strong>never</strong> writes your code or answers your prompt. Instead, before each turn, it reads a tiny metadata summary (~150 tokens in, ~25 tokens out in <code>&lt;120 ms</code>) to score your request&apos;s complexity (<code>Tier 1–5</code>) and modality (<code>fast</code>, <code>coder</code>, <code>planner</code>, <code>vision</code>, <code>longctx</code>, <code>image_gen</code>, <code>video_gen</code>), then hands the turn to the exact best model from your connected subscriptions (Claude Max, ChatGPT Plus/Pro, Gemini/Antigravity, Grok, Ollama, or FreeLLMAPI):
        </p>
        <ul className="deepseek-tier-list">
          <li><strong>OpenRouter Free API:</strong> <strong>$0.00 forever</strong> — uses OpenRouter&apos;s free DeepSeek V4.1 Flash endpoint strictly for routing decisions.</li>
          <li><strong>DeepSeek Platform API:</strong> <strong>$1 balance = ~40,000+ auto-switching decisions</strong> — protects your expensive Claude Max &amp; ChatGPT 5-hour message quotas from being wasted on simple turns.</li>
          <li><strong>Tier 1–2 (Greetings, quick questions, commits, docs):</strong> Routes to <strong>Fast / Cheap Pool</strong> (<code>Gemini Flash</code>, <code>GPT-5.6 Luna</code>, <code>Haiku</code>, <code>FreeLLMAPI</code>, or <code>Ollama</code>).</li>
          <li><strong>Tier 3–4 (Multi-file coding, debugging, refactoring, tests):</strong> Routes to <strong>Coder Pool</strong> (<code>Claude Sonnet</code>, <code>GPT-5.6 Terra / Codex</code>, <code>DeepSeek Coder</code>, <code>Qwen3 Coder</code>).</li>
          <li><strong>Tier 5 (Architecture, hard bugs, security audits, swarm planning):</strong> Routes to <strong>Frontier / Planner Pool</strong> (<code>Claude Opus 5.6 / 5.5</code>, <code>GPT-6 Luna</code>, <code>Gemini 4 Carbon</code>).</li>
          <li><strong>Vision / Long-Context / Media:</strong> Automatically switches when screenshots are attached, context exceeds 200K tokens, or image/video generation is requested.</li>
        </ul>
      </details>

      {testResult && (
        <div className={'deepseek-test-banner ' + (testResult.ok ? 'ok' : 'err')} data-testid="deepseek-test-result">
          {testResult.ok
            ? `● ${readyLabel} · via ${srcMeta.title.replace(/^Option [A-D] — /, '')} · ${testResult.latencyMs}ms (${testResult.modelUsed || srcMeta.pinnedModel}${testResult.aliasFallback ? ' · fallback' : ''})`
            : `❌ ${testResult.error || 'Dispatcher test failed'}`}
        </div>
      )}

      {source === 'deepseek_api' && (
        <div className="row" style={{ marginTop: 8 }}>
          <label>
            Dispatcher Model Selector
            <select
              data-testid="deepseek-model-select"
              value={model}
              onChange={(e) => {
                const nextM = e.target.value;
                setModel(nextM);
                handleSave({ model: nextM });
              }}
            >
              <option value="deepseek-v4-flash">DeepSeek V4 Flash (recommended: fast and cheapest)</option>
              <option value="deepseek-v4-pro">DeepSeek V4 Pro (slower, for harder routing calls)</option>
            </select>
          </label>
          <label>
            Dispatcher Endpoint URL
            <input
              type="text"
              data-testid="deepseek-baseurl-input"
              value={baseURL}
              onChange={(e) => setBaseURL(e.target.value)}
              onBlur={() => handleSave({ baseURL })}
              placeholder="https://api.deepseek.com/v1"
            />
          </label>
        </div>
      )}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, marginTop: 8 }}>
        <label className="check" style={{ margin: 0 }}>
          <input
            type="checkbox"
            data-testid="deepseek-enable-auto-toggle"
            checked={autoEnabled}
            onChange={(e) => toggleComposerAuto(e.target.checked)}
          />
          Enable Auto-Switch Mode in Composer
        </label>
        <label className="check" style={{ margin: 0 }}>
          <input
            type="checkbox"
            data-testid="deepseek-default-new-sessions-toggle"
            checked={defaultForNewSessions}
            onChange={(e) => {
              const checked = e.target.checked;
              setDefaultForNewSessions(checked);
              handleSave({ defaultForNewSessions: checked, silent: true });
            }}
          />
          Enable Auto-Switch Mode by default for new sessions
        </label>
      </div>
    </div>
  );
}

export function FreeLLMAPISection({ settings, setSettings, orchestrator, saveOrch, setNotice, onOpenBrowserUrl }) {
  const [catData, setCatData] = useState(null);
  const [detectInfo, setDetectInfo] = useState(null);
  const [tab, setTab] = useState('chat'); // 'chat' | 'media' | 'embeddings'
  const [search, setSearch] = useState('');
  const [webBotOpen, setWebBotOpen] = useState(false);
  const [quickKeyPlat, setQuickKeyPlat] = useState('openrouter');
  const [quickKeyVal, setQuickKeyVal] = useState('');
  const [busy, setBusy] = useState(false);

  const refresh = async () => {
    try {
      if (window.autobot && typeof window.autobot.freellmCatalog === 'function') {
        const c = await window.autobot.freellmCatalog({ limit: 300 });
        if (c && c.ok) setCatData(c);
      }
      if (window.autobot && typeof window.autobot.freellmDetect === 'function') {
        const d = await window.autobot.freellmDetect();
        if (d && d.ok) setDetectInfo(d);
      }
    } catch (_) {}
  };

  useEffect(() => { refresh(); }, []);

  const totals = (catData && catData.totals) || { totalModels: 1575, totalPlatforms: 97, chatModels: 1345, chatPlatforms: 74, mediaModels: 150, mediaModalities: 7, embeddingModels: 80, embeddingPlatforms: 16 };
  const q = search.trim().toLowerCase();
  const platformsList = (catData && catData.platforms) || [];
  const filteredPlatforms = platformsList.filter((p) => {
    if (tab === 'chat' && (!p.counts || p.counts.chat <= 0)) return false;
    if (tab === 'media' && (!p.counts || p.counts.media <= 0)) return false;
    if (tab === 'embeddings' && (!p.counts || p.counts.embedding <= 0)) return false;
    if (!q) return true;
    return p.id.toLowerCase().includes(q) || String(p.name || '').toLowerCase().includes(q) || String(p.freeTier || '').toLowerCase().includes(q);
  });

  const copyUnifiedKey = async () => {
    const endpoint = (detectInfo && detectInfo.recommendedEndpoint) || 'http://127.0.0.1:31415/v1';
    const token = (detectInfo && detectInfo.unifiedKey) || '';
    const snippet = `Endpoint: ${endpoint}${token ? `\nUnified Key: ${token}` : ''}`;
    // Hunt 59 (r1, item 19): say "Copied" only when the clipboard took it.
    const c = await copyText(snippet);
    if (setNotice) setNotice(c.ok ? `Copied Unified Endpoint (${endpoint}) & Key` : tr('Could not copy: {error}', { error: c.error }));
  };

  const handleImport = async () => {
    if (!window.autobot || !window.autobot.freellmImportKeys) return;
    setBusy(true);
    try {
      const r = await window.autobot.freellmImportKeys();
      if (r && r.ok) {
        if (setNotice) setNotice(tfCount(r.importedCount, { one: 'Imported keys for {n} platform', other: 'Imported keys for {n} platforms' }));
        await refresh();
      } else if (r && !r.canceled && r.error && setNotice) {
        setNotice(`Import error: ${r.error}`);
      }
    } finally { setBusy(false); }
  };

  const handleExport = async () => {
    if (!window.autobot || !window.autobot.freellmExportKeys) return;
    setBusy(true);
    try {
      const r = await window.autobot.freellmExportKeys();
      // Hunt 61: no savedPath means the save dialog was cancelled (nothing was written); a failure says so.
      if (r && r.ok && r.savedPath && setNotice) setNotice(`Exported keys to ${r.savedPath}`);
      else if (r && r.ok === false && setNotice) setNotice(r.error || 'Not saved.');
    } finally { setBusy(false); }
  };

  const wireIntoPools = async () => {
    if (!window.autobot || !window.autobot.poolsPreset || !saveOrch) return;
    setBusy(true);
    try {
      const preset = await window.autobot.poolsPreset();
      if (preset && preset.roles) {
        saveOrch({
          ...(orchestrator || { enabled: true, providers: [] }),
          enabled: true,
          pools: { ...(preset || {}), enabled: true },
        });
        if (setNotice) setNotice('Wired FreeLLMAPI Unified Router into 8 Orchestrator Role Pools');
      }
    } finally { setBusy(false); }
  };

  const saveQuickWebBotKey = async () => {
    if (!quickKeyVal.trim() || !window.autobot || !window.autobot.freellmSaveSingleKey) return;
    setBusy(true);
    try {
      const r = await window.autobot.freellmSaveSingleKey({ platform: quickKeyPlat, apiKey: quickKeyVal.trim() });
      if (r && r.ok) {
        if (quickKeyPlat === 'openrouter' && window.autobot.autoRouterSave) {
          await window.autobot.autoRouterSave({ source: 'openrouter_free', apiKey: quickKeyVal.trim() });
        }
        setQuickKeyVal('');
        if (setNotice) setNotice(`Saved ${quickKeyPlat} key & updated FreeLLMAPI Unified Router`);
        await refresh();
      } else if (setNotice) {
        // Hunt 59 (r1, item 19): a refused key says why; the typed key stays so it can be fixed.
        setNotice(tr('Could not save the {platform} key: {error}', { platform: quickKeyPlat, error: (r && r.error) || tr('no answer from Akron') }));
      }
    } catch (e) {
      if (setNotice) setNotice(tr('Could not save the {platform} key: {error}', { platform: quickKeyPlat, error: (e && e.message) || String(e) }));
    } finally { setBusy(false); }
  };

  const webBotProviders = (catData && catData.webBotProviders) || [
    { id: 'openrouter', name: 'OpenRouter', signupUrl: 'https://openrouter.ai/keys' },
    { id: 'google', name: 'Google AI Studio', signupUrl: 'https://aistudio.google.com/apikey' },
    { id: 'groq', name: 'Groq', signupUrl: 'https://console.groq.com/keys' },
    { id: 'mistral', name: 'Mistral AI', signupUrl: 'https://console.mistral.ai/api-keys' },
    { id: 'cohere', name: 'Cohere', signupUrl: 'https://dashboard.cohere.com/api-keys' },
    { id: 'cloudflare', name: 'Cloudflare Workers AI', signupUrl: 'https://dash.cloudflare.com/profile/api-tokens' },
    { id: 'nvidia', name: 'NVIDIA NIM', signupUrl: 'https://build.nvidia.com/settings/api-keys' },
    { id: 'huggingface', name: 'HuggingFace Router', signupUrl: 'https://huggingface.co/settings/tokens' },
    { id: 'puter', name: 'Puter AI', signupUrl: 'https://puter.com/' },
    { id: 'electronhub', name: 'ElectronHub', signupUrl: 'https://www.electronhub.ai/' },
  ];

  return (
    <div className="settings-card freellm-hub-card" data-testid="freellmapi-catalog-hub">
      <div className="deepseek-card-head">
        <h3>FreeLLMAPI · Free models by platform</h3>
        <span className="deepseek-status-pill ready">{fmtNumber(totals.totalModels)} Models · {Number(totals.totalPlatforms || 0)} Platforms</span>
      </div>
      <p className="muted" style={{ marginTop: 0 }}>
        Free offers of other companies, which may change: <strong>{fmtNumber(totals.chatModels)}</strong> chat models ({Number(totals.chatPlatforms || 0)} platforms), <strong>{Number(totals.mediaModels || 0)}</strong> multimodal media/search/decision models (7 modalities), and <strong>{Number(totals.embeddingModels || 0)}</strong> embeddings ({Number(totals.embeddingPlatforms || 0)} platforms). Built-in router runs on <code>http://127.0.0.1:3001/v1</code> and compatibility port <code>:31415/v1</code>.
      </p>

      <div className="freellm-detect-bar">
        <span>OS: <strong>{(detectInfo && detectInfo.platform) || 'desktop'}</strong></span>
        <span>·</span>
        <span>Desktop App: <strong>{detectInfo && detectInfo.desktopInstalled ? 'Detected' : 'Using Built-In Engine'}</strong></span>
        <span>·</span>
        <span>Router: <code>{(detectInfo && detectInfo.status && detectInfo.status.url) || 'http://127.0.0.1:3001/v1'}</code></span>
      </div>

      <div className="freellm-btn-row">
        <button type="button" className="btn-mini primary" disabled={busy} onClick={handleImport} data-testid="freellm-import-btn">
          Import freellmapi-keys.json
        </button>
        <button type="button" className="btn-mini" disabled={busy} onClick={handleExport} data-testid="freellm-export-btn">
          Export freellmapi-keys.json
        </button>
        <button type="button" className="btn-mini" onClick={copyUnifiedKey} data-testid="freellm-copy-unified-btn">
          Copy Unified Key (http://127.0.0.1:31415/v1)
        </button>
        <button
          type="button"
          className="btn-mini"
          onClick={() => window.autobot && window.autobot.freellmLaunchDesktop && window.autobot.freellmLaunchDesktop()}
        >
          Launch / Install FreeLLMAPI App
        </button>
        <button type="button" className="btn-mini" disabled={busy} onClick={wireIntoPools}>
          Wire into Role Pools &amp; Auto-Switch
        </button>
        <button
          type="button"
          className="btn-mini primary"
          data-testid="freellm-webbot-setup-btn"
          onClick={() => setWebBotOpen((v) => !v)}
        >
          🤖 Auto-Setup Free Keys with Akron Web Bot
        </button>
      </div>

      {webBotOpen && (
        <div className="freellm-webbot-drawer" data-testid="freellm-webbot-drawer">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', marginBottom: 6 }}>
            <div style={{ fontWeight: 600, fontSize: 12 }}>
              Akron Browser Bot · Guided No-Card API Key Setup
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn-mini primary"
                onClick={() => window.autobot?.extBridgeInstallBrowser && window.autobot.extBridgeInstallBrowser()}
              >
                🧩 Add Extension to Browser
              </button>
              <button
                type="button"
                className="btn-mini"
                onClick={() => window.autobot?.extBridgeLaunchBrowser && window.autobot.extBridgeLaunchBrowser()}
              >
                🚀 Launch with Extension
              </button>
              <button
                type="button"
                className="btn-mini"
                onClick={() => window.autobot?.extBridgeOpenFolder && window.autobot.extBridgeOpenFolder()}
              >
                📂 Open Folder
              </button>
            </div>
          </div>
          <div className="freellm-webbot-grid">
            {webBotProviders.map((wp) => (
              <button
                key={wp.id}
                type="button"
                className={'freellm-webbot-chip' + (quickKeyPlat === wp.id ? ' on' : '')}
                onClick={() => {
                  setQuickKeyPlat(wp.id);
                  if (wp.signupUrl && onOpenBrowserUrl) onOpenBrowserUrl(wp.signupUrl);
                }}
              >
                <span>{wp.name || wp.id}</span>
                <span className="muted">Open in Akron Browser Bot →</span>
              </button>
            ))}
          </div>
          <div className="deepseek-key-row" style={{ marginTop: 8 }}>
            <select aria-label="Platform" value={quickKeyPlat} onChange={(e) => setQuickKeyPlat(e.target.value)} style={{ maxWidth: 180 }}>
              {webBotProviders.map((wp) => <option key={wp.id} value={wp.id}>{wp.name || wp.id}</option>)}
            </select>
            <input aria-label="API key"
              type="password"
              value={quickKeyVal}
              onChange={(e) => setQuickKeyVal(e.target.value)}
              placeholder={`Paste ${quickKeyPlat} API key captured from Browser Bot…`}
            />
            <button type="button" className="btn-mini primary" disabled={busy || !quickKeyVal.trim()} onClick={saveQuickWebBotKey}>
              Save &amp; Wire Key
            </button>
          </div>
        </div>
      )}

      <div className="freellm-cat-controls">
        <div className="freellm-cat-tabs">
          <button type="button" className={tab === 'chat' ? 'on' : ''} onClick={() => setTab('chat')}>Chat ({totals.chatModels})</button>
          <button type="button" className={tab === 'media' ? 'on' : ''} onClick={() => setTab('media')}>Media &amp; Search ({totals.mediaModels})</button>
          <button type="button" className={tab === 'embeddings' ? 'on' : ''} onClick={() => setTab('embeddings')}>Embeddings ({totals.embeddingModels})</button>
        </div>
        <input aria-label="Filter platforms"
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Filter 97 platforms (openrouter, groq, hf…)"
        />
      </div>

      <div className="freellm-platform-grid" tabIndex={0} role="region" aria-label="Free model platforms">
        {filteredPlatforms.slice(0, 36).map((p) => {
          const cnt = tab === 'chat' ? (p.counts && p.counts.chat) : (tab === 'media' ? (p.counts && p.counts.media) : (p.counts && p.counts.embedding));
          return (
            <div key={p.id} className="freellm-plat-item">
              <div className="freellm-plat-head">
                <strong>{p.name || p.id}</strong>
                <span className="freellm-plat-cnt">{cnt}</span>
              </div>
              <div className="freellm-plat-sub">{p.freeTier || p.baseUrl}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function ApplicationSettingsSection({ settings, setSettings, features, saveFeat, setNotice }) {
  const [sleepBusy, setSleepBusy] = useState(false);

  const togglePreventSleep = async (checked) => {
    setSettings({ ...settings, preventSleep: checked });
    setSleepBusy(true);
    try {
      if (window.autobot && window.autobot.setPreventSleep) {
        await window.autobot.setPreventSleep(checked);
      }
      if (setNotice) setNotice(checked ? 'System sleep prevention active while Akron runs' : 'System sleep prevention disabled');
    } finally {
      setSleepBusy(false);
    }
  };

  return (
    <div className="settings-card" data-testid="application-settings-section">
      <h3><Icon name="Laptop" size={14} /> Desktop app</h3>
      <label className="check">
        <input
          type="checkbox"
          disabled={sleepBusy}
          checked={!!settings.preventSleep}
          onChange={(e) => togglePreventSleep(e.target.checked)}
        />
        Prevent Mac/PC sleep while autonomous agents are running
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={!!settings.keepInTray}
          onChange={(e) => setSettings({ ...settings, keepInTray: e.target.checked })}
        />
        Keep Akron Code running in system tray / menu bar when window closes
      </label>
    </div>
  );
}

/** Akron's own update channel and schedule (Runtimes & Updates). */
export function AppUpdateSettingsSection({ settings, setSettings }) {
  return (
    <div className="app-update-settings">
      <div className="row">
        <label>
          Update Release Channel
          <select
            value={settings.updateChannel || 'stable'}
            onChange={(e) => setSettings({ ...settings, updateChannel: e.target.value })}
          >
            <option value="stable">Stable Releases (Recommended)</option>
            <option value="prerelease">Pre-release / Insiders</option>
          </select>
        </label>
      </div>
      <p className="muted" style={{ margin: '4px 0 10px', fontSize: 12 }} data-testid="join-beta-row">
        Beta testers get test builds early and a testers-only forum.{' '}
        <a
          href="https://akroncode.dev/community#beta"
          onClick={(e) => { e.preventDefault(); try { if (window.autobot && window.autobot.openExternal) window.autobot.openExternal('https://akroncode.dev/community#beta'); else window.open('https://akroncode.dev/community#beta', '_blank'); } catch (_) {} }}
        >Join the beta</a>
      </p>
      <label className="check">
        <input
          type="checkbox"
          checked={settings.autoUpdateScheduler !== false}
          onChange={(e) => setSettings({ ...settings, autoUpdateScheduler: e.target.checked })}
        />
        Automatically check for updates every 4 hours
      </label>
    </div>
  );
}

/** Remote server / companion pairing switch (Server & Pairing). */
export function RemoteServerToggle({ features, saveFeat }) {
  if (!features || !saveFeat) return null;
  return (
    <label className="check">
      <input
        type="checkbox"
        checked={!!features.remoteServerEnabled}
        onChange={(e) => saveFeat({ ...features, remoteServerEnabled: e.target.checked })}
      />
      Enable Remote Server API &amp; mobile companion pairing on loopback/LAN
    </label>
  );
}

export function BrowserSettingsSection({ settings, setSettings, setNotice }) {
  const [testUrl, setTestUrl] = useState('https://github.com/akronlogic/akron-code');
  const [testVerdict, setTestVerdict] = useState(null);
  const [clearing, setClearing] = useState(false);
  const clearBrowserData = async () => {
    if (typeof window.confirm === 'function' && !window.confirm(tr('Clear the built-in browser\'s cookies, cache and site storage? Sites you signed in to there sign you out.'))) return;
    setClearing(true);
    try {
      const r = await clearBuiltInBrowser(window.autobot);
      if (setNotice) setNotice(r.ok ? tr('Built-in browser cookies, cache and storage cleared') : tr('Could not clear the browser data: {error}', { error: tr(r.error) }));
    } finally { setClearing(false); }
  };

  const runRuleTest = async () => {
    const allowList = settings.browserAllowUrls || '';
    const denyList = settings.browserDenyUrls || '';
    if (window.autobot && window.autobot.browserRulesCheck) {
      const r = await window.autobot.browserRulesCheck({ url: testUrl, allowList, denyList });
      setTestVerdict(r);
      return;
    }
    setTestVerdict({ allowed: !denyList.includes(testUrl), reason: 'Checked locally' });
  };

  return (
    <div className="settings-card" data-testid="browser-settings-section">
      <h3><Icon name="LockShield" size={14} /> Built-In Browser · URL Rules</h3>
      {/* Hunt 59 (r1, item 9): "Default Link Handling" is gone: nothing read browserLinkMode (the main
          process sends every web link to the preview pane), so "Open in System Browser" did nothing.
          The "Downloads Folder" field went too: nothing saved downloads there (browserDownloadsDir had no reader). */}
      <div className="row">
        <label>
          Allow URL Patterns (one per line or comma)
          <textarea
            rows={3}
            placeholder="github.com&#10;*.localhost&#10;docs.python.org"
            value={settings.browserAllowUrls || ''}
            onChange={(e) => setSettings({ ...settings, browserAllowUrls: e.target.value })}
            style={{ width: '100%', marginTop: 4, fontFamily: 'var(--mono)', fontSize: 12, padding: 6, background: 'var(--bg-000)', color: 'var(--text-000)', border: '1px solid var(--border-strong)', borderRadius: 8 }}
          />
        </label>
        <label>
          Deny URL Patterns (overrides Allow)
          <textarea
            rows={3}
            placeholder="*.bank.example&#10;admin.prod.internal/*"
            value={settings.browserDenyUrls || ''}
            onChange={(e) => setSettings({ ...settings, browserDenyUrls: e.target.value })}
            style={{ width: '100%', marginTop: 4, fontFamily: 'var(--mono)', fontSize: 12, padding: 6, background: 'var(--bg-000)', color: 'var(--text-000)', border: '1px solid var(--border-strong)', borderRadius: 8 }}
          />
        </label>
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginTop: 8 }}>
        <input aria-label="Test URL"
          value={testUrl}
          onChange={(e) => setTestUrl(e.target.value)}
          placeholder="https://example.com/path"
          style={{ flex: '1 1 220px' }}
        />
        <button type="button" className="btn-mini" onClick={runRuleTest}>Test URL Rule</button>
        {/* Hunt 59 (r1, item 9): really clears the built-in browser's cookies, cache and storage (both
            cookie jars), after a confirmation, and says so only when it worked. */}
        <button
          type="button"
          className="btn-mini"
          disabled={clearing}
          onClick={clearBrowserData}
        >
          {clearing ? 'Clearing…' : 'Clear Browser Data'}
        </button>
      </div>
      {testVerdict && (
        <p className="muted" style={{ marginTop: 6, color: testVerdict.allowed ? 'var(--ok-ink, #34d399)' : 'var(--bad-ink, #f87171)' }}>
          {testVerdict.allowed ? 'ALLOWED' : 'BLOCKED'} — {testVerdict.reason || testVerdict.matchedBy}
        </p>
      )}
    </div>
  );
}

export function ModelsAndLimitsSection() {
  // Item 84: the "Usage Limit Rings" here were worked out from the number of chat
  // messages, not from any provider. They now show what each signed-in CLI reports.
  return (
    <div className="settings-card" data-testid="models-limits-section">
      <h3><Icon name="Sparkles" size={14} /> Plan usage</h3>
      {/* Hunt 59: the "Orchestrator Model" / "Executor Model" fields are gone: nothing read the
          orchestratorModel or executorModel settings (the Orchestrator's own executor model lives in its
          pool settings), so typing a model here changed nothing. */}
      <div className="pu-section" data-testid="plan-usage-settings">
        <p className="muted" style={{ margin: '2px 0 8px' }}>Each signed-in subscription's limits as its own CLI reports them: how much is used and when each limit lifts.</p>
        <PlanUsageList empty={<p className="pu-empty">No limits reported yet. They show here after a turn on a subscription whose CLI reports them (Claude Code, Codex), and for Antigravity once agy is signed in. Grok, Gemini, Kimi, Copilot and Cursor show theirs only in their own CLI.</p>} />
      </div>
    </div>
  );
}

export function GiveFeedbackSection({ settings, provider, setNotice }) {
  const [category, setCategory] = useState('bug');
  const [summary, setSummary] = useState('');
  const [bundleJson, setBundleJson] = useState('');
  const [busy, setBusy] = useState(false);
  const [dbgConfig, setDbgConfig] = useState({ autoSend: false, endpointUrl: '', includeToolErrors: true, lastSentAt: null, lastStatus: null, sentCount: 0 });
  const [dbgEntries, setDbgEntries] = useState([]);
  const [dbgPath, setDbgPath] = useState('');
  const [dbgBusy, setDbgBusy] = useState(false);
  const [dbgLoaded, setDbgLoaded] = useState(false);
  const [dbgError, setDbgError] = useState('');

  const loadDebugLog = React.useCallback(async () => {
    if (!window.autobot || typeof window.autobot.debugLogGet !== 'function') { setDbgLoaded(true); return; }
    try {
      const res = await window.autobot.debugLogGet(80);
      if (res && res.ok) {
        if (res.config) setDbgConfig(res.config);
        if (Array.isArray(res.entries)) setDbgEntries(res.entries);
        if (res.logPath) setDbgPath(res.logPath);
        setDbgError('');
      } else setDbgError((res && res.error) || 'Could not read the crash report setting.');
    } catch (e) { setDbgError((e && e.message) || 'Could not read the crash report setting.'); }
    setDbgLoaded(true);
  }, []);

  useEffect(() => { loadDebugLog(); }, [loadDebugLog]);

  // Hunt 59 (r1, item 19): the box flips at once, and flips back with the reason when the save fails,
  // so the crash-report consent never shows a choice that was not stored.
  const updateDbgConfig = async (patch) => {
    const before = dbgConfig;
    setDbgConfig({ ...dbgConfig, ...patch });
    let res = null;
    try {
      res = window.autobot && typeof window.autobot.debugLogSetConfig === 'function'
        ? await window.autobot.debugLogSetConfig(patch)
        : { ok: false, error: tr('Saving this setting is not available in this build.') };
    } catch (e) { res = { ok: false, error: (e && e.message) || String(e) }; }
    const settled = settleConfig(before, res);
    setDbgConfig(settled.config);
    if (settled.error && setNotice) setNotice(tr('Could not save the crash report setting: {error}', { error: tr(settled.error) }));
  };
  // Hunt 59 (r1, item 14): the Collector URL saves on blur; closing Settings with Escape unmounts the
  // field without a blur, so an edited URL is saved on unmount too.
  const endpointDraft = useRef({ dirty: false, value: '' });
  useEffect(() => () => {
    const d = endpointDraft.current;
    if (!d.dirty) return;
    d.dirty = false;
    try { if (window.autobot && typeof window.autobot.debugLogSetConfig === 'function') window.autobot.debugLogSetConfig({ endpointUrl: d.value }).catch(() => {}); } catch (_) {}
  }, []);

  // Consent first (roadmap Phase 0.3): the report is uploaded only after the user agrees to exactly this list.
  const sendDebugReport = async () => {
    const where = (dbgConfig.endpointUrl || '').trim() || 'akroncode.dev';
    const agreed = window.confirm(`Send this report to Akron?\n\nIf you click OK, this goes to ${where}:\n• your Akron version and OS\n• what you wrote above (scrubbed)\n• recent warning and error lines from the debug log (scrubbed)\n\nNever your prompts, chats, code, file contents, folder names, keys or email address.\nCancel saves the report on this computer only.`);
    setDbgBusy(true);
    try {
      if (window.autobot && typeof window.autobot.debugLogSendReport === 'function') {
        const res = await window.autobot.debugLogSendReport({ category, summary, upload: agreed });
        await loadDebugLog();
        if (setNotice) {
          setNotice(res && res.delivered
            ? `Report sent to Akron${res.ref ? ` — reference ${res.ref}` : ''}`
            : `Saved scrubbed report ${res && res.reportId ? res.reportId : ''} on this computer${agreed && res && res.error ? ` (not sent: ${res.error})` : ''}`);
        }
      }
    } finally {
      setDbgBusy(false);
    }
  };

  const generateBundle = async () => {
    setBusy(true);
    try {
      let data = null;
      if (window.autobot && window.autobot.generateDiagnostics) {
        data = await window.autobot.generateDiagnostics({
          category,
          summary,
          theme: settings.theme,
          surface: settings.surfaceFinish || 'emerald-carbon',
          settings,
          providerSummary: { model: provider && provider.model, baseURL: provider && provider.baseURL },
        });
      } else {
        data = { category, summary, scrubbed: true, generatedAt: new Date().toISOString() };
      }
      setBundleJson(JSON.stringify(data, null, 2));
      if (setNotice) setNotice('Generated scrubbed diagnostic bundle (secrets & PII stripped)');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className="settings-card" data-testid="give-feedback-section">
        <h3><Icon name="Bug" size={14} /> Give Feedback &amp; Scrubbed Diagnostic Bundle</h3>
        <p className="muted" style={{ marginTop: 0 }}>
          Generates a privacy-safe diagnostic snapshot with API keys, OAuth tokens, emails, and user home directories automatically redacted.
        </p>
        <div className="row">
          <label>
            Category
            <select value={category} onChange={(e) => setCategory(e.target.value)}>
              <option value="bug">Bug Report</option>
              <option value="feature">Feature Request</option>
              <option value="perf">Performance / IDE</option>
              <option value="browser">Browser Bot Issue</option>
            </select>
          </label>
        </div>
        <label>
          What happened?
          <textarea
            className="feedback-text"
            rows={3}
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            placeholder="Describe steps to reproduce or share product feedback…"
            style={{ width: '100%', marginTop: 4, fontSize: 12.5, padding: 8, borderRadius: 8 }}
          />
        </label>
        <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
          <button type="button" className="btn-mini primary" disabled={busy} onClick={generateBundle} data-testid="generate-diag-btn">
            <Icon name="ShieldSearch" size={12} /> {busy ? 'Generating…' : 'Generate Scrubbed Diagnostics'}
          </button>
          <button type="button" className="btn-mini" disabled={dbgBusy} onClick={sendDebugReport} data-testid="send-debug-report-btn">
            <Icon name="PaperPlane" size={12} /> {dbgBusy ? 'Sending…' : 'Save & Send Report to Akron…'}
          </button>
          {bundleJson && (
            <button
              type="button"
              className="btn-mini"
              onClick={async () => {
                const c = await copyText(bundleJson);
                if (setNotice) setNotice(c.ok ? 'Diagnostic JSON copied to clipboard' : tr('Could not copy: {error}', { error: c.error }));
              }}
            >
              <Icon name="Copy" size={12} /> Copy JSON
            </button>
          )}
        </div>
        {bundleJson && (
          <pre className="tool-result" style={{ marginTop: 10, maxHeight: 240, overflow: 'auto' }} data-testid="diag-bundle-preview">
            {bundleJson}
          </pre>
        )}
      </div>

      <div className="settings-card" data-testid="debug-log-section">
        <h3><Icon name="Activity" size={14} /> Persistent Debugging Log &amp; Crash Reports</h3>
        <p className="muted" style={{ marginTop: 0 }}>
          Keeps a rolling, secret-scrubbed log of tool failures and runtime health at <code>{dbgPath || '~/.autobot/logs/debug.jsonl'}</code>; the log stays on this computer.
          Crash reports are <b>off unless you turn them on</b>. Each one holds the error type, the stack trace cut to Akron’s own files, the app version and the OS — never prompts, code, file contents, paths in your home folder, keys or emails. The same crash is sent once a day at most.
        </p>
        {/* The consent box shows the saved choice only: never a guessed "off" before it is read. */}
        {!dbgLoaded && <LoadingState compact label="Reading your crash report choice…" />}
        {dbgLoaded && dbgError && <ErrorState compact message={dbgError} onRetry={loadDebugLog} />}
        <label className="check" style={{ marginBottom: 8 }}>
          <input
            type="checkbox"
            disabled={!dbgLoaded || Boolean(dbgError)}
            checked={Boolean(dbgConfig.autoSend)}
            onChange={(e) => updateDbgConfig({ autoSend: e.target.checked })}
            data-testid="debug-autosend-toggle"
          />
          <span>Send crash reports to Akron</span>
        </label>
        <label>
          Collector URL (leave empty for akroncode.dev; https:// only)
          <input
            type="url"
            value={dbgConfig.endpointUrl || ''}
            onChange={(e) => { endpointDraft.current = { dirty: true, value: e.target.value }; setDbgConfig((c) => ({ ...c, endpointUrl: e.target.value })); }}
            onBlur={(e) => { endpointDraft.current.dirty = false; updateDbgConfig({ endpointUrl: e.target.value }); }}
            placeholder="https://akroncode.dev/api/crash"
            data-testid="debug-endpoint-input"
          />
        </label>
        <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <button type="button" className="btn-mini" onClick={loadDebugLog}><Icon name="Refresh" size={12} /> Refresh Log ({dbgEntries.length})</button>
          <button
            type="button"
            className="btn-mini"
            onClick={async () => {
              const c = await copyText(dbgEntries.map((x) => JSON.stringify(x)).join('\n'));
              if (setNotice) setNotice(c.ok ? 'Copied scrubbed debug log' : tr('Could not copy: {error}', { error: c.error }));
            }}
          >
            <Icon name="Copy" size={12} /> Copy Log
          </button>
          <button
            type="button"
            className="btn-mini"
            onClick={async () => {
              // Hunt 59 (r1): deleting the log asks first and reports a failed clear instead of "Cleared".
              if (!window.autobot || !window.autobot.debugLogClear) return;
              if (typeof window.confirm === 'function' && !window.confirm(tr('Delete the local debug log and its backups?'))) return;
              const r = await window.autobot.debugLogClear().catch((e) => ({ ok: false, error: (e && e.message) || String(e) }));
              await loadDebugLog();
              if (setNotice) setNotice(r && r.ok ? 'Cleared local debug log' : tr('Could not clear the debug log: {error}', { error: (r && r.error) || tr('no answer from Akron') }));
            }}
          >
            <Icon name="Trash" size={12} /> Clear
          </button>
          {dbgConfig.lastStatus && (
            <span className="muted" style={{ fontSize: 11.5 }}>
              Last status: <code>{dbgConfig.lastStatus}</code> · Sent: {dbgConfig.sentCount || 0}
            </span>
          )}
        </div>
        <pre className="tool-result" style={{ marginTop: 10, maxHeight: 200, overflow: 'auto', fontSize: 11 }} data-testid="debug-log-preview">
          {dbgEntries.length
            ? dbgEntries.slice(-25).reverse().map((en) => `${en.ts} [${en.level}] ${en.category}/${en.event}: ${typeof en.detail === 'string' ? en.detail : JSON.stringify(en.detail || '')}`).join('\n')
            : '(no debug log entries recorded yet)'}
        </pre>
      </div>
    </div>
  );
}

export function MediaStudioApiKeysSection({ focusKeyId = '', setNotice, onOpenBrowserUrl }) {
  const [providers, setProviders] = useState([]);
  const [drafts, setDrafts] = useState({});
  const [extraDrafts, setExtraDrafts] = useState({});
  const [savingId, setSavingId] = useState('');
  const savingRef = useRef('');
  const [loading, setLoading] = useState(true);
  const inputRefs = React.useRef({});
  const cardRefs = React.useRef({});

  const refresh = React.useCallback(async () => {
    if (!window.autobot || typeof window.autobot.mediaKeysGet !== 'function') {
      setLoading(false);
      return;
    }
    try {
      const res = await window.autobot.mediaKeysGet();
      if (res && res.ok && Array.isArray(res.providers)) {
        setProviders(res.providers);
        setExtraDrafts((prev) => {
          const next = { ...prev };
          for (const p of res.providers) {
            if (p.extraField && p.extraField.id && next[p.extraField.id] === undefined) {
              next[p.extraField.id] = p.extraValue || '';
            }
          }
          return next;
        });
      }
    } catch (_) {}
    setLoading(false);
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    if (!focusKeyId || loading) return;
    const t = setTimeout(() => {
      const card = cardRefs.current[focusKeyId];
      const inp = inputRefs.current[focusKeyId];
      if (card && typeof card.scrollIntoView === 'function') {
        try { card.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (_) {}
      }
      if (inp && typeof inp.focus === 'function') {
        try { inp.focus(); } catch (_) {}
      }
    }, 60);
    return () => clearTimeout(t);
  }, [focusKeyId, loading, providers.length]);

  const handleSave = async (spec) => {
    if (!window.autobot || typeof window.autobot.mediaKeysSave !== 'function') return;
    const keyVal = String(drafts[spec.id] || '').trim();
    const extraId = spec.extraField && spec.extraField.id;
    const extraVal = extraId ? String(extraDrafts[extraId] || '').trim() : '';
    if (!keyVal && (!extraId || !extraVal)) {
      if (setNotice) setNotice(`Paste an API key for ${spec.label} first.`);
      return;
    }
    if (savingRef.current) return; // Hunt 59 (r1, item 19): a second Enter while saving sends nothing
    savingRef.current = spec.id;
    setSavingId(spec.id);
    try {
      const keys = {};
      if (keyVal) keys[spec.id] = keyVal;
      if (extraId && extraVal) keys[extraId] = extraVal;
      const res = await window.autobot.mediaKeysSave({ keys });
      if (res && res.ok) {
        if (Array.isArray(res.providers)) setProviders(res.providers);
        setDrafts((prev) => ({ ...prev, [spec.id]: '' }));
        try { window.dispatchEvent(new CustomEvent('akron:media-keys-updated', { detail: res })); } catch (_) {}
        if (setNotice) setNotice(`Saved ${spec.envVar} — the models of Image & Video Studio can be used now.`);
      } else if (setNotice) {
        setNotice(tr('Could not save {name}: {error}', { name: spec.envVar, error: (res && res.error) || tr('no answer from Akron') }));
      }
    } catch (e) {
      if (setNotice) setNotice(tr('Could not save {name}: {error}', { name: spec.envVar, error: (e && e.message) || String(e) }));
    } finally {
      savingRef.current = '';
      setSavingId('');
    }
  };

  const handleClear = async (spec) => {
    if (!window.autobot || typeof window.autobot.mediaKeysSave !== 'function') return;
    if (savingRef.current) return;
    if (typeof window.confirm === 'function' && !window.confirm(tr('Remove the saved {name} key? Models that need it stop working until you add it again.', { name: spec.envVar }))) return;
    savingRef.current = spec.id;
    setSavingId(spec.id);
    try {
      const clearKeys = [spec.id];
      if (spec.extraField && spec.extraField.id) clearKeys.push(spec.extraField.id);
      const res = await window.autobot.mediaKeysSave({ clearKeys });
      if (res && res.ok) {
        if (Array.isArray(res.providers)) setProviders(res.providers);
        setDrafts((prev) => ({ ...prev, [spec.id]: '' }));
        if (spec.extraField && spec.extraField.id) {
          setExtraDrafts((prev) => ({ ...prev, [spec.extraField.id]: '' }));
        }
        try { window.dispatchEvent(new CustomEvent('akron:media-keys-updated', { detail: res })); } catch (_) {}
        if (setNotice) setNotice(`Removed saved ${spec.envVar} key.`);
      } else if (setNotice) {
        setNotice(tr('Could not remove {name}: {error}', { name: spec.envVar, error: (res && res.error) || tr('no answer from Akron') }));
      }
    } catch (e) {
      if (setNotice) setNotice(tr('Could not remove {name}: {error}', { name: spec.envVar, error: (e && e.message) || String(e) }));
    } finally {
      savingRef.current = '';
      setSavingId('');
    }
  };

  const configuredCount = providers.filter((p) => p.hasKey).length;

  return (
    <div className="media-keys-section" data-testid="media-studio-api-keys-section">
      <div className="settings-card">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
          <h3 style={{ margin: 0 }}><Icon name="Palette" size={14} /> Images &amp; Video Generation API Keys</h3>
          <span className={'media-key-pill ' + (configuredCount > 0 ? 'ok' : 'muted')}>
            {configuredCount}/{providers.length} configured
          </span>
        </div>
        <p className="muted" style={{ marginTop: 6, marginBottom: 0 }}>
          Premium image &amp; video models (Google Imagen 4, Veo 3, OpenAI GPT-Image-1 / Sora, xAI Grok, fal.ai Wan 2.1, Replicate Flux 1.1 Pro, Kling, Luma, Cloudflare) require provider API keys (chat OAuth subscriptions do not mint media assets). Keys are stored encrypted in <code>~/.autobot/secrets.json</code>. Free AI Flux &amp; Offline Studio models work without keys.
        </p>
      </div>

      <div className="media-keys-grid">
        {providers.map((spec) => {
          const isFocused = Boolean(focusKeyId && (spec.id === focusKeyId || (spec.extraField && spec.extraField.id === focusKeyId)));
          const extraId = spec.extraField && spec.extraField.id;
          return (
            <div
              key={spec.id}
              ref={(el) => { cardRefs.current[spec.id] = el; }}
              className={'settings-card media-key-card' + (isFocused ? ' is-focused' : '')}
              data-testid={`media-key-card-${spec.id}`}
            >
              <div className="media-key-card-head">
                <div>
                  <div className="media-key-card-title">{spec.label}</div>
                  <div className="media-key-card-env"><code>{spec.envVar}</code></div>
                </div>
                <span className={'media-key-pill ' + (spec.hasKey ? 'ok' : 'needs')}>
                  {spec.hasKey ? `Configured · ${spec.keyHint || 'Set'}` : 'Needs API Key'}
                </span>
              </div>

              {(spec.unlocksImage?.length > 0 || spec.unlocksVideo?.length > 0) && (
                <div className="media-key-unlocks">
                  {(spec.unlocksImage || []).map((m) => (
                    <span key={'i:' + m} className="media-key-chip">Image: {m}</span>
                  ))}
                  {(spec.unlocksVideo || []).map((m) => (
                    <span key={'v:' + m} className="media-key-chip">Video: {m}</span>
                  ))}
                </div>
              )}

              <div className="media-key-inputs">
                <input aria-label="API key"
                  ref={(el) => { inputRefs.current[spec.id] = el; }}
                  type="password"
                  value={drafts[spec.id] || ''}
                  onChange={(e) => setDrafts((prev) => ({ ...prev, [spec.id]: e.target.value }))}
                  onKeyDown={(e) => { if (e.key === 'Enter' && !isComposingEvent(e)) handleSave(spec); }}
                  placeholder={spec.rawKeySet ? `Saved (${spec.keyHint}) — paste new key to replace…` : `Paste ${spec.envVar} (${spec.placeholder})`}
                  data-testid={`media-key-input-${spec.id}`}
                />
                {extraId && (
                  <input aria-label="Extra setting"
                    type="text"
                    value={extraDrafts[extraId] || ''}
                    onChange={(e) => setExtraDrafts((prev) => ({ ...prev, [extraId]: e.target.value }))}
                    onKeyDown={(e) => { if (e.key === 'Enter' && !isComposingEvent(e)) handleSave(spec); }}
                    placeholder={spec.extraField.placeholder || extraId}
                    data-testid={`media-key-extra-${extraId}`}
                  />
                )}
              </div>

              <div className="media-key-actions">
                <button
                  type="button"
                  className="btn-mini primary"
                  disabled={savingId === spec.id}
                  onClick={() => handleSave(spec)}
                  data-testid={`media-key-save-${spec.id}`}
                >
                  {savingId === spec.id ? 'Saving…' : 'Save API Key'}
                </button>
                {spec.source === 'secretstore' && (
                  <button
                    type="button"
                    className="btn-mini"
                    disabled={savingId === spec.id}
                    onClick={() => handleClear(spec)}
                    data-testid={`media-key-clear-${spec.id}`}
                  >
                    Clear
                  </button>
                )}
                {spec.portalUrl && (
                  <button
                    type="button"
                    className="btn-mini"
                    onClick={() => {
                      if (window.autobot && typeof window.autobot.openExternal === 'function') {
                        window.autobot.openExternal(spec.portalUrl);
                      } else if (onOpenBrowserUrl) {
                        onOpenBrowserUrl(spec.portalUrl);
                      }
                    }}
                  >
                    Get API Key ↗
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
