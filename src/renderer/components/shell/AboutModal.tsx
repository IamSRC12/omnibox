import React from 'react';
import { CheckCircle2, Cpu, ShieldCheck, Wifi, X } from 'lucide-react';
import type { EnginesReport, ToolRouteId } from '../../../shared/ipc-schema';
import { TOOL_COUNT } from '../../../shared/tools-catalog';
import { BrandLogo } from './BrandLogo';

interface AboutModalProps {
  open: boolean;
  onClose: () => void;
  engines: EnginesReport | null;
  onNavigate: (route: ToolRouteId, subTool?: string) => void;
}

export const AboutModal: React.FC<AboutModalProps> = ({
  open,
  onClose,
  engines,
  onNavigate,
}) => {
  if (!open) return null;

  const installedCount = engines?.engines?.filter((e) => e.installed).length ?? 0;
  const totalEngines = engines?.engines?.length ?? 0;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="About OmniBox"
    >
      <div
        className="w-full max-w-md ob-card border-border-strong shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-border flex items-center justify-between bg-elevated/50">
          <div className="flex items-center gap-3">
            <BrandLogo className="w-9 h-9" />
            <div>
              <h2 className="text-base font-bold text-ink">OmniBox</h2>
              <p className="text-[11px] text-subtle">v1.4.0 · Unified Local Desktop Toolkit</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-md text-muted hover:text-ink hover:bg-hover"
            aria-label="Close about modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <p className="text-xs text-muted leading-relaxed">
            OmniBox packs {TOOL_COUNT} deterministic offline utilities for downloading, converting,
            editing media, managing PDFs, archiving files, inspecting code, and securing data — all
            executed locally with zero telemetry and zero cloud uploads.
          </p>

          <div className="grid grid-cols-2 gap-2.5">
            <div className="rounded-lg bg-elevated/70 border border-border p-3 space-y-1">
              <div className="flex items-center gap-1.5 text-[11px] text-accent font-semibold">
                <ShieldCheck className="w-3.5 h-3.5" />
                Zero Telemetry
              </div>
              <div className="text-[11px] text-subtle">100% local execution</div>
            </div>
            <div className="rounded-lg bg-elevated/70 border border-border p-3 space-y-1">
              <div className="flex items-center gap-1.5 text-[11px] text-primary font-semibold">
                <Cpu className="w-3.5 h-3.5" />
                Local Engines
              </div>
              <div className="text-[11px] text-subtle tabular-nums">
                {totalEngines > 0 ? `${installedCount} / ${totalEngines} detected` : 'Checking...'}
              </div>
            </div>
          </div>

          {engines && (
            <div className="rounded-lg bg-canvas border border-border px-3 py-2 text-[11px] text-subtle font-mono flex items-center justify-between">
              <span>
                {engines.platform} · {engines.arch}
              </span>
              <span>Node {engines.nodeVersion}</span>
            </div>
          )}

          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => {
                onClose();
                onNavigate('network');
              }}
              className="flex-1 ob-btn-ghost py-2 px-3 text-xs font-medium inline-flex items-center justify-center gap-1.5"
            >
              <Wifi className="w-3.5 h-3.5 text-info" />
              Network / QR / LAN
            </button>
            <button
              type="button"
              onClick={() => {
                onClose();
                onNavigate('settings', 'engines');
              }}
              className="flex-1 ob-btn-primary py-2 px-3 text-xs font-medium inline-flex items-center justify-center gap-1.5"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              Inspect Engines
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
