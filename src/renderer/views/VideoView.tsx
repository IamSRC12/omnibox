import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Captions,
  Film,
  FolderOpen,
  Gauge,
  Image as ImageIcon,
  Layers,
  Minimize2,
  Pause,
  Play,
  Plus,
  RectangleHorizontal,
  Repeat,
  RotateCcw,
  Scissors,
  SkipBack,
  SkipForward,
  Stamp,
  Trash2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { ViewProps } from '../App';
import type { VideoOpRequest } from '../../shared/ipc-schema';
import { formatBytes, formatDuration, getApi, hasElectronApi, toLocalMediaUrl } from '../lib/api';

type VideoTab = 'trim' | 'compress' | 'reframe' | 'subtitles' | 'speed' | 'watermark' | 'gif' | 'merge';

interface VideoProbeMeta {
  width?: number;
  height?: number;
  fps?: number;
  duration?: number;
  sizeBytes?: number;
  videoCodec?: string;
  audioCodec?: string;
  hasAudio?: boolean;
  hasSubtitles?: boolean;
  peaks?: number[];
}

const TABS: Array<{ id: VideoTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'trim', label: 'Trim & Cut', icon: Scissors },
  { id: 'compress', label: 'Compress', icon: Minimize2 },
  { id: 'reframe', label: 'Reframe 9:16', icon: RectangleHorizontal },
  { id: 'subtitles', label: 'Subtitles SRT', icon: Captions },
  { id: 'speed', label: 'Speed & Reverse', icon: Gauge },
  { id: 'watermark', label: 'Watermark', icon: Stamp },
  { id: 'gif', label: 'GIF Maker', icon: ImageIcon },
  { id: 'merge', label: 'Merge Clips', icon: Layers },
];

const ASPECT_OPTIONS: Array<{ id: '16:9' | '9:16' | '1:1' | '4:5'; label: string }> = [
  { id: '16:9', label: '16:9 Landscape' },
  { id: '9:16', label: '9:16 Vertical' },
  { id: '1:1', label: '1:1 Square' },
  { id: '4:5', label: '4:5 Portrait' },
];

function fmtTimePrecise(sec: number): string {
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${rem.toFixed(1).padStart(4, '0')}`;
}

function toFileUrl(p: string): string {
  return toLocalMediaUrl(p);
}

interface SubCue {
  start: number;
  end: number;
  text: string;
}

function parseSrtVtt(raw: string): SubCue[] {
  const cues: SubCue[] = [];
  const toSec = (ts: string): number => {
    const cleaned = ts.trim().replace(',', '.');
    const parts = cleaned.split(':').map(Number);
    if (parts.some((n) => Number.isNaN(n))) return 0;
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    return parts[0] || 0;
  };
  const blocks = raw.replace(/\r\n/g, '\n').split(/\n\n+/);
  for (const b of blocks) {
    const lines = b.split('\n').map((l) => l.trim()).filter(Boolean);
    const timeIdx = lines.findIndex((l) => l.includes('-->'));
    if (timeIdx < 0) continue;
    const [a, c] = lines[timeIdx].split('-->');
    if (!a || !c) continue;
    const text = lines.slice(timeIdx + 1).join('\n').replace(/<[^>]+>/g, '').trim();
    if (!text) continue;
    cues.push({ start: toSec(a), end: toSec(c.split(/\s+/)[0]), text });
  }
  return cues;
}

export const VideoView: React.FC<ViewProps> = ({ initialInput, subTool, onNavigate, engines, settings }) => {
  const [tab, setTab] = useState<VideoTab>(() => {
    if (subTool?.includes('compress')) return 'compress';
    if (subTool?.includes('gif')) return 'gif';
    if (subTool?.includes('sub')) return 'subtitles';
    if (subTool?.includes('merge')) return 'merge';
    return 'trim';
  });
  const [filePath, setFilePath] = useState('');
  const [meta, setMeta] = useState<VideoProbeMeta | null>(null);
  const [peaks, setPeaks] = useState<number[]>([]);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [loop, setLoop] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [trimStart, setTrimStart] = useState(0);
  const [trimEnd, setTrimEnd] = useState(60);
  const [aspectRatio, setAspectRatio] = useState<'16:9' | '9:16' | '1:1' | '4:5'>('16:9');
  const [reframeMode, setReframeMode] = useState<'crop' | 'pad'>('crop');
  const [speed, setSpeed] = useState(1);
  const [reverse, setReverse] = useState(false);
  const [codecChoice, setCodecChoice] = useState<'hevc-gpu' | 'h264-gpu' | 'h264-cpu' | 'hevc-cpu' | 'vp9' | 'copy'>('hevc-gpu');
  const [crf, setCrf] = useState(23);
  const [targetSizeMb, setTargetSizeMb] = useState(0);
  const [removeAudio, setRemoveAudio] = useState(false);
  const [hardcodeSubs, setHardcodeSubs] = useState(false);
  const [subPath, setSubPath] = useState('');
  const [wmText, setWmText] = useState('');
  const [wmPath, setWmPath] = useState('');
  const [wmPos, setWmPos] = useState<'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' | 'center'>('bottom-right');
  const [wmOpacity, setWmOpacity] = useState(0.8);
  const [gifFormat, setGifFormat] = useState<'gif' | 'webp'>('gif');
  const [gifWidth, setGifWidth] = useState(480);
  const [gifFps, setGifFps] = useState(15);
  const [mergeClips, setMergeClips] = useState<string[]>([]);
  const [previewOutput, setPreviewOutput] = useState(true);
  const [subCues, setSubCues] = useState<SubCue[]>([]);
  const [status, setStatus] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const timelineRef = useRef<HTMLDivElement | null>(null);
  const dragMode = useRef<'start' | 'end' | 'play' | null>(null);

  const duration = meta?.duration && meta.duration > 0 ? meta.duration : 60;

  const gpuName = useMemo(() => {
    const first = engines?.gpuEncoders?.find((g) => g.vendor !== 'cpu' && g.available);
    if (!first) return null;
    if (first.vendor === 'nvidia') return 'NVENC';
    if (first.vendor === 'intel') return 'QSV';
    if (first.vendor === 'amd') return 'AMF';
    if (first.vendor === 'apple') return 'VideoToolbox';
    return 'GPU';
  }, [engines]);

  const loadVideo = async (p: string) => {
    setFilePath(p);
    setStatus(null);
    if (!hasElectronApi()) return;
    const res = await getApi()
      .video.run({ operation: 'probe', inputPaths: [p] })
      .catch((err: unknown) => {
        setStatus({ type: 'err', text: err instanceof Error ? err.message : String(err) });
        return null;
      });
    if (res?.ok && res.meta) {
      const m = res.meta as VideoProbeMeta;
      setMeta(m);
      const d = m.duration && m.duration > 0 ? m.duration : 60;
      setTrimStart(0);
      setTrimEnd(d);
      setCurrentTime(0);
      setPeaks(Array.isArray(m.peaks) && m.peaks.length > 0 ? m.peaks : []);
    }
  };

  useEffect(() => {
    if (initialInput && !initialInput.startsWith('http')) {
      void loadVideo(initialInput);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialInput]);

  useEffect(() => {
    if (!settings?.useHardwareAccel) {
      setCodecChoice('h264-cpu');
    }
  }, [settings?.useHardwareAccel]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    try {
      v.playbackRate = previewOutput ? Math.max(0.25, Math.min(4, speed)) : 1;
    } catch {
      // ignore unsupported rate
    }
  }, [previewOutput, speed, filePath]);

  useEffect(() => {
    let cancelled = false;
    if (!subPath || !hasElectronApi()) {
      setSubCues([]);
      return;
    }
    getApi()
      .fs.readText(subPath)
      .then((txt) => {
        if (!cancelled) setSubCues(parseSrtVtt(txt));
      })
      .catch(() => {
        if (!cancelled) setSubCues([]);
      });
    return () => {
      cancelled = true;
    };
  }, [subPath]);

  const activeSubText = useMemo(() => {
    if (!previewOutput || subCues.length === 0) return '';
    const hit = subCues.find((c) => currentTime >= c.start && currentTime <= c.end);
    return hit?.text ?? '';
  }, [previewOutput, subCues, currentTime]);

  const handleOpenVideo = async () => {
    if (!hasElectronApi()) return;
    const picked = await getApi().dialog.openFile({
      title: 'Select video file',
      filters: [{ name: 'Video', extensions: ['mp4', 'mkv', 'mov', 'avi', 'webm', 'm4v', 'flv', 'wmv'] }],
    });
    if (picked) await loadVideo(picked);
  };

  const handleAddMergeClips = async () => {
    if (!hasElectronApi()) return;
    const picked = await getApi().dialog.openFiles({
      title: 'Select videos to merge',
      filters: [{ name: 'Video', extensions: ['mp4', 'mkv', 'mov', 'avi', 'webm', 'm4v'] }],
    });
    if (picked.length > 0) setMergeClips((prev) => [...prev, ...picked.filter((p) => !prev.includes(p))]);
  };

  const handlePickSubtitle = async () => {
    if (!hasElectronApi()) return;
    const p = await getApi().dialog.openFile({
      title: 'Select subtitle file',
      filters: [{ name: 'Subtitles', extensions: ['srt', 'ass', 'vtt'] }],
    });
    if (p) {
      setSubPath(p);
      setHardcodeSubs(true);
    }
  };

  const handlePickWatermark = async () => {
    if (!hasElectronApi()) return;
    const p = await getApi().dialog.openFile({
      title: 'Select watermark image',
      filters: [{ name: 'Images', extensions: ['png', 'webp', 'jpg', 'svg'] }],
    });
    if (p) setWmPath(p);
  };

  const updatePointerTime = (clientX: number) => {
    const el = timelineRef.current;
    if (!el || !duration) return;
    const rect = el.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const sec = ratio * duration;
    if (dragMode.current === 'start') {
      setTrimStart(Math.min(sec, Math.max(0, trimEnd - 0.5)));
    } else if (dragMode.current === 'end') {
      setTrimEnd(Math.max(sec, Math.min(duration, trimStart + 0.5)));
    } else if (dragMode.current === 'play') {
      setCurrentTime(sec);
      if (videoRef.current) videoRef.current.currentTime = sec;
    }
  };

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      if (!dragMode.current) return;
      updatePointerTime(e.clientX);
    };
    const onUp = () => {
      dragMode.current = null;
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    // updatePointerTime reads trimStart/trimEnd/duration from closure.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trimStart, trimEnd, duration]);

  const togglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      if (previewOutput && trimEnd > trimStart && (trimStart > 0.1 || trimEnd < duration - 0.1)) {
        if (v.currentTime < trimStart || v.currentTime >= trimEnd - 0.1) {
          v.currentTime = trimStart;
          setCurrentTime(trimStart);
        }
      }
      v.playbackRate = previewOutput ? Math.max(0.25, Math.min(4, speed)) : 1;
      void v.play().catch(() => {});
      setPlaying(true);
    } else {
      v.pause();
      setPlaying(false);
    }
  };

  const handleExport = async () => {
    if (!hasElectronApi()) return;
    if (tab === 'merge') {
      if (mergeClips.length < 2) {
        setStatus({ type: 'err', text: 'Add at least 2 video clips to merge.' });
        return;
      }
      setBusy(true);
      try {
        const res = await getApi().video.run({
          operation: 'concat',
          inputPaths: mergeClips,
          format: 'mp4',
          useGpu: codecChoice.endsWith('-gpu'),
          crf,
        });
        setStatus(res.ok ? { type: 'ok', text: res.message || 'Merge queued.' } : { type: 'err', text: res.error || 'Failed.' });
      } catch (err) {
        setStatus({ type: 'err', text: err instanceof Error ? err.message : 'Merge failed.' });
      } finally {
        setBusy(false);
      }
      return;
    }

    if (!filePath) {
      setStatus({ type: 'err', text: 'Open a video file first.' });
      return;
    }

    const codecMap: Record<typeof codecChoice, { codec: VideoOpRequest['codec']; useGpu: boolean; format: string }> = {
      'hevc-gpu': { codec: 'hevc', useGpu: true, format: 'mp4' },
      'h264-gpu': { codec: 'h264', useGpu: true, format: 'mp4' },
      'h264-cpu': { codec: 'h264', useGpu: false, format: 'mp4' },
      'hevc-cpu': { codec: 'hevc', useGpu: false, format: 'mp4' },
      vp9: { codec: 'vp9', useGpu: false, format: 'webm' },
      copy: { codec: 'copy', useGpu: false, format: 'mp4' },
    };
    const enc = codecMap[codecChoice];

    let op: VideoOpRequest['operation'] = 'trim';
    if (tab === 'compress') op = 'compress';
    else if (tab === 'reframe') op = 'resize';
    else if (tab === 'subtitles') op = 'burn-subtitles';
    else if (tab === 'speed') op = reverse ? 'reverse' : 'speed';
    else if (tab === 'watermark') op = 'watermark';
    else if (tab === 'gif') op = 'to-gif';

    const payload = {
      operation: op,
      inputPaths: [filePath],
      format: enc.format,
      codec: enc.codec,
      useGpu: enc.useGpu,
      crf,
      targetSizeMb: tab === 'compress' && targetSizeMb > 0 ? targetSizeMb : undefined,
      startTime: fmtTimePrecise(trimStart),
      endTime: fmtTimePrecise(trimEnd),
      speed: tab === 'speed' ? speed : undefined,
      aspectRatio: tab === 'reframe' || aspectRatio !== '16:9' ? aspectRatio : undefined,
      reframeMode,
      subtitlePath: hardcodeSubs && subPath ? subPath : undefined,
      burnSubtitles: hardcodeSubs,
      watermarkPath: wmPath || undefined,
      watermarkText: wmText || undefined,
      watermarkPosition: wmPos,
      watermarkOpacity: wmOpacity,
      removeAudio,
      gifFormat,
      gifWidth,
      gifFps,
    } as VideoOpRequest;

    setBusy(true);
    try {
      const res = await getApi().video.run(payload);
      setStatus(res.ok ? { type: 'ok', text: res.message || 'Video job queued.' } : { type: 'err', text: res.error || 'Failed.' });
    } catch (err) {
      setStatus({ type: 'err', text: err instanceof Error ? err.message : 'Video export failed.' });
    } finally {
      setBusy(false);
    }
  };

  const handleExtractAudio = async () => {
    if (!filePath || !hasElectronApi()) return;
    try {
      const res = await getApi().video.run({ operation: 'extract-audio', inputPaths: [filePath], format: 'mp3' });
      setStatus(res.ok ? { type: 'ok', text: 'MP3 audio extraction queued.' } : { type: 'err', text: res.error || 'Failed.' });
    } catch (err) {
      setStatus({ type: 'err', text: err instanceof Error ? err.message : 'Audio extraction failed.' });
    }
  };

  const handleExtractSrt = async () => {
    if (!filePath || !hasElectronApi()) return;
    try {
      const res = await getApi().video.run({ operation: 'extract-subtitles', inputPaths: [filePath], format: 'srt' });
      setStatus(res.ok ? { type: 'ok', text: 'SRT subtitle extraction queued.' } : { type: 'err', text: res.error || 'Failed.' });
    } catch (err) {
      setStatus({ type: 'err', text: err instanceof Error ? err.message : 'Subtitle extraction failed.' });
    }
  };

  const startPct = (trimStart / duration) * 100;
  const endPct = (trimEnd / duration) * 100;
  const playPct = (currentTime / duration) * 100;
  const selDur = Math.max(0, trimEnd - trimStart);
  const estSizeMb = meta?.sizeBytes
    ? ((meta.sizeBytes / (1024 * 1024)) * (selDur / duration) * (crf >= 28 ? 0.28 : crf >= 23 ? 0.45 : 0.72)).toFixed(1)
    : null;

  const fallbackPeaks = useMemo(
    () => Array.from({ length: 120 }, (_, i) => 0.18 + 0.55 * Math.abs(Math.sin(i * 0.21) * Math.cos(i * 0.07))),
    [],
  );
  const displayPeaks = peaks.length > 0 ? peaks : fallbackPeaks;

  return (
    <div className="d-pad max-w-[1440px] mx-auto space-y-3.5">
      {/* Top Tool Tabs */}
      <div className="flex flex-wrap items-center gap-1.5 p-1.5 rounded-xl bg-surface border border-border">
        {TABS.map((t) => {
          const Icon = t.icon;
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                active
                  ? 'bg-primary text-white shadow-sm'
                  : 'text-muted hover:text-ink hover:bg-hover'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {t.label}
            </button>
          );
        })}
      </div>

      {/* Main Split Layout */}
      <div className="grid grid-cols-1 xl:grid-cols-[1fr_320px] gap-4 items-start">
        <div className="space-y-3.5 min-w-0">
          {/* Preview Card */}
          <section className="ob-card overflow-hidden">
            <div className="px-4 py-2.5 border-b border-border flex items-center justify-between gap-3">
              <div className="text-xs text-muted truncate tabular-nums">
                {filePath ? (
                  <>
                    <span className="text-ink font-medium">{filePath.split(/[\\/]/).pop()}</span>
                    {meta && (
                      <span>
                        {' '}· {meta.width ?? '?'} × {meta.height ?? '?'} · {meta.fps ? `${meta.fps} fps · ` : ''}
                        {formatDuration(meta.duration)} · {formatBytes(meta.sizeBytes)}
                      </span>
                    )}
                  </>
                ) : (
                  'Open a video file to inspect metadata, waveform peaks, and trim visually'
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setPreviewOutput((v) => !v)}
                  className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border transition-colors ${
                    previewOutput
                      ? 'bg-primary-soft border-primary text-primary'
                      : 'bg-canvas border-border text-muted hover:text-ink'
                  }`}
                  title="Toggle live WYSIWYG output preview (speed, trim, reframe, watermark, subtitles, mute)"
                >
                  {previewOutput ? 'Output Preview: ON' : 'Original'}
                </button>
                <button type="button" onClick={handleOpenVideo} className="ob-btn-ghost px-3 py-1 text-xs flex items-center gap-1.5">
                  <FolderOpen className="w-3.5 h-3.5" />
                  Open Video
                </button>
              </div>
            </div>

            {tab === 'merge' ? (
              <div className="p-5 space-y-3 min-h-[260px]">
                <div className="flex items-center justify-between">
                  <div className="text-sm font-medium text-ink">Merge Clips Queue ({mergeClips.length})</div>
                  <button type="button" onClick={handleAddMergeClips} className="ob-btn-primary px-3 py-1.5 text-xs flex items-center gap-1.5">
                    <Plus className="w-3.5 h-3.5" />
                    Add Clips
                  </button>
                </div>
                {mergeClips.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-border-strong py-16 text-center text-xs text-subtle">
                    Add 2 or more videos to join seamlessly using FFmpeg concat demuxer.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {mergeClips.map((p, idx) => (
                      <div key={p} className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-elevated border border-border">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className="text-[11px] font-mono text-subtle w-5">{idx + 1}.</span>
                          <Film className="w-4 h-4 text-primary shrink-0" />
                          <span className="text-xs text-ink truncate">{p.split(/[\\/]/).pop()}</span>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => { void loadVideo(p); setTab('trim'); }}
                            className="p-1 rounded hover:bg-hover text-primary"
                            title="Preview clip"
                          >
                            <Play className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => setMergeClips((prev) => {
                              const next = [...prev];
                              [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                              return next;
                            })}
                            className="p-1 rounded hover:bg-hover text-muted disabled:opacity-30"
                          >
                            <ArrowUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === mergeClips.length - 1}
                            onClick={() => setMergeClips((prev) => {
                              const next = [...prev];
                              [next[idx + 1], next[idx]] = [next[idx], next[idx + 1]];
                              return next;
                            })}
                            className="p-1 rounded hover:bg-hover text-muted disabled:opacity-30"
                          >
                            <ArrowDown className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setMergeClips((prev) => prev.filter((_, i) => i !== idx))}
                            className="p-1 rounded hover:bg-hover text-subtle hover:text-danger"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <>
                <div className="relative bg-black/90 aspect-video max-h-[360px] w-full flex items-center justify-center overflow-hidden">
                  {filePath ? (
                    <div
                      className="relative flex items-center justify-center overflow-hidden bg-black transition-all duration-200"
                      style={
                        previewOutput && aspectRatio !== '16:9'
                          ? {
                              height: '94%',
                              aspectRatio:
                                aspectRatio === '9:16'
                                  ? '9 / 16'
                                  : aspectRatio === '1:1'
                                    ? '1 / 1'
                                    : '4 / 5',
                              boxShadow: '0 0 0 2px rgba(99,102,241,0.8), 0 0 0 9999px rgba(0,0,0,0.55)',
                              borderRadius: '6px',
                            }
                          : { width: '100%', height: '100%' }
                      }
                    >
                      <video
                        ref={videoRef}
                        src={toFileUrl(filePath)}
                        muted={muted || (previewOutput && removeAudio)}
                        loop={loop}
                        onTimeUpdate={(e) => {
                          const t = e.currentTarget.currentTime;
                          if (previewOutput && trimEnd > trimStart && (trimStart > 0.1 || trimEnd < duration - 0.1) && t >= trimEnd) {
                            if (loop) {
                              e.currentTarget.currentTime = trimStart;
                              setCurrentTime(trimStart);
                            } else {
                              e.currentTarget.pause();
                              setPlaying(false);
                              setCurrentTime(trimEnd);
                            }
                            return;
                          }
                          setCurrentTime(t);
                        }}
                        onPlay={() => setPlaying(true)}
                        onPause={() => setPlaying(false)}
                        className={`w-full h-full ${previewOutput && aspectRatio !== '16:9' && reframeMode === 'crop' ? 'object-cover' : 'object-contain'}`}
                      />

                      {/* Live Watermark Overlay */}
                      {previewOutput && (wmText.trim() || wmPath) && (
                        <div
                          className={`pointer-events-none absolute inset-0 flex p-3 ${
                            wmPos === 'top-left'
                              ? 'items-start justify-start'
                              : wmPos === 'top-right'
                                ? 'items-start justify-end'
                                : wmPos === 'bottom-left'
                                  ? 'items-end justify-start'
                                  : wmPos === 'center'
                                    ? 'items-center justify-center'
                                    : 'items-end justify-end'
                          }`}
                          style={{ opacity: wmOpacity }}
                        >
                          {wmPath ? (
                            <img src={toFileUrl(wmPath)} alt="Watermark" className="max-h-14 max-w-[35%] object-contain drop-shadow" />
                          ) : (
                            <span className="px-2 py-0.5 rounded bg-black/50 text-white text-xs font-semibold tracking-wide drop-shadow">
                              {wmText}
                            </span>
                          )}
                        </div>
                      )}

                      {/* Live Synced Subtitle Overlay */}
                      {activeSubText && (
                        <div className="pointer-events-none absolute bottom-3 left-3 right-3 flex justify-center">
                          <span className="px-2.5 py-1 rounded bg-black/75 text-white text-xs font-medium text-center whitespace-pre-line shadow">
                            {activeSubText}
                          </span>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="text-center space-y-2 text-subtle">
                      <Film className="w-10 h-10 mx-auto opacity-40" />
                      <div className="text-sm">No video loaded</div>
                      <button type="button" onClick={handleOpenVideo} className="ob-btn-primary px-4 py-1.5 text-xs">
                        Choose Video File
                      </button>
                    </div>
                  )}

                  {/* Active Output Preview Indicator Pills */}
                  {filePath && previewOutput && (
                    <div className="pointer-events-none absolute top-2.5 left-2.5 flex flex-wrap gap-1.5">
                      {aspectRatio !== '16:9' && (
                        <span className="px-2 py-0.5 rounded-full bg-primary/85 text-white text-[10px] font-semibold">
                          {aspectRatio} {reframeMode === 'crop' ? 'Crop' : 'Pad'} Preview
                        </span>
                      )}
                      {speed !== 1 && (
                        <span className="px-2 py-0.5 rounded-full bg-black/75 text-accent text-[10px] font-mono border border-accent/40">
                          {speed.toFixed(2)}x Speed
                        </span>
                      )}
                      {reverse && (
                        <span className="px-2 py-0.5 rounded-full bg-warning/90 text-black text-[10px] font-semibold">
                          Reversed on Export
                        </span>
                      )}
                      {removeAudio && (
                        <span className="px-2 py-0.5 rounded-full bg-danger/85 text-white text-[10px] font-semibold">
                          Audio Muted in Output
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {/* Transport Bar */}
                <div className="px-4 py-2.5 bg-elevated/60 border-t border-border flex items-center gap-3">
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => { if (videoRef.current) videoRef.current.currentTime = trimStart; setCurrentTime(trimStart); }}
                      className="p-1.5 rounded hover:bg-hover text-muted hover:text-ink"
                    >
                      <SkipBack className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={togglePlay}
                      className="p-1.5 rounded-md bg-primary text-white hover:bg-primary-hover"
                    >
                      {playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => { if (videoRef.current) videoRef.current.currentTime = trimEnd; setCurrentTime(trimEnd); }}
                      className="p-1.5 rounded hover:bg-hover text-muted hover:text-ink"
                    >
                      <SkipForward className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setLoop((l) => !l)}
                      className={`p-1.5 rounded hover:bg-hover ${loop ? 'text-primary' : 'text-muted'}`}
                    >
                      <Repeat className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <span className="text-[11px] font-mono text-ink tabular-nums w-14">{fmtTimePrecise(currentTime)}</span>
                  <input
                    type="range"
                    min={0}
                    max={duration}
                    step={0.1}
                    value={Math.min(duration, currentTime)}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      setCurrentTime(val);
                      if (videoRef.current) videoRef.current.currentTime = val;
                    }}
                    className="flex-1"
                  />
                  <span className="text-[11px] font-mono text-subtle tabular-nums w-14 text-right">{fmtTimePrecise(duration)}</span>
                  <button type="button" onClick={() => setMuted((m) => !m)} className="p-1.5 rounded hover:bg-hover text-muted">
                    {muted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </>
            )}
          </section>

          {/* Interactive Timeline with Real FFmpeg Waveform Peaks */}
          {tab !== 'merge' && (
            <section className="ob-card p-4 space-y-3">
              {/* Time Ruler */}
              <div className="flex justify-between text-[10px] font-mono text-subtle tabular-nums px-1">
                {[0, 0.2, 0.4, 0.6, 0.8, 1].map((frac) => (
                  <span key={frac}>{formatDuration(duration * frac)}</span>
                ))}
              </div>

              <div
                ref={timelineRef}
                onPointerDown={(e) => {
                  dragMode.current = 'play';
                  updatePointerTime(e.clientX);
                }}
                className="relative h-28 rounded-lg bg-canvas border border-border overflow-hidden select-none cursor-crosshair"
              >
                {/* Video track band */}
                <div className="h-12 border-b border-border flex items-end pb-1.5 px-2.5 bg-elevated/40">
                  <div className="flex items-center gap-1.5 text-[10px] text-subtle">
                    <Film className="w-3.5 h-3.5" />
                    <span>Video Track</span>
                  </div>
                </div>

                {/* Real Waveform Track */}
                <div className="h-16 relative px-0.5 flex items-center">
                  <svg viewBox={`0 0 ${displayPeaks.length * 4} 64`} preserveAspectRatio="none" className="w-full h-14">
                    {displayPeaks.map((pk, idx) => {
                      const h = Math.max(3, pk * 56);
                      const inRange = (idx / displayPeaks.length) * 100 >= startPct && (idx / displayPeaks.length) * 100 <= endPct;
                      return (
                        <rect
                          key={idx}
                          x={idx * 4 + 0.5}
                          y={32 - h / 2}
                          width={2.6}
                          height={h}
                          rx={1}
                          fill={inRange ? '#38bdf8' : 'var(--border-strong)'}
                          opacity={inRange ? 0.9 : 0.45}
                        />
                      );
                    })}
                  </svg>
                </div>

                {/* Selected trim purple/primary window */}
                <div
                  className="pointer-events-none absolute top-0 bottom-0 border-y-2 border-primary bg-primary/15"
                  style={{ left: `${startPct}%`, width: `${Math.max(1, endPct - startPct)}%` }}
                >
                  <div className="flex items-center justify-between px-2 pt-1 text-[10px] font-mono font-semibold text-white">
                    <span className="px-1.5 rounded bg-primary">{fmtTimePrecise(trimStart)}</span>
                    <span className="hidden sm:inline px-1.5 rounded bg-black/50">Selected Trim: {fmtTimePrecise(selDur)}</span>
                    <span className="px-1.5 rounded bg-primary">{fmtTimePrecise(trimEnd)}</span>
                  </div>
                </div>

                {/* Draggable IN Handle */}
                <div
                  onPointerDown={(e) => { e.stopPropagation(); dragMode.current = 'start'; }}
                  className="absolute top-0 bottom-0 w-3 -ml-1.5 bg-primary cursor-ew-resize flex items-center justify-center z-20"
                  style={{ left: `${startPct}%` }}
                  title="Drag In Point"
                >
                  <div className="w-0.5 h-6 bg-white/80 rounded-full" />
                </div>

                {/* Draggable OUT Handle */}
                <div
                  onPointerDown={(e) => { e.stopPropagation(); dragMode.current = 'end'; }}
                  className="absolute top-0 bottom-0 w-3 -ml-1.5 bg-primary cursor-ew-resize flex items-center justify-center z-20"
                  style={{ left: `${endPct}%` }}
                  title="Drag Out Point"
                >
                  <div className="w-0.5 h-6 bg-white/80 rounded-full" />
                </div>

                {/* Playhead line */}
                <div
                  className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-accent z-10"
                  style={{ left: `${playPct}%` }}
                />
              </div>

              {/* Contextual sub-controls below timeline */}
              {tab === 'subtitles' && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button type="button" onClick={handlePickSubtitle} className="ob-btn-ghost px-3 py-1.5 text-xs flex items-center gap-1.5">
                    <Captions className="w-3.5 h-3.5" />
                    {subPath ? subPath.split(/[\\/]/).pop() : 'Select SRT / ASS File'}
                  </button>
                  <button type="button" onClick={handleExtractSrt} disabled={!filePath} className="ob-btn-ghost px-3 py-1.5 text-xs">
                    Extract Embedded SRT
                  </button>
                </div>
              )}

              {tab === 'watermark' && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
                  <input
                    value={wmText}
                    onChange={(e) => setWmText(e.target.value)}
                    placeholder="Watermark text (e.g. @channel)"
                    className="ob-input h-8 px-2.5 text-xs"
                  />
                  <div className="flex items-center gap-2">
                    <button type="button" onClick={handlePickWatermark} className="ob-btn-ghost h-8 px-2.5 text-xs flex-1 truncate">
                      {wmPath ? wmPath.split(/[\\/]/).pop() : 'Or pick PNG logo'}
                    </button>
                    <select value={wmPos} onChange={(e) => setWmPos(e.target.value as typeof wmPos)} className="ob-input h-8 px-2 text-xs">
                      <option value="bottom-right">Bottom Right</option>
                      <option value="bottom-left">Bottom Left</option>
                      <option value="top-right">Top Right</option>
                      <option value="top-left">Top Left</option>
                      <option value="center">Center</option>
                    </select>
                  </div>
                  <div className="flex items-center gap-2 text-xs text-muted">
                    <span>Opacity</span>
                    <input type="range" min={0.1} max={1} step={0.05} value={wmOpacity} onChange={(e) => setWmOpacity(Number(e.target.value))} className="flex-1" />
                    <span className="font-mono w-8">{Math.round(wmOpacity * 100)}%</span>
                  </div>
                </div>
              )}

              {tab === 'gif' && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1 items-center">
                  <div className="grid grid-cols-2 p-0.5 rounded-lg bg-canvas border border-border">
                    {(['gif', 'webp'] as const).map((fmt) => (
                      <button
                        key={fmt}
                        type="button"
                        onClick={() => setGifFormat(fmt)}
                        className={`py-1 rounded text-xs font-medium uppercase ${gifFormat === fmt ? 'bg-primary text-white' : 'text-muted'}`}
                      >
                        {fmt}
                      </button>
                    ))}
                  </div>
                  <label className="flex items-center gap-2 text-xs text-muted">
                    Width
                    <input type="range" min={240} max={960} step={40} value={gifWidth} onChange={(e) => setGifWidth(Number(e.target.value))} className="flex-1" />
                    <span className="font-mono w-10">{gifWidth}px</span>
                  </label>
                  <label className="flex items-center gap-2 text-xs text-muted">
                    FPS
                    <input type="range" min={6} max={30} value={gifFps} onChange={(e) => setGifFps(Number(e.target.value))} className="flex-1" />
                    <span className="font-mono w-8">{gifFps}</span>
                  </label>
                </div>
              )}
            </section>
          )}
        </div>

        {/* Right Inspector */}
        <aside className="ob-card p-5 space-y-4">
          <div className="text-sm font-semibold text-ink">Trim &amp; Export Inspector</div>

          {/* Aspect Ratio */}
          <div className="space-y-1.5">
            <div className="text-xs text-muted">Aspect Ratio</div>
            <div className="grid grid-cols-2 gap-1.5">
              {ASPECT_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setAspectRatio(opt.id)}
                  className={`py-2 px-2 rounded-lg text-xs font-medium border transition-colors ${
                    aspectRatio === opt.id
                      ? 'bg-primary border-primary text-white'
                      : 'bg-canvas border-border text-muted hover:text-ink hover:border-border-strong'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            {tab === 'reframe' && (
              <div className="grid grid-cols-2 gap-1 p-0.5 rounded-lg bg-canvas border border-border mt-1">
                {(['crop', 'pad'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setReframeMode(m)}
                    className={`py-1 rounded text-[11px] font-medium capitalize ${reframeMode === m ? 'bg-elevated text-ink' : 'text-subtle'}`}
                  >
                    {m === 'crop' ? 'Smart Fill Crop' : 'Fit with Bars'}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Playback Speed */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="text-muted">Playback Speed</span>
              <span className="font-mono font-semibold text-ink tabular-nums">{speed.toFixed(2)}x</span>
            </div>
            <input type="range" min={0.25} max={4} step={0.25} value={speed} onChange={(e) => setSpeed(Number(e.target.value))} className="w-full" />
            <div className="flex justify-between text-[10px] text-subtle font-mono">
              <span>0.25x</span>
              <span>1.0x</span>
              <span>2.0x</span>
              <span>4.0x</span>
            </div>
            {tab === 'speed' && (
              <label className="flex items-center justify-between pt-1 cursor-pointer">
                <span className="text-xs text-muted flex items-center gap-1.5">
                  <RotateCcw className="w-3.5 h-3.5" /> Reverse Video &amp; Audio
                </span>
                <input type="checkbox" checked={reverse} onChange={(e) => setReverse(e.target.checked)} className="accent-primary" />
              </label>
            )}
          </div>

          {/* Video Codec */}
          <div className="space-y-1.5">
            <div className="text-xs text-muted">Video Codec</div>
            <select value={codecChoice} onChange={(e) => setCodecChoice(e.target.value as typeof codecChoice)} className="ob-input w-full h-9 px-2.5 text-xs">
              <option value="hevc-gpu">H.265 {gpuName ?? 'GPU'} (Recommended)</option>
              <option value="h264-gpu">H.264 {gpuName ?? 'GPU'}</option>
              <option value="h264-cpu">H.264 CPU (libx264)</option>
              <option value="hevc-cpu">H.265 CPU (libx265)</option>
              <option value="vp9">VP9 (WebM)</option>
              <option value="copy">Stream Copy (Lossless Fast)</option>
            </select>
            <div className="text-[11px] text-subtle">
              {codecChoice.endsWith('-gpu') && gpuName
                ? `Hardware Accelerated · ${gpuName} (CPU fallback)`
                : 'Deterministic Local FFmpeg Engine'}
            </div>
          </div>

          {/* Compress Controls */}
          {tab === 'compress' && (
            <div className="space-y-2 pt-1 border-t border-border">
              <div className="flex items-center justify-between text-xs">
                <span className="text-muted">CRF Quality</span>
                <span className="font-mono text-ink">{crf}</span>
              </div>
              <input type="range" min={16} max={36} value={crf} onChange={(e) => setCrf(Number(e.target.value))} className="w-full" />
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="text-muted">Target Size (MB)</span>
                <input
                  type="number"
                  min={0}
                  value={targetSizeMb}
                  onChange={(e) => setTargetSizeMb(Number(e.target.value) || 0)}
                  placeholder="0 = auto"
                  className="ob-input w-24 h-7 px-2 text-xs font-mono"
                />
              </div>
            </div>
          )}

          {/* Trim Range boxes */}
          <div className="space-y-1.5">
            <div className="text-xs text-muted">Trim Range</div>
            <div className="grid grid-cols-3 gap-2">
              <div className="rounded-lg bg-canvas border border-border px-2 py-1.5 text-center">
                <div className="text-[10px] text-subtle">Start</div>
                <div className="text-xs font-mono text-ink tabular-nums">{fmtTimePrecise(trimStart)}</div>
              </div>
              <div className="rounded-lg bg-canvas border border-border px-2 py-1.5 text-center">
                <div className="text-[10px] text-subtle">End</div>
                <div className="text-xs font-mono text-ink tabular-nums">{fmtTimePrecise(trimEnd)}</div>
              </div>
              <div className="rounded-lg bg-canvas border border-border px-2 py-1.5 text-center">
                <div className="text-[10px] text-subtle">Duration</div>
                <div className="text-xs font-mono text-accent tabular-nums">{fmtTimePrecise(selDur)}</div>
              </div>
            </div>
          </div>

          {/* Audio & Subtitles Toggles */}
          <div className="space-y-2.5 pt-1 border-t border-border">
            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={handleExtractAudio}
                disabled={!filePath}
                className="text-xs text-primary hover:underline disabled:opacity-40"
              >
                Extract MP3
              </button>
              <label className="flex items-center gap-2 cursor-pointer text-xs text-muted">
                Mute
                <input type="checkbox" checked={removeAudio} onChange={(e) => setRemoveAudio(e.target.checked)} className="accent-accent" />
              </label>
            </div>
            <label className="flex items-center justify-between cursor-pointer">
              <span className="text-xs text-ink">Hardcode SRT Subtitles</span>
              <input type="checkbox" checked={hardcodeSubs} onChange={(e) => setHardcodeSubs(e.target.checked)} className="accent-accent" />
            </label>
          </div>

          {status && (
            <div className={`rounded-lg px-3 py-2 text-xs border ${status.type === 'ok' ? 'bg-accent-soft border-accent/30 text-accent' : 'bg-danger/10 border-danger/30 text-danger'}`}>
              <div>{status.text}</div>
              {status.type === 'ok' && (
                <button type="button" onClick={() => onNavigate('queue')} className="mt-1 underline font-semibold">
                  Open Queue
                </button>
              )}
            </div>
          )}

          <div className="space-y-1.5 pt-1">
            <button
              type="button"
              disabled={busy}
              onClick={handleExport}
              className="ob-btn-accent w-full py-2.5 text-sm flex items-center justify-center gap-2 disabled:opacity-50"
            >
              Export {tab === 'gif' ? gifFormat.toUpperCase() : tab === 'merge' ? 'Merged Video' : 'Video'}
            </button>
            <div className="text-[11px] text-center text-subtle tabular-nums">
              Local Render · Offline{estSizeMb ? ` · Est. ~${estSizeMb} MB` : ''}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
};
