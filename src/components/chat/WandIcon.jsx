import React from 'react';

// The owner's magic-wand mark (AI prompt beautifier). It animates continuously
// (faster while working); styles.css keeps it still under prefers-reduced-motion.
export function WandIcon({ size = 18 }) {
  const uid = React.useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const shaft = `wand-shaft-${uid}`;
  const tip = `wand-tip-${uid}`;
  return (
    <svg className="wand-icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width={size} height={size} fill="none" aria-hidden="true">
      <defs>
        <linearGradient id={shaft} x1="12" y1="52" x2="44" y2="20" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#065F46" />
          <stop offset="55%" stopColor="#10B981" />
          <stop offset="100%" stopColor="#34D399" />
        </linearGradient>
        <linearGradient id={tip} x1="40" y1="24" x2="50" y2="14" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#6EE7B7" />
          <stop offset="100%" stopColor="#ECFDF5" />
        </linearGradient>
      </defs>
      <g className="wand-body">
        <path d="M12.5 47.5 L41.5 18.5 C42.6 17.4 44.4 17.4 45.5 18.5 C46.6 19.6 46.6 21.4 45.5 22.5 L16.5 51.5 C15.4 52.6 13.6 52.6 12.5 51.5 C11.4 50.4 11.4 48.6 12.5 47.5 Z" fill={`url(#${shaft})`} />
        <path d="M38.5 21.5 L41.5 18.5 C42.6 17.4 44.4 17.4 45.5 18.5 C46.6 19.6 46.6 21.4 45.5 22.5 L42.5 25.5 Z" fill={`url(#${tip})`} />
        <line x1="38.2" y1="21.2" x2="42.8" y2="25.8" stroke="#A7F3D0" strokeWidth="1.6" strokeLinecap="round" />
        <line x1="15.5" y1="47.2" x2="37.2" y2="25.5" stroke="#6EE7B7" strokeOpacity="0.45" strokeWidth="1.1" strokeLinecap="round" />
      </g>
      <path className="wand-sparkle wand-sparkle-1" d="M51 6 L52.6 10.4 L57 12 L52.6 13.6 L51 18 L49.4 13.6 L45 12 L49.4 10.4 Z" fill="#6EE7B7" />
      <path className="wand-sparkle wand-sparkle-2" d="M31 8 L32.2 11.3 L35.5 12.5 L32.2 13.7 L31 17 L29.8 13.7 L26.5 12.5 L29.8 11.3 Z" fill="#34D399" />
      <path className="wand-sparkle wand-sparkle-3" d="M53 27 L54 29.8 L56.8 30.8 L54 31.8 L53 34.6 L52 31.8 L49.2 30.8 L52 29.8 Z" fill="#A7F3D0" />
    </svg>
  );
}
