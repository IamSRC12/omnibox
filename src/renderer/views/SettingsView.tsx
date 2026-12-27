import React, { useCallback, useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  DownloadCloud,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Keyboard,
  Loader2,
  Palette,
  Plus,
  Puzzle,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  Wifi,
  XCircle,
} from 'lucide-react';
import type { ViewProps } from '../App';
import type {
  AppSettings,
  EnginesReport,
  ExtensionBridgeStatus,
  WatchFolder,
} from '../../shared/ipc-schema';
import {
  ACCENT_SWATCHES,
  applyThemeToDocument,
  THEMES,
  type AccentSwatchId,
  type ThemeId,
  type UiDensity,
} from '../../shared/themes';
import { formatBytes, hasElectronApi } from '../lib/api';
import { useAppContext } from '../contexts/AppContext';
import { ThemePreviewCard } from '../components/shell/ThemePreviewCard';
import { ToggleSwitch } from '../components/shell/ToggleSwitch';

type SettingsSectionId =
  | 'appearance'
  | 'engines'
  | 'downloader'
  | 'storage'
  | 'shortcuts'
  | 'extension'
  | 'privacy';

const SECTIONS: Array<{
  id: SettingsSectionId;
  label: string;
  subtitle?: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'appearance', label: 'Appearance & Themes', icon: Palette },
  { id: 'engines', label: 'Engine & GPU', subtitle: 'FFmpeg/NVENC', icon: Cpu },
  { id: 'downloader', label: 'Downloader & Network', icon: DownloadCloud },
  { id: 'storage', label: 'Storage & Watch Folders', icon: HardDrive },
  { id: 'shortcuts', label: 'Shortcuts & Tray Widget', icon: Keyboard },
  { id: 'extension', label: 'Browser Extension', icon: Puzzle },
  { id: 'privacy', label: 'Privacy & Auto-Clean', icon: ShieldCheck },
];

const SHORTCUTS = [
  { keys: 'Ctrl + K', action: 'Open Command Palette (search tools or paste URL)' },
  { keys: 'Ctrl + Shift + O', action: 'Global quick-focus OmniBox shortcut' },
  { keys: '↑ / ↓', action: 'Navigate results inside Command Palette' },
  { keys: 'Enter', action: 'Open highlighted tool or analyze pasted URL' },
  { keys: 'Esc', action: 'Close active modal, popover, or Command Palette' },
];

const WATCH_ACTIONS: Array<{ value: WatchFolder['action']; label: string }> = [
  { value: 'convert-webp', label: 'Convert images to WebP' },
  { value: 'convert-mp4', label: 'Convert videos to MP4' },
  { value: 'compress-pdf', label: 'Compress PDFs' },
  { value: 'extract-archive', label: 'Extract archives' },
  { value: 'strip-exif', label: 'Strip EXIF metadata' },
  { value: 'run-pipeline', label: 'Run saved pipeline' },
];

function mapSubToolToSection(subTool?: string): SettingsSectionId | null {
  if (!subTool) return null;
  const s = subTool.toLowerCase();
  if (s.includes('engine') || s.includes('gpu')) return 'engines';
  if (s.includes('download') || s.includes('proxy') || s.includes('net')) return 'downloader';
  if (s.includes('storage') || s.includes('watch') || s.includes('disk') || s.includes('temp')) return 'storage';
  if (s.includes('shortcut') || s.includes('tray') || s.includes('hotkey')) return 'shortcuts';
  if (s.includes('extension') || s.includes('bridge')) return 'extension';
  if (s.includes('privacy') || s.includes('clean') || s.includes('reset')) return 'privacy';
  if (s.includes('theme') || s.includes('appearance') || s.includes('accent') || s.includes('density')) return 'appearance';
  return null;
}

export const SettingsView: React.FC<ViewProps> = ({
  subTool,
  settings,
  onUpdateSettings,
  engines: propEngines,
  disk,
  onNavigate,
}) => {
  const ctx = useAppContext();
  const [section, setSection] = useState<SettingsSectionId>(
    () => mapSubToolToSection(subTool) ?? 'appearance',
  );
  const [savedNotice, setSavedNotice] = useState<string>('Applied locally');
  const [localEngines, setLocalEngines] = useState<EnginesReport | null>(propEngines);
  const [refreshingEngines, setRefreshingEngines] = useState(false);

  // Storage & watch folders
  const [cleaningTemp, setCleaningTemp] = useState(false);
  const [cleanResult, setCleanResult] = useState<string | null>(null);
  const [watchFolders, setWatchFolders] = useState<WatchFolder[]>([]);
  const [newWatchPath, setNewWatchPath] = useState('');
  const [newWatchPattern, setNewWatchPattern] = useState('*.png;*.jpg');
  const [newWatchAction, setNewWatchAction] = useState<WatchFolder['action']>('convert-webp');
  const [newWatchDelete, setNewWatchDelete] = useState(false);

  // Extension bridge
  const [bridgeStatus, setBridgeStatus] = useState<ExtensionBridgeStatus | null>(null);
  const [extensionPath, setExtensionPath] = useState<string>('');
  const [bridgeBusy, setBridgeBusy] = useState(false);
  const [pingResult, setPingResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Privacy actions
  const [historyCleared, setHistoryCleared] = useState(false);

  useEffect(() => {
    const mapped = mapSubToolToSection(subTool);
    if (mapped) setSection(mapped);
  }, [subTool]);

  useEffect(() => {
    if (propEngines) setLocalEngines(propEngines);
  }, [propEngines]);

  const loadWatchFolders = useCallback(async () => {
    if (!hasElectronApi()) return;
    try {
      const list = await window.omnibox.watchFolders.list();
      setWatchFolders(list);
    } catch {
      // ignore
    }
  }, []);

  const loadBridgeStatus = useCallback(async () => {
    if (!hasElectronApi()) return;
    try {
      const [status, extPath] = await Promise.all([
        window.omnibox.extensionBridge.status(),
        window.omnibox.extensionBridge.getExtensionPath(),
      ]);
      setBridgeStatus(status);
      setExtensionPath(extPath || status.extensionPath || '');
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (section === 'storage') loadWatchFolders();
    if (section === 'extension') loadBridgeStatus();
  }, [section, loadWatchFolders, loadBridgeStatus]);

  if (!settings) {
    return (
      <div className="p-6 flex items-center gap-2 text-muted text-sm">
        <Loader2 className="w-4 h-4 animate-spin" />
        Loading settings...
      </div>
    );
  }

  const flashSaved = (label = 'Applied locally') => {
    setSavedNotice(label);
  };

  const applyAndSave = async (patch: Partial<AppSettings>, message = 'Applied locally') => {
    const next = { ...settings, ...patch };
    applyThemeToDocument({
      theme: next.theme,
      accent: next.accent,
      glassmorphism: next.glassmorphism,
      density: next.density,
      followSystemTheme: next.followSystemTheme,
    });
    await onUpdateSettings(patch);
    flashSaved(message);
  };

  const handleSelectTheme = (themeId: ThemeId) => {
    const def = THEMES.find((t) => t.id === themeId);
    applyAndSave({
      theme: themeId,
      accent: def?.defaultAccent ?? settings.accent,
    });
  };

  const handleSelectAccent = (accent: AccentSwatchId) => {
    applyAndSave({ accent });
  };

  const handleSelectDensity = (density: UiDensity) => {
    applyAndSave({ density });
  };

  const handleResetTheme = () => {
    applyAndSave(
      {
        theme: 'midnight-slate',
        accent: 'indigo',
        glassmorphism: true,
        density: 'comfortable',
        followSystemTheme: false,
      },
      'Default theme restored',
    );
  };

  const handleRefreshEngines = async () => {
    if (!hasElectronApi()) return;
    setRefreshingEngines(true);
    try {
      const report = await window.omnibox.engines.refresh();
      setLocalEngines(report);
      ctx?.notify({ type: 'success', title: 'Engines Refreshed', message: 'Local binaries re-scanned.' });
    } catch {
      ctx?.notify({ type: 'error', title: 'Refresh Failed', message: 'Could not detect local engines.' });
    } finally {
      setRefreshingEngines(false);
    }
  };

  const handlePickFolder = async (key: 'downloadDir' | 'tempDir') => {
    if (!hasElectronApi()) return;
    const chosen = await window.omnibox.dialog.openFolder({
      title: key === 'downloadDir' ? 'Select default download folder' : 'Select temp folder',
      defaultPath: settings[key] || undefined,
    });
    if (chosen) await onUpdateSettings({ [key]: chosen });
  };

  const handlePickCookies = async () => {
    if (!hasElectronApi()) return;
    const chosen = await window.omnibox.dialog.openFile({
      title: 'Select Netscape cookies.txt file',
      filters: [{ name: 'Cookies Text', extensions: ['txt'] }],
    });
    if (chosen) await onUpdateSettings({ cookiesFilePath: chosen });
  };

  const handleCleanTemp = async () => {
    if (!hasElectronApi()) return;
    setCleaningTemp(true);
    setCleanResult(null);
    try {
      const res = await window.omnibox.system.cleanTemp();
      setCleanResult(`Removed ${res.removedFiles} temp files (${formatBytes(res.freedBytes)} freed).`);
    } catch {
      setCleanResult('Could not clean temporary files.');
    } finally {
      setCleaningTemp(false);
    }
  };

  const handleAddWatchFolder = async () => {
    if (!hasElectronApi() || !newWatchPath.trim()) return;
    try {
      await window.omnibox.watchFolders.add({
        path: newWatchPath.trim(),
        enabled: true,
        filePattern: newWatchPattern.trim() || '*',
        action: newWatchAction,
        deleteOriginal: newWatchDelete,
      });
      setNewWatchPath('');
      await loadWatchFolders();
      ctx?.notify({ type: 'success', title: 'Watch Folder Added' });
    } catch {
      ctx?.notify({ type: 'error', title: 'Failed to add watch folder' });
    }
  };

  const handleCopy = async (key: string, value: string) => {
    try {
      if (hasElectronApi()) await window.omnibox.clipboard.writeText(value);
      else await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1500);
    } catch {
      // ignore
    }
  };

  const handleBridgePing = async () => {
    const port = bridgeStatus?.port ?? settings.extensionBridgePort ?? 48291;
    setPingResult(null);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`, { method: 'GET' });
      if (res.ok) {
        setPingResult({ ok: true, text: `Bridge responded HTTP ${res.status} on 127.0.0.1:${port}` });
      } else {
        setPingResult({ ok: true, text: `Port ${port} reachable (HTTP ${res.status})` });
      }
    } catch {
      setPingResult({ ok: false, text: `Bridge not responding on http://127.0.0.1:${port}` });
    }
  };

  const activeMeta = SECTIONS.find((s) => s.id === section) ?? SECTIONS[0];

  return (
    <div className="p-4 lg:p-5 max-w-[1320px] mx-auto">
      <div className="flex flex-col md:flex-row gap-4 items-start">
        {/* Left Settings Sub-Navigation */}
        <aside className="w-full md:w-[248px] shrink-0 ob-card p-3 space-y-2.5">
          <div className="flex items-center gap-2 px-2 pt-1 pb-2 border-b border-border/70">
            <SlidersHorizontal className="w-4 h-4 text-primary" />
            <h1 className="text-[15px] font-semibold text-ink">Settings</h1>
          </div>

          <nav className="space-y-1" aria-label="Settings sections">
            {SECTIONS.map((item) => {
              const Icon = item.icon;
              const isActive = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSection(item.id)}
                  className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-left transition-all border ${
                    isActive
                      ? 'bg-primary-soft border-primary/50 text-ink shadow-sm'
                      : 'border-transparent text-muted hover:bg-hover hover:text-ink'
                  }`}
                >
                  <Icon
                    className={`w-4 h-4 shrink-0 ${isActive ? 'text-primary' : 'text-subtle'}`}
                  />
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-medium truncate">{item.label}</div>
                    {item.subtitle && (
                      <div className="text-[10.5px] text-subtle truncate">({item.subtitle})</div>
                    )}
                  </div>
                </button>
              );
            })}
          </nav>
        </aside>

        {/* Right Section Content */}
        <div className="flex-1 min-w-0 w-full space-y-4">
          {/* Header & Breadcrumb */}
          <div className="flex flex-wrap items-start justify-between gap-3 px-0.5">
            <div>
              <div className="text-[11.5px] text-subtle mb-1">
                Settings <span className="mx-1">/</span>{' '}
                <span className="text-muted">{activeMeta.label}</span>
              </div>
              <h2 className="text-[20px] font-bold text-ink tracking-tight">{activeMeta.label}</h2>
              <p className="text-[12.5px] text-muted mt-0.5">
                {section === 'appearance' &&
                  'Customize interface styling, visual themes, accent colors, and layout density.'}
                {section === 'engines' &&
                  'Inspect locally detected binaries, versions, and hardware video encoders.'}
                {section === 'downloader' &&
                  'Configure download directory, concurrency, speed limits, SponsorBlock, and proxy.'}
                {section === 'storage' &&
                  'Monitor drive capacity, clean temporary cache, and automate watch folders.'}
                {section === 'shortcuts' &&
                  'Configure tray integration, desktop notifications, and review keyboard shortcuts.'}
                {section === 'extension' &&
                  'Connect the companion Chromium extension to OmniBox on localhost.'}
                {section === 'privacy' &&
                  'Zero-telemetry guarantee, automatic cleanup, and local history management.'}
              </p>
            </div>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-accent-soft border border-accent/35 text-[11.5px] font-semibold text-accent shrink-0">
              <Check className="w-3.5 h-3.5" />
              {savedNotice}
            </span>
          </div>

          {/* ── APPEARANCE & THEMES ───────────────────────────────────────── */}
          {section === 'appearance' && (
            <div className="space-y-4">
              {/* 6 Theme Preview Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {THEMES.map((theme) => (
                  <ThemePreviewCard
                    key={theme.id}
                    theme={theme}
                    active={settings.theme === theme.id}
                    onSelect={() => handleSelectTheme(theme.id)}
                  />
                ))}
              </div>

              {/* Accent Color Swatches */}
              <div className="ob-card p-4 space-y-3">
                <div className="text-[13px] font-semibold text-ink">Accent Color</div>
                <div className="flex flex-wrap gap-2">
                  {ACCENT_SWATCHES.map((swatch) => {
                    const active = settings.accent === swatch.id;
                    return (
                      <button
                        key={swatch.id}
                        type="button"
                        onClick={() => handleSelectAccent(swatch.id)}
                        className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border text-[12px] font-medium transition-all ${
                          active
                            ? 'bg-primary-soft border-primary/60 text-ink shadow-sm'
                            : 'bg-elevated/60 border-border text-muted hover:text-ink hover:border-border-strong'
                        }`}
                      >
                        <span
                          className="w-4 h-4 rounded-full inline-flex items-center justify-center shrink-0"
                          style={{ backgroundColor: swatch.primary }}
                        >
                          {active && <Check className="w-2.5 h-2.5 text-white stroke-[3]" />}
                        </span>
                        <span>{swatch.name}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Glassmorphism, Density, Follow System */}
              <div className="ob-card divide-y divide-border/70">
                <div className="p-4 flex items-center justify-between gap-4">
                  <div>
                    <div className="text-[13px] font-semibold text-ink">Glassmorphism Blur</div>
                    <div className="text-[12px] text-muted mt-0.5">
                      Enable semi-transparent frosted glass blur effects across sidebars and panels
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={settings.glassmorphism}
                    onChange={(v) => applyAndSave({ glassmorphism: v })}
                    label="Glassmorphism Blur"
                    tone="accent"
                  />
                </div>

                <div className="p-4 flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <div className="text-[13px] font-semibold text-ink">UI Density</div>
                    <div className="text-[12px] text-muted mt-0.5">
                      Adjust padding, element spacing, and font scaling throughout OmniBox
                    </div>
                  </div>
                  <div className="inline-flex rounded-lg bg-canvas border border-border p-0.5">
                    {(['compact', 'comfortable', 'spacious'] as UiDensity[]).map((mode) => {
                      const active = settings.density === mode;
                      return (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => handleSelectDensity(mode)}
                          className={`px-3 py-1.5 rounded-md text-[12px] font-medium capitalize transition-colors ${
                            active
                              ? 'bg-primary-soft text-ink border border-primary/45'
                              : 'text-muted hover:text-ink border border-transparent'
                          }`}
                        >
                          {mode}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="p-4 flex items-center justify-between gap-4">
                  <div>
                    <div className="text-[13px] font-semibold text-ink">
                      Follow System Light/Dark Schedule
                    </div>
                    <div className="text-[12px] text-muted mt-0.5">
                      Automatically switch themes based on your operating system appearance
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={settings.followSystemTheme}
                    onChange={(v) => applyAndSave({ followSystemTheme: v })}
                    label="Follow System Light/Dark Schedule"
                    tone="accent"
                  />
                </div>
              </div>

              {/* Reset Theme Footer */}
              <div className="flex flex-wrap items-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={handleResetTheme}
                  className="ob-btn-ghost px-3.5 py-2 text-[12.5px] font-medium inline-flex items-center gap-2"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Reset to Default Theme
                </button>
                <span className="text-[12px] text-subtle">
                  Theme applies immediately without restarting OmniBox
                </span>
              </div>
            </div>
          )}

          {/* ── ENGINE & GPU ──────────────────────────────────────────────── */}
          {section === 'engines' && (
            <div className="space-y-4">
              {/* GPU Hardware Accel Card */}
              <div className="ob-card p-4 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-[13.5px] font-semibold text-ink">
                      Hardware Acceleration &amp; GPU Encoders
                    </h3>
                    <p className="text-[12px] text-muted mt-0.5">
                      Use detected GPU codecs when compressing or transcoding video locally.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleRefreshEngines}
                    disabled={refreshingEngines}
                    className="ob-btn-ghost px-3 py-1.5 text-xs font-medium inline-flex items-center gap-1.5"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${refreshingEngines ? 'animate-spin' : ''}`} />
                    Refresh Engines
                  </button>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
                  {(localEngines?.gpuEncoders ?? []).map((gpu) => (
                    <div
                      key={gpu.vendor}
                      className={`rounded-lg border p-2.5 space-y-1 ${
                        gpu.available
                          ? 'bg-accent-soft/60 border-accent/40'
                          : 'bg-canvas border-border opacity-60'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-[11.5px] font-semibold text-ink uppercase">
                          {gpu.vendor}
                        </span>
                        {gpu.available ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-accent" />
                        ) : (
                          <XCircle className="w-3.5 h-3.5 text-subtle" />
                        )}
                      </div>
                      <div className="text-[10px] text-muted truncate" title={gpu.name}>
                        {gpu.available ? gpu.encoders.join(', ') || 'Ready' : 'Unavailable'}
                      </div>
                    </div>
                  ))}
                  {(!localEngines || localEngines.gpuEncoders.length === 0) && (
                    <div className="col-span-full text-xs text-subtle py-2">
                      No engine report available yet. Launch inside Electron or click Refresh.
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-border/70">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <div className="text-[12.5px] font-medium text-ink">Use Hardware Acceleration</div>
                      <div className="text-[11px] text-subtle">Automatically offload to GPU when supported</div>
                    </div>
                    <ToggleSwitch
                      checked={settings.useHardwareAccel}
                      onChange={(v) => onUpdateSettings({ useHardwareAccel: v })}
                      label="Use Hardware Acceleration"
                    />
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <label htmlFor="preferred-gpu" className="text-[12.5px] font-medium text-ink">
                      Preferred Encoder
                    </label>
                    <select
                      id="preferred-gpu"
                      value={settings.preferredGpuEncoder}
                      onChange={(e) =>
                        onUpdateSettings({
                          preferredGpuEncoder: e.target.value as AppSettings['preferredGpuEncoder'],
                        })
                      }
                      className="ob-input h-9 px-2.5 text-xs"
                    >
                      <option value="auto">Auto (Best Available)</option>
                      <option value="nvenc">NVIDIA NVENC</option>
                      <option value="qsv">Intel Quick Sync (QSV)</option>
                      <option value="amf">AMD AMF</option>
                      <option value="videotoolbox">Apple VideoToolbox</option>
                      <option value="vaapi">Linux VAAPI</option>
                      <option value="cpu">CPU Only (libx264/libx265)</option>
                    </select>
                  </div>
                </div>
              </div>

              {/* Binary Status Table */}
              <div className="ob-card overflow-hidden">
                <div className="px-4 py-3 border-b border-border bg-elevated/40 flex items-center justify-between">
                  <span className="text-[13px] font-semibold text-ink">Detected Local Binaries</span>
                  {localEngines && (
                    <span className="text-[11px] font-mono text-subtle">
                      Best encoder: {localEngines.bestVideoEncoder} · {localEngines.platform}/
                      {localEngines.arch}
                    </span>
                  )}
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-[12px]">
                    <thead>
                      <tr className="border-b border-border text-[11px] text-subtle uppercase">
                        <th className="py-2.5 px-4 font-semibold">Engine</th>
                        <th className="py-2.5 px-3 font-semibold">Status</th>
                        <th className="py-2.5 px-3 font-semibold">Version</th>
                        <th className="py-2.5 px-3 font-semibold">Source</th>
                        <th className="py-2.5 px-4 font-semibold">Path / Note</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/60">
                      {(localEngines?.engines ?? []).map((eng) => (
                        <tr key={eng.id} className="hover:bg-hover/35">
                          <td className="py-2.5 px-4 font-medium text-ink whitespace-nowrap">
                            {eng.name}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            {eng.installed ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-accent-soft text-accent text-[10.5px] font-semibold">
                                <CheckCircle2 className="w-3 h-3" /> Installed
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-elevated text-subtle border border-border text-[10.5px] font-medium">
                                <XCircle className="w-3 h-3" /> Missing
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[11px] text-muted whitespace-nowrap">
                            {eng.version || '—'}
                          </td>
                          <td className="py-2.5 px-3 text-[11px] text-subtle whitespace-nowrap">
                            {eng.source}
                          </td>
                          <td
                            className="py-2.5 px-4 font-mono text-[11px] text-subtle max-w-[320px] truncate"
                            title={eng.path || eng.fallbackNote || ''}
                          >
                            {eng.path || eng.fallbackNote || 'Not found'}
                          </td>
                        </tr>
                      ))}
                      {(!localEngines || localEngines.engines.length === 0) && (
                        <tr>
                          <td colSpan={5} className="py-8 text-center text-subtle">
                            No engine scan loaded yet.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* ── DOWNLOADER & NETWORK ──────────────────────────────────────── */}
          {section === 'downloader' && (
            <div className="space-y-4">
              <div className="ob-card p-4 space-y-4">
                <div className="space-y-1.5">
                  <label className="text-[12.5px] font-semibold text-ink">
                    Default Download Folder
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={settings.downloadDir}
                      onChange={(e) => onUpdateSettings({ downloadDir: e.target.value })}
                      placeholder="System Downloads folder"
                      className="ob-input flex-1 h-9 px-3 text-xs font-mono"
                    />
                    <button
                      type="button"
                      onClick={() => handlePickFolder('downloadDir')}
                      className="ob-btn-ghost px-3 h-9 text-xs font-medium inline-flex items-center gap-1.5 shrink-0"
                    >
                      <FolderOpen className="w-3.5 h-3.5" /> Browse
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="space-y-1.5">
                    <label className="text-[12px] font-medium text-ink">
                      Max Concurrent Jobs
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={12}
                      value={settings.maxConcurrentJobs}
                      onChange={async (e) => {
                        const val = Math.max(1, Math.min(12, Number(e.target.value) || 1));
                        await onUpdateSettings({ maxConcurrentJobs: val });
                        if (hasElectronApi()) {
                          window.omnibox.queue.setConcurrency(val).catch(() => {});
                        }
                      }}
                      className="ob-input w-full h-9 px-3 text-xs tabular-nums"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-[12px] font-medium text-ink">
                      Connections / Download
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={32}
                      value={settings.maxDownloadConnections}
                      onChange={(e) =>
                        onUpdateSettings({
                          maxDownloadConnections: Math.max(
                            1,
                            Math.min(32, Number(e.target.value) || 1),
                          ),
                        })
                      }
                      className="ob-input w-full h-9 px-3 text-xs tabular-nums"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-[12px] font-medium text-ink">
                      Speed Limit (KB/s, 0 = ∞)
                    </label>
                    <input
                      type="number"
                      min={0}
                      step={100}
                      value={settings.speedLimitKBps}
                      onChange={(e) =>
                        onUpdateSettings({
                          speedLimitKBps: Math.max(0, Number(e.target.value) || 0),
                        })
                      }
                      className="ob-input w-full h-9 px-3 text-xs tabular-nums"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <label className="text-[12px] font-medium text-ink">
                      Default Output Format
                    </label>
                    <select
                      value={settings.defaultOutputFormat}
                      onChange={(e) => onUpdateSettings({ defaultOutputFormat: e.target.value })}
                      className="ob-input w-full h-9 px-3 text-xs"
                    >
                      <option value="mp4">MP4 (Compatible)</option>
                      <option value="mkv">MKV (All streams)</option>
                      <option value="webm">WebM (VP9/AV1)</option>
                      <option value="mp3">MP3 Audio</option>
                      <option value="flac">FLAC Lossless</option>
                    </select>
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-[12px] font-medium text-ink">
                      Proxy URL (optional)
                    </label>
                    <input
                      type="text"
                      value={settings.proxyUrl}
                      onChange={(e) => onUpdateSettings({ proxyUrl: e.target.value })}
                      placeholder="http://127.0.0.1:8080 or socks5://..."
                      className="ob-input w-full h-9 px-3 text-xs font-mono"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="text-[12px] font-medium text-ink">
                    Custom User-Agent (optional)
                  </label>
                  <input
                    type="text"
                    value={settings.userAgent}
                    onChange={(e) => onUpdateSettings({ userAgent: e.target.value })}
                    placeholder="Leave blank for engine default"
                    className="ob-input w-full h-9 px-3 text-xs font-mono"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-[12px] font-medium text-ink">
                    Cookies File (Netscape cookies.txt)
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={settings.cookiesFilePath}
                      onChange={(e) => onUpdateSettings({ cookiesFilePath: e.target.value })}
                      placeholder="Optional path to local cookies.txt"
                      className="ob-input flex-1 h-9 px-3 text-xs font-mono"
                    />
                    <button
                      type="button"
                      onClick={handlePickCookies}
                      className="ob-btn-ghost px-3 h-9 text-xs font-medium inline-flex items-center gap-1.5"
                    >
                      <FolderOpen className="w-3.5 h-3.5" /> Select
                    </button>
                  </div>
                </div>
              </div>

              {/* Default Post-Processing Toggles */}
              <div className="ob-card divide-y divide-border/70">
                {[
                  {
                    key: 'removeSponsors' as const,
                    title: 'SponsorBlock Default (Remove Sponsors)',
                    desc: 'Skip known sponsor segments automatically when downloading videos',
                  },
                  {
                    key: 'embedChapters' as const,
                    title: 'Embed Chapters',
                    desc: 'Write video chapter markers directly into MP4/MKV metadata',
                  },
                  {
                    key: 'embedSubtitles' as const,
                    title: 'Embed Subtitles',
                    desc: 'Include available captions inside downloaded video containers',
                  },
                  {
                    key: 'embedThumbnail' as const,
                    title: 'Embed Thumbnail Cover Art',
                    desc: 'Attach high-resolution cover thumbnails to saved media files',
                  },
                ].map((row) => (
                  <div key={row.key} className="p-4 flex items-center justify-between gap-4">
                    <div>
                      <div className="text-[13px] font-semibold text-ink">{row.title}</div>
                      <div className="text-[11.5px] text-muted mt-0.5">{row.desc}</div>
                    </div>
                    <ToggleSwitch
                      checked={settings[row.key]}
                      onChange={(v) => onUpdateSettings({ [row.key]: v })}
                      label={row.title}
                    />
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* ── STORAGE & WATCH FOLDERS ───────────────────────────────────── */}
          {section === 'storage' && (
            <div className="space-y-4">
              {/* Disk Breakdown */}
              <div className="ob-card p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-[13.5px] font-semibold text-ink">Active Drive Usage</h3>
                    <p className="text-[11.5px] text-muted font-mono mt-0.5">
                      {disk?.path || 'Detecting drive...'}
                    </p>
                  </div>
                  <span className="text-sm font-bold text-ink tabular-nums">
                    {disk ? `${disk.freeGb} GB Free` : '—'}
                  </span>
                </div>
                <div className="h-2.5 rounded-full bg-canvas overflow-hidden">
                  <div
                    className="h-full rounded-full transition-all"
                    style={{
                      width: `${disk ? Math.min(100, Math.max(4, disk.usedPercent)) : 15}%`,
                      background: 'linear-gradient(90deg, var(--primary), var(--accent))',
                    }}
                  />
                </div>
                {disk && (
                  <div className="flex flex-wrap items-center justify-between text-[11.5px] text-subtle tabular-nums">
                    <span>Used: {formatBytes(disk.usedBytes)} ({Math.round(disk.usedPercent)}%)</span>
                    <span>Free: {formatBytes(disk.freeBytes)}</span>
                    <span>Total: {formatBytes(disk.totalBytes)}</span>
                  </div>
                )}
              </div>

              {/* Temp Cache */}
              <div className="ob-card p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-[13.5px] font-semibold text-ink">Temporary Scratch Cache</h3>
                    <p className="text-[11.5px] text-muted mt-0.5">
                      Clear intermediate conversion files and partial download chunks safely.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleCleanTemp}
                    disabled={cleaningTemp}
                    className="ob-btn-ghost px-3 py-1.5 text-xs font-medium inline-flex items-center gap-1.5"
                  >
                    {cleaningTemp ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Trash2 className="w-3.5 h-3.5 text-danger" />
                    )}
                    Clear Temp Cache
                  </button>
                </div>

                <div className="flex gap-2">
                  <input
                    type="text"
                    value={settings.tempDir}
                    onChange={(e) => onUpdateSettings({ tempDir: e.target.value })}
                    placeholder="Default OmniBox temp directory"
                    className="ob-input flex-1 h-9 px-3 text-xs font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => handlePickFolder('tempDir')}
                    className="ob-btn-ghost px-3 h-9 text-xs font-medium inline-flex items-center gap-1.5"
                  >
                    <FolderOpen className="w-3.5 h-3.5" /> Browse
                  </button>
                </div>

                {cleanResult && (
                  <div className="text-xs text-accent bg-accent-soft border border-accent/30 rounded-lg px-3 py-2">
                    {cleanResult}
                  </div>
                )}
              </div>

              {/* Watch Folders */}
              <div className="ob-card p-4 space-y-4">
                <div>
                  <h3 className="text-[13.5px] font-semibold text-ink">Automated Watch Folders</h3>
                  <p className="text-[11.5px] text-muted mt-0.5">
                    Automatically run offline actions when matching files land in a watched folder.
                  </p>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-12 gap-2.5 items-end p-3 rounded-lg bg-elevated/50 border border-border">
                  <div className="lg:col-span-5 space-y-1">
                    <label className="text-[11px] text-muted">Folder Path</label>
                    <div className="flex gap-1.5">
                      <input
                        type="text"
                        value={newWatchPath}
                        onChange={(e) => setNewWatchPath(e.target.value)}
                        placeholder="Select a folder to monitor..."
                        className="ob-input flex-1 h-9 px-2.5 text-xs font-mono"
                      />
                      <button
                        type="button"
                        onClick={async () => {
                          if (!hasElectronApi()) return;
                          const dir = await window.omnibox.dialog.openFolder({
                            title: 'Choose folder to watch',
                          });
                          if (dir) setNewWatchPath(dir);
                        }}
                        className="ob-btn-ghost px-2.5 h-9"
                        title="Browse folder"
                      >
                        <FolderPlus className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="lg:col-span-2 space-y-1">
                    <label className="text-[11px] text-muted">Pattern</label>
                    <input
                      type="text"
                      value={newWatchPattern}
                      onChange={(e) => setNewWatchPattern(e.target.value)}
                      placeholder="*.png;*.jpg"
                      className="ob-input w-full h-9 px-2.5 text-xs font-mono"
                    />
                  </div>

                  <div className="lg:col-span-3 space-y-1">
                    <label className="text-[11px] text-muted">Action</label>
                    <select
                      value={newWatchAction}
                      onChange={(e) => setNewWatchAction(e.target.value as WatchFolder['action'])}
                      className="ob-input w-full h-9 px-2 text-xs"
                    >
                      {WATCH_ACTIONS.map((a) => (
                        <option key={a.value} value={a.value}>
                          {a.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="lg:col-span-2 flex items-center justify-between gap-2">
                    <label className="inline-flex items-center gap-1.5 text-[11px] text-muted cursor-pointer">
                      <input
                        type="checkbox"
                        checked={newWatchDelete}
                        onChange={(e) => setNewWatchDelete(e.target.checked)}
                        className="accent-[var(--primary)]"
                      />
                      Delete orig
                    </label>
                    <button
                      type="button"
                      onClick={handleAddWatchFolder}
                      disabled={!newWatchPath.trim()}
                      className="ob-btn-primary h-9 px-3 text-xs font-medium inline-flex items-center gap-1 shrink-0"
                    >
                      <Plus className="w-3.5 h-3.5" /> Add
                    </button>
                  </div>
                </div>

                <div className="divide-y divide-border/60 rounded-lg border border-border overflow-hidden">
                  {watchFolders.length === 0 ? (
                    <div className="py-6 text-center text-xs text-subtle bg-canvas/40">
                      No watch folders configured yet.
                    </div>
                  ) : (
                    watchFolders.map((wf) => (
                      <div
                        key={wf.id}
                        className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3 bg-surface hover:bg-hover/35"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-mono text-ink truncate" title={wf.path}>
                            {wf.path}
                          </div>
                          <div className="text-[11px] text-subtle mt-0.5">
                            Pattern: <span className="font-mono">{wf.filePattern}</span> · Action:{' '}
                            <span className="text-muted">{wf.action}</span> · Processed:{' '}
                            <span className="tabular-nums">{wf.processedCount}</span>
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <ToggleSwitch
                            size="sm"
                            checked={wf.enabled}
                            onChange={async (v) => {
                              if (!hasElectronApi()) return;
                              try {
                                await window.omnibox.watchFolders.update(wf.id, { enabled: v });
                                loadWatchFolders();
                              } catch (err) {
                                ctx?.notify({ type: 'error', title: 'Watch folder update failed', message: err instanceof Error ? err.message : String(err) });
                              }
                            }}
                            label={`Toggle watch folder ${wf.path}`}
                          />
                          <button
                            type="button"
                            onClick={async () => {
                              if (!hasElectronApi()) return;
                              try {
                                await window.omnibox.watchFolders.remove(wf.id);
                                loadWatchFolders();
                              } catch (err) {
                                ctx?.notify({ type: 'error', title: 'Watch folder removal failed', message: err instanceof Error ? err.message : String(err) });
                              }
                            }}
                            className="p-1.5 rounded text-muted hover:text-danger hover:bg-elevated"
                            title="Remove watch folder"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}

          {/* ── SHORTCUTS & TRAY WIDGET ───────────────────────────────────── */}
          {section === 'shortcuts' && (
            <div className="space-y-4">
              <div className="ob-card divide-y divide-border/70">
                <div className="p-4 flex items-center justify-between gap-4">
                  <div>
                    <div className="text-[13px] font-semibold text-ink">Minimize to System Tray</div>
                    <div className="text-[11.5px] text-muted mt-0.5">
                      Keep background downloads and watch folders running when closing the window
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={settings.minimizeToTray}
                    onChange={(v) => onUpdateSettings({ minimizeToTray: v })}
                    label="Minimize to System Tray"
                  />
                </div>
                <div className="p-4 flex items-center justify-between gap-4">
                  <div>
                    <div className="text-[13px] font-semibold text-ink">Desktop Notifications</div>
                    <div className="text-[11.5px] text-muted mt-0.5">
                      Show native completion alerts for finished downloads and conversions
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={settings.showNotifications}
                    onChange={(v) => onUpdateSettings({ showNotifications: v })}
                    label="Desktop Notifications"
                  />
                </div>
                <div className="p-4 flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <div className="text-[13px] font-semibold text-ink">Global Quick-Open Shortcut</div>
                    <div className="text-[11.5px] text-muted mt-0.5">
                      Summon OmniBox from anywhere on your desktop
                    </div>
                  </div>
                  <input
                    type="text"
                    value={settings.globalShortcut}
                    onChange={(e) => onUpdateSettings({ globalShortcut: e.target.value })}
                    className="ob-input h-9 px-3 text-xs font-mono w-56"
                  />
                </div>
              </div>

              <div className="ob-card overflow-hidden">
                <div className="px-4 py-3 border-b border-border bg-elevated/40 text-[13px] font-semibold text-ink">
                  Keyboard Shortcuts Reference
                </div>
                <div className="divide-y divide-border/60">
                  {SHORTCUTS.map((s) => (
                    <div key={s.keys} className="px-4 py-3 flex items-center justify-between gap-4">
                      <span className="text-[12.5px] text-muted">{s.action}</span>
                      <kbd className="px-2 py-1 rounded bg-canvas border border-border-strong font-mono text-[11px] text-ink shrink-0">
                        {s.keys}
                      </kbd>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* ── BROWSER EXTENSION ─────────────────────────────────────────── */}
          {section === 'extension' && (
            <div className="space-y-4">
              <div className="ob-card p-4 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span
                        className={`w-2 h-2 rounded-full ${
                          bridgeStatus?.running ? 'bg-accent' : 'bg-subtle'
                        }`}
                      />
                      <h3 className="text-[13.5px] font-semibold text-ink">
                        Local Bridge Server (http://127.0.0.1:
                        {bridgeStatus?.port ?? settings.extensionBridgePort})
                      </h3>
                    </div>
                    <p className="text-[11.5px] text-muted">
                      Loopback-only bridge receiving detected stream URLs from the companion MV3
                      browser extension.
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleBridgePing}
                      className="ob-btn-ghost px-3 py-1.5 text-xs font-medium inline-flex items-center gap-1.5"
                    >
                      <Wifi className="w-3.5 h-3.5" /> Test Ping
                    </button>
                    <button
                      type="button"
                      disabled={bridgeBusy || !hasElectronApi()}
                      onClick={async () => {
                        setBridgeBusy(true);
                        try {
                          const next = bridgeStatus?.running
                            ? await window.omnibox.extensionBridge.stop()
                            : await window.omnibox.extensionBridge.start(settings.extensionBridgePort);
                          setBridgeStatus(next);
                        } finally {
                          setBridgeBusy(false);
                        }
                      }}
                      className={`px-3 py-1.5 text-xs font-semibold rounded-lg ${
                        bridgeStatus?.running ? 'ob-btn-ghost' : 'ob-btn-primary'
                      }`}
                    >
                      {bridgeStatus?.running ? 'Stop Bridge' : 'Start Bridge'}
                    </button>
                  </div>
                </div>

                {pingResult && (
                  <div
                    className={`px-3 py-2 rounded-lg text-xs border ${
                      pingResult.ok
                        ? 'bg-accent-soft border-accent/35 text-accent'
                        : 'bg-danger/10 border-danger/35 text-danger'
                    }`}
                  >
                    {pingResult.text}
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                  <div className="rounded-lg bg-canvas border border-border p-3">
                    <div className="text-subtle text-[11px]">Status</div>
                    <div className="font-semibold text-ink mt-0.5">
                      {bridgeStatus?.running ? 'Running (Loopback)' : 'Stopped'}
                    </div>
                  </div>
                  <div className="rounded-lg bg-canvas border border-border p-3">
                    <div className="text-subtle text-[11px]">Captured Events</div>
                    <div className="font-semibold text-ink tabular-nums mt-0.5">
                      {bridgeStatus?.receivedCount ?? 0}
                    </div>
                  </div>
                  <div className="rounded-lg bg-canvas border border-border p-3">
                    <div className="text-subtle text-[11px]">Connected Clients</div>
                    <div className="font-semibold text-ink tabular-nums mt-0.5">
                      {bridgeStatus?.connectedClients ?? 0}
                    </div>
                  </div>
                </div>

                {bridgeStatus?.token && (
                  <div className="space-y-1.5">
                    <label className="text-[12px] font-medium text-ink">Bridge Auth Token</label>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        readOnly
                        value={bridgeStatus.token}
                        className="ob-input flex-1 h-9 px-3 text-xs font-mono"
                      />
                      <button
                        type="button"
                        onClick={() => handleCopy('token', bridgeStatus.token)}
                        className="ob-btn-ghost px-3 h-9 text-xs inline-flex items-center gap-1.5"
                      >
                        {copiedKey === 'token' ? (
                          <Check className="w-3.5 h-3.5 text-accent" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                        Copy
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          if (!hasElectronApi()) return;
                          try {
                            const next = await window.omnibox.extensionBridge.regenerateToken();
                            setBridgeStatus(next);
                          } catch (err) {
                            ctx?.notify({ type: 'error', title: 'Token regeneration failed', message: err instanceof Error ? err.message : String(err) });
                          }
                        }}
                        className="ob-btn-ghost px-3 h-9 text-xs inline-flex items-center gap-1.5"
                      >
                        <RefreshCw className="w-3.5 h-3.5" /> Regenerate
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="ob-card p-4 space-y-3">
                <h3 className="text-[13.5px] font-semibold text-ink">
                  Load Unpacked Companion Extension (Chrome / Edge / Brave)
                </h3>
                <ol className="list-decimal list-inside space-y-1.5 text-[12px] text-muted">
                  <li>
                    Open <code className="text-ink bg-canvas px-1.5 py-0.5 rounded">chrome://extensions</code>{' '}
                    (or <code className="text-ink bg-canvas px-1.5 py-0.5 rounded">edge://extensions</code>).
                  </li>
                  <li>Enable <span className="text-ink font-medium">Developer mode</span> in the top-right corner.</li>
                  <li>
                    Click <span className="text-ink font-medium">Load unpacked</span> and select the{' '}
                    <code className="text-ink bg-canvas px-1.5 py-0.5 rounded">./extension</code> folder.
                  </li>
                  <li>Paste the Bridge Auth Token above into the extension popup if prompted.</li>
                </ol>
                {extensionPath && (
                  <div className="flex gap-2 pt-1">
                    <input
                      type="text"
                      readOnly
                      value={extensionPath}
                      className="ob-input flex-1 h-9 px-3 text-xs font-mono"
                    />
                    <button
                      type="button"
                      onClick={() => handleCopy('extPath', extensionPath)}
                      className="ob-btn-ghost px-3 h-9 text-xs inline-flex items-center gap-1.5"
                    >
                      {copiedKey === 'extPath' ? (
                        <Check className="w-3.5 h-3.5 text-accent" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      Copy Path
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (hasElectronApi()) window.omnibox.shell.showItemInFolder(extensionPath);
                      }}
                      className="ob-btn-ghost px-3 h-9 text-xs inline-flex items-center gap-1.5"
                    >
                      <FolderOpen className="w-3.5 h-3.5" /> Reveal
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ── PRIVACY & AUTO-CLEAN ──────────────────────────────────────── */}
          {section === 'privacy' && (
            <div className="space-y-4">
              <div className="ob-card p-4 flex items-start gap-3 border-accent/35 bg-accent-soft/20">
                <ShieldCheck className="w-5 h-5 text-accent shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <h3 className="text-[13.5px] font-semibold text-ink">
                    Zero Telemetry · 100% Local Processing
                  </h3>
                  <p className="text-[12px] text-muted leading-relaxed">
                    OmniBox collects no analytics, usage metrics, crash reports, or account data.
                    Every conversion, PDF edit, archive, encryption, and tool runs strictly on your
                    machine. Outbound traffic occurs only when you explicitly request a download or
                    open a page in the Browser Sniffer.
                  </p>
                </div>
              </div>

              <div className="ob-card divide-y divide-border/70">
                <div className="p-4 flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <div className="text-[13px] font-semibold text-ink">
                      Auto-Clean Temp Files After
                    </div>
                    <div className="text-[11.5px] text-muted mt-0.5">
                      Automatically purge scratch files older than the selected number of days
                    </div>
                  </div>
                  <select
                    value={settings.autoCleanTempDays}
                    onChange={(e) =>
                      onUpdateSettings({ autoCleanTempDays: Number(e.target.value) })
                    }
                    className="ob-input h-9 px-3 text-xs"
                  >
                    <option value={1}>1 day</option>
                    <option value={3}>3 days</option>
                    <option value={7}>7 days</option>
                    <option value={14}>14 days</option>
                    <option value={30}>30 days</option>
                    <option value={0}>Manual only</option>
                  </select>
                </div>

                <div className="p-4 flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <div className="text-[13px] font-semibold text-ink">
                      Strip EXIF &amp; File Metadata
                    </div>
                    <div className="text-[11.5px] text-muted mt-0.5">
                      Scrub GPS coordinates, camera info, and author tags before sharing files
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigate('security', 'metadata-privacy-cleaner')}
                    className="ob-btn-ghost px-3 py-1.5 text-xs font-medium"
                  >
                    Open Metadata Cleaner
                  </button>
                </div>

                <div className="p-4 flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <div className="text-[13px] font-semibold text-ink">
                      Clear Local Job History
                    </div>
                    <div className="text-[11.5px] text-muted mt-0.5">
                      Remove completed download and conversion records stored locally
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        if (hasElectronApi()) await window.omnibox.history.clear();
                      } catch (err) {
                        ctx?.notify({ type: 'error', title: 'History clear failed', message: err instanceof Error ? err.message : String(err) });
                        return;
                      }
                      setHistoryCleared(true);
                      setTimeout(() => setHistoryCleared(false), 2500);
                    }}
                    className="ob-btn-ghost px-3 py-1.5 text-xs font-medium inline-flex items-center gap-1.5"
                  >
                    {historyCleared ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-accent" /> Cleared
                      </>
                    ) : (
                      <>
                        <Trash2 className="w-3.5 h-3.5 text-danger" /> Clear History
                      </>
                    )}
                  </button>
                </div>

                <div className="p-4 flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <div className="text-[13px] font-semibold text-ink">
                      Reset All OmniBox Settings
                    </div>
                    <div className="text-[11.5px] text-muted mt-0.5">
                      Restore factory defaults for theme, downloader limits, and preferences
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      if (!hasElectronApi()) {
                        handleResetTheme();
                        return;
                      }
                      try {
                        const defaults = await window.omnibox.settings.reset();
                        await onUpdateSettings(defaults);
                        ctx?.notify({ type: 'info', title: 'Settings Reset', message: 'Factory defaults restored.' });
                      } catch (err) {
                        ctx?.notify({ type: 'error', title: 'Settings reset failed', message: err instanceof Error ? err.message : String(err) });
                      }
                    }}
                    className="px-3 py-1.5 rounded-lg text-xs font-medium border border-danger/40 text-danger hover:bg-danger/10 transition-colors"
                  >
                    Reset Defaults
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
