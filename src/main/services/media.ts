import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { ipcMain } from 'electron';
import yaml from 'js-yaml';
import Papa from 'papaparse';
import sharp from 'sharp';
import type { MainContext } from '../context';
import {
  IPC,
  type AudioOpRequest,
  type ConversionTask,
  type ImageOpRequest,
  type OpResult,
  type VideoOpRequest,
} from '../../shared/ipc-schema';

const execFileAsync = promisify(execFile);

type ExtraVideoReq = VideoOpRequest & {
  reframeMode?: 'crop' | 'pad';
  aspectRatio?: '16:9' | '9:16' | '1:1' | '4:5' | 'original';
  watermarkText?: string;
  watermarkOpacity?: number;
  removeAudio?: boolean;
  extractMp3?: boolean;
  burnSubtitles?: boolean;
  gifFormat?: 'gif' | 'webp';
  preset?: string;
  outputFormat?: string;
};

type ExtraAudioReq = AudioOpRequest & {
  crossfadeSec?: number;
  pitchSemitones?: number;
  reverb?: boolean;
  reverbDecay?: number;
  reverbWet?: number;
  slowedReverb?: boolean;
  peaksCount?: number;
  ringtoneFormat?: 'm4r' | 'mp3';
  preset?: string;
};

type ExtraImageReq = ImageOpRequest & {
  previewOnly?: boolean;
  maxPreviewDim?: number;
  contrast?: number;
  sepia?: boolean;
  tintHex?: string;
  pixelateSize?: number;
  region?: { left: number; top: number; width: number; height: number; mode?: 'blur' | 'pixelate' };
  collageCols?: number;
  collageGap?: number;
  collageBg?: string;
  collageTileWidth?: number;
  collageTileHeight?: number;
  stripMetadata?: boolean;
  optimizePalette?: boolean;
  watermarkColor?: string;
  watermarkFontSize?: number;
  faviconSizes?: number[];
  generateIco?: boolean;
};

// ── Path & Formatting Helpers ──────────────────────────────────────────────

function ensureDir(dirPath: string): void {
  fs.mkdirSync(dirPath, { recursive: true });
}

function getDefaultOutDir(ctx: MainContext, inputPath: string, explicit?: string): string {
  if (explicit && explicit.trim()) {
    ensureDir(explicit.trim());
    return explicit.trim();
  }
  const settingsDir = ctx.store.getSettings().downloadDir;
  const fallback = settingsDir ? path.join(settingsDir, 'Converted') : path.dirname(inputPath);
  ensureDir(fallback);
  return fallback;
}

function uniqueOutputPath(dir: string, baseName: string, ext: string): string {
  // Extension is renderer-influenced — allowlist alphanumerics only so it can
  // never traverse out of the output directory (e.g. "../../x").
  const cleanExt = (ext || '').replace(/^\./, '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'bin';
  const safeExt = `.${cleanExt}`;
  const cleanBase = baseName.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim() || 'output';
  let candidate = path.join(dir, `${cleanBase}${safeExt}`);
  let idx = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${cleanBase}_${idx}${safeExt}`);
    idx++;
  }
  return candidate;
}

function fileSizeSafe(filePath: string): number {
  try {
    return fs.statSync(filePath).size;
  } catch {
    return 0;
  }
}

function formatBytesShort(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let v = bytes;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 || i === 0 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
}

function parseTimeToSeconds(raw?: string | number | null): number {
  if (raw === undefined || raw === null) return 0;
  if (typeof raw === 'number') return Number.isFinite(raw) ? Math.max(0, raw) : 0;
  const s = raw.trim();
  if (!s) return 0;
  if (/^\d+(\.\d+)?$/.test(s)) return Math.max(0, parseFloat(s));
  const parts = s.split(':').map((p) => parseFloat(p));
  if (parts.some((n) => Number.isNaN(n))) return 0;
  if (parts.length === 3) return Math.max(0, parts[0] * 3600 + parts[1] * 60 + parts[2]);
  if (parts.length === 2) return Math.max(0, parts[0] * 60 + parts[1]);
  return Math.max(0, parts[0]);
}

function secondsToTimestamp(sec: number): string {
  const clamped = Math.max(0, sec);
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = clamped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${s.toFixed(3).padStart(6, '0')}`;
}

function escapeDrawtext(text: string): string {
  return text
    .replace(/\\/g, '\\\\\\\\')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'")
    .replace(/%/g, '%%');
}

function escapeSubtitlesPath(filePath: string): string {
  const normalized = path.resolve(filePath).replace(/\\/g, '/');
  return normalized.replace(/:/g, '\\:').replace(/'/g, "\\'");
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function parseRatio(raw?: string): number {
  if (!raw || raw === '0/0') return 0;
  const [n, d] = raw.split('/').map(Number);
  if (!n || !d) return 0;
  return Math.round((n / d) * 100) / 100;
}

// ── FFprobe & FFmpeg Core ──────────────────────────────────────────────────

interface ProbeResult {
  path: string;
  name: string;
  ext: string;
  sizeBytes: number;
  formatName?: string;
  duration: number;
  bitrate: number;
  hasVideo: boolean;
  hasAudio: boolean;
  hasSubtitles: boolean;
  width?: number;
  height?: number;
  fps?: number;
  videoCodec?: string;
  pixelFormat?: string;
  audioCodec?: string;
  sampleRate?: number;
  channels?: number;
  channelLayout?: string;
  audioBitrate?: number;
  subtitleStreams: Array<{ index: number; language?: string; title?: string; codec?: string }>;
  tags: Record<string, string>;
  raw?: Record<string, unknown>;
}

async function probeMedia(ctx: MainContext, filePath: string): Promise<ProbeResult> {
  const sizeBytes = fileSizeSafe(filePath);
  const base: ProbeResult = {
    path: filePath,
    name: path.basename(filePath),
    ext: path.extname(filePath).toLowerCase().replace(/^\./, ''),
    sizeBytes,
    duration: 0,
    bitrate: 0,
    hasVideo: false,
    hasAudio: false,
    hasSubtitles: false,
    subtitleStreams: [],
    tags: {},
  };

  if (!fs.existsSync(filePath)) return base;

  const imageExts = new Set(['png', 'jpg', 'jpeg', 'webp', 'avif', 'tiff', 'tif', 'gif', 'bmp', 'heic', 'heif', 'ico']);
  if (imageExts.has(base.ext)) {
    try {
      const meta = await sharp(filePath).metadata();
      base.hasVideo = true;
      base.width = meta.width;
      base.height = meta.height;
      base.videoCodec = meta.format;
      base.raw = {
        format: meta.format,
        width: meta.width,
        height: meta.height,
        space: meta.space,
        channels: meta.channels,
        density: meta.density,
        hasAlpha: meta.hasAlpha,
        hasProfile: meta.hasProfile,
        exifBytes: meta.exif?.length ?? 0,
        orientation: meta.orientation,
      };
      return base;
    } catch {
      // fall through to ffprobe
    }
  }

  const ffprobePath = await ctx.engines.resolvePath('ffprobe');
  if (!ffprobePath) return base;

  try {
    const { stdout } = await execFileAsync(
      ffprobePath,
      ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath],
      { timeout: 15000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
    );
    const data = JSON.parse(stdout) as {
      format?: {
        format_name?: string;
        duration?: string;
        bit_rate?: string;
        size?: string;
        tags?: Record<string, string>;
      };
      streams?: Array<{
        index: number;
        codec_type?: string;
        codec_name?: string;
        width?: number;
        height?: number;
        pix_fmt?: string;
        avg_frame_rate?: string;
        r_frame_rate?: string;
        sample_rate?: string;
        channels?: number;
        channel_layout?: string;
        bit_rate?: string;
        tags?: Record<string, string>;
      }>;
    };

    const streams = data.streams ?? [];
    const video = streams.find((s) => s.codec_type === 'video');
    const audio = streams.find((s) => s.codec_type === 'audio');
    const subs = streams.filter((s) => s.codec_type === 'subtitle');

    base.formatName = data.format?.format_name;
    base.duration = parseFloat(data.format?.duration ?? '0') || 0;
    base.bitrate = parseInt(data.format?.bit_rate ?? '0', 10) || 0;
    base.sizeBytes = parseInt(data.format?.size ?? String(sizeBytes), 10) || sizeBytes;
    base.tags = data.format?.tags ?? {};

    if (video) {
      base.hasVideo = true;
      base.width = video.width;
      base.height = video.height;
      base.videoCodec = video.codec_name;
      base.pixelFormat = video.pix_fmt;
      base.fps = parseRatio(video.avg_frame_rate) || parseRatio(video.r_frame_rate);
    }

    if (audio) {
      base.hasAudio = true;
      base.audioCodec = audio.codec_name;
      base.sampleRate = audio.sample_rate ? parseInt(audio.sample_rate, 10) : undefined;
      base.channels = audio.channels;
      base.channelLayout = audio.channel_layout;
      base.audioBitrate = audio.bit_rate ? parseInt(audio.bit_rate, 10) : undefined;
    }

    if (subs.length > 0) {
      base.hasSubtitles = true;
      base.subtitleStreams = subs.map((s) => ({
        index: s.index,
        language: s.tags?.language,
        title: s.tags?.title,
        codec: s.codec_name,
      }));
    }

    base.raw = data as unknown as Record<string, unknown>;
  } catch {
    // return partial metadata
  }

  return base;
}

async function resolveVideoEncoder(
  ctx: MainContext,
  codec: 'auto' | 'h264' | 'hevc' | 'av1' | 'vp9' | 'copy' = 'auto',
  useGpu = true,
): Promise<{ encoder: string; isHardware: boolean; cpuFallback: string }> {
  if (codec === 'copy') return { encoder: 'copy', isHardware: false, cpuFallback: 'copy' };
  if (codec === 'vp9') return { encoder: 'libvpx-vp9', isHardware: false, cpuFallback: 'libvpx-vp9' };

  const targetFamily = codec === 'auto' ? 'h264' : codec;
  const cpuFallback =
    targetFamily === 'hevc' ? 'libx265' : targetFamily === 'av1' ? 'libaom-av1' : 'libx264';

  if (!useGpu || !ctx.store.getSettings().useHardwareAccel) {
    return { encoder: cpuFallback, isHardware: false, cpuFallback };
  }

  const report = await ctx.engines.getReport(false);
  const preferred = ctx.store.getSettings().preferredGpuEncoder;
  const available = new Set<string>();
  for (const g of report.gpuEncoders) {
    if (g.vendor !== 'cpu' && g.available) {
      for (const enc of g.encoders) available.add(enc);
    }
  }

  const vendorOrder =
    preferred === 'cpu'
      ? []
      : preferred === 'auto'
        ? ['nvenc', 'videotoolbox', 'qsv', 'amf', 'vaapi']
        : [preferred];

  for (const vendor of vendorOrder) {
    const candidate = `${targetFamily}_${vendor}`;
    if (available.has(candidate)) {
      return { encoder: candidate, isHardware: true, cpuFallback };
    }
  }

  return { encoder: cpuFallback, isHardware: false, cpuFallback };
}

function buildVideoEncoderArgs(encoder: string, crf = 23, bitrateKbps?: number): string[] {
  const args: string[] = ['-c:v', encoder];
  if (encoder === 'copy') return args;

  const isNvenc = encoder.endsWith('_nvenc');
  const isQsv = encoder.endsWith('_qsv');
  const isAmf = encoder.endsWith('_amf');
  const isVt = encoder.endsWith('_videotoolbox');

  if (bitrateKbps && bitrateKbps > 0) {
    args.push('-b:v', `${Math.round(bitrateKbps)}k`);
    if (isNvenc) args.push('-preset', 'p4');
    else if (encoder === 'libx264' || encoder === 'libx265') args.push('-preset', 'medium');
    return args;
  }

  if (isNvenc) {
    args.push('-preset', 'p4', '-rc', 'vbr', '-cq', String(crf), '-b:v', '0');
  } else if (isQsv) {
    args.push('-global_quality', String(crf), '-preset', 'medium');
  } else if (isAmf) {
    args.push('-rc', 'cqp', '-qp_i', String(crf), '-qp_p', String(crf));
  } else if (isVt) {
    const q = Math.max(1, Math.min(100, Math.round(100 - crf * 1.5)));
    args.push('-q:v', String(q));
  } else if (encoder === 'libvpx-vp9') {
    args.push('-crf', String(crf), '-b:v', '0', '-deadline', 'good', '-cpu-used', '4');
  } else if (encoder === 'libaom-av1') {
    args.push('-crf', String(crf), '-b:v', '0', '-cpu-used', '6');
  } else {
    args.push('-preset', 'medium', '-crf', String(crf));
  }
  return args;
}

interface FfmpegRunOptions {
  args: string[];
  totalDurationSec?: number;
  signal?: AbortSignal;
  onProgress?: (p: { progress: number; speedLabel?: string; etaSeconds?: number; etaLabel?: string }) => void;
}

function runFfmpeg(ffmpegPath: string, opts: FfmpegRunOptions): Promise<void> {
  return new Promise((resolve, reject) => {
    const fullArgs = ['-y', '-hide_banner', '-progress', 'pipe:1', '-nostats', ...opts.args];
    const child = spawn(ffmpegPath, fullArgs, { windowsHide: true });

    let stderrBuf = '';
    let stdoutBuf = '';
    let outTimeSec = 0;
    let speedVal = 0;

    const onAbort = () => {
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      reject(new Error('Cancelled by user'));
    };

    if (opts.signal) {
      if (opts.signal.aborted) {
        onAbort();
        return;
      }
      opts.signal.addEventListener('abort', onAbort, { once: true });
    }

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBuf += chunk.toString('utf8');
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() ?? '';
      for (const line of lines) {
        const eq = line.indexOf('=');
        if (eq === -1) continue;
        const key = line.slice(0, eq).trim();
        const val = line.slice(eq + 1).trim();
        if (key === 'out_time_us' || key === 'out_time_ms') {
          const us = parseInt(val, 10);
          if (!Number.isNaN(us) && us >= 0) outTimeSec = us / 1_000_000;
        } else if (key === 'speed') {
          const m = val.match(/([\d.]+)x/);
          if (m) speedVal = parseFloat(m[1]);
        } else if (key === 'progress' && opts.onProgress) {
          if (val === 'end') {
            opts.onProgress({ progress: 100, speedLabel: speedVal > 0 ? `${speedVal.toFixed(2)}x` : undefined });
          } else if (opts.totalDurationSec && opts.totalDurationSec > 0) {
            const pct = Math.min(99.5, (outTimeSec / opts.totalDurationSec) * 100);
            const remaining = Math.max(0, opts.totalDurationSec - outTimeSec);
            const eta = speedVal > 0.05 ? Math.round(remaining / speedVal) : undefined;
            opts.onProgress({
              progress: pct,
              speedLabel: speedVal > 0 ? `${speedVal.toFixed(2)}x` : undefined,
              etaSeconds: eta,
              etaLabel: eta !== undefined ? `${eta}s` : undefined,
            });
          }
        }
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      stderrBuf += chunk.toString('utf8');
      if (stderrBuf.length > 16000) stderrBuf = stderrBuf.slice(-16000);
    });

    child.on('error', (err) => {
      if (opts.signal) opts.signal.removeEventListener('abort', onAbort);
      reject(err);
    });

    child.on('close', (code) => {
      if (opts.signal) opts.signal.removeEventListener('abort', onAbort);
      if (code === 0) resolve();
      else reject(new Error(stderrBuf.trim().split(/\r?\n/).slice(-6).join(' | ') || `FFmpeg exited with code ${code}`));
    });
  });
}

async function runFfmpegWithGpuFallback(
  ffmpegPath: string,
  buildArgs: (encoder: string) => string[],
  encChoice: { encoder: string; isHardware: boolean; cpuFallback: string },
  totalDurationSec: number,
  signal?: AbortSignal,
  onProgress?: FfmpegRunOptions['onProgress'],
): Promise<{ usedEncoder: string; fellBackToCpu: boolean }> {
  try {
    await runFfmpeg(ffmpegPath, { args: buildArgs(encChoice.encoder), totalDurationSec, signal, onProgress });
    return { usedEncoder: encChoice.encoder, fellBackToCpu: false };
  } catch (err) {
    if (signal?.aborted) throw err;
    if (encChoice.isHardware && encChoice.cpuFallback && encChoice.cpuFallback !== encChoice.encoder) {
      await runFfmpeg(ffmpegPath, { args: buildArgs(encChoice.cpuFallback), totalDurationSec, signal, onProgress });
      return { usedEncoder: encChoice.cpuFallback, fellBackToCpu: true };
    }
    throw err;
  }
}

// ── Waveform Peak Extraction (Real PCM via FFmpeg stdout) ──────────────────

function extractWaveformPeaks(ffmpegPath: string, filePath: string, peakCount = 160): Promise<number[]> {
  return new Promise((resolve, reject) => {
    const sampleRate = 8000;
    const child = spawn(
      ffmpegPath,
      ['-v', 'error', '-i', filePath, '-ac', '1', '-ar', String(sampleRate), '-f', 's16le', 'pipe:1'],
      { windowsHide: true },
    );
    const chunks: Buffer[] = [];
    let totalLen = 0;
    const maxBytes = 80 * 1024 * 1024; // cap at 80MB raw PCM (~83 min mono 8kHz s16le)
    let errText = '';
    // A corrupt/hostile input must not wedge this probe forever.
    const killTimer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
    }, 60000);
    killTimer.unref();

    child.stdout.on('data', (buf: Buffer) => {
      if (totalLen < maxBytes) {
        chunks.push(buf);
        totalLen += buf.length;
      }
    });
    child.stderr.on('data', (d: Buffer) => {
      if (errText.length < 16384) errText += d.toString('utf8');
    });
    child.on('error', (err) => {
      clearTimeout(killTimer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(killTimer);
      if (code !== 0 && totalLen === 0) {
        reject(new Error(errText || `FFmpeg PCM decode failed (${code})`));
        return;
      }
      const pcm = Buffer.concat(chunks);
      const totalSamples = Math.floor(pcm.length / 2);
      if (totalSamples === 0) {
        resolve(Array.from({ length: peakCount }, () => 0.05));
        return;
      }
      const blockSize = Math.max(1, Math.floor(totalSamples / peakCount));
      const peaks: number[] = [];
      let globalMax = 0.001;
      for (let i = 0; i < peakCount; i++) {
        const start = i * blockSize;
        const end = Math.min(totalSamples, start + blockSize);
        let peak = 0;
        const stride = Math.max(1, Math.floor((end - start) / 128));
        for (let j = start; j < end; j += stride) {
          const sample = Math.abs(pcm.readInt16LE(j * 2)) / 32768;
          if (sample > peak) peak = sample;
        }
        if (peak > globalMax) globalMax = peak;
        peaks.push(peak);
      }
      resolve(peaks.map((p) => Math.max(0.03, Math.round((p / globalMax) * 1000) / 1000)));
    });
  });
}

// ── ICO Binary Builder (Multi-size PNG-in-ICO) ─────────────────────────────

function buildIcoBuffer(pngEntries: Array<{ size: number; data: Buffer }>): Buffer {
  const count = pngEntries.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: 1 = icon
  header.writeUInt16LE(count, 4);

  const dir = Buffer.alloc(count * 16);
  let offset = 6 + count * 16;

  pngEntries.forEach((entry, idx) => {
    const base = idx * 16;
    const dim = entry.size >= 256 ? 0 : entry.size;
    dir.writeUInt8(dim, base);
    dir.writeUInt8(dim, base + 1);
    dir.writeUInt8(0, base + 2); // palette
    dir.writeUInt8(0, base + 3); // reserved
    dir.writeUInt16LE(1, base + 4); // planes
    dir.writeUInt16LE(32, base + 6); // bpp
    dir.writeUInt32LE(entry.data.length, base + 8);
    dir.writeUInt32LE(offset, base + 12);
    offset += entry.data.length;
  });

  return Buffer.concat([header, dir, ...pngEntries.map((e) => e.data)]);
}

// ── Watermark Position Helper ──────────────────────────────────────────────

function overlayCoords(pos?: string): string {
  switch (pos) {
    case 'top-left':
      return '24:24';
    case 'top-right':
      return 'W-w-24:24';
    case 'bottom-left':
      return '24:H-h-24';
    case 'center':
      return '(W-w)/2:(H-h)/2';
    default:
      return 'W-w-24:H-h-24';
  }
}

function drawtextCoords(pos?: string): string {
  switch (pos) {
    case 'top-left':
      return 'x=24:y=24';
    case 'top-right':
      return 'x=w-tw-24:y=24';
    case 'bottom-left':
      return 'x=24:y=h-th-24';
    case 'center':
      return 'x=(w-tw)/2:y=(h-th)/2';
    default:
      return 'x=w-tw-24:y=h-th-24';
  }
}

function aspectFilter(aspect?: string, mode: 'crop' | 'pad' = 'crop'): string | null {
  if (!aspect || aspect === 'original') return null;
  const dims: Record<string, [number, number]> = {
    '16:9': [1920, 1080],
    '9:16': [1080, 1920],
    '1:1': [1080, 1080],
    '4:5': [1080, 1350],
  };
  const pair = dims[aspect];
  if (!pair) return null;
  const [tw, th] = pair;
  if (mode === 'pad') {
    return `scale=${tw}:${th}:force_original_aspect_ratio=decrease,pad=${tw}:${th}:(ow-iw)/2:(oh-ih)/2:black,setsar=1`;
  }
  return `scale=${tw}:${th}:force_original_aspect_ratio=increase,crop=${tw}:${th},setsar=1`;
}

// ── Video Operations ───────────────────────────────────────────────────────

async function handleVideoOp(ctx: MainContext, req: ExtraVideoReq): Promise<OpResult> {
  const input = req.inputPaths?.[0];
  if (!input || !fs.existsSync(input)) {
    return { ok: false, error: 'Please select a valid video file first.' };
  }

  if (req.operation === 'probe') {
    const info = await probeMedia(ctx, input);
    const ffmpegPath = await ctx.engines.resolvePath('ffmpeg');
    let peaks: number[] = [];
    if (ffmpegPath && info.hasAudio) {
      try {
        peaks = await extractWaveformPeaks(ffmpegPath, input, 160);
      } catch {
        peaks = [];
      }
    }
    return { ok: true, meta: { ...info, peaks } };
  }

  const ffmpegPath = await ctx.engines.resolvePath('ffmpeg');
  if (!ffmpegPath) {
    return { ok: false, error: 'FFmpeg is not installed. Check Settings -> Engine & GPU.' };
  }

  const probe = await probeMedia(ctx, input);
  const outDir = getDefaultOutDir(ctx, input, req.outputDir);
  const baseName = path.parse(input).name;
  const ext = (req.format || req.outputFormat || 'mp4').replace(/^\./, '').toLowerCase();

  // Compute output path & suffix
  const suffixMap: Record<string, string> = {
    trim: 'trim',
    compress: 'compressed',
    resize: 'reframed',
    crop: 'cropped',
    'burn-subtitles': 'subbed',
    'extract-subtitles': 'subs',
    'extract-audio': 'audio',
    mute: 'muted',
    speed: 'speed',
    reverse: 'reversed',
    watermark: 'watermarked',
    'to-gif': req.gifFormat === 'webp' ? 'anim' : 'gif',
    concat: 'merged',
    rotate: 'rotated',
    screenshot: 'frame',
    convert: 'converted',
  };
  const outExt =
    req.operation === 'extract-subtitles'
      ? 'srt'
      : req.operation === 'extract-audio'
        ? ext === 'mp4' || ext === 'mkv' || ext === 'webm'
          ? 'mp3'
          : ext
        : req.operation === 'to-gif'
          ? req.gifFormat === 'webp'
            ? 'webp'
            : 'gif'
          : req.operation === 'screenshot'
            ? 'png'
            : ext;

  const outputPath =
    req.outputPath || uniqueOutputPath(outDir, `${baseName}_${suffixMap[req.operation] || 'out'}`, outExt);

  const startSec = parseTimeToSeconds(req.startTime);
  const endSec = req.endTime ? parseTimeToSeconds(req.endTime) : probe.duration;
  const clipDuration =
    req.operation === 'trim' && endSec > startSec
      ? endSec - startSec
      : probe.duration || 10;

  const useGpu = req.useGpu ?? ctx.store.getSettings().useHardwareAccel;
  const encChoice = await resolveVideoEncoder(ctx, req.codec ?? 'auto', useGpu);
  const label = `Video ${req.operation}: ${path.basename(input)}`;

  const job = ctx.queue.enqueue(
    {
      kind: 'video',
      title: label,
      subtitle: `${probe.width ?? '?'}x${probe.height ?? '?'} -> .${outExt.toUpperCase()}`,
      source: input,
      outputPath,
      outputDir: outDir,
      formatLabel: outExt.toUpperCase(),
      engineLabel: encChoice.isHardware ? encChoice.encoder : 'FFmpeg CPU',
      totalBytes: probe.sizeBytes,
    },
    async (_job, helpers) => {
      if (req.operation === 'extract-subtitles') {
        const args = ['-i', input, '-map', '0:s:0', outputPath];
        await runFfmpeg(ffmpegPath, { args, totalDurationSec: probe.duration, signal: helpers.signal, onProgress: helpers.reportProgress });
        return { outputPath, totalBytes: fileSizeSafe(outputPath) };
      }

      if (req.operation === 'extract-audio') {
        const audioCodec =
          outExt === 'wav' ? 'pcm_s16le' : outExt === 'flac' ? 'flac' : outExt === 'opus' ? 'libopus' : 'libmp3lame';
        const args = [
          '-i',
          input,
          '-vn',
          '-c:a',
          audioCodec,
          ...(outExt === 'mp3' ? ['-b:a', '320k'] : []),
          outputPath,
        ];
        await runFfmpeg(ffmpegPath, { args, totalDurationSec: probe.duration, signal: helpers.signal, onProgress: helpers.reportProgress });
        return { outputPath, totalBytes: fileSizeSafe(outputPath) };
      }

      if (req.operation === 'screenshot') {
        const ts = req.screenshotTime ? secondsToTimestamp(parseTimeToSeconds(req.screenshotTime)) : '00:00:01.000';
        await runFfmpeg(ffmpegPath, {
          args: ['-ss', ts, '-i', input, '-frames:v', '1', outputPath],
          totalDurationSec: 1,
          signal: helpers.signal,
          onProgress: helpers.reportProgress,
        });
        return { outputPath, totalBytes: fileSizeSafe(outputPath) };
      }

      if (req.operation === 'to-gif') {
        const gw = Math.max(120, Math.min(1920, req.gifWidth ?? 480));
        const gfps = Math.max(5, Math.min(30, req.gifFps ?? 15));
        const trimArgs: string[] = [];
        if (req.startTime) trimArgs.push('-ss', secondsToTimestamp(startSec));
        if (req.endTime && endSec > startSec) trimArgs.push('-to', secondsToTimestamp(endSec));

        if (outExt === 'webp') {
          const args = [
            ...trimArgs,
            '-i',
            input,
            '-vf',
            `fps=${gfps},scale=${gw}:-1:flags=lanczos`,
            '-loop',
            '0',
            '-q:v',
            '70',
            outputPath,
          ];
          await runFfmpeg(ffmpegPath, { args, totalDurationSec: clipDuration, signal: helpers.signal, onProgress: helpers.reportProgress });
        } else {
          const vf = `fps=${gfps},scale=${gw}:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse`;
          const args = [...trimArgs, '-i', input, '-vf', vf, '-loop', '0', outputPath];
          await runFfmpeg(ffmpegPath, { args, totalDurationSec: clipDuration, signal: helpers.signal, onProgress: helpers.reportProgress });
        }
        return { outputPath, totalBytes: fileSizeSafe(outputPath) };
      }

      if (req.operation === 'concat') {
        if (req.inputPaths.length < 2) throw new Error('Select at least 2 video files to merge.');
        const listPath = path.join(os.tmpdir(), `omnibox_concat_${Date.now()}.txt`);
        const listContent = req.inputPaths
          .map((p) => `file '${path.resolve(p).replace(/'/g, "'\\''")}'`)
          .join('\n');
        fs.writeFileSync(listPath, listContent, 'utf8');
        try {
          let totalDur = 0;
          for (const p of req.inputPaths) {
            totalDur += (await probeMedia(ctx, p)).duration;
          }
          try {
            await runFfmpeg(ffmpegPath, {
              args: ['-f', 'concat', '-safe', '0', '-i', listPath, '-c', 'copy', outputPath],
              totalDurationSec: totalDur,
              signal: helpers.signal,
              onProgress: helpers.reportProgress,
            });
          } catch {
            // Re-encode concat fallback if streams differ
            const inputs = req.inputPaths.flatMap((p) => ['-i', p]);
            const vStreams = req.inputPaths.map((_, i) => `[${i}:v]scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2,setsar=1[v${i}]`).join(';');
            const concatInputs = req.inputPaths.map((_, i) => `[v${i}][${i}:a]`).join('');
            const fc = `${vStreams};${concatInputs}concat=n=${req.inputPaths.length}:v=1:a=1[v][a]`;
            await runFfmpegWithGpuFallback(
              ffmpegPath,
              (enc) => [
                ...inputs,
                '-filter_complex',
                fc,
                '-map',
                '[v]',
                '-map',
                '[a]',
                ...buildVideoEncoderArgs(enc, req.crf ?? 23),
                '-c:a',
                'aac',
                '-b:a',
                '192k',
                outputPath,
              ],
              encChoice,
              totalDur,
              helpers.signal,
              helpers.reportProgress,
            );
          }
          return { outputPath, totalBytes: fileSizeSafe(outputPath) };
        } finally {
          try {
            fs.unlinkSync(listPath);
          } catch {
            // ignore
          }
        }
      }

      // Build unified filter chain for trim / compress / resize / crop / speed / reverse / subtitles / watermark / rotate
      const vfParts: string[] = [];
      const afParts: string[] = [];

      const arFilter = aspectFilter(req.aspectRatio, req.reframeMode ?? 'crop');
      if (arFilter) vfParts.push(arFilter);
      if (req.cropRect && req.cropRect.w > 0 && req.cropRect.h > 0) {
        vfParts.push(`crop=${Math.round(req.cropRect.w)}:${Math.round(req.cropRect.h)}:${Math.round(req.cropRect.x)}:${Math.round(req.cropRect.y)}`);
      }
      if (req.width && req.height && !arFilter) {
        vfParts.push(`scale=${Math.round(req.width)}:${Math.round(req.height)}`);
      } else if (req.width && !arFilter) {
        vfParts.push(`scale=${Math.round(req.width)}:-2`);
      }

      if (req.rotation === 90) vfParts.push('transpose=1');
      else if (req.rotation === 180) vfParts.push('transpose=1,transpose=1');
      else if (req.rotation === 270) vfParts.push('transpose=2');
      if (req.flip === 'hflip') vfParts.push('hflip');
      if (req.flip === 'vflip') vfParts.push('vflip');

      if (req.operation === 'speed' || (req.speed && Math.abs(req.speed - 1) > 0.01)) {
        const spd = Math.max(0.25, Math.min(4, req.speed ?? 1));
        vfParts.push(`setpts=${(1 / spd).toFixed(4)}*PTS`);
        // Chain atempo filters since each supports 0.5..2.0
        let remaining = spd;
        while (remaining > 2.0) {
          afParts.push('atempo=2.0');
          remaining /= 2.0;
        }
        while (remaining < 0.5) {
          afParts.push('atempo=0.5');
          remaining /= 0.5;
        }
        afParts.push(`atempo=${remaining.toFixed(4)}`);
      }

      if (req.operation === 'reverse') {
        vfParts.push('reverse');
        if (probe.hasAudio && !req.removeAudio) afParts.push('areverse');
      }

      if ((req.operation === 'burn-subtitles' || req.burnSubtitles) && req.subtitlePath && fs.existsSync(req.subtitlePath)) {
        vfParts.push(`subtitles='${escapeSubtitlesPath(req.subtitlePath)}'`);
      }

      if (req.watermarkText && req.watermarkText.trim()) {
        const alpha = Math.max(0.1, Math.min(1, req.watermarkOpacity ?? 0.75));
        vfParts.push(
          `drawtext=text='${escapeDrawtext(req.watermarkText.trim())}':fontcolor=white@${alpha}:fontsize=32:${drawtextCoords(req.watermarkPosition)}:box=1:boxcolor=black@0.35:boxborderw=8`,
        );
      }

      // Compute bitrate if targetSizeMb provided
      let bitrateKbps = req.bitrateKbps;
      if (!bitrateKbps && req.targetSizeMb && req.targetSizeMb > 0 && clipDuration > 0) {
        const totalKbps = (req.targetSizeMb * 8192) / clipDuration;
        bitrateKbps = Math.max(150, Math.round(totalKbps - (req.removeAudio ? 0 : 128)));
      }

      const preArgs: string[] = [];
      if ((req.operation === 'trim' || req.startTime) && startSec > 0) {
        preArgs.push('-ss', secondsToTimestamp(startSec));
      }
      if ((req.operation === 'trim' || req.endTime) && req.endTime && endSec > startSec) {
        preArgs.push('-to', secondsToTimestamp(endSec));
      }

      const hasImageWm = Boolean(req.watermarkPath && fs.existsSync(req.watermarkPath));
      const buildArgs = (encoder: string): string[] => {
        const args = [...preArgs, '-i', input];
        if (hasImageWm && req.watermarkPath) {
          args.push('-i', req.watermarkPath);
          const pre = vfParts.length > 0 ? `${vfParts.join(',')}[base];[base]` : '[0:v]';
          const alpha = Math.max(0.1, Math.min(1, req.watermarkOpacity ?? 0.8));
          args.push(
            '-filter_complex',
            `[1:v]format=rgba,colorchannelmixer=aa=${alpha}[wm];${pre}[wm]overlay=${overlayCoords(req.watermarkPosition)}[outv]`,
            '-map',
            '[outv]',
          );
          if (probe.hasAudio && !req.removeAudio && req.operation !== 'mute') args.push('-map', '0:a?');
        } else if (vfParts.length > 0) {
          args.push('-vf', vfParts.join(','));
        }

        if (req.fps && req.fps > 0) args.push('-r', String(req.fps));

        const copySafe = vfParts.length === 0 && !hasImageWm && encChoice.encoder === 'copy';
        args.push(...buildVideoEncoderArgs(copySafe ? 'copy' : encoder, req.crf ?? 23, bitrateKbps));
        if (!copySafe && (outExt === 'mp4' || outExt === 'mov')) {
          args.push('-pix_fmt', 'yuv420p', '-movflags', '+faststart');
        }

        if (req.removeAudio || req.operation === 'mute') {
          args.push('-an');
        } else if (afParts.length > 0) {
          args.push('-af', afParts.join(','), '-c:a', outExt === 'webm' ? 'libopus' : 'aac', '-b:a', '192k');
        } else {
          args.push('-c:a', outExt === 'webm' ? 'libopus' : 'aac', '-b:a', '192k');
        }
        args.push(outputPath);
        return args;
      };

      const targetDur =
        req.operation === 'speed' && req.speed ? clipDuration / Math.max(0.25, req.speed) : clipDuration;
      const runRes = await runFfmpegWithGpuFallback(
        ffmpegPath,
        buildArgs,
        encChoice,
        targetDur,
        helpers.signal,
        helpers.reportProgress,
      );

      ctx.store.addHistory({
        kind: 'video',
        title: label,
        source: input,
        outputPath,
        status: 'completed',
        sizeBytes: fileSizeSafe(outputPath),
      });

      if (runRes.fellBackToCpu) {
        ctx.showToast('info', 'Switched to CPU encoder', `Hardware encoder unavailable; completed with ${runRes.usedEncoder}`);
      }

      return { outputPath, totalBytes: fileSizeSafe(outputPath) };
    },
  );

  return {
    ok: true,
    jobId: job.id,
    outputPath,
    message: `Queued ${label} (${encChoice.isHardware ? encChoice.encoder : 'CPU'})`,
  };
}

// ── Audio Operations ───────────────────────────────────────────────────────

const EQ_FREQS = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];

const EQ_PRESET_BANDS: Record<string, number[]> = {
  flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  'bass-boost': [6, 5, 4, 2, 0, 0, 0, 1, 2, 2],
  vocal: [-2, -2, 0, 2, 4, 4, 3, 1, 0, -1],
  treble: [-2, -1, 0, 0, 0, 1, 3, 5, 6, 7],
  podcast: [-3, -2, 0, 3, 4, 3, 2, 1, -1, -2],
  rock: [4, 3, 1, -1, -1, 1, 3, 4, 5, 4],
  electronic: [5, 4, 2, 0, -2, 0, 2, 4, 5, 4],
  night: [3, 2, 1, 0, -1, -1, -2, -2, -1, 0],
};

function audioCodecArgs(format: string, bitrateKbps = 320, sampleRate?: number, channels?: number): string[] {
  const args: string[] = [];
  if (sampleRate && sampleRate > 0) args.push('-ar', String(sampleRate));
  if (channels && (channels === 1 || channels === 2)) args.push('-ac', String(channels));
  switch (format) {
    case 'flac':
      args.push('-c:a', 'flac');
      break;
    case 'wav':
      args.push('-c:a', 'pcm_s16le');
      break;
    case 'opus':
      args.push('-c:a', 'libopus', '-b:a', `${Math.min(256, bitrateKbps)}k`);
      break;
    case 'ogg':
      args.push('-c:a', 'libvorbis', '-b:a', `${bitrateKbps}k`);
      break;
    case 'm4a':
    case 'aac':
    case 'm4r':
      args.push('-c:a', 'aac', '-b:a', `${Math.min(320, bitrateKbps)}k`);
      if (format === 'm4r') args.push('-f', 'ipod');
      break;
    default:
      args.push('-c:a', 'libmp3lame', '-b:a', `${bitrateKbps}k`);
  }
  return args;
}

async function handleAudioOp(ctx: MainContext, req: ExtraAudioReq): Promise<OpResult> {
  const input = req.inputPaths?.[0];
  if (!input || !fs.existsSync(input)) {
    return { ok: false, error: 'Please select a valid audio file first.' };
  }

  const ffmpegPath = await ctx.engines.resolvePath('ffmpeg');
  if (!ffmpegPath && req.operation !== 'probe') {
    return { ok: false, error: 'FFmpeg is not installed. Check Settings -> Engine & GPU.' };
  }

  if (req.operation === 'probe' || req.operation === 'id3-read') {
    const info = await probeMedia(ctx, input);
    let peaks: number[] = [];
    if (ffmpegPath && req.operation === 'probe') {
      try {
        peaks = await extractWaveformPeaks(ffmpegPath, input, req.peaksCount ?? 180);
      } catch {
        peaks = [];
      }
    }
    return { ok: true, meta: { ...info, peaks, tags: info.tags } };
  }

  if (req.operation === 'waveform') {
    const info = await probeMedia(ctx, input);
    try {
      const peaks = await extractWaveformPeaks(ffmpegPath!, input, req.peaksCount ?? 180);
      return { ok: true, meta: { peaks, duration: info.duration, sampleRate: info.sampleRate, channels: info.channels } };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  const probe = await probeMedia(ctx, input);
  const outDir = getDefaultOutDir(ctx, input, req.outputDir);
  const baseName = path.parse(input).name;
  const format =
    req.operation === 'ringtone'
      ? (req.ringtoneFormat ?? 'm4r')
      : (req.format || 'mp3').toLowerCase().replace(/^\./, '');

  const outputPath =
    req.outputPath || uniqueOutputPath(outDir, `${baseName}_${req.operation === 'id3-write' ? 'tagged' : req.operation}`, format);
  const label = `Audio ${req.operation}: ${path.basename(input)}`;

  const job = ctx.queue.enqueue(
    {
      kind: 'audio',
      title: label,
      subtitle: `${format.toUpperCase()} · ${req.bitrateKbps ?? 320} kbps`,
      source: input,
      outputPath,
      outputDir: outDir,
      formatLabel: format.toUpperCase(),
      engineLabel: 'FFmpeg',
      totalBytes: probe.sizeBytes,
    },
    async (_job, helpers) => {
      if (req.operation === 'merge') {
        if (req.inputPaths.length < 2) throw new Error('Select at least 2 audio tracks to merge.');
        const crossfade = Math.max(0, Math.min(10, req.crossfadeSec ?? 0));
        let totalDur = 0;
        for (const p of req.inputPaths) totalDur += (await probeMedia(ctx, p)).duration;
        const inputs = req.inputPaths.flatMap((p) => ['-i', p]);
        if (crossfade > 0 && req.inputPaths.length >= 2) {
          let chain = '';
          let prev = '[0:a]';
          for (let i = 1; i < req.inputPaths.length; i++) {
            const outLabel = i === req.inputPaths.length - 1 ? '[aout]' : `[a${i}]`;
            chain += `${prev}[${i}:a]acrossfade=d=${crossfade}:c1=tri:c2=tri${outLabel};`;
            prev = outLabel;
          }
          const args = [...inputs, '-filter_complex', chain.slice(0, -1), '-map', '[aout]', ...audioCodecArgs(format, req.bitrateKbps, req.sampleRate, req.channels), outputPath];
          await runFfmpeg(ffmpegPath!, { args, totalDurationSec: Math.max(1, totalDur - crossfade * (req.inputPaths.length - 1)), signal: helpers.signal, onProgress: helpers.reportProgress });
        } else {
          const refs = req.inputPaths.map((_, i) => `[${i}:a]`).join('');
          const args = [...inputs, '-filter_complex', `${refs}concat=n=${req.inputPaths.length}:v=0:a=1[aout]`, '-map', '[aout]', ...audioCodecArgs(format, req.bitrateKbps, req.sampleRate, req.channels), outputPath];
          await runFfmpeg(ffmpegPath!, { args, totalDurationSec: totalDur, signal: helpers.signal, onProgress: helpers.reportProgress });
        }
        return { outputPath, totalBytes: fileSizeSafe(outputPath) };
      }

      if (req.operation === 'id3-write') {
        const metaArgs: string[] = [];
        if (req.tags) {
          if (req.tags.title !== undefined) metaArgs.push('-metadata', `title=${req.tags.title}`);
          if (req.tags.artist !== undefined) metaArgs.push('-metadata', `artist=${req.tags.artist}`);
          if (req.tags.album !== undefined) metaArgs.push('-metadata', `album=${req.tags.album}`);
          if (req.tags.year !== undefined) metaArgs.push('-metadata', `date=${req.tags.year}`);
          if (req.tags.genre !== undefined) metaArgs.push('-metadata', `genre=${req.tags.genre}`);
          if (req.tags.track !== undefined) metaArgs.push('-metadata', `track=${req.tags.track}`);
        }
        const args = ['-i', input, '-map', '0', '-c', 'copy', ...metaArgs, outputPath];
        await runFfmpeg(ffmpegPath!, { args, totalDurationSec: probe.duration, signal: helpers.signal, onProgress: helpers.reportProgress });
        return { outputPath, totalBytes: fileSizeSafe(outputPath) };
      }

      // Build unified audio filter chain
      const af: string[] = [];
      const startSec = parseTimeToSeconds(req.startTime);
      const endSec = req.endTime ? parseTimeToSeconds(req.endTime) : probe.duration;
      const clipDur = (req.operation === 'trim' || req.operation === 'ringtone') && endSec > startSec ? endSec - startSec : probe.duration || 10;

      // EQ bands
      const bands =
        req.eqBands && req.eqBands.length === 10
          ? req.eqBands
          : req.eqPreset && req.eqPreset !== 'flat'
            ? (EQ_PRESET_BANDS[req.eqPreset] ?? [])
            : [];
      if (bands.length === 10) {
        bands.forEach((gain, idx) => {
          if (Math.abs(gain) > 0.05) {
            af.push(`equalizer=f=${EQ_FREQS[idx]}:t=o:w=1:g=${gain.toFixed(1)}`);
          }
        });
      }

      // Slowed + Reverb
      if (req.slowedReverb) {
        const sr = probe.sampleRate || 44100;
        const slowFactor = 0.82;
        af.push(`asetrate=${Math.round(sr * slowFactor)}`, `aresample=${sr}`);
        const decay = Math.max(0.1, Math.min(0.9, req.reverbDecay ?? 0.5));
        const wet = Math.max(0.1, Math.min(0.9, req.reverbWet ?? 0.45));
        af.push(`aecho=0.8:${(1 - wet * 0.3).toFixed(2)}:60|120:${decay.toFixed(2)}|${(decay * 0.6).toFixed(2)}`);
      } else {
        // Pitch shift (semitones) & Tempo/Speed
        const sr = probe.sampleRate || 44100;
        const pitch = req.pitchSemitones ?? 0;
        const tempo = Math.max(0.5, Math.min(2.0, req.tempo ?? 1));
        if (Math.abs(pitch) > 0.05) {
          const factor = Math.pow(2, pitch / 12);
          af.push(`asetrate=${Math.round(sr * factor)}`, `aresample=${sr}`);
          const compensate = tempo / factor;
          let rem = Math.max(0.25, Math.min(4, compensate));
          while (rem > 2) {
            af.push('atempo=2.0');
            rem /= 2;
          }
          while (rem < 0.5) {
            af.push('atempo=0.5');
            rem /= 0.5;
          }
          af.push(`atempo=${rem.toFixed(4)}`);
        } else if (Math.abs(tempo - 1) > 0.01) {
          af.push(`atempo=${tempo.toFixed(4)}`);
        }
        if (req.reverb) {
          const decay = Math.max(0.1, Math.min(0.9, req.reverbDecay ?? 0.45));
          af.push(`aecho=0.8:0.88:60|110:${decay.toFixed(2)}|${(decay * 0.55).toFixed(2)}`);
        }
      }

      // Gain / Volume
      if (req.gainDb && Math.abs(req.gainDb) > 0.05) {
        af.push(`volume=${req.gainDb.toFixed(1)}dB`);
      }

      // Denoise
      if (req.operation === 'denoise') {
        af.push('highpass=f=80', 'lowpass=f=12000', 'afftdn=nf=-25');
      }

      // Silence removal
      if (req.operation === 'silence-remove') {
        // Coerce + clamp: IPC payloads are unvalidated at runtime, and raw
        // values are interpolated into the ffmpeg filter graph.
        const dbRaw = Number(req.silenceDb ?? -40);
        const db = Number.isFinite(dbRaw) ? Math.max(-90, Math.min(0, dbRaw)) : -40;
        const dRaw = Number(req.silenceDurationSec ?? 0.5);
        const d = Number.isFinite(dRaw) ? Math.max(0, Math.min(60, dRaw)) : 0.5;
        af.push(`silenceremove=stop_periods=-1:stop_duration=${d.toFixed(2)}:stop_threshold=${db.toFixed(1)}dB`);
      }

      // Fade In / Out
      const fadeIn = Math.max(0, req.fadeInSec ?? 0);
      const fadeOut = Math.max(0, req.fadeOutSec ?? 0);
      if (fadeIn > 0) af.push(`afade=t=in:st=0:d=${fadeIn.toFixed(2)}`);
      if (fadeOut > 0 && clipDur > fadeOut) {
        af.push(`afade=t=out:st=${Math.max(0, clipDur - fadeOut).toFixed(2)}:d=${fadeOut.toFixed(2)}`);
      }

      // Loudness Normalization (-14 LUFS default)
      if (req.operation === 'normalize' || req.targetLufs !== undefined) {
        const lufs = req.targetLufs ?? -14;
        af.push(`loudnorm=I=${lufs}:TP=-1.5:LRA=11`);
      }

      const preArgs: string[] = [];
      if ((req.operation === 'trim' || req.operation === 'ringtone' || req.startTime) && startSec > 0) {
        preArgs.push('-ss', secondsToTimestamp(startSec));
      }
      if ((req.operation === 'trim' || req.operation === 'ringtone' || req.endTime) && req.endTime && endSec > startSec) {
        const cappedEnd = req.operation === 'ringtone' ? Math.min(endSec, startSec + 40) : endSec;
        preArgs.push('-to', secondsToTimestamp(cappedEnd));
      } else if (req.operation === 'ringtone') {
        preArgs.push('-t', '30');
      }

      const args = [
        ...preArgs,
        '-i',
        input,
        '-vn',
        ...(af.length > 0 ? ['-af', af.join(',')] : []),
        ...audioCodecArgs(format, req.bitrateKbps ?? 320, req.sampleRate, req.channels),
        outputPath,
      ];

      await runFfmpeg(ffmpegPath!, {
        args,
        totalDurationSec: clipDur,
        signal: helpers.signal,
        onProgress: helpers.reportProgress,
      });

      ctx.store.addHistory({
        kind: 'audio',
        title: label,
        source: input,
        outputPath,
        status: 'completed',
        sizeBytes: fileSizeSafe(outputPath),
      });

      return { outputPath, totalBytes: fileSizeSafe(outputPath) };
    },
  );

  return { ok: true, jobId: job.id, outputPath, message: `Queued ${label}` };
}

// ── Image Operations (Sharp 0.33.5) ────────────────────────────────────────

function makeWatermarkSvg(text: string, width: number, height: number, opacity: number, pos: string, color = '#ffffff', fontSize = 36): Buffer {
  const safeText = escapeXml(text);
  const clampedFont = Math.max(12, Math.min(180, fontSize));
  const pad = Math.max(16, Math.round(clampedFont * 0.6));
  let x = width - pad;
  let y = height - pad;
  let anchor = 'end';
  let baseline = 'auto';

  switch (pos) {
    case 'top-left':
      x = pad;
      y = pad + clampedFont;
      anchor = 'start';
      break;
    case 'top-right':
      x = width - pad;
      y = pad + clampedFont;
      anchor = 'end';
      break;
    case 'bottom-left':
      x = pad;
      y = height - pad;
      anchor = 'start';
      break;
    case 'center':
      x = Math.round(width / 2);
      y = Math.round(height / 2);
      anchor = 'middle';
      baseline = 'middle';
      break;
    default:
      x = width - pad;
      y = height - pad;
      anchor = 'end';
  }

  const svg = `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
    <style>
      .wm {
        fill: ${escapeXml(color)};
        fill-opacity: ${Math.max(0.05, Math.min(1, opacity)).toFixed(2)};
        font-size: ${clampedFont}px;
        font-weight: 700;
        font-family: Inter, Segoe UI, Arial, sans-serif;
        filter: drop-shadow(0px 2px 6px rgba(0,0,0,0.55));
      }
    </style>
    <text x="${x}" y="${y}" text-anchor="${anchor}" dominant-baseline="${baseline}" class="wm">${safeText}</text>
  </svg>`;
  return Buffer.from(svg);
}

type SharpInstance = ReturnType<typeof sharp>;
type SharpOverlayOptions = Parameters<SharpInstance['composite']>[0][number];

function encodeSharpFormat(
  pipeline: SharpInstance,
  format: string,
  quality: number,
  optimizePalette: boolean,
): { pipeline: SharpInstance; mime: string; ext: string } {
  const q = Math.max(1, Math.min(100, Math.round(quality)));
  const fmt = format.toLowerCase();
  if (fmt === 'png') {
    return {
      pipeline: pipeline.png({ compressionLevel: 9, palette: optimizePalette, quality: optimizePalette ? q : 100 }),
      mime: 'image/png',
      ext: 'png',
    };
  }
  if (fmt === 'jpg' || fmt === 'jpeg') {
    return {
      pipeline: pipeline.jpeg({ quality: q, mozjpeg: optimizePalette }),
      mime: 'image/jpeg',
      ext: 'jpg',
    };
  }
  if (fmt === 'avif') {
    return {
      pipeline: pipeline.avif({ quality: q }),
      mime: 'image/avif',
      ext: 'avif',
    };
  }
  if (fmt === 'tiff' || fmt === 'tif') {
    return {
      pipeline: pipeline.tiff({ quality: q }),
      mime: 'image/tiff',
      ext: 'tiff',
    };
  }
  if (fmt === 'gif') {
    return {
      pipeline: pipeline.gif({ colours: optimizePalette ? 128 : 256 }),
      mime: 'image/gif',
      ext: 'gif',
    };
  }
  return {
    pipeline: pipeline.webp({ quality: q, effort: 4 }),
    mime: 'image/webp',
    ext: 'webp',
  };
}

async function handleImageOp(ctx: MainContext, req: ExtraImageReq): Promise<OpResult> {
  const input = req.inputPaths?.[0];
  if (!input || !fs.existsSync(input)) {
    return { ok: false, error: 'Please select a valid image file first.' };
  }

  try {
    const origBytes = fileSizeSafe(input);
    const meta = await sharp(input).metadata();

    if (req.operation === 'probe' || req.operation === 'read-exif') {
      const maxPrev = 1000;
      const origBuf = await sharp(input)
        .rotate()
        .resize({ width: maxPrev, height: maxPrev, fit: 'inside', withoutEnlargement: true })
        .png()
        .toBuffer();
      return {
        ok: true,
        sizeBytes: origBytes,
        meta: {
          width: meta.width ?? 0,
          height: meta.height ?? 0,
          format: meta.format ?? path.extname(input).replace(/^\./, '').toLowerCase(),
          space: meta.space,
          channels: meta.channels,
          density: meta.density,
          hasAlpha: Boolean(meta.hasAlpha),
          hasProfile: Boolean(meta.hasProfile),
          hasExif: Boolean(meta.exif && meta.exif.length > 0),
          exifBytes: meta.exif?.length ?? 0,
          iccBytes: meta.icc?.length ?? 0,
          iptcBytes: meta.iptc?.length ?? 0,
          xmpBytes: meta.xmp?.length ?? 0,
          sizeBytes: origBytes,
          originalDataUrl: `data:image/png;base64,${origBuf.toString('base64')}`,
        },
      };
    }

    if (req.operation === 'favicon-pack') {
      const outDir = getDefaultOutDir(ctx, input, req.outputDir);
      const packDir = path.join(outDir, `${path.parse(input).name}_icons`);
      ensureDir(packDir);
      const sizes = req.faviconSizes && req.faviconSizes.length > 0 ? req.faviconSizes : [16, 32, 48, 64, 128, 180, 192, 512];
      const outputPaths: string[] = [];
      const icoEntries: Array<{ size: number; data: Buffer }> = [];

      for (const s of sizes) {
        const buf = await sharp(input)
          .resize(s, s, { fit: 'cover' })
          .png({ compressionLevel: 9 })
          .toBuffer();
        const fileName = s === 180 ? 'apple-touch-icon.png' : `icon-${s}x${s}.png`;
        const p = path.join(packDir, fileName);
        fs.writeFileSync(p, buf);
        outputPaths.push(p);
        if (s <= 256 && [16, 32, 48, 64].includes(s)) {
          icoEntries.push({ size: s, data: buf });
        }
      }
      if (req.generateIco !== false && icoEntries.length > 0) {
        const icoPath = path.join(packDir, 'favicon.ico');
        fs.writeFileSync(icoPath, buildIcoBuffer(icoEntries));
        outputPaths.push(icoPath);
      }
      ctx.store.addHistory({
        kind: 'image',
        title: `Icon Pack (${outputPaths.length} files): ${path.basename(input)}`,
        source: input,
        outputPath: packDir,
        status: 'completed',
      });
      return {
        ok: true,
        outputPath: packDir,
        outputPaths,
        message: `Generated ${outputPaths.length} icons in ${packDir}`,
      };
    }

    if (req.operation === 'sprite-sheet') {
      if (req.inputPaths.length < 2) return { ok: false, error: 'Select at least 2 images for a collage.' };
      const cols = Math.max(1, Math.min(8, req.collageCols ?? Math.ceil(Math.sqrt(req.inputPaths.length))));
      const rows = Math.ceil(req.inputPaths.length / cols);
      const gap = Math.max(0, Math.min(80, req.collageGap ?? 12));
      const tileW = Math.max(100, Math.min(1200, req.collageTileWidth ?? 480));
      const tileH = Math.max(100, Math.min(1200, req.collageTileHeight ?? 360));
      const bg = req.collageBg || '#0f1117';
      const canvasW = cols * tileW + (cols + 1) * gap;
      const canvasH = rows * tileH + (rows + 1) * gap;

      const composites: SharpOverlayOptions[] = [];
      for (let i = 0; i < req.inputPaths.length; i++) {
        const r = Math.floor(i / cols);
        const c = i % cols;
        const tileBuf = await sharp(req.inputPaths[i]).rotate().resize(tileW, tileH, { fit: 'cover' }).png().toBuffer();
        composites.push({
          input: tileBuf,
          left: gap + c * (tileW + gap),
          top: gap + r * (tileH + gap),
        });
      }
      const outDir = getDefaultOutDir(ctx, input, req.outputDir);
      const fmt = req.format && req.format !== 'bmp' && req.format !== 'ico' ? req.format : 'png';
      const outputPath = req.outputPath || uniqueOutputPath(outDir, 'collage', fmt);
      const baseCanvas = sharp({ create: { width: canvasW, height: canvasH, channels: 4, background: bg } }).composite(composites);
      const encoded = encodeSharpFormat(baseCanvas, fmt, req.quality ?? 90, true);
      const buf = await encoded.pipeline.toBuffer();
      if (!req.previewOnly) {
        fs.writeFileSync(outputPath, buf);
        ctx.store.addHistory({ kind: 'image', title: `Collage (${req.inputPaths.length} images)`, outputPath, status: 'completed', sizeBytes: buf.length });
      }
      const prevBuf = await sharp(buf).resize({ width: 960, height: 960, fit: 'inside', withoutEnlargement: true }).toBuffer();
      return {
        ok: true,
        outputPath: req.previewOnly ? undefined : outputPath,
        sizeBytes: buf.length,
        meta: {
          width: canvasW,
          height: canvasH,
          compressedBytes: buf.length,
          previewDataUrl: `data:${encoded.mime};base64,${prevBuf.toString('base64')}`,
        },
      };
    }

    // Standard single-image transform pipeline
    let pipeline = sharp(input).rotate(); // auto-orient first

    // Crop
    if (req.cropRect && req.cropRect.width > 0 && req.cropRect.height > 0) {
      const w = meta.width ?? 1000;
      const h = meta.height ?? 1000;
      const left = Math.max(0, Math.min(w - 1, Math.round(req.cropRect.left)));
      const top = Math.max(0, Math.min(h - 1, Math.round(req.cropRect.top)));
      const cw = Math.max(1, Math.min(w - left, Math.round(req.cropRect.width)));
      const ch = Math.max(1, Math.min(h - top, Math.round(req.cropRect.height)));
      pipeline = pipeline.extract({ left, top, width: cw, height: ch });
    }

    // Rotate / Flip
    if (req.rotateAngle && req.rotateAngle % 360 !== 0) {
      pipeline = pipeline.rotate(req.rotateAngle);
    }
    if (req.flipH) pipeline = pipeline.flop();
    if (req.flipV) pipeline = pipeline.flip();

    // Resize
    if (req.width || req.height) {
      pipeline = pipeline.resize({
        width: req.width ? Math.round(req.width) : undefined,
        height: req.height ? Math.round(req.height) : undefined,
        fit: req.maintainAspect === false ? 'fill' : (req.fit ?? 'inside'),
        withoutEnlargement: false,
      });
    }

    // Filters & Color
    const modulateOpts: { brightness?: number; saturation?: number } = {};
    if (req.brightness !== undefined && Math.abs(req.brightness - 1) > 0.01) {
      modulateOpts.brightness = Math.max(0.2, Math.min(2.5, req.brightness));
    }
    if (req.saturation !== undefined && Math.abs(req.saturation - 1) > 0.01) {
      modulateOpts.saturation = Math.max(0, Math.min(3, req.saturation));
    }
    if (Object.keys(modulateOpts).length > 0) {
      pipeline = pipeline.modulate(modulateOpts);
    }
    if (req.contrast !== undefined && Math.abs(req.contrast - 1) > 0.01) {
      const c = Math.max(0.2, Math.min(3, req.contrast));
      pipeline = pipeline.linear(c, -(128 * (c - 1)));
    }
    if (req.grayscale) pipeline = pipeline.grayscale();
    if (req.sepia) {
      pipeline = pipeline.recomb([
        [0.393, 0.769, 0.189],
        [0.349, 0.686, 0.168],
        [0.272, 0.534, 0.131],
      ]);
    }
    if (req.tintHex && /^#[0-9a-f]{6}$/i.test(req.tintHex)) {
      pipeline = pipeline.tint(req.tintHex);
    }
    if (req.sharpen) pipeline = pipeline.sharpen();
    if (req.blurSigma && req.blurSigma >= 0.3 && !req.region) {
      pipeline = pipeline.blur(Math.min(50, req.blurSigma));
    }

    // Materialize intermediate buffer for region blur/pixelate or watermark compositing
    const needsComposite = Boolean(req.region || req.watermarkText || req.watermarkImagePath);
    if (needsComposite) {
      const baseBuf = await pipeline.png().toBuffer();
      const baseMeta = await sharp(baseBuf).metadata();
      const bw = baseMeta.width ?? 1;
      const bh = baseMeta.height ?? 1;
      const overlays: SharpOverlayOptions[] = [];

      if (req.region && req.region.width > 4 && req.region.height > 4) {
        const left = Math.max(0, Math.min(bw - 1, Math.round(req.region.left)));
        const top = Math.max(0, Math.min(bh - 1, Math.round(req.region.top)));
        const rw = Math.max(1, Math.min(bw - left, Math.round(req.region.width)));
        const rh = Math.max(1, Math.min(bh - top, Math.round(req.region.height)));
        let patch = sharp(baseBuf).extract({ left, top, width: rw, height: rh });
        if (req.region.mode === 'pixelate') {
          const px = Math.max(4, Math.min(64, req.pixelateSize ?? 14));
          const sw = Math.max(1, Math.floor(rw / px));
          const sh = Math.max(1, Math.floor(rh / px));
          const small = await patch.resize(sw, sh, { kernel: 'nearest' }).toBuffer();
          patch = sharp(small).resize(rw, rh, { kernel: 'nearest' });
        } else {
          patch = patch.blur(Math.max(4, Math.min(60, req.blurSigma ?? 18)));
        }
        overlays.push({ input: await patch.png().toBuffer(), left, top });
      }

      if (req.watermarkText && req.watermarkText.trim()) {
        overlays.push({
          input: makeWatermarkSvg(
            req.watermarkText.trim(),
            bw,
            bh,
            req.watermarkOpacity ?? 0.75,
            req.watermarkPosition ?? 'bottom-right',
            req.watermarkColor ?? '#ffffff',
            req.watermarkFontSize ?? Math.max(20, Math.round(bw / 26)),
          ),
        });
      }

      if (req.watermarkImagePath && fs.existsSync(req.watermarkImagePath)) {
        const wmMaxW = Math.max(32, Math.round(bw * 0.25));
        const wmBuf = await sharp(req.watermarkImagePath)
          .resize({ width: wmMaxW, withoutEnlargement: true })
          .ensureAlpha(req.watermarkOpacity ?? 0.8)
          .png()
          .toBuffer();
        const wmMeta = await sharp(wmBuf).metadata();
        const ww = wmMeta.width ?? 64;
        const wh = wmMeta.height ?? 64;
        let left = bw - ww - 24;
        let top = bh - wh - 24;
        if (req.watermarkPosition === 'top-left') { left = 24; top = 24; }
        else if (req.watermarkPosition === 'top-right') { left = bw - ww - 24; top = 24; }
        else if (req.watermarkPosition === 'bottom-left') { left = 24; top = bh - wh - 24; }
        else if (req.watermarkPosition === 'center') { left = Math.round((bw - ww) / 2); top = Math.round((bh - wh) / 2); }
        overlays.push({ input: wmBuf, left: Math.max(0, left), top: Math.max(0, top) });
      }

      pipeline = sharp(baseBuf).composite(overlays);
    }

    // Metadata stripping (default true for privacy)
    const shouldStrip = req.operation === 'strip-exif' || req.stripMetadata !== false;
    if (!shouldStrip) {
      pipeline = pipeline.withMetadata();
    }

    const fmt = (req.format || meta.format || 'webp').toLowerCase();
    const outDir = getDefaultOutDir(ctx, input, req.outputDir);
    const baseName = path.parse(input).name;

    // Handle BMP via ffmpeg fallback
    if (fmt === 'bmp' && !req.previewOnly) {
      const ffmpegPath = await ctx.engines.resolvePath('ffmpeg');
      if (!ffmpegPath) return { ok: false, error: 'FFmpeg is required for BMP export.' };
      const tmpPng = path.join(os.tmpdir(), `omnibox_bmp_${Date.now()}.png`);
      await pipeline.png().toFile(tmpPng);
      const outputPath = req.outputPath || uniqueOutputPath(outDir, `${baseName}_out`, 'bmp');
      await runFfmpeg(ffmpegPath, { args: ['-i', tmpPng, outputPath] });
      try { fs.unlinkSync(tmpPng); } catch { /* ignore */ }
      const sizeBytes = fileSizeSafe(outputPath);
      return { ok: true, outputPath, sizeBytes, meta: { originalBytes: origBytes, compressedBytes: sizeBytes } };
    }

    // Handle single ICO export
    if (fmt === 'ico' && !req.previewOnly) {
      const baseBuf = await pipeline.png().toBuffer();
      const entries: Array<{ size: number; data: Buffer }> = [];
      for (const s of [16, 32, 48, 64]) {
        entries.push({ size: s, data: await sharp(baseBuf).resize(s, s, { fit: 'cover' }).png().toBuffer() });
      }
      const outputPath = req.outputPath || uniqueOutputPath(outDir, baseName, 'ico');
      const icoBuf = buildIcoBuffer(entries);
      fs.writeFileSync(outputPath, icoBuf);
      return { ok: true, outputPath, sizeBytes: icoBuf.length, meta: { originalBytes: origBytes, compressedBytes: icoBuf.length } };
    }

    const encoded = encodeSharpFormat(pipeline, fmt, req.quality ?? 85, req.optimizePalette !== false);
    const outBuf = await encoded.pipeline.toBuffer();
    const outMeta = await sharp(outBuf).metadata();
    const savingsPercent = origBytes > 0 ? Math.round(((origBytes - outBuf.length) / origBytes) * 100) : 0;

    let outputPath: string | undefined;
    if (!req.previewOnly) {
      outputPath =
        req.outputPath ||
        uniqueOutputPath(outDir, `${baseName}_${req.operation === 'strip-exif' ? 'clean' : 'edit'}`, encoded.ext);
      fs.writeFileSync(outputPath, outBuf);
      ctx.store.addHistory({
        kind: 'image',
        title: `Image ${req.operation}: ${path.basename(input)} -> ${encoded.ext.toUpperCase()}`,
        source: input,
        outputPath,
        status: 'completed',
        sizeBytes: outBuf.length,
      });
    }

    // Resize preview buffer so split slider stays ultra snappy even for 20MP photos
    const maxPrev = req.maxPreviewDim ?? 1200;
    const prevBuf = await sharp(outBuf)
      .resize({ width: maxPrev, height: maxPrev, fit: 'inside', withoutEnlargement: true })
      .toBuffer();

    return {
      ok: true,
      outputPath,
      sizeBytes: outBuf.length,
      message: req.previewOnly
        ? `Preview: ${formatBytesShort(origBytes)} -> ${formatBytesShort(outBuf.length)} (${savingsPercent >= 0 ? `-${savingsPercent}%` : `+${Math.abs(savingsPercent)}%`})`
        : `Saved ${path.basename(outputPath!)} (${formatBytesShort(outBuf.length)})`,
      meta: {
        originalBytes: origBytes,
        compressedBytes: outBuf.length,
        savingsPercent,
        width: outMeta.width ?? meta.width,
        height: outMeta.height ?? meta.height,
        format: encoded.ext,
        previewDataUrl: `data:${encoded.mime};base64,${prevBuf.toString('base64')}`,
      },
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

// ── Data / Document Conversions (js-yaml / papaparse / pure Node) ──────────

function jsonToXml(obj: unknown, rootName = 'root'): string {
  const serialize = (val: unknown, key: string): string => {
    const tag = key.replace(/[^a-zA-Z0-9_-]/g, '_') || 'item';
    if (Array.isArray(val)) {
      return val.map((item) => serialize(item, tag === 'root' ? 'item' : tag)).join('\n');
    }
    if (val !== null && typeof val === 'object') {
      const inner = Object.entries(val as Record<string, unknown>)
        .map(([k, v]) => serialize(v, k))
        .join('\n');
      return `<${tag}>\n${inner}\n</${tag}>`;
    }
    return `<${tag}>${escapeXml(String(val ?? ''))}</${tag}>`;
  };
  return `<?xml version="1.0" encoding="UTF-8"?>\n${serialize(obj, rootName)}`;
}

function simpleMarkdownToHtml(md: string): string {
  const escaped = md
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const lines = escaped.split(/\r?\n/).map((line) => {
    if (line.startsWith('### ')) return `<h3>${line.slice(4)}</h3>`;
    if (line.startsWith('## ')) return `<h2>${line.slice(3)}</h2>`;
    if (line.startsWith('# ')) return `<h1>${line.slice(2)}</h1>`;
    if (line.startsWith('- ')) return `<li>${line.slice(2)}</li>`;
    if (line.trim() === '') return '';
    return `<p>${line.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/\*(.+?)\*/g, '<em>$1</em>').replace(/`(.+?)`/g, '<code>$1</code>')}</p>`;
  });
  return `<!doctype html><html><head><meta charset="utf-8"><title>Document</title></head><body>\n${lines.join('\n')}\n</body></html>`;
}

async function convertDataFile(inputPath: string, targetExt: string, outputPath: string): Promise<void> {
  const srcExt = path.extname(inputPath).toLowerCase().replace(/^\./, '');
  const raw = fs.readFileSync(inputPath, 'utf8');

  let parsed: unknown = null;
  if (srcExt === 'json') parsed = JSON.parse(raw);
  else if (srcExt === 'yaml' || srcExt === 'yml') parsed = yaml.load(raw);
  else if (srcExt === 'csv' || srcExt === 'tsv') {
    const res = Papa.parse(raw, { header: true, skipEmptyLines: true, delimiter: srcExt === 'tsv' ? '\t' : ',' });
    parsed = res.data;
  } else if (srcExt === 'md' || srcExt === 'markdown') {
    if (targetExt === 'html' || targetExt === 'htm') {
      fs.writeFileSync(outputPath, simpleMarkdownToHtml(raw), 'utf8');
      return;
    }
    if (targetExt === 'txt') {
      fs.writeFileSync(outputPath, raw.replace(/[#*_`>~]/g, ''), 'utf8');
      return;
    }
  } else if (srcExt === 'txt' || srcExt === 'log') {
    if (targetExt === 'json') {
      fs.writeFileSync(outputPath, JSON.stringify({ lines: raw.split(/\r?\n/) }, null, 2), 'utf8');
      return;
    }
    if (targetExt === 'html') {
      fs.writeFileSync(outputPath, `<pre>${escapeXml(raw)}</pre>`, 'utf8');
      return;
    }
    fs.writeFileSync(outputPath, raw, 'utf8');
    return;
  }

  if (parsed === null) {
    throw new Error(`Direct ${srcExt.toUpperCase()} -> ${targetExt.toUpperCase()} conversion is not supported locally.`);
  }

  if (targetExt === 'json') {
    fs.writeFileSync(outputPath, JSON.stringify(parsed, null, 2), 'utf8');
  } else if (targetExt === 'yaml' || targetExt === 'yml') {
    fs.writeFileSync(outputPath, yaml.dump(parsed, { indent: 2 }), 'utf8');
  } else if (targetExt === 'csv' || targetExt === 'tsv') {
    const rows = Array.isArray(parsed) ? parsed : [parsed];
    fs.writeFileSync(outputPath, Papa.unparse(rows as object[], { delimiter: targetExt === 'tsv' ? '\t' : ',' }), 'utf8');
  } else if (targetExt === 'xml') {
    fs.writeFileSync(outputPath, jsonToXml(parsed), 'utf8');
  } else if (targetExt === 'txt') {
    fs.writeFileSync(outputPath, JSON.stringify(parsed, null, 2), 'utf8');
  } else {
    throw new Error(`Target format .${targetExt} is not supported for structured data conversion.`);
  }
}

// ── Universal Converter Router ─────────────────────────────────────────────

const VIDEO_EXTS = new Set(['mp4', 'mkv', 'mov', 'avi', 'webm', 'flv', 'wmv', 'm4v', 'ts', 'mts', 'mpg', 'mpeg', '3gp']);
const AUDIO_EXTS = new Set(['mp3', 'flac', 'wav', 'm4a', 'aac', 'ogg', 'opus', 'wma', 'aiff', 'alac', 'm4r']);
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'avif', 'tiff', 'tif', 'gif', 'bmp', 'heic', 'heif', 'ico']);
const DATA_EXTS = new Set(['json', 'yaml', 'yml', 'csv', 'tsv', 'xml', 'txt', 'md', 'markdown', 'html', 'htm', 'log']);
const ARCHIVE_EXTS = new Set(['zip', '7z', 'tar', 'gz', 'tgz', 'rar', 'bz2', 'xz']);
const OFFICE_EXTS = new Set(['docx', 'doc', 'xlsx', 'xls', 'pptx', 'ppt', 'odt', 'ods', 'odp', 'rtf']);

async function handleUniversalConvert(ctx: MainContext, task: ConversionTask): Promise<OpResult> {
  if (!task.inputPaths || task.inputPaths.length === 0) {
    return { ok: false, error: 'Add at least one file to convert.' };
  }

  const targetExt = task.targetFormat.toLowerCase().replace(/^\./, '').split(' ')[0];
  const quality = Math.max(10, Math.min(100, task.quality ?? 88));
  const stripMeta = task.preserveMetadata === false;
  const useGpu = task.useGpu ?? ctx.store.getSettings().useHardwareAccel;
  const jobIds: string[] = [];
  const outputPaths: string[] = [];

  for (const input of task.inputPaths) {
    if (!fs.existsSync(input)) continue;
    const srcExt = path.extname(input).toLowerCase().replace(/^\./, '');
    const outDir = getDefaultOutDir(ctx, input, task.outputDir);
    const baseName = path.parse(input).name;
    const outputPath = uniqueOutputPath(outDir, baseName, targetExt);
    outputPaths.push(outputPath);

    const job = ctx.queue.enqueue(
      {
        kind: 'convert',
        title: `Convert ${path.basename(input)} -> .${targetExt.toUpperCase()}`,
        subtitle: `${srcExt.toUpperCase()} -> ${targetExt.toUpperCase()}`,
        source: input,
        outputPath,
        outputDir: outDir,
        formatLabel: targetExt.toUpperCase(),
        totalBytes: fileSizeSafe(input),
      },
      async (_job, helpers) => {
        // Office docs require LibreOffice
        if (OFFICE_EXTS.has(srcExt)) {
          const soffice = await ctx.engines.resolvePath('libreoffice');
          if (!soffice) {
            throw new Error(
              `LibreOffice is required for ${srcExt.toUpperCase()} -> ${targetExt.toUpperCase()}. Install LibreOffice or check Settings -> Engine & GPU.`,
            );
          }
          await execFileAsync(soffice, ['--headless', '--convert-to', targetExt, '--outdir', outDir, input], {
            timeout: 120000,
            windowsHide: true,
          });
          const expected = path.join(outDir, `${baseName}.${targetExt}`);
          return { outputPath: fs.existsSync(expected) ? expected : outputPath, totalBytes: fileSizeSafe(expected) };
        }

        // Archives via 7z
        if (ARCHIVE_EXTS.has(srcExt) && ARCHIVE_EXTS.has(targetExt)) {
          const sevenZ = await ctx.engines.resolvePath('7z');
          if (!sevenZ) throw new Error('7-Zip engine is unavailable for archive conversion.');
          const tmpExtract = path.join(os.tmpdir(), `omnibox_arc_${Date.now()}`);
          ensureDir(tmpExtract);
          try {
            helpers.reportProgress({ progress: 20, subtitle: 'Extracting source archive...' });
            await execFileAsync(sevenZ, ['x', input, `-o${tmpExtract}`, '-y'], {
              windowsHide: true,
              timeout: 300000,
              signal: helpers.signal,
              maxBuffer: 8 * 1024 * 1024,
            });
            helpers.reportProgress({ progress: 60, subtitle: `Packing as .${targetExt}...` });
            await execFileAsync(sevenZ, ['a', outputPath, path.join(tmpExtract, '*'), '-y'], {
              windowsHide: true,
              timeout: 600000,
              signal: helpers.signal,
              maxBuffer: 8 * 1024 * 1024,
            });
          } finally {
            fs.rmSync(tmpExtract, { recursive: true, force: true });
          }
          return { outputPath, totalBytes: fileSizeSafe(outputPath) };
        }

        // Data / Text formats via js-yaml / papaparse / Node
        if (DATA_EXTS.has(srcExt) && DATA_EXTS.has(targetExt)) {
          helpers.reportProgress({ progress: 40, subtitle: 'Converting structured data...' });
          await convertDataFile(input, targetExt, outputPath);
          return { outputPath, totalBytes: fileSizeSafe(outputPath) };
        }

        // Image -> Image via Sharp
        if (IMAGE_EXTS.has(srcExt) && IMAGE_EXTS.has(targetExt)) {
          helpers.reportProgress({ progress: 35, subtitle: 'Processing with Sharp...' });
          const res = await handleImageOp(ctx, {
            operation: 'convert',
            inputPaths: [input],
            outputPath,
            format: targetExt as ImageOpRequest['format'],
            quality,
            stripMetadata: stripMeta,
          });
          if (!res.ok) throw new Error(res.error || 'Image conversion failed');
          return { outputPath: res.outputPath ?? outputPath, totalBytes: res.sizeBytes };
        }

        // Video / Audio via FFmpeg
        if (VIDEO_EXTS.has(srcExt) || AUDIO_EXTS.has(srcExt)) {
          const ffmpegPath = await ctx.engines.resolvePath('ffmpeg');
          if (!ffmpegPath) throw new Error('FFmpeg is not installed. Check Settings -> Engine & GPU.');
          const probe = await probeMedia(ctx, input);

          if (AUDIO_EXTS.has(targetExt) || (AUDIO_EXTS.has(srcExt) && !VIDEO_EXTS.has(targetExt))) {
            const br = Math.round(96 + (quality / 100) * 224);
            const args = [
              '-i',
              input,
              '-vn',
              ...(stripMeta ? ['-map_metadata', '-1'] : []),
              ...audioCodecArgs(targetExt, br),
              outputPath,
            ];
            await runFfmpeg(ffmpegPath, { args, totalDurationSec: probe.duration, signal: helpers.signal, onProgress: helpers.reportProgress });
            return { outputPath, totalBytes: fileSizeSafe(outputPath) };
          }

          if (targetExt === 'gif') {
            await runFfmpeg(ffmpegPath, {
              args: ['-i', input, '-vf', 'fps=12,scale=480:-1:flags=lanczos', outputPath],
              totalDurationSec: probe.duration,
              signal: helpers.signal,
              onProgress: helpers.reportProgress,
            });
            return { outputPath, totalBytes: fileSizeSafe(outputPath) };
          }

          // Video -> Video
          const desiredCodec: VideoOpRequest['codec'] =
            task.preset === 'hevc' || task.targetFormat.toLowerCase().includes('265')
              ? 'hevc'
              : task.preset === 'av1'
                ? 'av1'
                : targetExt === 'webm'
                  ? 'vp9'
                  : 'h264';
          const crf = Math.max(16, Math.min(38, Math.round(36 - (quality / 100) * 18)));
          const encChoice = await resolveVideoEncoder(ctx, desiredCodec, useGpu);
          await runFfmpegWithGpuFallback(
            ffmpegPath,
            (enc) => [
              '-i',
              input,
              ...(stripMeta ? ['-map_metadata', '-1'] : []),
              ...buildVideoEncoderArgs(enc, crf),
              ...(targetExt === 'mp4' || targetExt === 'mov' ? ['-pix_fmt', 'yuv420p', '-movflags', '+faststart'] : []),
              '-c:a',
              targetExt === 'webm' ? 'libopus' : 'aac',
              '-b:a',
              '192k',
              outputPath,
            ],
            encChoice,
            probe.duration,
            helpers.signal,
            helpers.reportProgress,
          );
          return { outputPath, totalBytes: fileSizeSafe(outputPath) };
        }

        // Document -> Pandoc fallback
        const pandoc = await ctx.engines.resolvePath('pandoc');
        if (pandoc && DATA_EXTS.has(srcExt)) {
          await execFileAsync(pandoc, [input, '-o', outputPath], { windowsHide: true });
          return { outputPath, totalBytes: fileSizeSafe(outputPath) };
        }

        throw new Error(
          `Cannot convert .${srcExt.toUpperCase()} to .${targetExt.toUpperCase()} with currently installed local engines.`,
        );
      },
    );
    jobIds.push(job.id);
  }

  return {
    ok: jobIds.length > 0,
    jobId: jobIds[0],
    outputPaths,
    message: `Queued ${jobIds.length} conversion job${jobIds.length === 1 ? '' : 's'}`,
  };
}

// ── Register IPC Handlers ──────────────────────────────────────────────────

export function registerMediaHandlers(ctx: MainContext): void {
  ipcMain.handle(IPC.MEDIA_PROBE, async (_event, filePath: string) => {
    if (!filePath) return {};
    return probeMedia(ctx, filePath);
  });

  ipcMain.handle(IPC.CONVERTER_RUN, async (_event, task: ConversionTask): Promise<OpResult> => {
    return handleUniversalConvert(ctx, task);
  });

  ipcMain.handle(IPC.VIDEO_OP, async (_event, req: ExtraVideoReq): Promise<OpResult> => {
    return handleVideoOp(ctx, req);
  });

  ipcMain.handle(IPC.AUDIO_OP, async (_event, req: ExtraAudioReq): Promise<OpResult> => {
    return handleAudioOp(ctx, req);
  });

  ipcMain.handle(IPC.IMAGE_OP, async (_event, req: ExtraImageReq): Promise<OpResult> => {
    return handleImageOp(ctx, req);
  });
}
