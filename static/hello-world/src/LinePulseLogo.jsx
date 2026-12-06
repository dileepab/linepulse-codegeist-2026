import React from 'react';

export default function LinePulseLogo({ size = 36 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      role="img"
      aria-label="LinePulse Logo"
      style={{ display: 'block', flexShrink: 0 }}
    >
      <defs>
        <linearGradient id="lpLogoGrad" x1="0" y1="0" x2="64" y2="64" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#091E42" />
          <stop offset="55%" stopColor="#0747A6" />
          <stop offset="100%" stopColor="#0052CC" />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="60" height="60" rx="14" fill="url(#lpLogoGrad)" />
      <rect
        x="4.5"
        y="4.5"
        width="55"
        height="55"
        rx="11.5"
        stroke="#4C9AFF"
        strokeOpacity="0.5"
        strokeWidth="1.5"
      />
      {/* U-Line Sewing Track */}
      <path
        d="M15 20H43C48.5228 20 53 24.4772 53 30V34C53 39.5228 48.5228 44 43 44H15"
        stroke="#4C9AFF"
        strokeOpacity="0.45"
        strokeWidth="3"
        strokeLinecap="round"
        strokeDasharray="4 4"
      />
      {/* Execution Pulse Waveform */}
      <path
        d="M12 34H21L26.5 19L34 45L39.5 29L44 34H50"
        stroke="#FFFFFF"
        strokeWidth="4.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="50" cy="34" r="4.5" fill="#36B37E" stroke="#FFFFFF" strokeWidth="1.8" />
    </svg>
  );
}
