import React from 'react';

interface ToggleSwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: string;
  disabled?: boolean;
  size?: 'sm' | 'md';
  tone?: 'accent' | 'primary';
}

export const ToggleSwitch: React.FC<ToggleSwitchProps> = ({
  checked,
  onChange,
  label,
  disabled = false,
  size = 'md',
  tone = 'accent',
}) => {
  const trackCls = size === 'sm' ? 'w-8 h-[18px]' : 'w-10 h-[22px]';
  const knobCls = size === 'sm' ? 'w-3.5 h-3.5' : 'w-4 h-4';
  const translateCls =
    size === 'sm'
      ? checked
        ? 'translate-x-[15px]'
        : 'translate-x-[2px]'
      : checked
        ? 'translate-x-[21px]'
        : 'translate-x-[3px]';

  const bgColor = checked
    ? tone === 'accent'
      ? 'var(--accent)'
      : 'var(--primary)'
    : 'var(--bg-hover)';

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex items-center shrink-0 rounded-full border transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 disabled:opacity-50 disabled:cursor-not-allowed ${trackCls}`}
      style={{
        backgroundColor: bgColor,
        borderColor: checked ? 'transparent' : 'var(--border-strong)',
      }}
    >
      <span
        className={`inline-block rounded-full bg-white shadow-sm transform transition-transform ${knobCls} ${translateCls}`}
      />
    </button>
  );
};
