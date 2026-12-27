import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Copy,
  Download,
  FileAudio,
  Film,
  Globe,
  Home,
  Lock,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  Puzzle,
  Radio,
  RotateCw,
  Subtitles,
  Trash2,
} from 'lucide-react';
import type { ViewProps } from '../App';
import type { ExtensionBridgeStatus, SniffedMediaItem } from '../../shared/ipc-schema';
import { formatBytes, hasElectronApi } from '../lib/api';

interface ElectronWebviewEl extends HTMLElement {
  loadURL: (url: string) => Promise<void>;
  goBack: () => void;
  goForward: () => void;
  reload: () => void;
  canGoBack: () => boolean;
  canGoForward: () => boolean;
  getURL: () => string;
  getTitle: () => string;
}

const QUICK_BOOKMARKS = [
  { label: 'YouTube', url: 'https://www.youtube.com', color: '#ef4444' },
  { label: 'Instagram', url: 'https://www.instagram.com', color: '#ec4899' },
  { label: 'Facebook', url: 'https://www.facebook.com', color: '#3b82f6' },
  { label: 'TikTok', url: 'https://www.tiktok.com', color: '#cbd5e1' },
  { label: 'X', url: 'https://x.com', color: '#94a3b8' },
  { label: 'Reddit', url: 'https://www.reddit.com', color: '#f97316' },
];

const HOME_URL = 'https://www.youtube.com';

function normalizeUrlInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return HOME_URL;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^[\w-]+(\.[\w-]+)+/.test(trimmed)) return `https://${trimmed}`;
  return `https://duckduckgo.com/?q=${encodeURIComponent(trimmed)}`;
}

function getTypeBadge(item: SniffedMediaItem): { label: string; color: string; bg: string } {
  if (item.isM3u8) return { label: 'HLS', color: '#38bdf8', bg: 'rgba(56, 189, 248, 0.16)' };
  if (item.isMpd) return { label: 'MPD', color: '#a78bfa', bg: 'rgba(167, 139, 250, 0.16)' };
  if (item.mediaType === 'subtitle')
    return { label: item.ext.toUpperCase() || 'SRT', color: '#94a3b8', bg: 'rgba(148, 163, 184, 0.16)' };
  if (item.mediaType === 'audio')
    return { label: item.ext.toUpperCase() || 'Audio', color: '#818cf8', bg: 'rgba(129, 140, 248, 0.16)' };
  if (item.resolution)
    return { label: item.resolution, color: '#10b981', bg: 'rgba(16, 185, 129, 0.16)' };
  return { label: item.ext.toUpperCase() || 'MP4', color: '#10b981', bg: 'rgba(16, 185, 129, 0.16)' };
}

export const BrowserSnifferView: React.FC<ViewProps> = ({ settings, initialInput }) => {
  const webviewRef = useRef<ElectronWebviewEl | null>(null);
  const [addressInput, setAddressInput] = useState(initialInput || HOME_URL);
  const [currentUrl, setCurrentUrl] = useState(initialInput || HOME_URL);
  const [currentTitle, setCurrentTitle] = useState('');
  const [canBack, setCanBack] = useState(false);
  const [canForward, setCanForward] = useState(false);
  const [loading, setLoading] = useState(false);

  const [drawerOpen, setDrawerOpen] = useState(true);
  const [streams, setStreams] = useState<SniffedMediaItem[]>([]);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [downloadingAll, setDownloadingAll] = useState(false);
  const [manualStreamUrl, setManualStreamUrl] = useState('');
  const [showExtModal, setShowExtModal] = useState(false);
  const [bridgeStatus, setBridgeStatus] = useState<ExtensionBridgeStatus | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const isElectron = hasElectronApi();

  useEffect(() => {
    if (!isElectron) return;
    window.omnibox.sniffer
      .list()
      .then((list) => setStreams(list))
      .catch(() => {});
    window.omnibox.extensionBridge
      .status()
      .then((s) => setBridgeStatus(s))
      .catch(() => {});

    const unsub = window.omnibox.sniffer.onDetected((item) => {
      setStreams((prev) => {
        const idx = prev.findIndex((x) => x.id === item.id || x.url === item.url);
        if (idx >= 0) {
          const copy = [...prev];
          copy[idx] = item;
          return copy;
        }
        return [item, ...prev].slice(0, 300);
      });
    });

    return () => unsub();
  }, [isElectron]);

  // Attach webview navigation events
  useEffect(() => {
    const wv = webviewRef.current;
    if (!wv || !isElectron) return;

    const syncState = () => {
      try {
        const nextUrl = wv.getURL();
        if (nextUrl) {
          setCurrentUrl(nextUrl);
          setAddressInput(nextUrl);
        }
        setCurrentTitle(wv.getTitle() || '');
        setCanBack(wv.canGoBack());
        setCanForward(wv.canGoForward());
      } catch {
        // ignore before ready
      }
    };

    const onStart = () => setLoading(true);
    const onStop = () => {
      setLoading(false);
      syncState();
    };

    wv.addEventListener('did-start-loading', onStart);
    wv.addEventListener('did-stop-loading', onStop);
    wv.addEventListener('did-navigate', syncState);
    wv.addEventListener('did-navigate-in-page', syncState);
    wv.addEventListener('page-title-updated', syncState);

    return () => {
      wv.removeEventListener('did-start-loading', onStart);
      wv.removeEventListener('did-stop-loading', onStop);
      wv.removeEventListener('did-navigate', syncState);
      wv.removeEventListener('did-navigate-in-page', syncState);
      wv.removeEventListener('page-title-updated', syncState);
    };
  }, [isElectron]);

  const navigateTo = (target: string) => {
    const normalized = normalizeUrlInput(target);
    setAddressInput(normalized);
    setCurrentUrl(normalized);
    if (webviewRef.current && isElectron) {
      webviewRef.current.loadURL(normalized).catch(() => {});
    }
  };

  const bestStream = useMemo(() => {
    const vids = streams.filter(
      (s) => s.mediaType === 'video' || s.mediaType === 'stream',
    );
    if (vids.length === 0) return streams[0] ?? null;
    const rank = (s: SniffedMediaItem) => {
      let score = 0;
      if (s.resolution?.includes('8K')) score += 500;
      else if (s.resolution?.includes('4K')) score += 400;
      else if (s.resolution?.includes('1440')) score += 300;
      else if (s.resolution?.includes('1080')) score += 200;
      else if (s.resolution?.includes('720')) score += 100;
      if (s.isM3u8) score += 40;
      if (s.mediaType === 'video') score += 30;
      if (s.sizeBytes) score += Math.min(50, s.sizeBytes / 10_000_000);
      return score;
    };
    return [...vids].sort((a, b) => rank(b) - rank(a))[0];
  }, [streams]);

  const handleDownloadItem = async (item: SniffedMediaItem) => {
    if (!isElectron) return;
    setDownloadingId(item.id);
    setStatusMsg(null);
    try {
      const res = await window.omnibox.sniffer.download(
        { ...item, pageTitle: item.pageTitle || currentTitle || item.filename },
        settings?.downloadDir,
      );
      setStatusMsg(res.ok ? `Queued: ${item.filename}` : res.error || 'Download failed.');
    } finally {
      setDownloadingId(null);
    }
  };

  const handleDownloadAll = async () => {
    if (!isElectron || streams.length === 0) return;
    setDownloadingAll(true);
    setStatusMsg(null);
    let queued = 0;
    try {
      for (const item of streams.slice(0, 25)) {
        const res = await window.omnibox.sniffer.download(
          { ...item, pageTitle: item.pageTitle || currentTitle || item.filename },
          settings?.downloadDir,
        );
        if (res.ok) queued++;
      }
      setStatusMsg(`Queued ${queued} sniffed media items.`);
    } finally {
      setDownloadingAll(false);
    }
  };

  const handleCopyUrl = async (item: SniffedMediaItem) => {
    try {
      if (isElectron) await window.omnibox.clipboard.writeText(item.url);
      else await navigator.clipboard.writeText(item.url);
      setCopiedId(item.id);
      setTimeout(() => setCopiedId((prev) => (prev === item.id ? null : prev)), 1400);
    } catch {
      // ignore
    }
  };

  const handleClear = async () => {
    if (!isElectron) {
      setStreams([]);
      return;
    }
    try {
      await window.omnibox.sniffer.clear();
      setStreams([]);
      setStatusMsg(null);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleAddManualStream = async () => {
    const u = manualStreamUrl.trim();
    if (!/^https?:\/\//i.test(u)) return;
    const isM3u8 = /\.m3u8(\?|$)/i.test(u);
    const isMpd = /\.mpd(\?|$)/i.test(u);
    const ext = isM3u8 ? 'm3u8' : isMpd ? 'mpd' : u.match(/\.([a-z0-9]{2,4})(\?|$)/i)?.[1] ?? 'mp4';
    const mediaType: SniffedMediaItem['mediaType'] = isM3u8 || isMpd
      ? 'stream'
      : ['srt', 'vtt'].includes(ext.toLowerCase())
        ? 'subtitle'
        : ['mp3', 'm4a', 'flac', 'wav', 'opus'].includes(ext.toLowerCase())
          ? 'audio'
          : 'video';
    const item = {
      url: u,
      pageUrl: currentUrl,
      pageTitle: currentTitle,
      filename: u.split('/').pop()?.split('?')[0] || `stream.${ext}`,
      mimeType: isM3u8 ? 'application/vnd.apple.mpegurl' : isMpd ? 'application/dash+xml' : `${mediaType}/${ext}`,
      mediaType,
      ext,
      isM3u8,
      isMpd,
      source: 'manual' as const,
    };
    try {
      if (isElectron) {
        await window.omnibox.sniffer.add(item);
      } else {
        setStreams((prev) => [{ ...item, id: String(Date.now()), detectedAt: Date.now() }, ...prev]);
      }
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : String(err));
      return;
    }
    setManualStreamUrl('');
  };

  const renderItemIcon = (item: SniffedMediaItem) => {
    if (item.mediaType === 'audio') return <FileAudio className="w-4 h-4 text-primary" />;
    if (item.mediaType === 'subtitle') return <Subtitles className="w-4 h-4 text-muted" />;
    if (item.mediaType === 'stream') return <Radio className="w-4 h-4 text-info" />;
    return <Film className="w-4 h-4 text-accent" />;
  };

  return (
    <div className="h-full flex flex-col p-3 gap-3 min-h-[600px]">
      {/* Top Browser Toolbar */}
      <div className="ob-card p-2.5 space-y-2 shrink-0">
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => webviewRef.current?.goBack()}
              disabled={!canBack}
              className="p-1.5 rounded-lg hover:bg-hover text-muted hover:text-ink disabled:opacity-40"
              title="Back"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => webviewRef.current?.goForward()}
              disabled={!canForward}
              className="p-1.5 rounded-lg hover:bg-hover text-muted hover:text-ink disabled:opacity-40"
              title="Forward"
            >
              <ArrowRight className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => webviewRef.current?.reload()}
              className="p-1.5 rounded-lg hover:bg-hover text-muted hover:text-ink"
              title="Reload"
            >
              <RotateCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={() => navigateTo(HOME_URL)}
              className="p-1.5 rounded-lg hover:bg-hover text-muted hover:text-ink"
              title="Home"
            >
              <Home className="w-4 h-4" />
            </button>
          </div>

          {/* Address bar */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              navigateTo(addressInput);
            }}
            className="relative flex-1 min-w-0"
          >
            <Lock className="w-3.5 h-3.5 text-subtle absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              value={addressInput}
              onChange={(e) => setAddressInput(e.target.value)}
              placeholder="Enter URL to browse and sniff live media streams..."
              className="ob-input w-full h-9 pl-8 pr-9 text-xs font-mono"
            />
            <button
              type="submit"
              className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded text-subtle hover:text-ink"
              title="Go"
            >
              <RotateCw className="w-3.5 h-3.5" />
            </button>
          </form>

          {/* Detected Streams Pill */}
          <button
            type="button"
            onClick={() => setDrawerOpen((o) => !o)}
            className="shrink-0 flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors"
            style={{
              backgroundColor: 'var(--accent-soft)',
              borderColor: 'var(--accent)',
              color: 'var(--accent)',
            }}
          >
            <span className="w-1.5 h-1.5 rounded-full bg-accent" />
            <span>
              {streams.length} {streams.length === 1 ? 'Stream' : 'Streams'} Detected
            </span>
          </button>

          <button
            type="button"
            onClick={() => setShowExtModal((v) => !v)}
            title="Chrome / Edge / Brave Extension Bridge"
            className="p-2 rounded-lg border border-border hover:bg-hover text-muted hover:text-ink shrink-0"
          >
            <Puzzle className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => setDrawerOpen((o) => !o)}
            title={drawerOpen ? 'Hide media drawer' : 'Show media drawer'}
            className="p-2 rounded-lg border border-border hover:bg-hover text-muted hover:text-ink shrink-0"
          >
            {drawerOpen ? (
              <PanelRightClose className="w-4 h-4" />
            ) : (
              <PanelRightOpen className="w-4 h-4" />
            )}
          </button>
        </div>

        {/* Quick Bookmark Pills */}
        <div className="flex flex-wrap items-center gap-1.5 px-1">
          {QUICK_BOOKMARKS.map((bm) => (
            <button
              key={bm.label}
              type="button"
              onClick={() => navigateTo(bm.url)}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium bg-elevated border border-border hover:border-border-strong text-muted hover:text-ink transition-colors"
            >
              <span
                className="w-2 h-2 rounded-sm shrink-0"
                style={{ backgroundColor: bm.color }}
              />
              <span>{bm.label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Extension Bridge Info Bar (collapsible) */}
      {showExtModal && (
        <div className="ob-card px-4 py-3 flex flex-wrap items-center justify-between gap-3 border border-primary/40 bg-primary-soft/20 shrink-0 text-xs">
          <div className="space-y-0.5 min-w-0">
            <div className="font-semibold text-ink flex items-center gap-2">
              <Puzzle className="w-4 h-4 text-primary" />
              <span>Companion Browser Extension (Chrome / Edge / Brave MV3)</span>
              <span
                className="px-2 py-0.5 rounded-full text-[10px] font-semibold"
                style={{
                  backgroundColor: bridgeStatus?.running ? 'var(--accent-soft)' : 'rgba(244,63,94,0.16)',
                  color: bridgeStatus?.running ? 'var(--accent)' : 'var(--danger)',
                }}
              >
                {bridgeStatus?.running
                  ? `Bridge Active · 127.0.0.1:${bridgeStatus.port}`
                  : 'Bridge Stopped'}
              </span>
            </div>
            <div className="text-muted font-mono text-[11px] truncate">
              Load unpacked from: {bridgeStatus?.extensionPath || './extension'} · Received:{' '}
              {bridgeStatus?.receivedCount ?? 0}
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {isElectron && bridgeStatus?.extensionPath && (
              <button
                type="button"
                onClick={() => void window.omnibox.shell.openPath(bridgeStatus.extensionPath!)}
                className="ob-btn-ghost px-3 py-1.5 text-[11px]"
              >
                Open Folder
              </button>
            )}
            {isElectron && (
              <button
                type="button"
                onClick={async () => {
                  const next = bridgeStatus?.running
                    ? await window.omnibox.extensionBridge.stop()
                    : await window.omnibox.extensionBridge.start();
                  setBridgeStatus(next);
                }}
                className="ob-btn-primary px-3 py-1.5 text-[11px]"
              >
                {bridgeStatus?.running ? 'Stop Bridge' : 'Start Bridge'}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Main Split: Embedded Webview + Docked Sniffed Media Drawer */}
      <div className="flex-1 min-h-0 flex gap-3 overflow-hidden">
        {/* Embedded Browser Container */}
        <div className="flex-1 min-w-0 ob-card overflow-hidden relative flex flex-col bg-canvas">
          {isElectron ? (
            React.createElement('webview', {
              ref: (el: Element | null) => {
                webviewRef.current = el as ElectronWebviewEl | null;
              },
              src: normalizeUrlInput(initialInput || HOME_URL),
              partition: 'persist:omnibox-sniffer',
              className: 'w-full h-full flex-1 bg-canvas',
            })
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
              <div className="w-14 h-14 rounded-2xl bg-primary-soft text-primary flex items-center justify-center mb-4">
                <Globe className="w-7 h-7" />
              </div>
              <h3 className="text-base font-semibold text-ink">
                Isolated Electron Sniffer Viewport
              </h3>
              <p className="text-xs text-muted mt-1.5 max-w-md">
                Running in web preview mode. Launch OmniBox as a desktop Electron app to activate
                the isolated <code className="text-primary">persist:omnibox-sniffer</code>{' '}
                browser with live <code className="text-primary">webRequest</code> stream capture
                for HLS (.m3u8), DASH (.mpd), MP4, M4A, and SRT subtitles.
              </p>
            </div>
          )}

          {/* Floating Emerald Download Overlay Button when media is detected */}
          {bestStream && (
            <div className="pointer-events-none absolute inset-x-0 bottom-5 flex justify-center px-4 z-20">
              <button
                type="button"
                onClick={() => void handleDownloadItem(bestStream)}
                disabled={downloadingId === bestStream.id}
                className="pointer-events-auto ob-btn-accent px-5 py-2.5 rounded-xl text-sm flex items-center gap-2.5 border border-white/25 transition-transform hover:scale-[1.02]"
                style={{
                  boxShadow: '0 0 28px rgba(16, 185, 129, 0.5), 0 12px 24px rgba(0, 0, 0, 0.45)',
                }}
              >
                <Download className="w-4 h-4" />
                <span>
                  Download{' '}
                  {bestStream.resolution
                    ? `${bestStream.resolution} ${bestStream.ext.toUpperCase()}`
                    : bestStream.isM3u8
                      ? 'HLS Stream'
                      : bestStream.isMpd
                        ? 'DASH Stream'
                        : `${bestStream.ext.toUpperCase()}`}
                  {bestStream.sizeBytes ? ` · ${formatBytes(bestStream.sizeBytes)}` : ''}
                </span>
              </button>
            </div>
          )}
        </div>

        {/* Docked Sniffed Media Drawer */}
        {drawerOpen && (
          <aside className="w-[336px] shrink-0 ob-card flex flex-col overflow-hidden">
            {/* Drawer Header */}
            <div className="px-4 py-3 border-b border-border flex items-start justify-between gap-2 shrink-0">
              <div>
                <h2 className="text-sm font-semibold text-ink">Sniffed Media Drawer</h2>
                <p className="text-[11px] text-subtle mt-0.5">Ready to Grab</p>
              </div>
              <div className="flex items-center gap-1.5">
                <span
                  className="px-2 py-0.5 rounded-full text-[11px] font-semibold border"
                  style={{
                    backgroundColor: 'var(--accent-soft)',
                    borderColor: 'var(--accent)',
                    color: 'var(--accent)',
                  }}
                >
                  {streams.length} {streams.length === 1 ? 'Stream' : 'Streams'}
                </span>
                {streams.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void handleClear()}
                    title="Clear captured streams"
                    className="p-1 rounded-md hover:bg-danger/15 text-subtle hover:text-danger"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>

            {/* Manual Stream Entry */}
            <div className="px-3 py-2 border-b border-border bg-elevated/30 flex items-center gap-1.5 shrink-0">
              <input
                value={manualStreamUrl}
                onChange={(e) => setManualStreamUrl(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleAddManualStream();
                }}
                placeholder="Add .m3u8 / .mp4 / .srt URL..."
                className="ob-input flex-1 h-7 px-2 text-[11px] font-mono"
              />
              <button
                type="button"
                onClick={() => void handleAddManualStream()}
                className="p-1.5 rounded-md bg-elevated border border-border hover:bg-hover text-muted hover:text-ink"
                title="Add stream URL"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Captured Stream Cards */}
            <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
              {streams.length === 0 ? (
                <div className="py-12 px-4 text-center space-y-2">
                  <Radio className="w-7 h-7 text-subtle mx-auto opacity-60" />
                  <div className="text-xs font-medium text-muted">Listening for streams...</div>
                  <p className="text-[11px] text-subtle">
                    Play any video or audio inside the browser pane to capture live HLS (.m3u8),
                    DASH (.mpd), MP4, M4A, and SRT streams with auth headers.
                  </p>
                </div>
              ) : (
                streams.map((item) => {
                  const badge = getTypeBadge(item);
                  return (
                    <div
                      key={item.id}
                      className="ob-card-elevated p-3 flex items-center gap-2.5 hover:border-border-strong transition-colors"
                    >
                      <div className="w-9 h-9 rounded-lg bg-canvas border border-border flex items-center justify-center shrink-0">
                        {renderItemIcon(item)}
                      </div>

                      <div className="flex-1 min-w-0">
                        <div className="text-xs font-medium text-ink truncate" title={item.url}>
                          {item.pageTitle || item.filename}
                        </div>
                        <div className="text-[11px] text-subtle truncate">
                          {item.ext.toUpperCase()}
                          {item.sizeBytes ? ` · ${formatBytes(item.sizeBytes)}` : ''}
                        </div>
                        <div className="flex items-center gap-1.5 mt-1">
                          <span
                            className="px-1.5 py-0.5 rounded text-[10px] font-semibold"
                            style={{ backgroundColor: badge.bg, color: badge.color }}
                          >
                            {badge.label}
                          </span>
                          {item.source === 'extension' && (
                            <span className="px-1.5 py-0.5 rounded text-[10px] bg-primary-soft text-primary">
                              EXT
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-col gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => void handleDownloadItem(item)}
                          disabled={downloadingId === item.id}
                          className="px-2.5 py-1.5 rounded-md text-[11px] font-medium flex items-center gap-1 border transition-colors"
                          style={{
                            backgroundColor: 'var(--accent-soft)',
                            borderColor: 'var(--accent)',
                            color: 'var(--accent)',
                          }}
                        >
                          <Download className="w-3 h-3" />
                          <span>Download</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleCopyUrl(item)}
                          className="px-2 py-1 rounded-md text-[10px] text-muted hover:text-ink hover:bg-hover flex items-center justify-center gap-1 border border-border"
                          title="Copy stream URL"
                        >
                          {copiedId === item.id ? (
                            <>
                              <Check className="w-3 h-3 text-accent" />
                              <span>Copied</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3 h-3" />
                              <span>Copy</span>
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {statusMsg && (
              <div className="px-3 py-1.5 border-t border-border bg-accent-soft text-[11px] text-accent truncate shrink-0">
                {statusMsg}
              </div>
            )}

            {/* Drawer Footer CTA */}
            <div className="p-3 border-t border-border shrink-0">
              <button
                type="button"
                onClick={() => void handleDownloadAll()}
                disabled={streams.length === 0 || downloadingAll}
                className="ob-btn-accent w-full py-2.5 text-xs flex items-center justify-center gap-2 disabled:opacity-50"
              >
                <Download className="w-4 h-4" />
                <span>
                  {downloadingAll ? 'Queuing All...' : 'Download All Page Media'}
                </span>
              </button>
            </div>
          </aside>
        )}
      </div>
    </div>
  );
};
