import React, { useEffect, useRef, useState } from 'react';
import {
  Bell,
  Cpu,
  FolderOpen,
  Info,
  Layers,
  Minus,
  Pause,
  Play,
  Search,
  Settings,
  Square,
  X,
} from 'lucide-react';
import type { QueueJob, QueueSnapshot, ToolRouteId } from '../../../shared/ipc-schema';
import { formatBytes, formatSpeed, hasElectronApi } from '../../lib/api';

interface TopbarProps {
  onNavigate: (route: ToolRouteId, subTool?: string, initialInput?: string) => void;
  onOpenPalette: () => void;
  onOpenAbout: () => void;
  gpuReady: boolean;
  gpuLabel: string;
  queue: QueueSnapshot | null;
}

export const Topbar: React.FC<TopbarProps> = ({
  onNavigate,
  onOpenPalette,
  onOpenAbout,
  gpuReady,
  gpuLabel,
  queue,
}) => {
  const [queueOpen, setQueueOpen] = useState(false);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  const activeCount = (queue?.activeCount ?? 0) + (queue?.pendingCount ?? 0);
  const previewJobs: QueueJob[] = (queue?.jobs ?? []).slice(0, 5);

  useEffect(() => {
    if (!queueOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setQueueOpen(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setQueueOpen(false);
    };
    document.addEventListener('mousedown', onOutside);
    window.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      window.removeEventListener('keydown', onEsc);
    };
  }, [queueOpen]);

  const handleTogglePause = async (job: QueueJob) => {
    if (!hasElectronApi()) return;
    try {
      if (job.status === 'paused') {
        await window.omnibox.queue.resume(job.id);
      } else if (job.status === 'running' || job.status === 'pending') {
        await window.omnibox.queue.pause(job.id);
      }
    } catch {
      // Stale job / bridge hiccup: queue snapshot refresh will reconcile.
    }
  };

  const handleCancel = async (job: QueueJob) => {
    if (!hasElectronApi()) return;
    try {
      await window.omnibox.queue.cancel(job.id);
    } catch {
      // Job may have just completed; ignore.
    }
  };

  const handleReveal = async (job: QueueJob) => {
    if (!hasElectronApi() || !job.outputPath) return;
    try {
      await window.omnibox.shell.showItemInFolder(job.outputPath);
    } catch {
      // Output may have been moved/deleted since the job ran.
    }
  };

  return (
    <header className="h-[52px] shrink-0 flex items-center justify-between gap-3 px-4 border-b border-border bg-surface/95 glass-panel app-drag relative z-30">
      {/* Left / Center Search Bar */}
      <button
        type="button"
        onClick={onOpenPalette}
        className="app-no-drag flex items-center justify-between gap-3 w-full max-w-[520px] h-9 px-3 rounded-lg bg-canvas border border-border hover:border-border-strong text-muted text-[12.5px] transition-colors shadow-inner"
      >
        <span className="flex items-center gap-2.5 truncate">
          <Search className="w-4 h-4 text-subtle shrink-0" />
          <span className="truncate">Search 250+ offline tools or paste a URL... (Ctrl+K)</span>
        </span>
        <kbd className="px-2 py-0.5 text-[10.5px] font-mono rounded bg-elevated border border-border text-subtle shrink-0">
          Ctrl+K
        </kbd>
      </button>

      {/* Right Status Cluster & Actions */}
      <div className="flex items-center gap-2 shrink-0 app-no-drag">
        {/* Offline & GPU Status Pill */}
        <div className="hidden lg:flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-accent-soft border border-accent/35 text-[11px] font-semibold text-accent whitespace-nowrap">
          <span className="w-1.5 h-1.5 rounded-full bg-accent shrink-0" />
          <span>100% Offline · {gpuReady ? 'GPU Ready' : 'Local Engine'}</span>
        </div>

        {/* Hardware Encoder Chip */}
        <button
          type="button"
          onClick={() => onNavigate('settings', 'engines')}
          title={`Hardware acceleration: ${gpuLabel}. Click to inspect engines.`}
          className="hidden sm:flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11.5px] font-medium text-muted hover:text-ink hover:bg-hover transition-colors border border-transparent hover:border-border"
        >
          <Cpu className="w-3.5 h-3.5 text-subtle" />
          <span className="tabular-nums">{gpuLabel}</span>
        </button>

        {/* Queue Bell Popover */}
        <div className="relative" ref={popoverRef}>
          <button
            type="button"
            onClick={() => setQueueOpen((v) => !v)}
            title="Live Queue & Tasks"
            aria-label="Open queue popover"
            className={`p-2 rounded-md transition-colors relative ${
              queueOpen
                ? 'bg-primary-soft text-primary'
                : 'text-muted hover:text-ink hover:bg-hover'
            }`}
          >
            <Bell className="w-4 h-4" />
            {activeCount > 0 && (
              <span className="absolute top-1 right-1 min-w-[14px] h-[14px] px-0.5 rounded-full bg-primary text-white text-[9px] font-bold flex items-center justify-center tabular-nums">
                {activeCount > 9 ? '9+' : activeCount}
              </span>
            )}
          </button>

          {queueOpen && (
            <div className="absolute right-0 mt-2 w-[340px] ob-card shadow-2xl border border-border-strong overflow-hidden z-50">
              <div className="px-3.5 py-2.5 border-b border-border flex items-center justify-between bg-elevated/60">
                <div className="flex items-center gap-2">
                  <Layers className="w-3.5 h-3.5 text-primary" />
                  <span className="text-xs font-semibold text-ink">
                    Active Queue ({activeCount})
                  </span>
                </div>
                {queue && queue.totalSpeedBytesPerSec > 0 && (
                  <span className="text-[11px] font-mono text-accent tabular-nums">
                    {formatSpeed(queue.totalSpeedBytesPerSec)}
                  </span>
                )}
              </div>

              <div className="max-h-72 overflow-y-auto divide-y divide-border/70">
                {previewJobs.length === 0 ? (
                  <div className="py-8 px-4 text-center text-xs text-subtle">
                    Queue is idle. Downloads and conversions will appear here.
                  </div>
                ) : (
                  previewJobs.map((job) => (
                    <div key={job.id} className="px-3.5 py-2.5 space-y-1.5 hover:bg-hover/40">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-ink truncate" title={job.title}>
                          {job.title}
                        </span>
                        <span className="text-[10.5px] font-mono text-muted tabular-nums shrink-0">
                          {job.status === 'completed'
                            ? 'Done'
                            : job.status === 'failed'
                              ? 'Failed'
                              : `${Math.round(job.progress)}%`}
                        </span>
                      </div>
                      <div className="h-1.5 rounded-full bg-canvas overflow-hidden">
                        <div
                          className="h-full rounded-full transition-all"
                          style={{
                            width: `${Math.min(100, Math.max(2, job.progress))}%`,
                            background:
                              job.status === 'failed'
                                ? 'var(--danger)'
                                : job.status === 'completed'
                                  ? 'var(--success)'
                                  : 'linear-gradient(90deg, var(--primary), var(--accent))',
                          }}
                        />
                      </div>
                      <div className="flex items-center justify-between text-[10.5px] text-subtle">
                        <span className="truncate tabular-nums">
                          {job.speedLabel ||
                            (job.speedBytesPerSec ? formatSpeed(job.speedBytesPerSec) : job.status)}
                          {job.totalBytes ? ` · ${formatBytes(job.totalBytes)}` : ''}
                        </span>
                        <div className="flex items-center gap-1 shrink-0">
                          {(job.status === 'running' ||
                            job.status === 'pending' ||
                            job.status === 'paused') && (
                            <>
                              <button
                                type="button"
                                onClick={() => handleTogglePause(job)}
                                className="p-1 rounded hover:bg-elevated text-muted hover:text-ink"
                                title={job.status === 'paused' ? 'Resume' : 'Pause'}
                              >
                                {job.status === 'paused' ? (
                                  <Play className="w-3 h-3" />
                                ) : (
                                  <Pause className="w-3 h-3" />
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleCancel(job)}
                                className="p-1 rounded hover:bg-elevated text-muted hover:text-danger"
                                title="Cancel"
                              >
                                <X className="w-3 h-3" />
                              </button>
                            </>
                          )}
                          {job.outputPath && (
                            <button
                              type="button"
                              onClick={() => handleReveal(job)}
                              className="p-1 rounded hover:bg-elevated text-muted hover:text-ink"
                              title="Show in folder"
                            >
                              <FolderOpen className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>

              <div className="px-3 py-2 border-t border-border bg-elevated/40 flex justify-end">
                <button
                  type="button"
                  onClick={() => {
                    setQueueOpen(false);
                    onNavigate('queue');
                  }}
                  className="text-[11.5px] font-medium text-primary hover:underline"
                >
                  Open full queue →
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Settings */}
        <button
          type="button"
          onClick={() => onNavigate('settings')}
          title="Settings & Themes"
          aria-label="Open settings"
          className="p-2 rounded-md text-muted hover:text-ink hover:bg-hover transition-colors"
        >
          <Settings className="w-4 h-4" />
        </button>

        {/* About / Info */}
        <button
          type="button"
          onClick={onOpenAbout}
          title="About OmniBox"
          aria-label="About OmniBox"
          className="p-2 rounded-md text-muted hover:text-ink hover:bg-hover transition-colors"
        >
          <Info className="w-4 h-4" />
        </button>

        {/* Electron frameless window controls */}
        {hasElectronApi() && (
          <div className="flex items-center ml-1 pl-2 border-l border-border">
            <button
              type="button"
              onClick={() => window.omnibox.system.windowMinimize()}
              className="p-1.5 rounded hover:bg-hover text-muted hover:text-ink transition-colors"
              aria-label="Minimize window"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => window.omnibox.system.windowMaximize()}
              className="p-1.5 rounded hover:bg-hover text-muted hover:text-ink transition-colors"
              aria-label="Maximize window"
            >
              <Square className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => window.omnibox.system.windowClose()}
              className="p-1.5 rounded hover:bg-danger text-muted hover:text-white transition-colors"
              aria-label="Close window"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>
    </header>
  );
};
