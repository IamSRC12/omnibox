import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowLeftRight,
  ArrowRight,
  Check,
  ClipboardPaste,
  Download,
  FileText,
  Film,
  FolderOpen,
  Globe,
  Image as ImageIcon,
  Link2,
  Loader2,
  Music,
  Pause,
  Play,
  Search,
  Shield,
  Sliders,
  Terminal,
  Upload,
  Wifi,
  X,
  Zap,
} from 'lucide-react';
import type { ViewProps } from '../App';
import type { DownloadFormat, DownloadRequest, MediaInfo, QueueJob, ToolRouteId } from '../../shared/ipc-schema';
import { TOOL_COUNT } from '../../shared/tools-catalog';
import { formatBytes, formatDuration, formatSpeed, hasElectronApi } from '../lib/api';
import { useAppContext } from '../contexts/AppContext';
import { ToggleSwitch } from '../components/shell/ToggleSwitch';
import { resolveRouteForFile } from '../components/shell/DropOverlay';
import { MediaPreviewModal, type MediaPreviewTarget } from '../components/MediaPreviewModal';

interface FormatPreset {
  id: string;
  label: string;
  mode: DownloadRequest['mode'];
  container: DownloadRequest['container'];
  match?: (f: DownloadFormat) => boolean;
}

const FORMAT_PRESETS: FormatPreset[] = [
  {
    id: '4k-mp4',
    label: '4K 60fps MP4',
    mode: 'video',
    container: 'mp4',
    match: (f) => f.hasVideo && (f.height ?? 0) >= 2160,
  },
  {
    id: '1080p-mp4',
    label: '1080p MP4',
    mode: 'video',
    container: 'mp4',
    match: (f) => f.hasVideo && (f.height ?? 0) >= 1080 && (f.height ?? 0) < 2160,
  },
  {
    id: '720p-mp4',
    label: '720p MP4',
    mode: 'video',
    container: 'mp4',
    match: (f) => f.hasVideo && (f.height ?? 0) >= 720 && (f.height ?? 0) < 1080,
  },
  {
    id: 'mp3-320',
    label: 'MP3 320k',
    mode: 'audio',
    container: 'mp3',
    match: (f) => !f.hasVideo && f.hasAudio,
  },
  {
    id: 'flac',
    label: 'FLAC',
    mode: 'audio',
    container: 'flac',
    match: (f) => !f.hasVideo && f.hasAudio,
  },
  {
    id: 'srt',
    label: 'Subtitles (SRT)',
    mode: 'subtitle',
    container: 'srt',
  },
];

const QUICK_TOOLS: Array<{
  title: string;
  description: string;
  route: ToolRouteId;
  subTool?: string;
  tags: string[];
  icon: React.ComponentType<{ className?: string }>;
  toneClass: string;
}> = [
  {
    title: 'Universal Converter',
    description: 'Fast local conversion across video, audio, image, and document formats',
    route: 'converters',
    tags: ['Any-to-Any', 'Batch'],
    icon: ArrowLeftRight,
    toneClass: 'text-info bg-info/15 border-info/30',
  },
  {
    title: 'PDF Studio',
    description: 'Merge, split, compress, rotate, watermark, and inspect documents offline',
    route: 'pdf',
    tags: ['Offline', 'pdf-lib'],
    icon: FileText,
    toneClass: 'text-primary bg-primary-soft border-primary/30',
  },
  {
    title: 'Video Compressor',
    description: 'Reduce video file size with local codecs while preserving quality',
    route: 'video',
    subTool: 'video-compressor-h-264-h-265-av1',
    tags: ['H.264 / H.265', 'Batch'],
    icon: Film,
    toneClass: 'text-violet-400 bg-violet-500/15 border-violet-500/30',
  },
  {
    title: 'Audio Equalizer & Mixer',
    description: 'Adjust frequencies, normalize loudness, and master local audio tracks',
    route: 'audio',
    subTool: '10-band-equalizer',
    tags: ['EQ Presets', 'LUFS'],
    icon: Sliders,
    toneClass: 'text-accent bg-accent-soft border-accent/30',
  },
];

const PlatformIcon: React.FC<{ id: string }> = ({ id }) => {
  switch (id) {
    case 'youtube':
      return (
        <span className="w-4 h-3 rounded-[3px] bg-[#FF0000] inline-flex items-center justify-center shrink-0">
          <span className="w-0 h-0 border-t-[3px] border-t-transparent border-b-[3px] border-b-transparent border-l-[5px] border-l-white ml-0.5" />
        </span>
      );
    case 'instagram':
      return (
        <span
          className="w-3.5 h-3.5 rounded-[4px] inline-flex items-center justify-center shrink-0"
          style={{
            background:
              'linear-gradient(135deg, #F58529 0%, #DD2A7B 50%, #8134AF 100%)',
          }}
        >
          <span className="w-1.5 h-1.5 rounded-full border border-white" />
        </span>
      );
    case 'facebook':
      return (
        <span className="w-3.5 h-3.5 rounded-full bg-[#1877F2] text-white text-[9px] font-bold inline-flex items-center justify-center shrink-0 leading-none">
          f
        </span>
      );
    case 'tiktok':
      return (
        <span className="w-3.5 h-3.5 rounded bg-black text-white inline-flex items-center justify-center shrink-0 border border-white/15">
          <Music className="w-2.5 h-2.5" />
        </span>
      );
    case 'x':
      return (
        <span className="w-3.5 h-3.5 rounded bg-elevated border border-border-strong text-ink text-[9px] font-bold inline-flex items-center justify-center shrink-0 leading-none">
          X
        </span>
      );
    case 'reddit':
      return (
        <span className="w-3.5 h-3.5 rounded-full bg-[#FF4500] text-white text-[9px] font-bold inline-flex items-center justify-center shrink-0 leading-none">
          r
        </span>
      );
    default:
      return null;
  }
};

const PLATFORMS = [
  { id: 'youtube', label: 'YouTube' },
  { id: 'instagram', label: 'Instagram' },
  { id: 'facebook', label: 'Facebook' },
  { id: 'tiktok', label: 'TikTok' },
  { id: 'x', label: 'X' },
  { id: 'reddit', label: 'Reddit' },
];

export const HomeView: React.FC<ViewProps> = ({
  onNavigate,
  settings,
  onUpdateSettings,
  queue,
}) => {
  const ctx = useAppContext();
  const [heroTab, setHeroTab] = useState<'url' | 'drop'>('url');
  const [urlInput, setUrlInput] = useState('');
  const [analyzing, setAnalyzing] = useState(false);
  const [analyzeError, setAnalyzeError] = useState<string | null>(null);
  const [analyzedMedia, setAnalyzedMedia] = useState<MediaInfo | null>(null);
  const [selectedPresetId, setSelectedPresetId] = useState<string>('1080p-mp4');
  const [embedChapters, setEmbedChapters] = useState<boolean>(settings?.embedChapters ?? true);
  const [removeSponsors, setRemoveSponsors] = useState<boolean>(settings?.removeSponsors ?? false);
  const [startingDownload, setStartingDownload] = useState(false);
  const [dropActive, setDropActive] = useState(false);
  const [previewTarget, setPreviewTarget] = useState<MediaPreviewTarget | null>(null);

  useEffect(() => {
    if (settings) {
      setEmbedChapters(settings.embedChapters);
      setRemoveSponsors(settings.removeSponsors);
    }
  }, [settings?.embedChapters, settings?.removeSponsors]);

  const handleAnalyze = async (targetUrl?: string) => {
    const clean = (targetUrl ?? urlInput).trim();
    if (!clean) {
      setAnalyzeError('Paste a video, audio, or playlist URL first.');
      return;
    }
    if (!hasElectronApi()) {
      setAnalyzeError('Desktop engine unavailable. Launch OmniBox in Electron to analyze URLs.');
      return;
    }
    setAnalyzing(true);
    setAnalyzeError(null);
    try {
      const info = await window.omnibox.downloader.analyze(clean);
      setAnalyzedMedia(info);
      // Select best sensible default preset from real returned formats
      if (info.has4K || info.formats.some((f) => f.hasVideo && (f.height ?? 0) >= 2160)) {
        setSelectedPresetId('4k-mp4');
      } else if (info.formats.some((f) => f.hasVideo && (f.height ?? 0) >= 1080)) {
        setSelectedPresetId('1080p-mp4');
      } else if (info.formats.some((f) => f.hasVideo)) {
        setSelectedPresetId('720p-mp4');
      } else {
        setSelectedPresetId('mp3-320');
      }
    } catch (err) {
      setAnalyzedMedia(null);
      setAnalyzeError(
        err instanceof Error
          ? err.message
          : 'Could not analyze URL. Verify yt-dlp is installed in Settings → Engine & GPU.',
      );
    } finally {
      setAnalyzing(false);
    }
  };

  const handlePasteClipboard = async () => {
    try {
      const text = hasElectronApi()
        ? await window.omnibox.clipboard.readText()
        : await navigator.clipboard.readText();
      if (text?.trim()) {
        setUrlInput(text.trim());
        setAnalyzeError(null);
      }
    } catch {
      // Clipboard access denied silently
    }
  };

  const selectedPreset = useMemo(
    () => FORMAT_PRESETS.find((p) => p.id === selectedPresetId) ?? FORMAT_PRESETS[1],
    [selectedPresetId],
  );

  const matchedFormat = useMemo<DownloadFormat | null>(() => {
    if (!analyzedMedia || !selectedPreset.match) return null;
    const candidates = analyzedMedia.formats.filter(selectedPreset.match);
    if (candidates.length === 0) return null;
    return (
      candidates.sort(
        (a, b) =>
          (b.height ?? 0) - (a.height ?? 0) ||
          (b.fps ?? 0) - (a.fps ?? 0) ||
          (b.tbr ?? b.abr ?? 0) - (a.tbr ?? a.abr ?? 0),
      )[0] ?? null
    );
  }, [analyzedMedia, selectedPreset]);

  const handleStartDownload = async () => {
    if (!analyzedMedia) return;
    if (!hasElectronApi()) return;

    setStartingDownload(true);
    try {
      const req: DownloadRequest = {
        url: analyzedMedia.url,
        title: analyzedMedia.title,
        outputDir: settings?.downloadDir || undefined,
        formatId: matchedFormat?.formatId,
        mode: selectedPreset.mode,
        container: selectedPreset.container,
        qualityLabel: selectedPreset.label,
        embedChapters,
        removeSponsors,
        embedThumbnail: settings?.embedThumbnail ?? true,
        embedSubtitles: selectedPreset.mode === 'subtitle' || settings?.embedSubtitles,
        connections: settings?.maxDownloadConnections,
        speedLimitKBps: settings?.speedLimitKBps,
        cookiesFilePath: settings?.cookiesFilePath || undefined,
      };
      const res = await window.omnibox.downloader.start(req);
      if (res.ok) {
        ctx?.notify({
          type: 'success',
          title: 'Added to Queue',
          message: `${analyzedMedia.title} (${selectedPreset.label})`,
        });
      } else {
        setAnalyzeError(res.error || 'Failed to enqueue download.');
      }
    } catch (err) {
      setAnalyzeError(err instanceof Error ? err.message : 'Download failed to start.');
    } finally {
      setStartingDownload(false);
    }
  };

  const handleBrowseDropFiles = async () => {
    if (!hasElectronApi()) return;
    const paths = await window.omnibox.dialog.openFiles({
      title: 'Choose a file to route to an offline OmniBox tool',
    });
    if (paths[0]) {
      const name = paths[0].split(/[\\/]/).pop() ?? paths[0];
      const target = resolveRouteForFile(name);
      onNavigate(target.route, undefined, paths[0]);
    }
  };

  const handleLocalDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setDropActive(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    const target = resolveRouteForFile(file.name);
    const electronPath =
      window.omnibox?.fs?.getPathForFile?.(file) || (file as File & { path?: string }).path;
    onNavigate(target.route, undefined, electronPath || file.name);
  };

  const queueJobs = useMemo<QueueJob[]>(() => {
    const all = queue?.jobs ?? [];
    const active = all.filter((j) => j.status === 'running' || j.status === 'pending' || j.status === 'paused');
    const rest = all.filter((j) => j.status === 'completed' || j.status === 'failed' || j.status === 'cancelled');
    return [...active, ...rest].slice(0, 4);
  }, [queue]);

  const activeTaskCount = (queue?.activeCount ?? 0) + (queue?.pendingCount ?? 0);

  const toggleJobPause = async (job: QueueJob) => {
    if (!hasElectronApi()) return;
    if (job.status === 'paused') await window.omnibox.queue.resume(job.id);
    else if (job.status === 'running' || job.status === 'pending') await window.omnibox.queue.pause(job.id);
  };

  const cancelJob = async (job: QueueJob) => {
    if (!hasElectronApi()) return;
    await window.omnibox.queue.cancel(job.id);
  };

  const revealJob = async (job: QueueJob) => {
    if (!hasElectronApi() || !job.outputPath) return;
    await window.omnibox.shell.showItemInFolder(job.outputPath);
  };

  const jobKindIcon = (kind: QueueJob['kind']) => {
    if (kind === 'download') {
      return (
        <span className="w-6 h-6 rounded-md bg-primary-soft text-primary flex items-center justify-center shrink-0">
          <Download className="w-3.5 h-3.5" />
        </span>
      );
    }
    if (kind === 'video') {
      return (
        <span className="w-6 h-6 rounded-md bg-violet-500/15 text-violet-400 flex items-center justify-center shrink-0">
          <Film className="w-3.5 h-3.5" />
        </span>
      );
    }
    if (kind === 'audio') {
      return (
        <span className="w-6 h-6 rounded-md bg-accent-soft text-accent flex items-center justify-center shrink-0">
          <Music className="w-3.5 h-3.5" />
        </span>
      );
    }
    if (kind === 'image') {
      return (
        <span className="w-6 h-6 rounded-md bg-info/15 text-info flex items-center justify-center shrink-0">
          <ImageIcon className="w-3.5 h-3.5" />
        </span>
      );
    }
    return (
      <span className="w-6 h-6 rounded-md bg-elevated border border-border text-muted flex items-center justify-center shrink-0">
        <FileText className="w-3.5 h-3.5" />
      </span>
    );
  };

  const mediaQualityBadge = useMemo(() => {
    if (!analyzedMedia) return null;
    if (analyzedMedia.has4K) return analyzedMedia.hasHdr ? '4K HDR' : '4K UHD';
    const maxH = Math.max(0, ...analyzedMedia.formats.map((f) => f.height ?? 0));
    if (maxH >= 1440) return '1440p QHD';
    if (maxH >= 1080) return '1080p HD';
    if (maxH >= 720) return '720p HD';
    if (maxH > 0) return `${maxH}p`;
    return 'AUDIO';
  }, [analyzedMedia]);

  const mediaSizeEstimate = useMemo(() => {
    if (!analyzedMedia) return null;
    const size = matchedFormat?.filesize ?? matchedFormat?.filesizeApprox ?? analyzedMedia.bestSizeBytes;
    return size ? formatBytes(size) : null;
  }, [analyzedMedia, matchedFormat]);

  return (
    <div className="p-4 lg:p-5 max-w-[1320px] mx-auto space-y-4">
      {/* HERO CARD: Tabs + URL Bar / Drop Any File */}
      <section className="ob-card overflow-hidden shadow-panel">
        {/* Top Tabs */}
        <div className="flex items-center gap-1 px-4 pt-3 border-b border-border/70">
          <button
            type="button"
            onClick={() => setHeroTab('url')}
            className={`inline-flex items-center gap-2 px-3.5 py-2 text-[12.5px] font-semibold rounded-t-lg border border-b-0 transition-colors -mb-px ${
              heroTab === 'url'
                ? 'bg-primary-soft text-ink border-primary/45'
                : 'bg-transparent text-muted border-transparent hover:text-ink'
            }`}
          >
            <Link2 className={`w-3.5 h-3.5 ${heroTab === 'url' ? 'text-primary' : 'text-subtle'}`} />
            Paste Link / Grab
          </button>
          <button
            type="button"
            onClick={() => setHeroTab('drop')}
            className={`inline-flex items-center gap-2 px-3.5 py-2 text-[12.5px] font-semibold rounded-t-lg border border-b-0 transition-colors -mb-px ${
              heroTab === 'drop'
                ? 'bg-primary-soft text-ink border-primary/45'
                : 'bg-transparent text-muted border-transparent hover:text-ink'
            }`}
          >
            <Upload className={`w-3.5 h-3.5 ${heroTab === 'drop' ? 'text-primary' : 'text-subtle'}`} />
            Drop Any File
          </button>
        </div>

        {heroTab === 'url' ? (
          <div className="p-4 space-y-3 bg-gradient-to-b from-elevated/35 to-transparent">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleAnalyze();
              }}
              className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5"
            >
              <div className="flex-1 relative flex items-center">
                <Link2 className="w-4 h-4 text-subtle absolute left-3.5 pointer-events-none" />
                <input
                  type="text"
                  value={urlInput}
                  onChange={(e) => {
                    setUrlInput(e.target.value);
                    if (analyzeError) setAnalyzeError(null);
                  }}
                  placeholder="https://www.youtube.com/watch?v=... or any supported media URL"
                  className="ob-input w-full h-11 pl-10 pr-20 text-[13.5px] font-normal"
                />
                <div className="absolute right-2 flex items-center gap-1">
                  {urlInput && (
                    <button
                      type="button"
                      onClick={() => {
                        setUrlInput('');
                        setAnalyzeError(null);
                      }}
                      className="p-1.5 rounded-md text-subtle hover:text-ink hover:bg-hover"
                      title="Clear URL"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handlePasteClipboard}
                    className="p-1.5 rounded-md text-muted hover:text-ink hover:bg-hover"
                    title="Paste from clipboard"
                  >
                    <ClipboardPaste className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={analyzing}
                className="ob-btn-primary h-11 px-5 inline-flex items-center justify-center gap-2 text-[13px] font-semibold shrink-0 shadow-glow"
              >
                {analyzing ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Zap className="w-4 h-4" />
                )}
                <span>{analyzing ? 'Analyzing...' : 'Analyze'}</span>
              </button>

              <button
                type="button"
                onClick={() => onNavigate('sniffer', 'browser', urlInput.trim() || undefined)}
                className="h-11 px-3.5 rounded-lg bg-elevated border border-border hover:border-border-strong inline-flex items-center justify-between gap-3 text-[12.5px] font-medium text-ink transition-colors shrink-0"
              >
                <span className="whitespace-nowrap">Open Browser Sniffer</span>
                <span className="w-8 h-[18px] rounded-full bg-border-strong border border-border-strong inline-flex items-center justify-end px-0.5">
                  <span className="w-3.5 h-3.5 rounded-full bg-white shadow-sm" />
                </span>
              </button>
            </form>

            {analyzeError && (
              <div className="flex items-start gap-2 px-3 py-2 rounded-lg bg-danger/10 border border-danger/30 text-xs text-danger">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span className="flex-1">{analyzeError}</span>
                <button
                  type="button"
                  onClick={() => setAnalyzeError(null)}
                  className="hover:opacity-80"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* Supported Platform Strip */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
                {PLATFORMS.map((p) => (
                  <span
                    key={p.id}
                    className="inline-flex items-center gap-1.5 text-[11.5px] text-muted"
                  >
                    <PlatformIcon id={p.id} />
                    <span>{p.label}</span>
                  </span>
                ))}
              </div>
              <span className="text-[11px] text-subtle">
                Paste video, audio, or playlist URL to analyze locally
              </span>
            </div>
          </div>
        ) : (
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDropActive(true);
            }}
            onDragLeave={() => setDropActive(false)}
            onDrop={handleLocalDrop}
            onClick={handleBrowseDropFiles}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') handleBrowseDropFiles();
            }}
            className={`m-4 rounded-xl border-2 border-dashed p-7 text-center cursor-pointer transition-all ${
              dropActive
                ? 'border-primary bg-primary-soft'
                : 'border-border-strong bg-canvas/60 hover:border-primary/60 hover:bg-elevated/40'
            }`}
          >
            <div className="w-12 h-12 rounded-xl bg-primary-soft border border-primary/35 flex items-center justify-center mx-auto mb-3">
              <Upload className="w-5 h-5 text-primary" />
            </div>
            <div className="text-sm font-semibold text-ink">
              Drop any file here, or click to browse
            </div>
            <p className="text-xs text-muted mt-1 max-w-md mx-auto">
              Automatically routes PDFs, videos, audio, images, and archives to the right offline
              studio — 100% locally.
            </p>
            <div className="flex flex-wrap justify-center gap-1.5 mt-3 text-[10.5px] text-subtle">
              <span className="px-2 py-0.5 rounded bg-elevated border border-border">MP4 / MKV / MOV</span>
              <span className="px-2 py-0.5 rounded bg-elevated border border-border">MP3 / FLAC / WAV</span>
              <span className="px-2 py-0.5 rounded bg-elevated border border-border">PNG / JPG / WebP</span>
              <span className="px-2 py-0.5 rounded bg-elevated border border-border">PDF</span>
              <span className="px-2 py-0.5 rounded bg-elevated border border-border">ZIP / 7z / TAR</span>
            </div>
          </div>
        )}
      </section>

      {/* MIDDLE 2-COLUMN SECTION: Analyzed Media + Quick Offline Tools */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        {/* Left: Analyzed Download Media */}
        <section className="xl:col-span-6 space-y-2.5">
          <div className="flex items-center justify-between px-0.5">
            <h2 className="text-[14.5px] font-semibold text-ink">Analyzed Download Media</h2>
            {analyzedMedia && (
              <button
                type="button"
                onClick={() => onNavigate('downloader', 'analyze-url', analyzedMedia.url)}
                className="text-[11.5px] text-primary hover:underline inline-flex items-center gap-1"
              >
                Full Downloader <ArrowRight className="w-3 h-3" />
              </button>
            )}
          </div>

          <div className="ob-card p-4 min-h-[228px] flex flex-col justify-between gap-4">
            {analyzing ? (
              <div className="flex-1 flex flex-col items-center justify-center py-10 gap-3 text-muted">
                <Loader2 className="w-7 h-7 animate-spin text-primary" />
                <div className="text-sm font-medium text-ink">Inspecting formats locally...</div>
                <div className="text-xs text-subtle">Running local yt-dlp metadata extraction</div>
              </div>
            ) : analyzedMedia ? (
              <>
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3.5 min-w-0">
                    <div className="relative w-36 aspect-video rounded-lg overflow-hidden bg-canvas border border-border shrink-0 flex items-center justify-center group">
                      {analyzedMedia.thumbnail ? (
                        <img
                          src={analyzedMedia.thumbnail}
                          alt={analyzedMedia.title}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <Film className="w-7 h-7 text-subtle" />
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          setPreviewTarget({
                            title: analyzedMedia.title,
                            url: analyzedMedia.url,
                            duration: analyzedMedia.duration,
                            thumbnail: analyzedMedia.thumbnail,
                            videoId: analyzedMedia.videoId,
                            previewUrl: analyzedMedia.previewUrl,
                          })
                        }
                        aria-label="Preview media"
                        className="absolute inset-0 bg-black/45 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center"
                      >
                        <span className="w-9 h-9 rounded-full bg-white/95 text-slate-900 flex items-center justify-center shadow-lg">
                          <Play className="w-4 h-4 fill-current ml-0.5" />
                        </span>
                      </button>
                      {analyzedMedia.duration != null && (
                        <span className="absolute bottom-1 right-1 px-1.5 py-0.5 rounded bg-black/80 text-white text-[10px] font-mono tabular-nums">
                          {analyzedMedia.durationLabel || formatDuration(analyzedMedia.duration)}
                        </span>
                      )}
                    </div>
                    <div className="min-w-0 space-y-1">
                      <h3 className="text-[14.5px] font-semibold text-ink leading-snug line-clamp-2">
                        {analyzedMedia.title}
                      </h3>
                      <div className="text-[11.5px] text-muted truncate">
                        {[
                          analyzedMedia.extractor,
                          analyzedMedia.channel || analyzedMedia.uploader,
                          mediaSizeEstimate,
                          analyzedMedia.duration != null
                            ? `${analyzedMedia.durationLabel || formatDuration(analyzedMedia.duration)} Duration`
                            : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </div>
                      {analyzedMedia.isPlaylist && (
                        <span className="inline-block px-2 py-0.5 rounded bg-primary-soft text-primary text-[10.5px] font-medium">
                          Playlist ({analyzedMedia.playlistCount ?? 0} items)
                        </span>
                      )}
                    </div>
                  </div>
                  {mediaQualityBadge && (
                    <span className="px-2 py-0.5 rounded-md bg-elevated border border-border-strong text-[10.5px] font-semibold text-ink shrink-0">
                      {mediaQualityBadge}
                    </span>
                  )}
                </div>

                {/* Format Chips */}
                <div className="flex flex-wrap gap-1.5">
                  {FORMAT_PRESETS.map((preset) => {
                    const selected = selectedPresetId === preset.id;
                    const available =
                      preset.id === 'srt'
                        ? true
                        : preset.match
                          ? analyzedMedia.formats.some(preset.match)
                          : true;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => setSelectedPresetId(preset.id)}
                        className={`px-2.5 py-1.5 rounded-md text-[11.5px] font-medium border inline-flex items-center gap-1.5 transition-colors ${
                          selected
                            ? 'bg-accent-soft text-accent border-accent/60'
                            : available
                              ? 'bg-elevated text-ink border-border hover:border-border-strong'
                              : 'bg-canvas text-subtle border-border/60 opacity-65 hover:opacity-100'
                        }`}
                      >
                        {selected && <Check className="w-3 h-3 shrink-0" />}
                        <span>{preset.label}</span>
                      </button>
                    );
                  })}
                </div>

                {/* Toggles + Download Now */}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-border/60">
                  <div className="flex flex-wrap items-center gap-4">
                    <label className="inline-flex items-center gap-2 text-[12px] text-ink cursor-pointer">
                      <ToggleSwitch
                        checked={embedChapters}
                        onChange={(v) => {
                          setEmbedChapters(v);
                          onUpdateSettings({ embedChapters: v }).catch(() => {});
                        }}
                        size="sm"
                        tone="accent"
                        label="Embed Chapters"
                      />
                      <span>Embed Chapters</span>
                    </label>
                    <label className="inline-flex items-center gap-2 text-[12px] text-ink cursor-pointer">
                      <ToggleSwitch
                        checked={removeSponsors}
                        onChange={(v) => {
                          setRemoveSponsors(v);
                          onUpdateSettings({ removeSponsors: v }).catch(() => {});
                        }}
                        size="sm"
                        tone="accent"
                        label="Remove Sponsors"
                      />
                      <span>Remove Sponsors</span>
                    </label>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() =>
                        setPreviewTarget({
                          title: analyzedMedia.title,
                          url: analyzedMedia.url,
                          duration: analyzedMedia.duration,
                          thumbnail: analyzedMedia.thumbnail,
                          videoId: analyzedMedia.videoId,
                          previewUrl: analyzedMedia.previewUrl,
                        })
                      }
                      className="ob-btn-ghost h-9 px-3 inline-flex items-center gap-1.5 text-[12px]"
                    >
                      <Play className="w-3.5 h-3.5 text-primary" />
                      <span>Preview</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleStartDownload}
                      disabled={startingDownload}
                      className="ob-btn-accent h-9 px-4 inline-flex items-center gap-2 text-[12.5px] shrink-0"
                    >
                      {startingDownload ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Download className="w-3.5 h-3.5" />
                      )}
                      <span>Download Now</span>
                    </button>
                  </div>
                </div>
              </>
            ) : (
              <div className="flex-1 flex flex-col justify-between gap-4">
                <div className="flex items-start gap-3.5 py-2">
                  <div className="w-12 h-12 rounded-xl bg-elevated border border-border flex items-center justify-center shrink-0">
                    <Globe className="w-5 h-5 text-subtle" />
                  </div>
                  <div className="space-y-1">
                    <h3 className="text-[14px] font-semibold text-ink">
                      No media analyzed yet
                    </h3>
                    <p className="text-[12px] text-muted leading-relaxed">
                      Paste a video, audio, or playlist URL above and click{' '}
                      <span className="text-ink font-medium">Analyze</span> to inspect available
                      formats, resolutions, codecs, and subtitles locally.
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap gap-1.5 opacity-60">
                  {FORMAT_PRESETS.map((preset) => (
                    <span
                      key={preset.id}
                      className="px-2.5 py-1 rounded-md text-[11px] font-medium bg-elevated border border-border text-muted"
                    >
                      {preset.label}
                    </span>
                  ))}
                </div>

                <div className="flex items-center justify-between gap-2 pt-2 border-t border-border/60">
                  <div className="flex items-center gap-4 text-[11.5px] text-subtle">
                    <span>Chapters &amp; SponsorBlock ready</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigate('downloader')}
                    className="ob-btn-ghost px-3 py-1.5 text-[11.5px] font-medium inline-flex items-center gap-1.5"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Open Downloader
                  </button>
                </div>
              </div>
            )}
          </div>
        </section>

        {/* Right: Quick Offline Tools (2x2 Grid) */}
        <section className="xl:col-span-6 space-y-2.5">
          <div className="flex items-center justify-between px-0.5">
            <h2 className="text-[14.5px] font-semibold text-ink">Quick Offline Tools</h2>
            <button
              type="button"
              onClick={() => ctx?.openCommandPalette()}
              className="text-[11.5px] text-subtle hover:text-primary transition-colors tabular-nums"
            >
              4 of {TOOL_COUNT} tools
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {QUICK_TOOLS.map((tool) => {
              const Icon = tool.icon;
              return (
                <button
                  key={tool.title}
                  type="button"
                  onClick={() => onNavigate(tool.route, tool.subTool)}
                  className="group ob-card p-4 text-left hover:border-primary/50 hover:bg-elevated/70 transition-all flex flex-col justify-between gap-3 min-h-[108px]"
                >
                  <div className="flex items-start gap-3">
                    <div
                      className={`w-9 h-9 rounded-lg border flex items-center justify-center shrink-0 ${tool.toneClass}`}
                    >
                      <Icon className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <h3 className="text-[13.5px] font-semibold text-ink group-hover:text-primary transition-colors truncate">
                        {tool.title}
                      </h3>
                      <p className="text-[11.5px] text-muted mt-0.5 leading-snug line-clamp-2">
                        {tool.description}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 pl-12">
                    {tool.tags.map((tag) => (
                      <span
                        key={tag}
                        className="px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-elevated border border-border text-subtle"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Quick Jump Strip: Network/QR, Dev, Security, All Tools */}
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            <button
              type="button"
              onClick={() => onNavigate('network')}
              className="px-2.5 py-1.5 rounded-lg bg-surface border border-border hover:border-border-strong text-[11.5px] font-medium text-muted hover:text-ink inline-flex items-center gap-1.5 transition-colors"
            >
              <Wifi className="w-3.5 h-3.5 text-info" />
              Network &amp; QR
            </button>
            <button
              type="button"
              onClick={() => onNavigate('dev')}
              className="px-2.5 py-1.5 rounded-lg bg-surface border border-border hover:border-border-strong text-[11.5px] font-medium text-muted hover:text-ink inline-flex items-center gap-1.5 transition-colors"
            >
              <Terminal className="w-3.5 h-3.5 text-primary" />
              Dev Tools
            </button>
            <button
              type="button"
              onClick={() => onNavigate('security')}
              className="px-2.5 py-1.5 rounded-lg bg-surface border border-border hover:border-border-strong text-[11.5px] font-medium text-muted hover:text-ink inline-flex items-center gap-1.5 transition-colors"
            >
              <Shield className="w-3.5 h-3.5 text-accent" />
              Security
            </button>
            <button
              type="button"
              onClick={() => ctx?.openCommandPalette()}
              className="ml-auto px-2.5 py-1.5 rounded-lg bg-primary-soft border border-primary/35 hover:border-primary/60 text-[11.5px] font-medium text-primary inline-flex items-center gap-1.5 transition-colors"
            >
              <Search className="w-3 h-3" />
              Browse all {TOOL_COUNT} tools
            </button>
          </div>
        </section>
      </div>

      {/* BOTTOM: Downloads & Conversions Queue */}
      <section className="ob-card overflow-hidden">
        <div className="px-4 py-3 border-b border-border flex flex-wrap items-center justify-between gap-2 bg-elevated/30">
          <div className="flex items-center gap-2.5">
            <h2 className="text-[14px] font-semibold text-ink">
              Downloads &amp; Conversions Queue
            </h2>
          </div>
          <div className="flex items-center gap-3 text-[11.5px] text-muted tabular-nums">
            <span>
              Active Tasks ({activeTaskCount})
              {queue && queue.totalSpeedBytesPerSec > 0
                ? ` · Total Speed: ${formatSpeed(queue.totalSpeedBytesPerSec)}`
                : ''}
            </span>
            <button
              type="button"
              onClick={() => onNavigate('queue')}
              className="text-primary hover:underline font-medium"
            >
              View Queue
            </button>
          </div>
        </div>

        <div className="divide-y divide-border/70">
          {queueJobs.length === 0 ? (
            <div className="px-4 py-6 text-center text-xs text-subtle">
              No active downloads or conversions. Analyze a URL above or drop any file to begin.
            </div>
          ) : (
            queueJobs.map((job) => {
              const isActive =
                job.status === 'running' || job.status === 'pending' || job.status === 'paused';
              return (
                <div
                  key={job.id}
                  className="px-4 py-3 flex flex-wrap lg:flex-nowrap items-center gap-3 hover:bg-hover/35 transition-colors"
                >
                  {/* Icon + Title */}
                  <div className="flex items-center gap-2.5 min-w-0 flex-1 basis-[240px]">
                    {jobKindIcon(job.kind)}
                    <div className="min-w-0">
                      <div className="text-[12.5px] font-medium text-ink truncate" title={job.title}>
                        {job.title}
                      </div>
                      {job.error && (
                        <div className="text-[10.5px] text-danger truncate">{job.error}</div>
                      )}
                    </div>
                  </div>

                  {/* Format Pill */}
                  <span className="px-2 py-0.5 rounded bg-elevated border border-border text-[10.5px] font-mono text-muted shrink-0">
                    {job.formatLabel || job.engineLabel || job.kind.toUpperCase()}
                  </span>

                  {/* Progress Bar */}
                  <div className="w-36 sm:w-44 h-2 rounded-full bg-canvas overflow-hidden shrink-0">
                    <div
                      className="h-full rounded-full transition-all duration-200"
                      style={{
                        width: `${Math.min(100, Math.max(job.status === 'running' ? 3 : 0, job.progress))}%`,
                        background:
                          job.status === 'failed'
                            ? 'var(--danger)'
                            : job.status === 'completed'
                              ? 'var(--success)'
                              : 'linear-gradient(90deg, var(--primary), var(--accent))',
                      }}
                    />
                  </div>

                  {/* Percent */}
                  <span className="w-10 text-right text-[12px] font-semibold text-ink tabular-nums shrink-0">
                    {job.status === 'completed'
                      ? '100%'
                      : job.status === 'failed'
                        ? 'ERR'
                        : `${Math.round(job.progress)}%`}
                  </span>

                  {/* Speed */}
                  <span className="w-20 text-right text-[11.5px] text-muted tabular-nums shrink-0">
                    {job.speedLabel ||
                      (job.speedBytesPerSec ? formatSpeed(job.speedBytesPerSec) : '—')}
                  </span>

                  {/* Size / Status */}
                  <span className="w-32 text-right text-[11.5px] text-subtle truncate tabular-nums shrink-0 hidden sm:inline">
                    {job.totalBytes
                      ? `${formatBytes(job.downloadedBytes ?? 0)} / ${formatBytes(job.totalBytes)}`
                      : job.etaLabel || job.status}
                  </span>

                  {/* Controls */}
                  <div className="flex items-center gap-1 shrink-0">
                    {isActive && (
                      <>
                        <button
                          type="button"
                          onClick={() => toggleJobPause(job)}
                          className="p-1.5 rounded-md text-muted hover:text-ink hover:bg-elevated"
                          title={job.status === 'paused' ? 'Resume' : 'Pause'}
                        >
                          {job.status === 'paused' ? (
                            <Play className="w-3.5 h-3.5" />
                          ) : (
                            <Pause className="w-3.5 h-3.5" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => cancelJob(job)}
                          className="p-1.5 rounded-md text-muted hover:text-danger hover:bg-elevated"
                          title="Cancel"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => revealJob(job)}
                      disabled={!job.outputPath}
                      className="p-1.5 rounded-md text-muted hover:text-ink hover:bg-elevated disabled:opacity-35 disabled:cursor-not-allowed"
                      title="Open containing folder"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>

      <MediaPreviewModal target={previewTarget} onClose={() => setPreviewTarget(null)} />
    </div>
  );
};
