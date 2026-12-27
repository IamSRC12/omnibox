import React from 'react';
import { Check } from 'lucide-react';
import type { ThemeDefinition } from '../../../shared/themes';

interface ThemePreviewCardProps {
  theme: ThemeDefinition;
  active: boolean;
  onSelect: () => void;
}

export const ThemePreviewCard: React.FC<ThemePreviewCardProps> = ({
  theme,
  active,
  onSelect,
}) => {
  const { preview, colors } = theme;
  const isLight = theme.mode === 'light';

  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={active}
      className={`group text-left rounded-xl p-2.5 border transition-all flex flex-col gap-2.5 ${
        active
          ? 'border-primary ring-1 ring-primary/50 bg-primary-soft/40 shadow-glow'
          : 'border-border bg-elevated/60 hover:border-border-strong hover:bg-hover/60'
      }`}
    >
      {/* Mini app window preview */}
      <div
        className="relative w-full h-[92px] rounded-lg overflow-hidden border flex flex-col"
        style={{
          backgroundColor: colors.canvas,
          borderColor: isLight ? '#CBD5E1' : colors.borderStrong,
        }}
      >
        {/* Top bar */}
        <div
          className="h-5 px-2 flex items-center justify-between border-b shrink-0"
          style={{
            backgroundColor: preview.topBar,
            borderColor: colors.border,
          }}
        >
          <div className="flex items-center gap-1">
            <span className="w-1.5 h-1.5 rounded-full bg-[#FF5F57]" />
            <span className="w-1.5 h-1.5 rounded-full bg-[#FEBC2E]" />
            <span className="w-1.5 h-1.5 rounded-full bg-[#28C840]" />
          </div>
          <div
            className="w-14 h-1.5 rounded-full opacity-60"
            style={{ backgroundColor: colors.borderStrong }}
          />
          <div className="w-4" />
        </div>

        {/* Window body */}
        <div className="flex flex-1 min-h-0">
          {/* Sidebar */}
          <div
            className="w-[30%] p-1.5 space-y-1 border-r shrink-0"
            style={{
              backgroundColor: preview.sidebar,
              borderColor: colors.border,
            }}
          >
            <div
              className="h-2.5 rounded px-1 flex items-center gap-1"
              style={{ backgroundColor: `${preview.dot1}33` }}
            >
              <span className="w-1 h-1 rounded-full" style={{ backgroundColor: preview.dot1 }} />
              <span
                className="text-[6px] font-medium truncate"
                style={{ color: colors.ink }}
              >
                Home
              </span>
            </div>
            <div className="h-1.5 w-4/5 rounded-full opacity-50" style={{ backgroundColor: colors.muted }} />
            <div className="h-1.5 w-3/5 rounded-full opacity-35" style={{ backgroundColor: colors.muted }} />
            <div className="h-1.5 w-2/3 rounded-full opacity-25" style={{ backgroundColor: colors.muted }} />
          </div>

          {/* Main preview canvas */}
          <div className="flex-1 p-1.5 flex flex-col gap-1.5">
            <div
              className="h-7 rounded border p-1 flex items-center justify-between"
              style={{
                backgroundColor: preview.card,
                borderColor: colors.border,
              }}
            >
              <div className="h-1.5 w-10 rounded-full" style={{ backgroundColor: preview.dot1 }} />
              <div className="flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: preview.dot1 }} />
                <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: preview.dot2 }} />
              </div>
            </div>
            <div className="flex-1 grid grid-cols-2 gap-1.5">
              <div
                className="rounded border p-1 flex flex-col justify-end"
                style={{
                  backgroundColor: preview.card,
                  borderColor: colors.border,
                }}
              >
                <div className="h-1.5 w-full rounded-full" style={{ backgroundColor: colors.borderStrong }} />
              </div>
              <div
                className="rounded border p-1 flex items-end justify-end gap-1"
                style={{
                  backgroundColor: preview.card,
                  borderColor: colors.border,
                }}
              >
                <span className="w-4 h-2.5 rounded-sm" style={{ backgroundColor: preview.dot2 }} />
                <span className="w-4 h-2.5 rounded-sm" style={{ backgroundColor: preview.dot1 }} />
              </div>
            </div>
          </div>
        </div>

        {/* Active badge */}
        {active && (
          <span
            className="absolute top-1.5 right-1.5 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[9px] font-semibold shadow-sm"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              color: 'var(--text-primary)',
              border: '1px solid var(--border-strong)',
            }}
          >
            <Check className="w-2.5 h-2.5 text-primary" />
            Active
          </span>
        )}
      </div>

      {/* Label & description */}
      <div className="px-0.5 min-w-0">
        <div className="text-[12.5px] font-semibold text-ink truncate">{theme.name}</div>
        <div className="text-[11px] text-subtle truncate mt-0.5">{theme.description}</div>
      </div>
    </button>
  );
};
