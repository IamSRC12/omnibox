import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Cpu,
  FileText,
  Film,
  FolderArchive,
  FolderOpen,
  Image as ImageIcon,
  Music,
  Plus,
  RefreshCw,
  Sliders,
  Trash2,
  X,
} from 'lucide-react';
import type { ViewProps } from '../App';
import { formatBytes, getApi, hasElectronApi } from '../lib/api';

type FormatCategory = 'all' | 'video' | 'audio' | 'image' | 'document' | 'data' | 'archive';

interface QueuedConvertFile {
  id: string;
  path: string;
  name: string;
  ext: string;
  category: Exclude<FormatCategory, 'all'>;
  sizeBytes: number;
  metaLabel: string;
  targetFormat: string;
  preset?: string;
}

const VIDEO_EXTS = new Set(['mp4', 'mkv', 'mov', 'avi', 'webm', 'flv', 'wmv', 'm4v', 'ts', 'mts', 'mpg', 'mpeg', '3gp']);
const AUDIO_EXTS = new Set(['mp3', 'flac', 'wav', 'm4a', 'aac', 'ogg', 'opus', 'wma', 'aiff', 'alac', 'm4r']);
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'avif', 'tiff', 'tif', 'gif', 'bmp', 'heic', 'heif', 'ico']);
const DOC_EXTS = new Set(['docx', 'doc', 'xlsx', 'xls', 'pptx', 'ppt', 'odt', 'ods', 'odp', 'rtf', 'pdf']);
const DATA_EXTS = new Set(['json', 'yaml', 'yml', 'csv', 'tsv', 'xml', 'txt', 'md', 'markdown', 'html', 'htm']);
const ARCHIVE_EXTS = new Set(['zip', '7z', 'tar', 'gz', 'tgz', 'rar', 'bz2', 'xz']);

const TARGET_OPTIONS: Record<Exclude<FormatCategory, 'all'>, Array<{ value: string; label: string; preset?: string; estFactor: number }>> = {
  video: [
    { value: 'mp4', label: 'MP4 (H.265)', preset: 'hevc', estFactor: 0.36 },
    { value: 'mp4-h264', label: 'MP4 (H.264)', preset: 'h264', estFactor: 0.58 },
    { value: 'mkv', label: 'MKV (H.265)', preset: 'hevc', estFactor: 0.38 },
    { value: 'webm', label: 'WebM (VP9)', preset: 'vp9', estFactor: 0.42 },
    { value: 'mov', label: 'MOV (H.264)', preset: 'h264', estFactor: 0.65 },
    { value: 'av1', label: 'MP4 (AV1)', preset: 'av1', estFactor: 0.30 },
    { value: 'mp3', label: 'MP3 320k (Audio)', estFactor: 0.08 },
    { value: 'gif', label: 'Animated GIF', estFactor: 0.45 },
  ],
  audio: [
    { value: 'mp3', label: 'MP3 320k', estFactor: 0.22 },
    { value: 'flac', label: 'FLAC Lossless', estFactor: 0.62 },
    { value: 'wav', label: 'WAV PCM', estFactor: 1.45 },
    { value: 'opus', label: 'OPUS 160k', estFactor: 0.14 },
    { value: 'm4a', label: 'M4A (AAC)', estFactor: 0.20 },
    { value: 'ogg', label: 'OGG Vorbis', estFactor: 0.21 },
  ],
  image: [
    { value: 'webp', label: 'WEBP', estFactor: 0.28 },
    { value: 'avif', label: 'AVIF', estFactor: 0.20 },
    { value: 'jpg', label: 'JPG', estFactor: 0.38 },
    { value: 'png', label: 'PNG', estFactor: 0.88 },
    { value: 'tiff', label: 'TIFF', estFactor: 1.2 },
    { value: 'gif', label: 'GIF', estFactor: 0.72 },
    { value: 'bmp', label: 'BMP', estFactor: 2.1 },
    { value: 'ico', label: 'ICO Icon', estFactor: 0.12 },
  ],
  document: [
    { value: 'pdf', label: 'PDF', estFactor: 0.85 },
    { value: 'txt', label: 'TXT', estFactor: 0.15 },
    { value: 'html', label: 'HTML', estFactor: 0.32 },
  ],
  data: [
    { value: 'json', label: 'JSON', estFactor: 1.05 },
    { value: 'yaml', label: 'YAML', estFactor: 0.82 },
    { value: 'csv', label: 'CSV', estFactor: 0.68 },
    { value: 'tsv', label: 'TSV', estFactor: 0.68 },
    { value: 'xml', label: 'XML', estFactor: 1.28 },
    { value: 'html', label: 'HTML', estFactor: 1.15 },
    { value: 'txt', label: 'TXT', estFactor: 0.75 },
  ],
  archive: [
    { value: '7z', label: '7Z (Ultra)', estFactor: 0.68 },
    { value: 'zip', label: 'ZIP', estFactor: 0.82 },
    { value: 'tar', label: 'TAR', estFactor: 1.0 },
  ],
};

function detectCategory(ext: string): Exclude<FormatCategory, 'all'> {
  const e = ext.toLowerCase();
  if (VIDEO_EXTS.has(e)) return 'video';
  if (AUDIO_EXTS.has(e)) return 'audio';
  if (IMAGE_EXTS.has(e)) return 'image';
  if (DATA_EXTS.has(e)) return 'data';
  if (ARCHIVE_EXTS.has(e)) return 'archive';
  if (DOC_EXTS.has(e)) return 'document';
  return 'document';
}

function defaultTarget(cat: Exclude<FormatCategory, 'all'>, ext: string): { value: string; preset?: string } {
  if (cat === 'video') return { value: 'mp4', preset: 'hevc' };
  if (cat === 'audio') return { value: ext === 'mp3' ? 'flac' : 'mp3' };
  if (cat === 'image') return { value: ext === 'webp' ? 'png' : 'webp' };
  if (cat === 'data') return { value: ext === 'json' ? 'yaml' : 'json' };
  if (cat === 'archive') return { value: ext === 'zip' ? '7z' : 'zip' };
  return { value: 'pdf' };
}

function CategoryIcon({ cat }: { cat: Exclude<FormatCategory, 'all'> }) {
  const cls = 'w-4 h-4 text-muted';
  switch (cat) {
    case 'video': return <Film className={cls} />;
    case 'audio': return <Music className={cls} />;
    case 'image': return <ImageIcon className={cls} />;
    case 'archive': return <FolderArchive className={cls} />;
    default: return <FileText className={cls} />;
  }
}

const FILTER_PILLS: Array<{ id: FormatCategory; label: string }> = [
  { id: 'all', label: 'All Formats' },
  { id: 'video', label: 'Video' },
  { id: 'audio', label: 'Audio' },
  { id: 'image', label: 'Image' },
  { id: 'document', label: 'Document' },
  { id: 'data', label: 'Data' },
  { id: 'archive', label: 'Archive' },
];

export const ConverterView: React.FC<ViewProps> = ({ initialInput, onNavigate, settings, engines }) => {
  const [files, setFiles] = useState<QueuedConvertFile[]>([]);
  const [filter, setFilter] = useState<FormatCategory>('all');
  const [quality, setQuality] = useState(90);
  const [mode, setMode] = useState<'balanced' | 'max'>('balanced');
  const [stripMetadata, setStripMetadata] = useState(true);
  const [useGpu, setUseGpu] = useState(settings?.useHardwareAccel ?? true);
  const [outputDir, setOutputDir] = useState(settings?.downloadDir ? `${settings.downloadDir}\\Converted` : '');
  const [isDragging, setIsDragging] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const gpuVendor = useMemo(() => {
    const first = engines?.gpuEncoders?.find((g) => g.vendor !== 'cpu' && g.available);
    if (!first) return null;
    if (first.vendor === 'nvidia') return 'NVENC';
    if (first.vendor === 'intel') return 'QSV';
    if (first.vendor === 'amd') return 'AMF';
    if (first.vendor === 'apple') return 'VideoToolbox';
    return 'GPU';
  }, [engines]);

  const addPaths = useCallback(async (paths: string[]) => {
    const unique = paths.filter(Boolean);
    if (unique.length === 0) return;

    const entries: QueuedConvertFile[] = [];
    for (const p of unique) {
      const name = p.split(/[\\/]/).pop() || p;
      const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
      const cat = detectCategory(ext);
      const def = defaultTarget(cat, ext);
      let sizeBytes = 0;
      let metaLabel = ext.toUpperCase() || 'FILE';

      if (hasElectronApi()) {
        try {
          const stat = await getApi().fs.stat(p);
          if (stat && stat.isDir) {
            const kids = await getApi().fs.listDir(p);
            const childPaths = kids.filter((k) => k.isFile).map((k) => k.path);
            if (childPaths.length > 0) await addPaths(childPaths);
            continue;
          }
          sizeBytes = stat?.sizeBytes ?? 0;
          if (cat === 'video' || cat === 'audio' || cat === 'image') {
            const probe = (await getApi().media.probe(p)) as {
              width?: number;
              height?: number;
              sampleRate?: number;
              duration?: number;
            };
            const parts: string[] = [ext.toUpperCase()];
            if (probe?.width && probe?.height) parts.push(`${probe.width}x${probe.height}`);
            if (probe?.sampleRate) parts.push(`${Math.round(probe.sampleRate / 1000)}kHz`);
            if (sizeBytes > 0) parts.push(formatBytes(sizeBytes));
            metaLabel = parts.join(' · ');
          } else {
            metaLabel = `${ext.toUpperCase()}${sizeBytes > 0 ? ` · ${formatBytes(sizeBytes)}` : ''}`;
          }
        } catch {
          metaLabel = ext.toUpperCase();
        }
      }

      entries.push({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        path: p,
        name,
        ext,
        category: cat,
        sizeBytes,
        metaLabel,
        targetFormat: def.value,
        preset: def.preset,
      });
    }

    if (entries.length > 0) {
      // Dedupe inside the updater so overlapping addPaths calls (drop +
      // browse, effect + manual) cannot append duplicates based on a
      // stale `files` snapshot captured before the awaits above.
      setFiles((prev) => [...prev, ...entries.filter((e) => !prev.some((f) => f.path === e.path))]);
      setStatusMsg(null);
    }
  }, []);

  useEffect(() => {
    if (initialInput && !initialInput.startsWith('http')) {
      void addPaths([initialInput]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialInput]);

  const handleBrowseFiles = async () => {
    if (!hasElectronApi()) return;
    const picked = await getApi().dialog.openFiles({ title: 'Select files to convert' });
    if (picked.length > 0) await addPaths(picked);
  };

  const handleBrowseFolder = async () => {
    if (!hasElectronApi()) return;
    const folder = await getApi().dialog.openFolder({ title: 'Add folder contents to converter' });
    if (folder) await addPaths([folder]);
  };

  const handlePickOutDir = async () => {
    if (!hasElectronApi()) return;
    const dir = await getApi().dialog.openFolder({ title: 'Choose output directory' });
    if (dir) setOutputDir(dir);
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const list = Array.from(e.dataTransfer.files);
    const paths = list
      .map(
        (f) =>
          window.omnibox?.fs?.getPathForFile?.(f) || (f as File & { path?: string }).path,
      )
      .filter((p): p is string => Boolean(p));
    if (paths.length > 0) {
      await addPaths(paths);
    } else if (list.length > 0) {
      setStatusMsg({ type: 'err', text: 'Use "Add Files" button to grant absolute disk paths in this runtime.' });
    }
  };

  const estimateSavings = (f: QueuedConvertFile): number => {
    const opts = TARGET_OPTIONS[f.category];
    const match = opts.find((o) => o.value === f.targetFormat);
    const base = match?.estFactor ?? 0.8;
    const qAdj = 0.55 + (quality / 100) * 0.55;
    const modeAdj = mode === 'max' ? 0.82 : 1.0;
    const ratio = base * qAdj * modeAdj;
    return Math.round((1 - ratio) * 100);
  };

  const handleConvertAll = async () => {
    if (files.length === 0 || !hasElectronApi()) return;
    setBusy(true);
    setStatusMsg(null);
    let queued = 0;
    const errors: string[] = [];
    const effectiveQuality = mode === 'max' ? Math.max(25, quality - 18) : quality;

    try {
      for (const f of files) {
        const normalizedTarget = f.targetFormat === 'mp4-h264' || f.targetFormat === 'av1' ? 'mp4' : f.targetFormat;
        try {
          const res = await getApi().converter.run({
            inputPaths: [f.path],
            targetFormat: normalizedTarget,
            outputDir: outputDir || undefined,
            category: f.category,
            quality: effectiveQuality,
            preset: f.preset,
            useGpu,
            preserveMetadata: !stripMetadata,
          });
          if (res.ok) queued++;
          else errors.push(res.error || f.name);
        } catch (err) {
          errors.push(`${f.name}: ${err instanceof Error ? err.message : 'failed to queue'}`);
        }
      }
    } finally {
      setBusy(false);
    }
    if (errors.length > 0) {
      setStatusMsg({ type: 'err', text: `Queued ${queued}. Failed: ${errors.join('; ')}` });
    } else {
      setStatusMsg({ type: 'ok', text: `Queued ${queued} file${queued === 1 ? '' : 's'} for local conversion.` });
    }
  };

  const visibleFiles = filter === 'all' ? files : files.filter((f) => f.category === filter);
  const totalBytes = files.reduce((acc, f) => acc + f.sizeBytes, 0);
  const estSeconds = Math.max(2, Math.round((totalBytes / (1024 * 1024 * (useGpu ? 40 : 12))) || files.length * 4));

  return (
    <div className="d-pad max-w-[1440px] mx-auto space-y-4">
      {/* Category Pills */}
      <div className="flex flex-wrap items-center gap-2">
        {FILTER_PILLS.map((p) => {
          const active = filter === p.id;
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => setFilter(p.id)}
              className={`px-3.5 py-1.5 rounded-full text-xs font-medium border transition-colors ${
                active
                  ? 'border-accent text-accent bg-accent-soft'
                  : 'border-border bg-surface text-muted hover:text-ink hover:border-border-strong'
              }`}
            >
              {p.label}
              {p.id !== 'all' && files.some((f) => f.category === p.id) && (
                <span className="ml-1.5 px-1.5 py-0.2 rounded-full bg-elevated text-[10px]">
                  {files.filter((f) => f.category === p.id).length}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Main Split Grid */}
      <div className="grid grid-cols-1 xl:grid-cols-[1fr_320px] gap-4 items-start">
        {/* Left Studio Card */}
        <section className="ob-card p-5 space-y-4">
          <div>
            <h1 className="text-xl font-semibold text-ink tracking-tight">Universal File Converter Studio</h1>
            <p className="text-xs text-muted mt-0.5">
              Batch Convert · {files.length} File{files.length === 1 ? '' : 's'} Queued · 100% Local Engines
            </p>
          </div>

          {/* Dropzone */}
          <div
            onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
            className={`rounded-xl border-2 border-dashed p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 transition-colors ${
              isDragging
                ? 'border-primary bg-primary-soft'
                : 'border-border-strong bg-canvas/50 hover:border-primary/60'
            }`}
          >
            <div className="flex items-center gap-3.5">
              <button
                type="button"
                onClick={handleBrowseFiles}
                className="w-10 h-10 rounded-lg bg-elevated border border-border flex items-center justify-center text-muted hover:text-ink hover:border-primary transition-colors shrink-0"
                title="Add Files"
              >
                <Plus className="w-5 h-5" />
              </button>
              <div>
                <div className="text-sm font-medium text-ink">Add Files or Folders</div>
                <div className="text-xs text-subtle">
                  or drag &amp; drop mixed media, images, structured data, or archives
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleBrowseFiles}
                className="ob-btn-ghost px-3 py-1.5 text-xs flex items-center gap-1.5"
              >
                <Plus className="w-3.5 h-3.5" />
                Add Files
              </button>
              <button
                type="button"
                onClick={handleBrowseFolder}
                className="ob-btn-ghost px-3 py-1.5 text-xs flex items-center gap-1.5"
              >
                <FolderOpen className="w-3.5 h-3.5" />
                Add Folder
              </button>
            </div>
          </div>

          {/* File List */}
          {visibleFiles.length === 0 ? (
            <div className="rounded-xl border border-border bg-canvas/30 py-14 text-center space-y-2">
              <RefreshCw className="w-8 h-8 text-subtle mx-auto opacity-60" />
              <div className="text-sm font-medium text-muted">
                {files.length === 0 ? 'No files in conversion queue yet' : `No ${filter} files in queue`}
              </div>
              <div className="text-xs text-subtle">
                Supports FFmpeg video/audio, Sharp images, JSON/YAML/CSV/XML/MD, and 7-Zip archives.
              </div>
            </div>
          ) : (
            <div className="space-y-2.5">
              {visibleFiles.map((f) => {
                const options = TARGET_OPTIONS[f.category];
                const savings = estimateSavings(f);
                return (
                  <div
                    key={f.id}
                    className="rounded-xl border border-border bg-elevated/60 hover:border-border-strong px-3.5 py-3 flex flex-wrap md:flex-nowrap items-center justify-between gap-3 transition-colors"
                  >
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      <div className="w-9 h-9 rounded-lg bg-canvas border border-border flex items-center justify-center shrink-0">
                        <CategoryIcon cat={f.category} />
                      </div>
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-ink truncate">{f.name}</div>
                        <div className="text-[11px] text-subtle tabular-nums truncate">{f.metaLabel}</div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2.5 shrink-0">
                      <ArrowRight className="w-3.5 h-3.5 text-subtle hidden sm:block" />
                      <select
                        value={f.targetFormat}
                        onChange={(e) => {
                          const nextVal = e.target.value;
                          const matched = options.find((o) => o.value === nextVal);
                          setFiles((prev) =>
                            prev.map((item) =>
                              item.id === f.id
                                ? { ...item, targetFormat: nextVal, preset: matched?.preset }
                                : item,
                            ),
                          );
                        }}
                        className="ob-input h-8 px-2.5 text-xs font-medium min-w-[132px]"
                      >
                        {options.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>

                      <span
                        className={`px-2 py-0.5 rounded-full text-[11px] font-medium tabular-nums min-w-[68px] text-center ${
                          savings > 0
                            ? 'bg-accent-soft text-accent border border-accent/30'
                            : 'bg-canvas text-muted border border-border'
                        }`}
                      >
                        {savings > 0 ? `-${savings}% est` : `+${Math.abs(savings)}% est`}
                      </span>

                      <button
                        type="button"
                        onClick={() => setFiles((prev) => prev.filter((item) => item.id !== f.id))}
                        className="p-1.5 rounded-md text-subtle hover:text-danger hover:bg-hover transition-colors"
                        title="Remove file"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Footer Summary */}
          <div className="pt-2 border-t border-border flex items-center justify-between text-xs text-muted">
            <span className="tabular-nums">
              {files.length} File{files.length === 1 ? '' : 's'} · {formatBytes(totalBytes)} Total
            </span>
            {files.length > 0 && (
              <button
                type="button"
                onClick={() => { setFiles([]); setStatusMsg(null); }}
                className="flex items-center gap-1 text-subtle hover:text-danger transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Clear All
              </button>
            )}
          </div>
        </section>

        {/* Right Inspector */}
        <aside className="ob-card p-5 space-y-5">
          <div className="flex items-center gap-2 text-sm font-semibold text-ink">
            <Sliders className="w-4 h-4 text-primary" />
            Settings Inspector
          </div>

          {/* Quality Slider */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="text-muted">Target Quality</span>
              <span className="font-mono font-semibold text-ink tabular-nums">{quality}%</span>
            </div>
            <input
              type="range"
              min={15}
              max={100}
              value={quality}
              onChange={(e) => setQuality(Number(e.target.value))}
              className="w-full"
            />
            <div className="text-[11px] text-subtle">
              {quality >= 85 ? 'High Quality / Balanced' : quality >= 60 ? 'Balanced Size & Detail' : 'Aggressive Compression'}
            </div>
          </div>

          {/* Compression Mode */}
          <div className="space-y-1.5">
            <div className="text-xs text-muted">Compression Mode</div>
            <div className="grid grid-cols-2 p-1 rounded-lg bg-canvas border border-border">
              {(['balanced', 'max'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMode(m)}
                  className={`py-1.5 rounded-md text-xs font-medium transition-colors ${
                    mode === m ? 'bg-primary text-white shadow-sm' : 'text-muted hover:text-ink'
                  }`}
                >
                  {m === 'balanced' ? 'Balanced' : 'Max'}
                </button>
              ))}
            </div>
          </div>

          {/* Toggles */}
          <div className="space-y-3 pt-1">
            <label className="flex items-center justify-between cursor-pointer">
              <span className="text-xs text-ink font-medium">Strip Metadata</span>
              <button
                type="button"
                role="switch"
                aria-checked={stripMetadata}
                onClick={() => setStripMetadata((v) => !v)}
                className={`w-10 h-5 rounded-full transition-colors relative shrink-0 ${
                  stripMetadata ? 'bg-accent' : 'bg-border-strong'
                }`}
              >
                <span
                  className={`absolute left-0 top-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform ${
                    stripMetadata ? 'translate-x-[22px]' : 'translate-x-[2px]'
                  }`}
                />
              </button>
            </label>

            <div className="space-y-1.5">
              <label className="flex items-center justify-between cursor-pointer">
                <span className="text-xs text-ink font-medium flex items-center gap-1.5">
                  <Cpu className="w-3.5 h-3.5 text-muted" />
                  Hardware GPU {gpuVendor ?? 'Accel'}
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={useGpu}
                  onClick={() => setUseGpu((v) => !v)}
                  className={`w-10 h-5 rounded-full transition-colors relative shrink-0 ${
                    useGpu ? 'bg-accent' : 'bg-border-strong'
                  }`}
                >
                  <span
                    className={`absolute left-0 top-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform ${
                      useGpu ? 'translate-x-[22px]' : 'translate-x-[2px]'
                    }`}
                  />
                </button>
              </label>
              <div>
                <span
                  className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium ${
                    useGpu && gpuVendor
                      ? 'bg-accent-soft text-accent border border-accent/30'
                      : 'bg-canvas text-subtle border border-border'
                  }`}
                >
                  {useGpu && gpuVendor ? `${gpuVendor} Active (Auto-CPU fallback)` : 'CPU Software Encoder'}
                </span>
              </div>
            </div>
          </div>

          {/* Output Folder */}
          <div className="space-y-1.5">
            <div className="text-xs text-muted">Output Folder</div>
            <div className="flex items-center gap-2">
              <input
                value={outputDir}
                onChange={(e) => setOutputDir(e.target.value)}
                placeholder="Same as source / Converted"
                className="ob-input h-8 px-2.5 text-xs flex-1 min-w-0 font-mono"
              />
              <button type="button" onClick={handlePickOutDir} className="ob-btn-ghost h-8 px-2.5 text-xs shrink-0">
                Browse
              </button>
            </div>
          </div>

          {statusMsg && (
            <div
              className={`rounded-lg px-3 py-2 text-xs border ${
                statusMsg.type === 'ok'
                  ? 'bg-accent-soft border-accent/30 text-accent'
                  : 'bg-danger/10 border-danger/30 text-danger'
              }`}
            >
              <div>{statusMsg.text}</div>
              {statusMsg.type === 'ok' && (
                <button
                  type="button"
                  onClick={() => onNavigate('queue')}
                  className="mt-1 underline font-semibold"
                >
                  View live progress in Queue
                </button>
              )}
            </div>
          )}

          <div className="space-y-1.5 pt-1">
            <button
              type="button"
              disabled={files.length === 0 || busy}
              onClick={handleConvertAll}
              className="ob-btn-accent w-full py-2.5 text-sm flex items-center justify-center gap-2 disabled:opacity-45 disabled:cursor-not-allowed"
            >
              <RefreshCw className={`w-4 h-4 ${busy ? 'animate-spin' : ''}`} />
              Convert All ({files.length} File{files.length === 1 ? '' : 's'})
            </button>
            <div className="text-[11px] text-center text-subtle tabular-nums">
              {files.length} file{files.length === 1 ? '' : 's'} · Est. time ~{estSeconds}s · {useGpu && gpuVendor ? 'Hardware Accelerated' : 'Local CPU'}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
};
