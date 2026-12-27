import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Archive,
  Check,
  CheckSquare,
  ClipboardCheck,
  Cookie,
  Download,
  ExternalLink,
  FileAudio,
  FileVideo,
  FolderOpen,
  Gauge,
  Globe,
  Link2,
  List,
  ListVideo,
  Loader2,
  Magnet,
  Music,
  Network,
  Pause,
  Play,
  RefreshCw,
  Scissors,
  Search,
  Sparkles,
  Square,
  Subtitles,
  Trash2,
  VolumeX,
  Wifi,
  X,
  Zap,
} from 'lucide-react';
import type { ViewProps } from '../App';
import type {
  CookiesStatus,
  DownloadFormat,
  MediaInfo,
  MediaSearchEntry,
  PlexoAdapterConfig,
  PlexoAdapterInfo,
  QueueJob,
} from '../../shared/ipc-schema';
import { formatBytes, formatDuration, formatSpeed, hasElectronApi } from '../lib/api';
import { MediaPreviewModal, type MediaPreviewTarget } from '../components/MediaPreviewModal';

type DownloaderTab = 'single' | 'search' | 'playlist' | 'batch' | 'direct' | 'plexo';

const SUPPORTED_SITES = [
  { name: 'YouTube', color: '#ef4444', sample: 'https://www.youtube.com/watch?v=' },
  { name: 'Instagram', color: '#ec4899', sample: 'https://www.instagram.com/reel/' },
  { name: 'Facebook', color: '#3b82f6', sample: 'https://www.facebook.com/watch/?v=' },
  { name: 'TikTok', color: '#e2e8f0', sample: 'https://www.tiktok.com/' },
  { name: 'X', color: '#94a3b8', sample: 'https://x.com/' },
  { name: 'Reddit', color: '#f97316', sample: 'https://www.reddit.com/' },
  { name: 'Vimeo', color: '#06b6d4', sample: 'https://vimeo.com/' },
  { name: 'SoundCloud', color: '#f59e0b', sample: 'https://soundcloud.com/' },
];

const SegmentedBar: React.FC<{ progress: number; status: QueueJob['status'] }> = ({
  progress,
  status,
}) => {
  const segments = 10;
  const filled = Math.round((Math.max(0, Math.min(100, progress)) / 100) * segments);
  return (
    <div className="flex items-center gap-1 w-full max-w-[200px]">
      {Array.from({ length: segments }).map((_, i) => {
        const isFilled = i < filled;
        const pct = (i + 1) / segments;
        let bg = 'var(--bg-hover)';
        if (isFilled) {
          if (status === 'failed') bg = 'var(--danger)';
          else if (status === 'paused') bg = 'var(--warning)';
          else if (status === 'completed') bg = 'var(--accent)';
          else bg = pct > 0.5 ? 'var(--accent)' : 'var(--primary)';
        }
        return (
          <div
            key={i}
            className="h-1.5 flex-1 rounded-full transition-colors duration-200"
            style={{ backgroundColor: bg }}
          />
        );
      })}
    </div>
  );
};

const ToggleSwitch: React.FC<{
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}> = ({ checked, onChange, label }) => (
  <button
    type="button"
    onClick={() => onChange(!checked)}
    className="flex items-center gap-2 text-xs text-muted hover:text-ink transition-colors select-none"
  >
    <span
      className="relative w-8 h-4 rounded-full transition-colors shrink-0 border"
      style={{
        backgroundColor: checked ? 'var(--accent)' : 'var(--bg-elevated)',
        borderColor: checked ? 'var(--accent)' : 'var(--border-strong)',
      }}
    >
      <span
        className="absolute top-0.5 w-2.5 h-2.5 rounded-full bg-white transition-transform"
        style={{ left: checked ? '16px' : '2px' }}
      />
    </span>
    <span>{label}</span>
  </button>
);

export const DownloaderView: React.FC<ViewProps> = ({
  initialInput,
  settings,
  onUpdateSettings,
  engines,
  queue,
}) => {
  const [tab, setTab] = useState<DownloaderTab>('single');
  const [urlInput, setUrlInput] = useState(initialInput ?? '');
  const [batchInput, setBatchInput] = useState('');
  const [directInput, setDirectInput] = useState('');
  const [directFilename, setDirectFilename] = useState('');
  const [analyzing, setAnalyzing] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [updatingYtdlp, setUpdatingYtdlp] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [mediaInfo, setMediaInfo] = useState<MediaInfo | null>(null);
  const [selectedFormatId, setSelectedFormatId] = useState<string>('');
  const [selectedEntries, setSelectedEntries] = useState<Record<string, boolean>>({});

  // Options
  const [embedChapters, setEmbedChapters] = useState(settings?.embedChapters ?? true);
  const [removeSponsors, setRemoveSponsors] = useState(settings?.removeSponsors ?? false);
  const [embedSubtitles, setEmbedSubtitles] = useState(settings?.embedSubtitles ?? false);
  const [autoConvertAudio, setAutoConvertAudio] = useState(false);
  const [videoOnly, setVideoOnly] = useState(false);
  const [overwriteExisting, setOverwriteExisting] = useState(false);
  const [clipStart, setClipStart] = useState('');
  const [clipEnd, setClipEnd] = useState('');
  const [showTrim, setShowTrim] = useState(false);

  // GrabTube Search & Grab state
  const [searchQuery, setSearchQuery] = useState('');
  const [officialAudioOnly, setOfficialAudioOnly] = useState(true);
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<MediaSearchEntry[]>([]);
  const [selectedSearchIds, setSelectedSearchIds] = useState<Record<string, boolean>>({});

  // GrabTube Preview & Cookies & ZIP state
  const [previewTarget, setPreviewTarget] = useState<MediaPreviewTarget | null>(null);
  const [cookiesStatus, setCookiesStatus] = useState<CookiesStatus | null>(null);
  const [cookiesModalOpen, setCookiesModalOpen] = useState(false);
  const [cookieDraft, setCookieDraft] = useState('');
  const [bundlingZip, setBundlingZip] = useState(false);

  // Plexo Multi-Network Accelerator state
  const [plexoAdapters, setPlexoAdapters] = useState<PlexoAdapterInfo[]>([]);
  const [plexoConfig, setPlexoConfig] = useState<Record<string, PlexoAdapterConfig>>({});
  const [plexoUrl, setPlexoUrl] = useState('');
  const [plexoFilename, setPlexoFilename] = useState('');
  const [plexoChunkMB, setPlexoChunkMB] = useState(4);
  const [plexoWorkers, setPlexoWorkers] = useState(2);

  const loadPlexoAdapters = useCallback(async () => {
    if (!hasElectronApi()) return;
    try {
      const list = await window.omnibox.downloader.getNetInterfaces();
      setPlexoAdapters(list);
      setPlexoConfig((prev) => {
        const next: Record<string, PlexoAdapterConfig> = {};
        for (const a of list) {
          next[a.address] = prev[a.address] ?? {
            address: a.address,
            name: a.name,
            enabled: true,
            speedLimitKBps: 0,
            dataCapMB: 0,
          };
        }
        return next;
      });
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (tab === 'plexo') void loadPlexoAdapters();
  }, [tab, loadPlexoAdapters]);
  const [clipboardMonitor, setClipboardMonitor] = useState(() => {
    try {
      return localStorage.getItem('omnibox.clipboardMonitor') === 'true';
    } catch {
      return false;
    }
  });
  const [detectedClipUrl, setDetectedClipUrl] = useState<string | null>(null);
  const lastClipRef = useRef<string>('');

  useEffect(() => {
    if (settings) {
      setEmbedChapters(settings.embedChapters);
      setRemoveSponsors(settings.removeSponsors);
      setEmbedSubtitles(settings.embedSubtitles);
    }
  }, [settings?.embedChapters, settings?.removeSponsors, settings?.embedSubtitles]);

  const refreshCookiesStatus = useCallback(async () => {
    if (!hasElectronApi()) return;
    try {
      const st = await window.omnibox.downloader.cookiesStatus();
      setCookiesStatus(st);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void refreshCookiesStatus();
  }, [refreshCookiesStatus]);

  const handleAnalyze = useCallback(
    async (overrideUrl?: string) => {
      const target = (overrideUrl ?? urlInput).trim();
      if (!target) {
        setError('Paste a video, audio, or playlist URL to analyze.');
        return;
      }
      if (!hasElectronApi()) {
        setError('Desktop bridge unavailable. Run OmniBox inside Electron to analyze real URLs.');
        return;
      }
      setError(null);
      setNotice(null);
      setAnalyzing(true);
      try {
        const info = await window.omnibox.downloader.analyze(target);
        setMediaInfo(info);
        if (info.formats[0]) {
          setSelectedFormatId(info.formats[0].formatId);
        }
        if (info.isPlaylist && info.entries) {
          const all: Record<string, boolean> = {};
          info.entries.forEach((e) => {
            all[e.id] = true;
          });
          setSelectedEntries(all);
          setTab('playlist');
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setAnalyzing(false);
      }
    },
    [urlInput],
  );

  // React to Ctrl+K pasted URL
  useEffect(() => {
    if (initialInput && /^https?:\/\//i.test(initialInput.trim())) {
      setUrlInput(initialInput.trim());
      setTab('single');
      void handleAnalyze(initialInput.trim());
    }
  }, [initialInput]);

  // Clipboard auto-monitor
  useEffect(() => {
    try {
      localStorage.setItem('omnibox.clipboardMonitor', String(clipboardMonitor));
    } catch {
      // ignore
    }
    if (!clipboardMonitor || !hasElectronApi()) return;

    const timer = setInterval(async () => {
      try {
        const text = (await window.omnibox.clipboard.readText()).trim();
        if (
          text &&
          text !== lastClipRef.current &&
          /^https?:\/\/(www\.)?(youtube\.com|youtu\.be|instagram\.com|facebook\.com|fb\.watch|tiktok\.com|x\.com|twitter\.com|reddit\.com|vimeo\.com|soundcloud\.com|dailymotion\.com|twitch\.tv)\//i.test(
            text,
          )
        ) {
          lastClipRef.current = text;
          setDetectedClipUrl(text);
        }
      } catch {
        // ignore clipboard read errors
      }
    }, 1500);

    return () => clearInterval(timer);
  }, [clipboardMonitor]);

  const selectedFormat: DownloadFormat | undefined = useMemo(() => {
    if (!mediaInfo) return undefined;
    return mediaInfo.formats.find((f) => f.formatId === selectedFormatId) ?? mediaInfo.formats[0];
  }, [mediaInfo, selectedFormatId]);

  const handlePickFolder = async () => {
    if (!hasElectronApi()) return;
    const picked = await window.omnibox.dialog.openFolder({
      title: 'Choose download output folder',
      defaultPath: settings?.downloadDir,
    });
    if (picked) {
      await onUpdateSettings({ downloadDir: picked });
    }
  };

  const handleUpdateYtdlp = async () => {
    if (!hasElectronApi()) return;
    setUpdatingYtdlp(true);
    setNotice(null);
    setError(null);
    try {
      const res = await window.omnibox.downloader.updateYtdlp();
      if (res.ok) setNotice(res.message || 'yt-dlp updated.');
      else setError(res.error || 'Could not update yt-dlp.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setUpdatingYtdlp(false);
    }
  };

  const handleDownloadAnalyzed = async () => {
    if (!mediaInfo || !hasElectronApi()) return;
    setDownloading(true);
    setError(null);
    setNotice(null);
    try {
      const fmt = selectedFormat;
      const isAudio = autoConvertAudio || fmt?.formatId.startsWith('audio-') || (!fmt?.hasVideo && fmt?.hasAudio);
      const isSub = fmt?.formatId === 'sub-srt';
      const container = isSub
        ? 'srt'
        : isAudio
          ? fmt?.ext === 'flac' || fmt?.ext === 'm4a' || fmt?.ext === 'wav' || fmt?.ext === 'opus'
            ? fmt.ext
            : 'mp3'
          : 'mp4';

      if (mediaInfo.isPlaylist && mediaInfo.entries?.length) {
        const pickedIndices = mediaInfo.entries
          .map((e, i) => (selectedEntries[e.id] ? i + 1 : -1))
          .filter((n) => n > 0);
        if (pickedIndices.length === 0) {
          setError('Select at least one playlist item to download.');
          setDownloading(false);
          return;
        }
        const res = await window.omnibox.downloader.start({
          url: mediaInfo.url,
          title: `${mediaInfo.title} (${pickedIndices.length} items)`,
          outputDir: settings?.downloadDir,
          formatId: fmt?.formatId,
          mode: isAudio ? 'audio' : 'video',
          container,
          qualityLabel: fmt?.label,
          embedChapters,
          embedSubtitles,
          removeSponsors,
          playlistItems: pickedIndices.join(','),
          connections: settings?.maxDownloadConnections,
          speedLimitKBps: settings?.speedLimitKBps,
        });
        if (res.ok) setNotice(`Queued playlist (${pickedIndices.length} items).`);
        else setError(res.error || 'Playlist download failed.');
        return;
      }

      const res = await window.omnibox.downloader.start({
        url: mediaInfo.url,
        title: mediaInfo.title,
        outputDir: settings?.downloadDir,
        formatId: fmt?.formatId,
        mode: isSub ? 'subtitle' : isAudio ? 'audio' : 'video',
        container,
        qualityLabel: isAudio && autoConvertAudio && !fmt?.formatId.startsWith('audio-') ? 'MP3 320k' : fmt?.label,
        embedChapters,
        embedSubtitles,
        embedThumbnail: settings?.embedThumbnail ?? true,
        removeSponsors,
        videoOnly: !isAudio && !isSub && videoOnly,
        overwrite: overwriteExisting,
        clipStart: showTrim && clipStart ? clipStart : undefined,
        clipEnd: showTrim && clipEnd ? clipEnd : undefined,
        connections: settings?.maxDownloadConnections,
        speedLimitKBps: settings?.speedLimitKBps,
      });

      if (res.ok) setNotice(`Queued: ${mediaInfo.title}`);
      else setError(res.error || 'Failed to queue download.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDownloading(false);
    }
  };

  const handleQueueBatch = async () => {
    if (!hasElectronApi()) return;
    const urls = batchInput
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => /^https?:\/\//i.test(l));
    if (urls.length === 0) {
      setError('Paste one or more valid http:// or https:// URLs (one per line).');
      return;
    }
    setError(null);
    setNotice(null);
    setDownloading(true);
    let queued = 0;
    try {
      for (const u of urls) {
        const res = await window.omnibox.downloader.start({
          url: u,
          outputDir: settings?.downloadDir,
          mode: autoConvertAudio ? 'audio' : 'video',
          container: autoConvertAudio ? 'mp3' : 'mp4',
          formatId: autoConvertAudio ? 'audio-mp3-320' : 'best-1080p',
          qualityLabel: autoConvertAudio ? 'MP3 320k' : '1080p MP4',
          embedChapters,
          embedSubtitles,
          removeSponsors,
          connections: settings?.maxDownloadConnections,
          speedLimitKBps: settings?.speedLimitKBps,
        });
        if (res.ok) queued++;
      }
      setNotice(`Queued ${queued} of ${urls.length} batch URLs.`);
    } finally {
      setDownloading(false);
    }
  };

  const handleDirectDownload = async () => {
    const target = directInput.trim();
    if (!target) {
      setError('Paste a direct HTTP/HTTPS file URL or magnet: link.');
      return;
    }
    if (!hasElectronApi()) return;
    setError(null);
    setNotice(null);
    setDownloading(true);
    try {
      const res = await window.omnibox.downloader.directDownload(
        target,
        settings?.downloadDir,
        directFilename.trim() || undefined,
      );
      if (res.ok) {
        setNotice(res.message || 'Direct download queued.');
        setDirectInput('');
        setDirectFilename('');
      } else {
        setError(res.error || 'Failed to start direct download.');
      }
    } finally {
      setDownloading(false);
    }
  };

  const downloadJobs = useMemo(
    () => (queue?.jobs ?? []).filter((j) => j.kind === 'download').slice(0, 12),
    [queue?.jobs],
  );
  const activeDownloadCount = downloadJobs.filter(
    (j) => j.status === 'running' || j.status === 'pending',
  ).length;
  const totalSpeed = downloadJobs.reduce(
    (acc, j) => acc + (j.status === 'running' ? j.speedBytesPerSec ?? 0 : 0),
    0,
  );

  const aria2Installed = Boolean(engines?.engines.find((e) => e.id === 'aria2c')?.installed);
  const ytdlpEngine = engines?.engines.find((e) => e.id === 'yt-dlp');

  const handleSearchGrab = async () => {
    const q = searchQuery.trim();
    if (!q) {
      setError('Enter a song, artist, or video search query.');
      return;
    }
    if (!hasElectronApi()) return;
    setError(null);
    setNotice(null);
    setSearching(true);
    try {
      const items = await window.omnibox.downloader.search(q, {
        officialAudioOnly,
        limit: 8,
      });
      setSearchResults(items);
      const defaults: Record<string, boolean> = {};
      if (items[0]) defaults[items[0].id] = true;
      setSelectedSearchIds(defaults);
      if (items.length === 0) setNotice('No matching results found.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSearching(false);
    }
  };

  const handleDownloadSearchSelected = async () => {
    if (!hasElectronApi()) return;
    const picked = searchResults.filter((r) => selectedSearchIds[r.id]);
    if (picked.length === 0) {
      setError('Select at least one search result to download.');
      return;
    }
    setDownloading(true);
    setError(null);
    try {
      let count = 0;
      for (const item of picked) {
        const res = await window.omnibox.downloader.start({
          url: item.url,
          title: item.title,
          outputDir: settings?.downloadDir,
          mode: officialAudioOnly || autoConvertAudio ? 'audio' : 'video',
          container: officialAudioOnly || autoConvertAudio ? 'mp3' : 'mp4',
          formatId: officialAudioOnly || autoConvertAudio ? 'audio-mp3-320' : 'best-1080p',
          qualityLabel: officialAudioOnly || autoConvertAudio ? 'MP3 320k' : '1080p MP4',
          embedChapters,
          embedThumbnail: settings?.embedThumbnail ?? true,
          removeSponsors,
          overwrite: overwriteExisting,
          connections: settings?.maxDownloadConnections,
          speedLimitKBps: settings?.speedLimitKBps,
        });
        if (res.ok) count++;
      }
      setNotice(`Queued ${count} search match(es).`);
    } finally {
      setDownloading(false);
    }
  };

  const handleExtractBatchUrls = async () => {
    if (!hasElectronApi() || !batchInput.trim()) return;
    try {
      const extracted = await window.omnibox.downloader.extractUrls(batchInput);
      if (extracted.length === 0) {
        setError('No supported YouTube, Instagram, Facebook, X, TikTok, or Reddit links found.');
        return;
      }
      setBatchInput(extracted.join('\n'));
      setError(null);
      setNotice(`Extracted and cleaned ${extracted.length} unique link(s).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleBundleZip = async () => {
    if (!hasElectronApi()) return;
    const completedPaths = downloadJobs
      .filter((j) => j.status === 'completed' && j.outputPath)
      .map((j) => j.outputPath as string);
    if (completedPaths.length < 2) return;
    setBundlingZip(true);
    setError(null);
    try {
      const res = await window.omnibox.downloader.bundleZip(completedPaths);
      if (res.ok && res.outputPath) {
        setNotice(`Created ZIP bundle: ${res.outputPath}`);
        void window.omnibox.shell.showItemInFolder(res.outputPath);
      } else {
        setError(res.error || 'Failed to bundle completed files.');
      }
    } finally {
      setBundlingZip(false);
    }
  };

  const handleStartPlexo = async () => {
    const target = plexoUrl.trim();
    if (!target || !/^https?:\/\//i.test(target)) {
      setError('Paste a direct HTTP/HTTPS file URL for Plexo multi-network download.');
      return;
    }
    const adapters = Object.values(plexoConfig).filter((a) => a.enabled);
    if (adapters.length === 0) {
      setError('Enable at least one network adapter.');
      return;
    }
    if (!hasElectronApi()) return;
    setDownloading(true);
    setError(null);
    setNotice(null);
    try {
      const res = await window.omnibox.downloader.startPlexo({
        url: target,
        outputDir: settings?.downloadDir,
        filename: plexoFilename.trim() || undefined,
        adapters,
        chunkSizeMB: plexoChunkMB,
        workersPerAdapter: plexoWorkers,
      });
      if (res.ok) {
        setNotice(res.message || 'Started Plexo multi-network download.');
      } else {
        setError(res.error || 'Failed to start Plexo download.');
      }
    } finally {
      setDownloading(false);
    }
  };

  const tabs: Array<{ id: DownloaderTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'single', label: 'Paste Link', icon: Link2 },
    { id: 'search', label: 'Search & Grab', icon: Search },
    { id: 'playlist', label: 'Playlist / Channel', icon: ListVideo },
    { id: 'batch', label: 'Batch URLs', icon: List },
    { id: 'direct', label: 'Torrents / Direct', icon: Magnet },
    { id: 'plexo', label: 'Plexo Multi-Net', icon: Network },
  ];

  const getSiteDotColor = (source?: string): string => {
    const s = (source ?? '').toLowerCase();
    if (s.includes('youtube') || s.includes('youtu.be')) return '#ef4444';
    if (s.includes('instagram')) return '#ec4899';
    if (s.includes('facebook') || s.includes('fb.watch')) return '#3b82f6';
    if (s.includes('tiktok')) return '#cbd5e1';
    if (s.includes('soundcloud')) return '#f59e0b';
    if (s.includes('reddit')) return '#f97316';
    if (s.includes('vimeo')) return '#06b6d4';
    return 'var(--primary)';
  };

  return (
    <div className="d-pad max-w-[1320px] mx-auto space-y-5">
      {/* Clipboard detection banner */}
      {detectedClipUrl && (
        <div
          className="ob-card px-4 py-2.5 flex items-center justify-between gap-3 border"
          style={{ borderColor: 'var(--accent)', backgroundColor: 'var(--accent-soft)' }}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <ClipboardCheck className="w-4 h-4 shrink-0 text-accent" />
            <div className="min-w-0">
              <span className="text-xs font-semibold text-ink">Link detected in clipboard: </span>
              <span className="text-xs text-muted truncate font-mono">{detectedClipUrl}</span>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                setUrlInput(detectedClipUrl);
                setTab('single');
                void handleAnalyze(detectedClipUrl);
                setDetectedClipUrl(null);
              }}
              className="ob-btn-accent px-3 py-1 text-xs"
            >
              Analyze Now
            </button>
            <button
              type="button"
              onClick={() => setDetectedClipUrl(null)}
              className="p-1 text-muted hover:text-ink"
              aria-label="Dismiss"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Top Tabbed Input Card */}
      <section className="ob-card overflow-hidden">
        {/* Segmented Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 pt-3 pb-2 border-b border-border bg-elevated/40">
          <div className="flex flex-wrap items-center gap-1">
            {tabs.map((t) => {
              const Icon = t.icon;
              const active = tab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => {
                    setTab(t.id);
                    setError(null);
                  }}
                  className={`flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium transition-colors ${
                    active
                      ? 'bg-primary text-white shadow-glow'
                      : 'text-muted hover:bg-hover hover:text-ink'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{t.label}</span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setCookiesModalOpen(true)}
              title="Manage cookies.txt for members-only, private, or age-gated media"
              className="ob-btn-ghost px-2.5 py-1 text-[11px] flex items-center gap-1.5"
            >
              <span
                className="w-1.5 h-1.5 rounded-full"
                style={{
                  backgroundColor: cookiesStatus?.present ? 'var(--accent)' : 'var(--text-subtle)',
                }}
              />
              <Cookie className="w-3 h-3" />
              <span className="hidden md:inline">
                {cookiesStatus?.present ? `Cookies (${cookiesStatus.lineCount})` : 'Cookies'}
              </span>
            </button>
            <span className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] bg-canvas border border-border text-muted">
              <span
                className="w-1.5 h-1.5 rounded-full"
                style={{ backgroundColor: ytdlpEngine?.installed ? 'var(--accent)' : 'var(--warning)' }}
              />
              {ytdlpEngine?.installed
                ? `yt-dlp ${ytdlpEngine.version?.slice(0, 14) ?? 'Ready'}`
                : 'yt-dlp missing'}
            </span>
            <button
              type="button"
              onClick={handleUpdateYtdlp}
              disabled={updatingYtdlp || !ytdlpEngine?.installed}
              title="Update yt-dlp to latest release"
              className="ob-btn-ghost px-2.5 py-1 text-[11px] flex items-center gap-1"
            >
              <RefreshCw className={`w-3 h-3 ${updatingYtdlp ? 'animate-spin' : ''}`} />
              <span className="hidden md:inline">Update</span>
            </button>
          </div>
        </div>

        {/* Active Tab Body */}
        <div className="p-4 space-y-3.5">
          {(tab === 'single' || tab === 'playlist') && (
            <>
              <div className="flex flex-col sm:flex-row gap-2.5">
                <div className="relative flex-1">
                  <Link2 className="w-4 h-4 text-subtle absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    value={urlInput}
                    onChange={(e) => setUrlInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void handleAnalyze();
                    }}
                    placeholder={
                      tab === 'playlist'
                        ? 'https://www.youtube.com/playlist?list=... or @channel URL'
                        : 'https://www.youtube.com/watch?v=... or any supported video/audio link'
                    }
                    className="ob-input w-full h-11 pl-10 pr-9 text-sm font-mono"
                  />
                  {urlInput && (
                    <button
                      type="button"
                      onClick={() => setUrlInput('')}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-subtle hover:text-ink"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => void handleAnalyze()}
                  disabled={analyzing}
                  className="ob-btn-primary h-11 px-6 text-sm font-semibold flex items-center justify-center gap-2 shrink-0 shadow-glow"
                >
                  {analyzing ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Zap className="w-4 h-4" />
                  )}
                  <span>{analyzing ? 'Analyzing...' : 'Analyze'}</span>
                </button>
              </div>

              {/* Site Support Pills */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
                  {SUPPORTED_SITES.map((site) => (
                    <button
                      key={site.name}
                      type="button"
                      onClick={() => setUrlInput(site.sample)}
                      className="inline-flex items-center gap-1.5 text-xs text-muted hover:text-ink transition-colors"
                    >
                      <span
                        className="w-2.5 h-2.5 rounded-sm shrink-0"
                        style={{ backgroundColor: site.color }}
                      />
                      <span>{site.name}</span>
                    </button>
                  ))}
                </div>
                <span className="text-[11px] text-subtle">
                  Paste video, audio, or playlist URL to analyze locally
                </span>
              </div>
            </>
          )}

          {tab === 'search' && (
            <div className="space-y-3.5">
              <div className="flex flex-col sm:flex-row gap-2.5">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-subtle absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void handleSearchGrab();
                    }}
                    placeholder="Search YouTube by song, artist, or topic (e.g. Linkin Park Numb, Lo-fi focus beats)"
                    className="ob-input w-full h-11 pl-10 pr-9 text-sm"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-subtle hover:text-ink"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => void handleSearchGrab()}
                  disabled={searching}
                  className="ob-btn-primary h-11 px-6 text-sm font-semibold flex items-center justify-center gap-2 shrink-0 shadow-glow"
                >
                  {searching ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
                  <span>{searching ? 'Searching...' : 'Search'}</span>
                </button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-4">
                  <ToggleSwitch
                    checked={officialAudioOnly}
                    onChange={setOfficialAudioOnly}
                    label="Official Audio / MP3 320k"
                  />
                  <ToggleSwitch
                    checked={overwriteExisting}
                    onChange={setOverwriteExisting}
                    label="Overwrite Existing"
                  />
                </div>
                {searchResults.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void handleDownloadSearchSelected()}
                    disabled={downloading}
                    className="ob-btn-accent px-4 py-1.5 text-xs flex items-center gap-1.5"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>
                      Download Selected ({Object.values(selectedSearchIds).filter(Boolean).length})
                    </span>
                  </button>
                )}
              </div>

              {searchResults.length > 0 && (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3 pt-1">
                  {searchResults.map((item) => {
                    const checked = Boolean(selectedSearchIds[item.id]);
                    return (
                      <div
                        key={item.id}
                        onClick={() =>
                          setSelectedSearchIds((prev) => ({ ...prev, [item.id]: !prev[item.id] }))
                        }
                        className="rounded-xl border overflow-hidden cursor-pointer transition-all bg-canvas"
                        style={{
                          borderColor: checked ? 'var(--accent)' : 'var(--border)',
                        }}
                      >
                        <div className="relative aspect-video bg-elevated">
                          {item.thumbnail && (
                            <img
                              src={item.thumbnail}
                              alt={item.title}
                              className="w-full h-full object-cover"
                            />
                          )}
                          <span className="absolute top-2 left-2 px-1.5 py-0.5 rounded bg-black/75 text-white text-[10px] inline-flex items-center gap-1">
                            {checked ? (
                              <CheckSquare className="w-3 h-3 text-accent" />
                            ) : (
                              <Square className="w-3 h-3" />
                            )}
                            Select
                          </span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setPreviewTarget({
                                title: item.title,
                                url: item.url,
                                duration: item.duration,
                                thumbnail: item.thumbnail,
                                videoId: item.videoId,
                              });
                            }}
                            title="Preview before downloading"
                            aria-label={`Preview ${item.title}`}
                            className="absolute top-2 right-2 p-1.5 rounded-lg bg-black/80 text-white hover:bg-primary transition-colors"
                          >
                            <Play className="w-3.5 h-3.5 fill-current" />
                          </button>
                          {item.duration ? (
                            <span className="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded bg-black/80 text-white text-[10px] font-mono">
                              {formatDuration(item.duration)}
                            </span>
                          ) : null}
                        </div>
                        <div className="p-2.5 space-y-1">
                          <div className="text-xs font-medium text-ink line-clamp-2">{item.title}</div>
                          <div className="text-[11px] text-subtle truncate">
                            {item.uploader || 'YouTube'}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {tab === 'batch' && (
            <div className="space-y-3">
              <textarea
                value={batchInput}
                onChange={(e) => setBatchInput(e.target.value)}
                rows={4}
                placeholder={'Paste messy text, notes, or one URL per line:\nhttps://www.youtube.com/watch?v=...\nhttps://www.instagram.com/reel/...\nhttps://vimeo.com/...'}
                className="ob-input w-full p-3 text-xs font-mono resize-y"
              />
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-4">
                  <ToggleSwitch
                    checked={embedChapters}
                    onChange={setEmbedChapters}
                    label="Embed Chapters"
                  />
                  <ToggleSwitch
                    checked={removeSponsors}
                    onChange={setRemoveSponsors}
                    label="Remove Sponsors"
                  />
                  <ToggleSwitch
                    checked={autoConvertAudio}
                    onChange={setAutoConvertAudio}
                    label="Extract MP3 320k"
                  />
                  <ToggleSwitch
                    checked={overwriteExisting}
                    onChange={setOverwriteExisting}
                    label="Overwrite"
                  />
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleExtractBatchUrls()}
                    className="ob-btn-ghost px-3.5 py-2 text-xs flex items-center gap-1.5"
                  >
                    <Sparkles className="w-3.5 h-3.5 text-primary" />
                    <span>Extract Links from Text</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleQueueBatch()}
                    disabled={downloading}
                    className="ob-btn-accent px-5 py-2 text-xs flex items-center gap-2"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Queue All URLs</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {tab === 'direct' && (
            <div className="space-y-3">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                <div className="relative md:col-span-2">
                  <Globe className="w-4 h-4 text-subtle absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    value={directInput}
                    onChange={(e) => setDirectInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void handleDirectDownload();
                    }}
                    placeholder="https://example.com/archive.zip or magnet:?xt=urn:btih:..."
                    className="ob-input w-full h-11 pl-10 pr-3 text-sm font-mono"
                  />
                </div>
                <input
                  value={directFilename}
                  onChange={(e) => setDirectFilename(e.target.value)}
                  placeholder="Optional filename override"
                  className="ob-input h-11 px-3 text-xs"
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs text-muted">
                  <span
                    className="w-2 h-2 rounded-full"
                    style={{ backgroundColor: aria2Installed ? 'var(--accent)' : 'var(--info)' }}
                  />
                  <span>
                    {aria2Installed
                      ? 'Engine: aria2c multi-thread + BitTorrent magnet enabled'
                      : 'Engine: Node HTTP/HTTPS streaming with Range resume (install aria2c for magnet links)'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => void handleDirectDownload()}
                  disabled={downloading}
                  className="ob-btn-accent px-5 py-2 text-xs flex items-center gap-2"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Start Download</span>
                </button>
              </div>
            </div>
          )}

          {tab === 'plexo' && (
            <div className="space-y-3.5">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                <div className="relative md:col-span-2">
                  <Network className="w-4 h-4 text-primary absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    value={plexoUrl}
                    onChange={(e) => setPlexoUrl(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void handleStartPlexo();
                    }}
                    placeholder="https://example.com/large-file.iso (direct HTTP/HTTPS URL with Range support)"
                    className="ob-input w-full h-11 pl-10 pr-3 text-sm font-mono"
                  />
                </div>
                <input
                  value={plexoFilename}
                  onChange={(e) => setPlexoFilename(e.target.value)}
                  placeholder="Optional filename override"
                  className="ob-input h-11 px-3 text-xs"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 text-muted">
                  <Wifi className="w-3.5 h-3.5 text-accent" />
                  <span>
                    Combine multiple independent internet sources (e.g. Ethernet + Mobile USB Tether) by splitting byte-ranges across adapters.
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => void loadPlexoAdapters()}
                  className="ob-btn-ghost px-2.5 py-1 text-[11px] flex items-center gap-1"
                >
                  <RefreshCw className="w-3 h-3" />
                  Refresh Adapters
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {plexoAdapters.length === 0 ? (
                  <div className="md:col-span-2 rounded-xl border border-dashed border-border p-5 text-center text-xs text-subtle">
                    No active IPv4 network adapters detected. Click Refresh Adapters.
                  </div>
                ) : (
                  plexoAdapters.map((a) => {
                    const cfg = plexoConfig[a.address] ?? {
                      address: a.address,
                      name: a.name,
                      enabled: true,
                      speedLimitKBps: 0,
                      dataCapMB: 0,
                    };
                    return (
                      <div
                        key={a.address}
                        className="rounded-xl border p-3 bg-canvas flex flex-col gap-2.5 transition-colors"
                        style={{
                          borderColor: cfg.enabled ? 'var(--accent)' : 'var(--border)',
                        }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              setPlexoConfig((prev) => ({
                                ...prev,
                                [a.address]: { ...cfg, enabled: !cfg.enabled },
                              }))
                            }
                            className="flex items-center gap-2 text-left min-w-0"
                          >
                            {cfg.enabled ? (
                              <CheckSquare className="w-4 h-4 text-accent shrink-0" />
                            ) : (
                              <Square className="w-4 h-4 text-subtle shrink-0" />
                            )}
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-ink truncate">{a.name}</div>
                              <div className="text-[11px] text-subtle font-mono">
                                {a.address} · {a.kind.toUpperCase()}
                              </div>
                            </div>
                          </button>
                          <span
                            className="px-2 py-0.5 rounded-full text-[10px] font-medium border shrink-0"
                            style={{
                              borderColor: cfg.enabled ? 'var(--accent)' : 'var(--border)',
                              color: cfg.enabled ? 'var(--accent)' : 'var(--text-subtle)',
                            }}
                          >
                            {cfg.enabled ? 'Active' : 'Paused'}
                          </span>
                        </div>
                        <div className="grid grid-cols-2 gap-2 text-[11px]">
                          <label className="flex items-center justify-between gap-1.5 bg-elevated px-2.5 py-1 rounded-lg border border-border">
                            <span className="text-subtle">Cap MB/s</span>
                            <input
                              type="number"
                              min={0}
                              step={1}
                              value={cfg.speedLimitKBps ? Math.round(cfg.speedLimitKBps / 1024) : 0}
                              onChange={(e) => {
                                const mb = Math.max(0, Number(e.target.value) || 0);
                                setPlexoConfig((prev) => ({
                                  ...prev,
                                  [a.address]: { ...cfg, speedLimitKBps: mb * 1024 },
                                }));
                              }}
                              className="w-14 bg-transparent text-right text-ink font-mono outline-none"
                            />
                          </label>
                          <label className="flex items-center justify-between gap-1.5 bg-elevated px-2.5 py-1 rounded-lg border border-border">
                            <span className="text-subtle">Budget MB</span>
                            <input
                              type="number"
                              min={0}
                              step={50}
                              value={cfg.dataCapMB ?? 0}
                              onChange={(e) => {
                                const mb = Math.max(0, Number(e.target.value) || 0);
                                setPlexoConfig((prev) => ({
                                  ...prev,
                                  [a.address]: { ...cfg, dataCapMB: mb },
                                }));
                              }}
                              className="w-14 bg-transparent text-right text-ink font-mono outline-none"
                            />
                          </label>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <label className="flex items-center gap-1.5 text-muted bg-canvas border border-border rounded-lg px-2.5 py-1">
                    <span className="text-[11px]">Chunk Size</span>
                    <select
                      value={plexoChunkMB}
                      onChange={(e) => setPlexoChunkMB(Number(e.target.value))}
                      className="bg-transparent text-ink text-[11px] outline-none"
                    >
                      <option value={2}>2 MB</option>
                      <option value={4}>4 MB</option>
                      <option value={8}>8 MB</option>
                      <option value={16}>16 MB</option>
                    </select>
                  </label>
                  <label className="flex items-center gap-1.5 text-muted bg-canvas border border-border rounded-lg px-2.5 py-1">
                    <span className="text-[11px]">Streams / Adapter</span>
                    <select
                      value={plexoWorkers}
                      onChange={(e) => setPlexoWorkers(Number(e.target.value))}
                      className="bg-transparent text-ink text-[11px] outline-none"
                    >
                      <option value={1}>1×</option>
                      <option value={2}>2×</option>
                      <option value={4}>4×</option>
                      <option value={6}>6×</option>
                      <option value={8}>8×</option>
                    </select>
                  </label>
                </div>

                <button
                  type="button"
                  onClick={() => void handleStartPlexo()}
                  disabled={downloading}
                  className="ob-btn-accent px-5 py-2 text-xs flex items-center gap-2"
                >
                  <Zap className="w-3.5 h-3.5" />
                  <span>
                    Start Multi-Net ({Object.values(plexoConfig).filter((a) => a.enabled).length} active)
                  </span>
                </button>
              </div>
            </div>
          )}

          {/* Utility Strip: Output Folder, Speed Limit, Connections, Clipboard Monitor */}
          <div className="pt-3 border-t border-border flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-2.5 min-w-0">
              <button
                type="button"
                onClick={handlePickFolder}
                className="ob-btn-ghost px-2.5 py-1.5 flex items-center gap-1.5 max-w-[300px]"
                title={settings?.downloadDir || 'Select output directory'}
              >
                <FolderOpen className="w-3.5 h-3.5 text-primary shrink-0" />
                <span className="truncate font-mono text-[11px]">
                  {settings?.downloadDir || 'Default Downloads/OmniBox'}
                </span>
              </button>

              <label className="flex items-center gap-1.5 text-muted bg-canvas border border-border rounded-lg px-2.5 py-1">
                <Gauge className="w-3.5 h-3.5 text-subtle" />
                <span className="text-[11px]">Limit</span>
                <select
                  value={settings?.speedLimitKBps ?? 0}
                  onChange={(e) => void onUpdateSettings({ speedLimitKBps: Number(e.target.value) })}
                  className="bg-transparent text-ink text-[11px] outline-none"
                >
                  <option value={0}>Unlimited</option>
                  <option value={1024}>1 MB/s</option>
                  <option value={5120}>5 MB/s</option>
                  <option value={10240}>10 MB/s</option>
                  <option value={25600}>25 MB/s</option>
                  <option value={51200}>50 MB/s</option>
                </select>
              </label>

              <label className="flex items-center gap-1.5 text-muted bg-canvas border border-border rounded-lg px-2.5 py-1">
                <span className="text-[11px]">Threads</span>
                <select
                  value={settings?.maxDownloadConnections ?? 8}
                  onChange={(e) =>
                    void onUpdateSettings({ maxDownloadConnections: Number(e.target.value) })
                  }
                  className="bg-transparent text-ink text-[11px] outline-none"
                >
                  <option value={1}>1×</option>
                  <option value={4}>4×</option>
                  <option value={8}>8×</option>
                  <option value={16}>16×</option>
                </select>
              </label>
            </div>

            <ToggleSwitch
              checked={clipboardMonitor}
              onChange={setClipboardMonitor}
              label="Clipboard Auto-Monitor"
            />
          </div>

          {error && (
            <div
              className="flex items-center gap-2 px-3 py-2 rounded-lg text-xs border"
              style={{
                backgroundColor: 'rgba(244, 63, 94, 0.12)',
                borderColor: 'var(--danger)',
                color: 'var(--danger)',
              }}
            >
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {notice && (
            <div
              className="flex items-center gap-2 px-3 py-2 rounded-lg text-xs border"
              style={{
                backgroundColor: 'var(--accent-soft)',
                borderColor: 'var(--accent)',
                color: 'var(--accent)',
              }}
            >
              <Check className="w-4 h-4 shrink-0" />
              <span>{notice}</span>
            </div>
          )}
        </div>
      </section>

      {/* Analyzed Download Media */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-ink tracking-tight">
            Analyzed Download Media
          </h2>
          {mediaInfo && (
            <button
              type="button"
              onClick={() => setMediaInfo(null)}
              className="text-xs text-subtle hover:text-ink"
            >
              Clear
            </button>
          )}
        </div>

        {!mediaInfo ? (
          <div className="ob-card px-5 py-8 text-center border-dashed border-border-strong">
            <div className="w-11 h-11 rounded-xl bg-primary-soft text-primary flex items-center justify-center mx-auto mb-3">
              <FileVideo className="w-5 h-5" />
            </div>
            <div className="text-sm font-medium text-ink">
              Ready to analyze videos, playlists, and direct files
            </div>
            <p className="text-xs text-subtle mt-1 max-w-md mx-auto">
              Paste any URL above and click Analyze to inspect available resolutions up to 8K/60fps,
              lossless FLAC/MP3 audio, SRT subtitles, and chapter metadata.
            </p>
          </div>
        ) : (
          <div className="ob-card p-4 space-y-4">
            <div className="flex flex-col lg:flex-row gap-4">
              {/* Thumbnail */}
              <div className="relative w-full lg:w-[270px] aspect-video rounded-lg overflow-hidden bg-elevated shrink-0 border border-border group">
                {mediaInfo.thumbnail ? (
                  <img
                    src={mediaInfo.thumbnail}
                    alt={mediaInfo.title}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="w-full h-full flex items-center justify-center text-subtle">
                    <FileVideo className="w-10 h-10" />
                  </div>
                )}
                {!mediaInfo.isPlaylist && (
                  <button
                    type="button"
                    onClick={() =>
                      setPreviewTarget({
                        title: mediaInfo.title,
                        url: mediaInfo.url,
                        duration: mediaInfo.duration,
                        thumbnail: mediaInfo.thumbnail,
                        videoId: mediaInfo.videoId,
                        previewUrl: mediaInfo.previewUrl,
                      })
                    }
                    aria-label="Preview media before download"
                    className="absolute inset-0 bg-black/45 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center"
                  >
                    <span className="w-11 h-11 rounded-full bg-white/95 text-slate-900 flex items-center justify-center shadow-lg">
                      <Play className="w-5 h-5 fill-current ml-0.5" />
                    </span>
                  </button>
                )}
                {(mediaInfo.has4K || mediaInfo.hasHdr) && (
                  <span className="absolute top-2 right-2 px-2 py-0.5 rounded-md text-[10px] font-bold bg-black/75 text-white border border-white/15">
                    {mediaInfo.has4K ? '4K UHD' : 'HDR'}
                  </span>
                )}
                {mediaInfo.durationLabel && (
                  <span className="absolute bottom-2 right-2 px-2 py-0.5 rounded text-[11px] font-mono bg-black/80 text-white">
                    {mediaInfo.durationLabel}
                  </span>
                )}
                {mediaInfo.isPlaylist && (
                  <span className="absolute top-2 left-2 px-2 py-0.5 rounded text-[10px] font-semibold bg-primary text-white">
                    Playlist · {mediaInfo.playlistCount ?? mediaInfo.entries?.length ?? 0}
                  </span>
                )}
              </div>

              {/* Metadata + Format Picker + Controls */}
              <div className="flex-1 min-w-0 flex flex-col justify-between gap-3">
                <div className="space-y-1">
                  <h3 className="text-base font-semibold text-ink leading-snug line-clamp-2">
                    {mediaInfo.title}
                  </h3>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted">
                    {mediaInfo.extractor && <span>{mediaInfo.extractor}</span>}
                    {(mediaInfo.uploader || mediaInfo.channel) && (
                      <>
                        <span className="text-subtle">·</span>
                        <span>@{mediaInfo.uploader || mediaInfo.channel}</span>
                      </>
                    )}
                    {selectedFormat?.filesize || selectedFormat?.filesizeApprox ? (
                      <>
                        <span className="text-subtle">·</span>
                        <span>
                          {formatBytes(selectedFormat.filesize ?? selectedFormat.filesizeApprox)}
                        </span>
                      </>
                    ) : null}
                    {mediaInfo.durationLabel && (
                      <>
                        <span className="text-subtle">·</span>
                        <span>{mediaInfo.durationLabel} Duration</span>
                      </>
                    )}
                    {Boolean(mediaInfo.chaptersCount) && (
                      <>
                        <span className="text-subtle">·</span>
                        <span>{mediaInfo.chaptersCount} Chapters</span>
                      </>
                    )}
                  </div>
                </div>

                {/* Format Chips */}
                <div className="flex flex-wrap gap-2">
                  {mediaInfo.formats.map((fmt) => {
                    const active = fmt.formatId === (selectedFormat?.formatId ?? '');
                    const size = fmt.filesize ?? fmt.filesizeApprox;
                    return (
                      <button
                        key={fmt.formatId}
                        type="button"
                        onClick={() => {
                          setSelectedFormatId(fmt.formatId);
                          if (fmt.formatId.startsWith('audio-')) setAutoConvertAudio(false);
                        }}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors"
                        style={{
                          backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                          borderColor: active ? 'var(--accent)' : 'var(--border-strong)',
                          color: active ? 'var(--accent)' : 'var(--text-primary)',
                        }}
                      >
                        {active && <Check className="w-3.5 h-3.5 shrink-0" />}
                        {!active && fmt.formatId.startsWith('audio-') && (
                          <Music className="w-3 h-3 text-subtle" />
                        )}
                        {!active && fmt.formatId === 'sub-srt' && (
                          <Subtitles className="w-3 h-3 text-subtle" />
                        )}
                        <span>{fmt.label}</span>
                        {size ? (
                          <span className="pl-1.5 ml-0.5 border-l border-current/20 text-[11px] opacity-80">
                            {formatBytes(size)}
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>

                {/* Toggles + Download Now */}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <div className="flex flex-wrap items-center gap-4">
                    <ToggleSwitch
                      checked={embedChapters}
                      onChange={setEmbedChapters}
                      label="Embed Chapters"
                    />
                    <ToggleSwitch
                      checked={removeSponsors}
                      onChange={setRemoveSponsors}
                      label="Remove Sponsors"
                    />
                    <ToggleSwitch
                      checked={embedSubtitles}
                      onChange={setEmbedSubtitles}
                      label="Embed Subs"
                    />
                    <ToggleSwitch
                      checked={autoConvertAudio}
                      onChange={setAutoConvertAudio}
                      label="Auto-Convert Audio"
                    />
                    <ToggleSwitch
                      checked={videoOnly}
                      onChange={setVideoOnly}
                      label="Video-Only (Mute)"
                    />
                    <ToggleSwitch
                      checked={overwriteExisting}
                      onChange={setOverwriteExisting}
                      label="Overwrite"
                    />
                    <button
                      type="button"
                      onClick={() => setShowTrim((s) => !s)}
                      className={`text-xs flex items-center gap-1 px-2 py-1 rounded-md border transition-colors ${
                        showTrim
                          ? 'border-primary text-primary bg-primary-soft'
                          : 'border-border text-muted hover:text-ink'
                      }`}
                    >
                      <Scissors className="w-3 h-3" />
                      Clip
                    </button>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {!mediaInfo.isPlaylist && (
                      <button
                        type="button"
                        onClick={() =>
                          setPreviewTarget({
                            title: mediaInfo.title,
                            url: mediaInfo.url,
                            duration: mediaInfo.duration,
                            thumbnail: mediaInfo.thumbnail,
                            videoId: mediaInfo.videoId,
                            previewUrl: mediaInfo.previewUrl,
                          })
                        }
                        className="ob-btn-ghost px-3.5 py-2.5 text-xs flex items-center gap-1.5"
                      >
                        <Play className="w-3.5 h-3.5 text-primary" />
                        <span>Preview</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleDownloadAnalyzed()}
                      disabled={downloading}
                      className="ob-btn-accent px-5 py-2.5 text-sm flex items-center gap-2 shrink-0 shadow-panel"
                    >
                      {downloading ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Download className="w-4 h-4" />
                      )}
                      <span>
                        {mediaInfo.isPlaylist
                          ? `Playlist Download (${Object.values(selectedEntries).filter(Boolean).length})`
                          : 'Download Now'}
                      </span>
                    </button>
                  </div>
                </div>

                {showTrim && (
                  <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
                    <span className="text-muted">Section trim:</span>
                    <input
                      value={clipStart}
                      onChange={(e) => setClipStart(e.target.value)}
                      placeholder="00:00:00"
                      className="ob-input w-28 px-2.5 py-1 font-mono text-xs"
                    />
                    <span className="text-subtle">to</span>
                    <input
                      value={clipEnd}
                      onChange={(e) => setClipEnd(e.target.value)}
                      placeholder="00:02:30"
                      className="ob-input w-28 px-2.5 py-1 font-mono text-xs"
                    />
                  </div>
                )}
              </div>
            </div>

            {/* Playlist Items Picker */}
            {mediaInfo.isPlaylist && mediaInfo.entries && mediaInfo.entries.length > 0 && (
              <div className="border-t border-border pt-3 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-ink">
                    Playlist Items ({Object.values(selectedEntries).filter(Boolean).length} /{' '}
                    {mediaInfo.entries.length} selected)
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const all: Record<string, boolean> = {};
                        mediaInfo.entries?.forEach((e) => {
                          all[e.id] = true;
                        });
                        setSelectedEntries(all);
                      }}
                      className="text-primary hover:underline"
                    >
                      Select all
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedEntries({})}
                      className="text-subtle hover:text-ink"
                    >
                      None
                    </button>
                  </div>
                </div>
                <div className="max-h-56 overflow-y-auto divide-y divide-border rounded-lg border border-border bg-canvas">
                  {mediaInfo.entries.map((entry, idx) => {
                    const checked = Boolean(selectedEntries[entry.id]);
                    return (
                      <div
                        key={entry.id}
                        className="w-full flex items-center gap-3 px-3 py-2 hover:bg-hover transition-colors text-xs"
                      >
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedEntries((prev) => ({ ...prev, [entry.id]: !prev[entry.id] }))
                          }
                          className="flex items-center gap-3 flex-1 min-w-0 text-left"
                        >
                          {checked ? (
                            <CheckSquare className="w-4 h-4 text-accent shrink-0" />
                          ) : (
                            <Square className="w-4 h-4 text-subtle shrink-0" />
                          )}
                          <span className="w-6 text-subtle font-mono">{idx + 1}.</span>
                          <span className="flex-1 truncate text-ink">{entry.title}</span>
                        </button>
                        {entry.duration ? (
                          <span className="text-subtle font-mono shrink-0">
                            {formatDuration(entry.duration)}
                          </span>
                        ) : null}
                        <button
                          type="button"
                          onClick={() =>
                            setPreviewTarget({
                              title: entry.title,
                              url: entry.url,
                              duration: entry.duration,
                              thumbnail: entry.thumbnail,
                              videoId: entry.videoId,
                            })
                          }
                          title={`Preview ${entry.title}`}
                          aria-label={`Preview ${entry.title}`}
                          className="p-1.5 rounded-md border border-border bg-elevated text-primary hover:bg-primary hover:text-white transition-colors shrink-0"
                        >
                          <Play className="w-3 h-3 fill-current" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Downloads Queue Strip */}
      <section className="ob-card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-border">
          <h2 className="text-sm font-semibold text-ink">Downloads Queue</h2>
          <div className="flex items-center gap-3 text-xs text-muted">
            <span>
              Active Downloads ({activeDownloadCount}) · Total Speed:{' '}
              <span className="text-ink font-mono">{formatSpeed(totalSpeed)}</span>
            </span>
            {downloadJobs.filter((j) => j.status === 'completed' && j.outputPath).length >= 2 &&
              hasElectronApi() && (
                <button
                  type="button"
                  onClick={() => void handleBundleZip()}
                  disabled={bundlingZip}
                  className="ob-btn-ghost px-2.5 py-1 text-[11px] flex items-center gap-1 text-accent"
                >
                  {bundlingZip ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <Archive className="w-3 h-3" />
                  )}
                  <span>Download Completed as ZIP</span>
                </button>
              )}
            {downloadJobs.some((j) => j.status === 'completed' || j.status === 'failed') &&
              hasElectronApi() && (
                <button
                  type="button"
                  onClick={() => void window.omnibox.queue.clearFinished()}
                  className="text-subtle hover:text-ink flex items-center gap-1"
                >
                  <Trash2 className="w-3 h-3" />
                  Clear finished
                </button>
              )}
          </div>
        </div>

        {downloadJobs.length === 0 ? (
          <div className="px-4 py-8 text-center text-xs text-subtle">
            No downloads in queue yet. Analyze a URL or add a direct link to begin.
          </div>
        ) : (
          <div className="divide-y divide-border">
            {downloadJobs.map((job) => {
              const isAudio =
                job.formatLabel?.toLowerCase().includes('mp3') ||
                job.formatLabel?.toLowerCase().includes('flac') ||
                job.formatLabel?.toLowerCase().includes('m4a');
              return (
                <div
                  key={job.id}
                  className="px-4 py-3 flex flex-wrap lg:flex-nowrap items-center gap-3 hover:bg-hover/40 transition-colors"
                >
                  {/* Platform badge + Title */}
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    <div
                      className="w-6 h-6 rounded-md flex items-center justify-center shrink-0 text-white"
                      style={{ backgroundColor: getSiteDotColor(job.source) }}
                    >
                      {isAudio ? (
                        <FileAudio className="w-3.5 h-3.5" />
                      ) : (
                        <Download className="w-3.5 h-3.5" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-ink truncate">{job.title}</div>
                      {job.error && (
                        <div className="text-[11px] text-danger truncate">{job.error}</div>
                      )}
                    </div>
                  </div>

                  {/* Format chip */}
                  <span className="px-2.5 py-1 rounded-md text-[11px] font-medium bg-elevated border border-border text-muted shrink-0">
                    {job.formatLabel || 'MEDIA'}
                  </span>

                  {/* Segmented progress bar */}
                  <div className="w-40 shrink-0 hidden sm:flex items-center">
                    <SegmentedBar progress={job.progress} status={job.status} />
                  </div>

                  {/* Percentage / Speed / Size */}
                  <div className="flex items-center gap-3 text-[11px] font-mono shrink-0 w-[235px] justify-end">
                    <span
                      className="w-10 text-right"
                      style={{
                        color:
                          job.status === 'completed'
                            ? 'var(--accent)'
                            : job.status === 'failed'
                              ? 'var(--danger)'
                              : 'var(--text-primary)',
                      }}
                    >
                      {job.status === 'completed'
                        ? '100%'
                        : job.status === 'failed'
                          ? 'ERR'
                          : job.status === 'paused'
                            ? 'PAUSED'
                            : `${Math.round(job.progress)}%`}
                    </span>
                    <span className="w-20 text-right text-muted truncate">
                      {job.status === 'running' ? job.speedLabel || '—' : job.etaLabel || '—'}
                    </span>
                    <span className="w-28 text-right text-subtle truncate">
                      {job.downloadedBytes && job.totalBytes
                        ? `${formatBytes(job.downloadedBytes)} / ${formatBytes(job.totalBytes)}`
                        : job.totalBytes
                          ? formatBytes(job.totalBytes)
                          : '—'}
                    </span>
                  </div>

                  {/* Controls */}
                  <div className="flex items-center gap-1 shrink-0">
                    {job.status === 'running' || job.status === 'pending' ? (
                      <button
                        type="button"
                        onClick={() => hasElectronApi() && void window.omnibox.queue.pause(job.id)}
                        title="Pause"
                        className="p-1.5 rounded-md hover:bg-hover text-muted hover:text-ink"
                      >
                        <Pause className="w-3.5 h-3.5" />
                      </button>
                    ) : job.status === 'paused' ? (
                      <button
                        type="button"
                        onClick={() => hasElectronApi() && void window.omnibox.queue.resume(job.id)}
                        title="Resume"
                        className="p-1.5 rounded-md hover:bg-hover text-accent"
                      >
                        <Play className="w-3.5 h-3.5" />
                      </button>
                    ) : job.status === 'failed' || job.status === 'cancelled' ? (
                      <button
                        type="button"
                        onClick={() => hasElectronApi() && void window.omnibox.queue.retry(job.id)}
                        title="Retry"
                        className="p-1.5 rounded-md hover:bg-hover text-primary"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                      </button>
                    ) : null}

                    <button
                      type="button"
                      onClick={() => {
                        if (!hasElectronApi()) return;
                        const target = job.outputPath || job.outputDir;
                        if (target) {
                          if (job.outputPath) void window.omnibox.shell.showItemInFolder(job.outputPath);
                          else void window.omnibox.shell.openPath(target);
                        }
                      }}
                      title="Show in folder"
                      className="p-1.5 rounded-md hover:bg-hover text-muted hover:text-ink"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        if (!hasElectronApi()) return;
                        if (job.status === 'running' || job.status === 'pending') {
                          void window.omnibox.queue.cancel(job.id);
                        } else {
                          void window.omnibox.queue.remove(job.id);
                        }
                      }}
                      title={
                        job.status === 'running' || job.status === 'pending' ? 'Cancel' : 'Remove'
                      }
                      className="p-1.5 rounded-md hover:bg-danger/15 text-muted hover:text-danger"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>

                    {job.source && /^https?:\/\//i.test(job.source) && (
                      <button
                        type="button"
                        onClick={() =>
                          hasElectronApi() && void window.omnibox.shell.openExternal(job.source!)
                        }
                        title="Open source URL"
                        className="p-1.5 rounded-md hover:bg-hover text-subtle hover:text-ink hidden xl:inline-flex"
                      >
                        <ExternalLink className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Media Preview Modal */}
      <MediaPreviewModal
        target={previewTarget}
        onClose={() => setPreviewTarget(null)}
        onSetClipStart={(t) => {
          setShowTrim(true);
          setClipStart(t);
          setNotice(`Clip start set to ${t}`);
        }}
        onSetClipEnd={(t) => {
          setShowTrim(true);
          setClipEnd(t);
          setNotice(`Clip end set to ${t}`);
        }}
      />

      {/* Cookies Manager Modal (GrabTube private/members/age-gated support) */}
      {cookiesModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => setCookiesModalOpen(false)}
        >
          <div
            className="w-full max-w-xl rounded-2xl border p-5 space-y-4 shadow-2xl"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Cookie className="w-4 h-4 text-accent" />
                <h3 className="text-sm font-semibold text-ink">
                  Netscape cookies.txt (Members-Only / Private / Age-Gated)
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setCookiesModalOpen(false)}
                className="p-1 rounded-md text-muted hover:text-ink"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-muted">
              Paste a Netscape <code className="text-ink">cookies.txt</code> export for YouTube,
              Instagram, Facebook, or X. Stored locally in OmniBox app data and passed to yt-dlp
              automatically during analysis, preview, and download.
            </p>
            <textarea
              value={cookieDraft}
              onChange={(e) => setCookieDraft(e.target.value)}
              rows={7}
              placeholder="# Netscape HTTP Cookie File&#10;.youtube.com&#9;TRUE&#9;/&#9;TRUE&#9;..."
              className="ob-input w-full p-3 text-xs font-mono resize-y"
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={async () => {
                    if (!hasElectronApi()) return;
                    const filePath = await window.omnibox.dialog.openFile({
                      title: 'Import cookies.txt',
                      filters: [{ name: 'Cookies', extensions: ['txt'] }],
                    });
                    if (filePath) {
                      const content = await window.omnibox.fs.readText(filePath);
                      setCookieDraft(content);
                    }
                  }}
                  className="ob-btn-ghost px-3 py-1.5 text-xs"
                >
                  Load from file...
                </button>
                {cookiesStatus?.present && (
                  <button
                    type="button"
                    onClick={async () => {
                      if (!hasElectronApi()) return;
                      await window.omnibox.downloader.cookiesClear();
                      setCookieDraft('');
                      await refreshCookiesStatus();
                      setNotice('Cleared saved cookies.txt');
                    }}
                    className="ob-btn-ghost px-3 py-1.5 text-xs text-danger"
                  >
                    Clear Saved
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={async () => {
                  if (!hasElectronApi()) return;
                  const res = await window.omnibox.downloader.cookiesSave(cookieDraft);
                  await refreshCookiesStatus();
                  setCookiesModalOpen(false);
                  setNotice(
                    res.ok
                      ? `Saved cookies.txt (${res.lineCount} entries).`
                      : 'Cleared cookies.txt.',
                  );
                }}
                className="ob-btn-accent px-4 py-1.5 text-xs"
              >
                Save Cookies
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
