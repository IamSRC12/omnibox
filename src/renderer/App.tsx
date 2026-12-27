import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AppSettings,
  DiskStorageInfo,
  EnginesReport,
  QueueSnapshot,
  ToastPayload,
  ToolRouteId,
} from '../shared/ipc-schema';
import { applyThemeToDocument } from '../shared/themes';
import { hasElectronApi } from './lib/api';
import { AppProvider } from './contexts/AppContext';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Sidebar } from './components/shell/Sidebar';
import { Topbar } from './components/shell/Topbar';
import { CommandPalette } from './components/shell/CommandPalette';
import { DropOverlay } from './components/shell/DropOverlay';
import { AboutModal } from './components/shell/AboutModal';

import { HomeView } from './views/HomeView';
import { DownloaderView } from './views/DownloaderView';
import { BrowserSnifferView } from './views/BrowserSnifferView';
import { ConverterView } from './views/ConverterView';
import { PdfView } from './views/PdfView';
import { VideoView } from './views/VideoView';
import { AudioView } from './views/AudioView';
import { ImageView } from './views/ImageView';
import { FilesView } from './views/FilesView';
import { DevToolsView } from './views/DevToolsView';
import { SecurityView } from './views/SecurityView';
import { NetworkView } from './views/NetworkView';
import { PipelinesView } from './views/PipelinesView';
import { QueueView } from './views/QueueView';
import { SettingsView } from './views/SettingsView';

export interface ViewProps {
  route: ToolRouteId;
  subTool?: string;
  initialInput?: string;
  onNavigate: (route: ToolRouteId, subTool?: string, initialInput?: string) => void;
  settings: AppSettings | null;
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<void>;
  engines: EnginesReport | null;
  queue: QueueSnapshot | null;
  disk: DiskStorageInfo | null;
}

const FALLBACK_SETTINGS: AppSettings = {
  theme: 'midnight-slate',
  accent: 'indigo',
  glassmorphism: true,
  density: 'comfortable',
  followSystemTheme: false,
  downloadDir: '',
  tempDir: '',
  maxConcurrentJobs: 3,
  maxDownloadConnections: 8,
  speedLimitKBps: 0,
  proxyUrl: '',
  userAgent: '',
  useHardwareAccel: true,
  preferredGpuEncoder: 'auto',
  embedChapters: true,
  embedSubtitles: false,
  embedThumbnail: true,
  removeSponsors: false,
  autoCleanTempDays: 7,
  minimizeToTray: false,
  showNotifications: true,
  extensionBridgePort: 48291,
  extensionBridgeEnabled: true,
  globalShortcut: 'CommandOrControl+Shift+O',
  defaultOutputFormat: 'mp4',
  cookiesFilePath: '',
};

export default function App() {
  const [route, setRoute] = useState<ToolRouteId>('home');
  const [subTool, setSubTool] = useState<string | undefined>(undefined);
  const [initialInput, setInitialInput] = useState<string | undefined>(undefined);
  const [navNonce, setNavNonce] = useState(0);
  const [settings, setSettings] = useState<AppSettings>(FALLBACK_SETTINGS);
  const [engines, setEngines] = useState<EnginesReport | null>(null);
  const [queue, setQueue] = useState<QueueSnapshot | null>(null);
  const [disk, setDisk] = useState<DiskStorageInfo | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [toasts, setToasts] = useState<Array<ToastPayload & { id: string }>>([]);

  const notify = useCallback((toast: ToastPayload) => {
    const id = `${Date.now()}-${Math.random()}`;
    setToasts((prev) => [...prev.slice(-3), { ...toast, id }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4200);
  }, []);

  const navigate = useCallback(
    (nextRoute: ToolRouteId, nextSubTool?: string, nextInput?: string) => {
      setRoute(nextRoute);
      setSubTool(nextSubTool);
      setInitialInput(nextInput);
      // Bump nonce so same-route navigation (new subTool/initialInput) remounts
      // the view instead of silently ignoring the payload.
      setNavNonce((n) => n + 1);
      setPaletteOpen(false);
    },
    [],
  );

  useEffect(() => {
    applyThemeToDocument({
      theme: settings.theme,
      accent: settings.accent,
      glassmorphism: settings.glassmorphism,
      density: settings.density,
      followSystemTheme: settings.followSystemTheme,
    });
  }, [
    settings.theme,
    settings.accent,
    settings.glassmorphism,
    settings.density,
    settings.followSystemTheme,
  ]);

  useEffect(() => {
    if (!hasElectronApi()) return;
    const api = window.omnibox;

    api.settings
      .get()
      .then((s) => {
        // Don't overwrite a settings change made immediately after launch
        // with this slower initial fetch.
        if (!settingsTouchedRef.current) {
          confirmedSettingsRef.current = s;
          setSettings(s);
        }
      })
      .catch(() => {});
    api.engines.get().then((e) => setEngines(e)).catch(() => {});
    api.queue.get().then((q) => setQueue(q)).catch(() => {});
    api.system.diskInfo().then((d) => setDisk(d)).catch(() => {});

    const unsubQueue = api.queue.onUpdated((snap) => setQueue(snap));
    const unsubNav = api.onNavigate((payload) => {
      navigate(payload.route, payload.subTool, payload.initialInput);
    });
    const unsubToast = api.onToast((toast) => notify(toast));
    const unsubTheme = api.onSystemThemeChange(() => {
      setSettings((prev) => ({ ...prev }));
    });

    return () => {
      unsubQueue();
      unsubNav();
      unsubToast();
      unsubTheme();
    };
  }, [navigate, notify]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((open) => !open);
      } else if (e.key === 'Escape' && aboutOpen) {
        setAboutOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [aboutOpen]);

  const settingsTouchedRef = useRef(false);
  const confirmedSettingsRef = useRef<AppSettings>(FALLBACK_SETTINGS);
  const settingsChainRef = useRef<Promise<unknown>>(Promise.resolve());

  const handleUpdateSettings = useCallback(
    async (patch: Partial<AppSettings>): Promise<void> => {
      settingsTouchedRef.current = true;
      setSettings((prev) => ({ ...prev, ...patch }));
      if (!hasElectronApi()) return;
      // Serialize updates: rapid patches must persist in order so a slower
      // earlier response cannot overwrite a newer one. On failure roll back
      // to the last confirmed settings instead of diverging silently.
      const run = settingsChainRef.current.then(async () => {
        try {
          const saved = await window.omnibox.settings.update(patch);
          confirmedSettingsRef.current = saved;
          setSettings(saved);
          return saved;
        } catch (err) {
          setSettings(confirmedSettingsRef.current);
          notify({
            type: 'error',
            title: 'Settings not saved',
            message: err instanceof Error ? err.message : 'Settings update failed.',
          });
          return confirmedSettingsRef.current;
        }
      });
      settingsChainRef.current = run.catch(() => undefined);
      await run;
    },
    [notify],
  );

  const activeCount = (queue?.activeCount ?? 0) + (queue?.pendingCount ?? 0);
  const gpuReady = Boolean(
    engines?.gpuEncoders?.some((g) => g.vendor !== 'cpu' && g.available),
  );
  const gpuLabel = useMemo(() => {
    const first = engines?.gpuEncoders?.find((g) => g.vendor !== 'cpu' && g.available);
    if (!first) return 'CPU Ready';
    if (first.vendor === 'nvidia') return 'NVENC/CPU';
    if (first.vendor === 'intel') return 'QSV/CPU';
    if (first.vendor === 'amd') return 'AMF/CPU';
    if (first.vendor === 'apple') return 'Metal/CPU';
    if (first.vendor === 'vaapi') return 'VAAPI/CPU';
    return 'GPU/CPU';
  }, [engines]);

  const handleDropRoute = useCallback(
    (targetRoute: ToolRouteId, filePath?: string) => {
      navigate(targetRoute, undefined, filePath);
      if (filePath) {
        const name = filePath.split(/[\\/]/).pop() ?? filePath;
        notify({
          type: 'info',
          title: 'File Routed Locally',
          message: `Opened ${name} in ${targetRoute}`,
        });
      }
    },
    [navigate, notify],
  );

  const contextValue = useMemo(
    () => ({
      route,
      navigate,
      settings,
      updateSettings: handleUpdateSettings,
      engines,
      queue,
      disk,
      gpuReady,
      gpuLabel,
      openCommandPalette: () => setPaletteOpen(true),
      openAbout: () => setAboutOpen(true),
      notify,
    }),
    [
      route,
      navigate,
      settings,
      handleUpdateSettings,
      engines,
      queue,
      disk,
      gpuReady,
      gpuLabel,
      notify,
    ],
  );

  const viewProps: ViewProps = {
    route,
    subTool,
    initialInput,
    onNavigate: navigate,
    settings,
    onUpdateSettings: handleUpdateSettings,
    engines,
    queue,
    disk,
  };

  const renderActiveView = () => {
    switch (route) {
      case 'home':
        return <HomeView {...viewProps} />;
      case 'downloader':
        return <DownloaderView {...viewProps} />;
      case 'sniffer':
        return <BrowserSnifferView {...viewProps} />;
      case 'converters':
        return <ConverterView {...viewProps} />;
      case 'pdf':
        return <PdfView {...viewProps} />;
      case 'video':
        return <VideoView {...viewProps} />;
      case 'audio':
        return <AudioView {...viewProps} />;
      case 'image':
        return <ImageView {...viewProps} />;
      case 'files':
        return <FilesView {...viewProps} />;
      case 'dev':
        return <DevToolsView {...viewProps} />;
      case 'security':
        return <SecurityView {...viewProps} />;
      case 'network':
        return <NetworkView {...viewProps} />;
      case 'pipelines':
        return <PipelinesView {...viewProps} />;
      case 'queue':
        return <QueueView {...viewProps} />;
      case 'settings':
        return <SettingsView {...viewProps} />;
      default:
        return <HomeView {...viewProps} />;
    }
  };

  return (
    <AppProvider value={contextValue}>
      <div className="flex h-screen w-screen bg-canvas text-ink overflow-hidden">
        {/* Left Navigation Sidebar */}
        <Sidebar
          route={route}
          onNavigate={navigate}
          activeCount={activeCount}
          disk={disk}
        />

        {/* Right Column: Topbar + Active View */}
        <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
          <Topbar
            onNavigate={navigate}
            onOpenPalette={() => setPaletteOpen(true)}
            onOpenAbout={() => setAboutOpen(true)}
            gpuReady={gpuReady}
            gpuLabel={gpuLabel}
            queue={queue}
          />
          <main className="flex-1 min-w-0 overflow-y-auto bg-canvas">
            <ErrorBoundary resetKey={`${route}:${navNonce}`} label={`${route[0].toUpperCase()}${route.slice(1)} view`}>
              <React.Fragment key={`${route}:${navNonce}`}>{renderActiveView()}</React.Fragment>
            </ErrorBoundary>
          </main>
        </div>

        {/* Universal Command Palette (Ctrl+K) */}
        <CommandPalette
          open={paletteOpen}
          onClose={() => setPaletteOpen(false)}
          onNavigate={navigate}
        />

        {/* About Modal */}
        <AboutModal
          open={aboutOpen}
          onClose={() => setAboutOpen(false)}
          engines={engines}
          onNavigate={navigate}
        />

        {/* Universal Window Drag & Drop Smart Router */}
        <DropOverlay onRouteFiles={handleDropRoute} />

        {/* Toasts */}
        {toasts.length > 0 && (
          <div className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 w-80 pointer-events-none">
            {toasts.map((t) => (
              <div
                key={t.id}
                className="pointer-events-auto ob-card-elevated px-3.5 py-2.5 shadow-xl border-l-4"
                style={{
                  borderLeftColor:
                    t.type === 'success'
                      ? 'var(--success)'
                      : t.type === 'warning'
                        ? 'var(--warning)'
                        : t.type === 'error'
                          ? 'var(--danger)'
                          : 'var(--info)',
                }}
              >
                <div className="text-xs font-semibold text-ink">{t.title}</div>
                {t.message && <div className="text-[11px] text-muted mt-0.5">{t.message}</div>}
              </div>
            ))}
          </div>
        )}
      </div>
    </AppProvider>
  );
}
