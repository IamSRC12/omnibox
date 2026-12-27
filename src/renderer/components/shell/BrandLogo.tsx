import React from 'react';

interface BrandLogoProps {
  className?: string;
}

export const BrandLogo: React.FC<BrandLogoProps> = ({ className = 'w-8 h-8' }) => (
  <svg
    viewBox="0 0 36 36"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className={className}
    aria-hidden="true"
  >
    <defs>
      <linearGradient id="ob-cube-top" x1="6" y1="4" x2="30" y2="16" gradientUnits="userSpaceOnUse">
        <stop stopColor="#A5B4FC" />
        <stop offset="1" stopColor="#818CF8" />
      </linearGradient>
      <linearGradient id="ob-cube-left" x1="5" y1="12" x2="18" y2="33" gradientUnits="userSpaceOnUse">
        <stop stopColor="#6366F1" />
        <stop offset="1" stopColor="#4338CA" />
      </linearGradient>
      <linearGradient id="ob-cube-right" x1="18" y1="18" x2="31" y2="30" gradientUnits="userSpaceOnUse">
        <stop stopColor="#7C3AED" />
        <stop offset="1" stopColor="#4F46E5" />
      </linearGradient>
    </defs>
    {/* Top face */}
    <path
      d="M18 3.5L30.5 10.5L18 17.5L5.5 10.5L18 3.5Z"
      fill="url(#ob-cube-top)"
    />
    {/* Left face */}
    <path
      d="M5.5 10.5L18 17.5V32.5L5.5 25.5V10.5Z"
      fill="url(#ob-cube-left)"
    />
    {/* Right face */}
    <path
      d="M30.5 10.5L18 17.5V32.5L30.5 25.5V10.5Z"
      fill="url(#ob-cube-right)"
    />
    {/* Inner facet highlights */}
    <path
      d="M18 3.5L30.5 10.5L18 17.5L5.5 10.5L18 3.5Z"
      stroke="rgba(255,255,255,0.28)"
      strokeWidth="0.9"
      strokeLinejoin="round"
    />
    <path
      d="M18 17.5V32.5M5.5 10.5L18 17.5L30.5 10.5"
      stroke="rgba(255,255,255,0.22)"
      strokeWidth="0.9"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);
