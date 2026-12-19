// IDE activity bar icons: one set on a 24px grid, 1.6 stroke, round joins,
// so every item in the bar reads at the same weight. Paths drawn for Akron,
// except the gear (Feather, MIT).
import React from 'react';

const PATHS = {
  explorer: (
    <>
      <path d="M14 2.5h-4a2 2 0 0 0-2 2V15a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V8.5z" />
      <path d="M14 2.5v6h6" />
      <path d="M4.5 7v12a2 2 0 0 0 2 2H15" />
    </>
  ),
  search: (
    <>
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="m15.5 15.5 5 5" />
    </>
  ),
  git: (
    <>
      <circle cx="6.5" cy="5" r="2.2" />
      <circle cx="6.5" cy="19" r="2.2" />
      <circle cx="17.5" cy="7" r="2.2" />
      <path d="M6.5 7.2v9.6" />
      <path d="M17.5 9.2c0 4.6-3.2 5.6-7 6.4-1.6.3-2.9.8-3.6 1.4" />
    </>
  ),
  changes: (
    <>
      <path d="M11 3.5 12.9 8.6 18 10.5l-5.1 1.9L11 17.5l-1.9-5.1L4 10.5l5.1-1.9z" />
      <path d="M18 15.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z" />
    </>
  ),
  themes: (
    <>
      <path d="M12 3.5a8.5 8.5 0 1 0 0 17c1.2 0 1.9-.8 1.9-1.8 0-.5-.2-.9-.5-1.3-.3-.4-.5-.8-.5-1.3 0-1 .8-1.8 1.8-1.8h2.1a3.7 3.7 0 0 0 3.7-3.7c0-3.9-3.8-7.1-8.5-7.1z" />
      <circle cx="7.6" cy="11" r="1.1" />
      <circle cx="10.2" cy="7.4" r="1.1" />
      <circle cx="14.6" cy="7.6" r="1.1" />
    </>
  ),
  mindmap: (
    <>
      <circle cx="5.5" cy="12" r="2.5" />
      <circle cx="18.5" cy="5.5" r="2.2" />
      <circle cx="18.5" cy="12" r="2.2" />
      <circle cx="18.5" cy="18.5" r="2.2" />
      <path d="M8 12h8.3M7.6 10.6c2.6-3.6 4.6-5.1 8.7-5.1M7.6 13.4c2.6 3.6 4.6 5.1 8.7 5.1" />
    </>
  ),
  preview: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <path d="M3 8.5h18" />
      <path d="M10.5 11.5v5.2l4.3-2.6z" />
    </>
  ),
  debug: (
    <>
      <path d="M9 7.5V6.2a3 3 0 0 1 6 0v1.3" />
      <rect x="7" y="7.5" width="10" height="12.5" rx="5" />
      <path d="M12 11.5V20M7 12.5H3.5M20.5 12.5H17M7.4 17l-3 1.8M16.6 17l3 1.8M7.4 9.5 4.5 7.5M16.6 9.5l2.9-2" />
    </>
  ),
  terminal: (
    <>
      <rect x="3" y="4.5" width="18" height="15" rx="2.5" />
      <path d="m7.5 10 3 2.5-3 2.5M13 15.5h3.5" />
    </>
  ),
  agent: (
    <>
      <path d="M5 4.5h14a2 2 0 0 1 2 2v8.5a2 2 0 0 1-2 2h-6.5L8 20.5V17H5a2 2 0 0 1-2-2V6.5a2 2 0 0 1 2-2z" />
      <path d="M12 7.6l.9 2.2 2.2.9-2.2.9-.9 2.2-.9-2.2-2.2-.9 2.2-.9z" />
    </>
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </>
  ),
};

export function ActivityIcon({ name, size = 20 }) {
  return (
    <svg
      className="ide-act-icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[name] || null}
    </svg>
  );
}

export const ACTIVITY_ICON_NAMES = Object.keys(PATHS);
