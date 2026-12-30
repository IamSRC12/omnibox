import { ipcMain } from 'electron';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';
import type { MainContext } from '../context';
import type { JobRunHelpers } from '../queue';
import {
  IPC,
  type PipelineGraph,
  type PipelineNodeData,
  type PipelineRunResult,
} from '../../shared/ipc-schema';

export type PipelineNodeStatus = 'idle' | 'running' | 'done' | 'error' | 'skipped';

interface StepResult {
  nodeId: string;
  label: string;
  status: 'completed' | 'failed' | 'skipped';
  durationMs: number;
  outputPaths: string[];
  error?: string;
}

type GraphNode = PipelineGraph['nodes'][number];

function ensureDir(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function uniquePath(targetPath: string): string {
  if (!fs.existsSync(targetPath)) return targetPath;
  const dir = path.dirname(targetPath);
  const ext = path.extname(targetPath);
  const base = path.basename(targetPath, ext);
  let i = 1;
  while (fs.existsSync(path.join(dir, `${base}_${i}${ext}`))) i++;
  return path.join(dir, `${base}_${i}${ext}`);
}

function escapeSubtitlePath(filePath: string): string {
  return filePath.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
}

function parseTimeToSec(value?: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, value);
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed);
  const parts = trimmed.split(':').map(Number);
  if (parts.some((n) => Number.isNaN(n))) return null;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

function runCommand(
  bin: string,
  args: string[],
  signal?: AbortSignal,
  onStderr?: (chunk: string) => void,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Cancelled'));
      return;
    }
    const child = spawn(bin, args, { windowsHide: true });
    let stdout = '';
    let stderr = '';
    const onAbort = () => {
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      reject(new Error('Cancelled'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const MAX_CAPTURE = 1024 * 1024;
    child.stdout?.on('data', (d) => {
      stdout += String(d);
      if (stdout.length > MAX_CAPTURE) stdout = stdout.slice(-MAX_CAPTURE);
    });
    child.stderr?.on('data', (d) => {
      const s = String(d);
      stderr += s;
      if (stderr.length > MAX_CAPTURE) stderr = stderr.slice(-MAX_CAPTURE);
      onStderr?.(s);
    });
    child.on('error', (err) => {
      signal?.removeEventListener('abort', onAbort);
      reject(err);
    });
    child.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort);
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

function topologicalSort(nodes: GraphNode[], edges: PipelineGraph['edges']): GraphNode[] {
  const byId = new Map<string, GraphNode>();
  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();

  for (const n of nodes) {
    byId.set(n.id, n);
    inDegree.set(n.id, 0);
    adj.set(n.id, []);
  }
  for (const e of edges) {
    if (!byId.has(e.source) || !byId.has(e.target)) continue;
    adj.get(e.source)!.push(e.target);
    inDegree.set(e.target, (inDegree.get(e.target) ?? 0) + 1);
  }

  const queue: string[] = [];
  for (const n of nodes) {
    if ((inDegree.get(n.id) ?? 0) === 0) queue.push(n.id);
  }
  // Deterministic tie-breaking left-to-right
  queue.sort((a, b) => (byId.get(a)!.position.x ?? 0) - (byId.get(b)!.position.x ?? 0));

  const ordered: GraphNode[] = [];
  while (queue.length > 0) {
    const id = queue.shift()!;
    ordered.push(byId.get(id)!);
    for (const next of adj.get(id) ?? []) {
      const deg = (inDegree.get(next) ?? 1) - 1;
      inDegree.set(next, deg);
      if (deg === 0) {
        queue.push(next);
        queue.sort((a, b) => (byId.get(a)!.position.x ?? 0) - (byId.get(b)!.position.x ?? 0));
      }
    }
  }

  if (ordered.length !== nodes.length) {
    throw new Error('Pipeline graph contains a cycle and cannot be executed.');
  }
  return ordered;
}

async function resolveVideoEncoder(
  ctx: MainContext,
  codec: string,
  useGpu: boolean,
): Promise<{ encoder: string; isGpu: boolean; fallbackEncoder: string }> {
  const normalized = codec.toLowerCase();
  const fallbackEncoder =
    normalized.includes('hevc') || normalized.includes('265')
      ? 'libx265'
      : normalized.includes('vp9')
        ? 'libvpx-vp9'
        : 'libx264';

  if (!useGpu || normalized === 'vp9') {
    return { encoder: fallbackEncoder, isGpu: false, fallbackEncoder };
  }

  const report = await ctx.engines.getReport(false);
  const preferred = ctx.store.getSettings().preferredGpuEncoder;
  const targetPrefix =
    normalized.includes('hevc') || normalized.includes('265')
      ? 'hevc_'
      : normalized.includes('av1')
        ? 'av1_'
        : 'h264_';

  const order =
    preferred === 'cpu'
      ? []
      : preferred === 'auto'
        ? ['nvidia', 'apple', 'intel', 'amd', 'vaapi']
        : [
            preferred === 'nvenc'
              ? 'nvidia'
              : preferred === 'qsv'
                ? 'intel'
                : preferred === 'amf'
                  ? 'amd'
                  : preferred === 'videotoolbox'
                    ? 'apple'
                    : 'vaapi',
          ];

  for (const vendor of order) {
    const info = report.gpuEncoders.find((g) => g.vendor === vendor && g.available);
    const match = info?.encoders.find((e) => e.startsWith(targetPrefix));
    if (match) {
      return { encoder: match, isGpu: true, fallbackEncoder };
    }
  }
  return { encoder: fallbackEncoder, isGpu: false, fallbackEncoder };
}

function resolutionHeight(res?: unknown): number | null {
  if (typeof res === 'number' && res > 0) return res;
  if (typeof res !== 'string') return null;
  if (res === '480p') return 480;
  if (res === '720p') return 720;
  if (res === '1080p') return 1080;
  if (res === '2k' || res === '2K' || res === '1440p') return 1440;
  if (res === '4k' || res === '4K' || res === '2160p') return 2160;
  return null;
}

function parseAspectDimensions(ratio: string, resLabel: string): { w: number; h: number } {
  const base = resolutionHeight(resLabel) ?? 1080;
  switch (ratio) {
    case '9:16':
      return { w: Math.round(base / 2) * 2, h: Math.round((base * 16) / 9 / 2) * 2 };
    case '1:1':
      return { w: Math.round(base / 2) * 2, h: Math.round(base / 2) * 2 };
    case '4:5':
      return { w: Math.round(base / 2) * 2, h: Math.round((base * 5) / 4 / 2) * 2 };
    case '16:9':
    default:
      return { w: Math.round((base * 16) / 9 / 2) * 2, h: Math.round(base / 2) * 2 };
  }
}

function eqFilterForPreset(preset: string): string {
  switch (preset) {
    case 'bass-boost':
      return 'equalizer=f=60:t=q:w=1.2:g=6,equalizer=f=150:t=q:w=1.2:g=4';
    case 'vocal':
      return 'equalizer=f=200:t=q:w=1.5:g=-3,equalizer=f=1500:t=q:w=1.2:g=4,equalizer=f=3500:t=q:w=1.2:g=3';
    case 'treble':
      return 'equalizer=f=4000:t=q:w=1.2:g=4,equalizer=f=10000:t=q:w=1.2:g=5';
    case 'podcast':
      return 'highpass=f=80,equalizer=f=250:t=q:w=1.2:g=-2,equalizer=f=3000:t=q:w=1.2:g=3,acompressor=threshold=-18dB:ratio=3';
    case 'night':
      return 'dynaudnorm=f=150:g=15,equalizer=f=80:t=q:w=1.5:g=-4';
    case 'flat':
    default:
      return 'anull';
  }
}

function parseInputFileList(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map((v) => String(v).trim()).filter(Boolean);
  }
  if (typeof raw === 'string') {
    return raw
      .split(/\r?\n|;/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

async function runFfmpegWithGpuFallback(
  ffmpegPath: string,
  baseArgsBeforeCodec: string[],
  codecArgs: (encoder: string, isGpu: boolean) => string[],
  tailArgs: string[],
  resolved: { encoder: string; isGpu: boolean; fallbackEncoder: string },
  signal: AbortSignal,
): Promise<void> {
  const args = [
    '-y',
    '-hide_banner',
    ...baseArgsBeforeCodec,
    ...codecArgs(resolved.encoder, resolved.isGpu),
    ...tailArgs,
  ];
  const res = await runCommand(ffmpegPath, args, signal);
  if (res.code === 0) return;
  if (resolved.isGpu) {
    const retryArgs = [
      '-y',
      '-hide_banner',
      ...baseArgsBeforeCodec,
      ...codecArgs(resolved.fallbackEncoder, false),
      ...tailArgs,
    ];
    const retry = await runCommand(ffmpegPath, retryArgs, signal);
    if (retry.code === 0) return;
    throw new Error(`FFmpeg failed (CPU fallback): ${retry.stderr.slice(-400)}`);
  }
  throw new Error(`FFmpeg failed: ${res.stderr.slice(-400)}`);
}

async function executeNode(
  ctx: MainContext,
  node: GraphNode,
  upstreamFiles: string[],
  externalInputs: string[],
  workDir: string,
  helpers: JobRunHelpers,
): Promise<string[]> {
  const data: PipelineNodeData = node.data;
  const op = (data.operation || '').toLowerCase();
  const params = data.params ?? {};
  const nodeOutDir = ensureDir(path.join(workDir, node.id.replace(/[^a-zA-Z0-9_-]/g, '_')));

  const requireFfmpeg = async () => {
    const bin = await ctx.engines.resolvePath('ffmpeg');
    if (!bin) throw new Error('FFmpeg is required for this node but was not detected.');
    return bin;
  };

  // ── Input Nodes ──────────────────────────────────────────────────────────
  if (op === 'input_file' || op === 'input_files') {
    const configured = parseInputFileList(params.files ?? params.inputPaths ?? params.path);
    const chosen = configured.length > 0 ? configured : externalInputs;
    const valid = chosen.filter((p) => fs.existsSync(p));
    if (valid.length === 0) {
      throw new Error('No input files found. Select files in the node inspector or when running.');
    }
    return valid;
  }

  if (op === 'input_url') {
    const urlParam = String(params.url ?? '').trim();
    const urlFromInput = externalInputs.find((v) => /^https?:\/\//i.test(v));
    const url = urlParam || urlFromInput || '';
    // Stored/imported pipeline params are untrusted: never let a leading-dash
    // value become a yt-dlp option (e.g. --exec). Only http(s) URLs pass.
    if (url && !/^https?:\/\//i.test(url)) {
      throw new Error('Input URL node requires an http(s) URL.');
    }
    if (!url) {
      // Allow graceful passthrough if user passed local files to a URL/File template node
      const localFiles = externalInputs.filter((p) => fs.existsSync(p));
      if (localFiles.length > 0) return localFiles;
      throw new Error('No URL provided in Input URL node.');
    }
    const ytdlp = await ctx.engines.resolvePath('yt-dlp');
    if (!ytdlp) throw new Error('yt-dlp is required for URL input nodes.');

    const quality = String(params.quality ?? '1080p');
    const formatSel =
      quality === 'audio'
        ? 'bestaudio/best'
        : quality === '4k'
          ? 'bestvideo[height<=2160]+bestaudio/best'
          : quality === '720p'
            ? 'bestvideo[height<=720]+bestaudio/best'
            : 'bestvideo[height<=1080]+bestaudio/best';
    const args = ['-f', formatSel, '-o', path.join(nodeOutDir, '%(title).80s.%(ext)s'), '--no-playlist'];
    if (quality !== 'audio') {
      args.push('--merge-output-format', 'mp4');
    }
    const ffmpegPath = await ctx.engines.resolvePath('ffmpeg');
    if (ffmpegPath) args.push('--ffmpeg-location', path.dirname(ffmpegPath));
    args.push('--', url);

    const res = await runCommand(ytdlp, args, helpers.signal);
    if (res.code !== 0) {
      throw new Error(`yt-dlp failed: ${res.stderr.slice(-400)}`);
    }
    const downloaded = fs
      .readdirSync(nodeOutDir)
      .map((f) => path.join(nodeOutDir, f))
      .filter((p) => fs.statSync(p).isFile());
    if (downloaded.length === 0) throw new Error('yt-dlp completed but produced no output file.');
    return downloaded;
  }

  // Fallback for non-input nodes
  const inputs = upstreamFiles.length > 0 ? upstreamFiles : externalInputs.filter((p) => fs.existsSync(p));
  if (inputs.length === 0) {
    throw new Error(`Node "${data.label}" received no input files.`);
  }

  const outputs: string[] = [];

  // ── Video Nodes ──────────────────────────────────────────────────────────
  if (op === 'video_trim') {
    const ffmpeg = await requireFfmpeg();
    const start = parseTimeToSec(params.startTime);
    const end = parseTimeToSec(params.endTime);
    for (const file of inputs) {
      const ext = path.extname(file) || '.mp4';
      const out = uniquePath(path.join(nodeOutDir, `${path.basename(file, ext)}_trim${ext}`));
      const args = ['-y', '-hide_banner'];
      if (start !== null) args.push('-ss', String(start));
      args.push('-i', file);
      if (end !== null && (start === null || end > start)) {
        args.push('-t', String(start !== null ? end - start : end));
      }
      args.push('-c', 'copy', '-avoid_negative_ts', 'make_zero', out);
      const res = await runCommand(ffmpeg, args, helpers.signal);
      if (res.code !== 0) {
        // Fallback re-encode if stream copy fails
        const reArgs = ['-y', '-hide_banner'];
        if (start !== null) reArgs.push('-ss', String(start));
        reArgs.push('-i', file);
        if (end !== null && (start === null || end > start)) {
          reArgs.push('-t', String(start !== null ? end - start : end));
        }
        reArgs.push('-c:v', 'libx264', '-crf', '22', '-preset', 'fast', '-c:a', 'aac', out);
        const re = await runCommand(ffmpeg, reArgs, helpers.signal);
        if (re.code !== 0) throw new Error(`Trim failed: ${re.stderr.slice(-400)}`);
      }
      outputs.push(out);
    }
    return outputs;
  }

  if (op === 'video_reframe') {
    const ffmpeg = await requireFfmpeg();
    const ratio = String(params.aspectRatio ?? '9:16');
    const resLabel = String(params.resolution ?? '1080p');
    const useGpu = Boolean(params.useGpu ?? ctx.store.getSettings().useHardwareAccel);
    const { w, h } = parseAspectDimensions(ratio, resLabel);
    const targetAr = w / h;
    const cropFilter = `crop='if(gt(iw/ih,${targetAr.toFixed(6)}),trunc(ih*${targetAr.toFixed(6)}/2)*2,iw)':'if(gt(iw/ih,${targetAr.toFixed(6)}),ih,trunc(iw/${targetAr.toFixed(6)}/2)*2)',scale=${w}:${h}:flags=lanczos,setsar=1`;
    const resolved = await resolveVideoEncoder(ctx, 'h264', useGpu);

    for (const file of inputs) {
      const out = uniquePath(
        path.join(nodeOutDir, `${path.basename(file, path.extname(file))}_${ratio.replace(':', 'x')}.mp4`),
      );
      await runFfmpegWithGpuFallback(
        ffmpeg,
        ['-i', file, '-vf', cropFilter],
        (enc, isGpu) =>
          isGpu
            ? ['-c:v', enc, '-cq', '22', '-preset', 'p4']
            : ['-c:v', enc, '-crf', '22', '-preset', 'fast'],
        ['-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', out],
        resolved,
        helpers.signal,
      );
      outputs.push(out);
    }
    return outputs;
  }

  if (op === 'video_compress') {
    const ffmpeg = await requireFfmpeg();
    const format = String(params.format ?? 'mp4').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'mp4';
    const codec = String(params.codec ?? 'h264').toLowerCase();
    const crf = Math.max(12, Math.min(40, Number(params.crf ?? 22)));
    const preset = String(params.preset ?? 'medium');
    const audioBitrate = String(params.audioBitrate ?? '192k');
    const useGpu = Boolean(params.useGpu ?? ctx.store.getSettings().useHardwareAccel);
    const targetH = resolutionHeight(params.resolution);
    const resolved = await resolveVideoEncoder(ctx, codec, useGpu);

    for (const file of inputs) {
      const out = uniquePath(
        path.join(nodeOutDir, `${path.basename(file, path.extname(file))}_compressed.${format}`),
      );
      const beforeCodec = ['-i', file];
      if (targetH) {
        beforeCodec.push('-vf', `scale=-2:'min(${targetH},ih)'`);
      }
      await runFfmpegWithGpuFallback(
        ffmpeg,
        beforeCodec,
        (enc, isGpu) => {
          if (enc.includes('nvenc')) {
            return ['-c:v', enc, '-cq', String(crf), '-preset', preset === 'slow' ? 'p6' : preset === 'fast' ? 'p3' : 'p4'];
          }
          if (enc.includes('qsv')) {
            return ['-c:v', enc, '-global_quality', String(crf)];
          }
          if (isGpu) {
            return ['-c:v', enc, '-b:v', '4M'];
          }
          if (enc === 'libvpx-vp9') {
            return ['-c:v', enc, '-crf', String(crf), '-b:v', '0'];
          }
          return ['-c:v', enc, '-crf', String(crf), '-preset', preset];
        },
        format === 'webm'
          ? ['-c:a', 'libopus', '-b:a', audioBitrate, out]
          : ['-c:a', 'aac', '-b:a', audioBitrate, '-movflags', '+faststart', out],
        resolved,
        helpers.signal,
      );
      outputs.push(out);
    }
    return outputs;
  }

  if (op === 'video_subtitles') {
    const ffmpeg = await requireFfmpeg();
    const srtPath = String(params.subtitlePath ?? '').trim();
    if (!srtPath || !fs.existsSync(srtPath)) {
      // Skip cleanly if optional subtitle file is not set yet
      if (params.skipIfMissing !== false) return inputs;
      throw new Error('Subtitle file (.srt/.ass) not found.');
    }
    const fontSize = Number(params.fontSize ?? 22);
    const escaped = escapeSubtitlePath(srtPath);
    const vf = `subtitles='${escaped}':force_style='FontSize=${fontSize}'`;
    const useGpu = Boolean(params.useGpu ?? ctx.store.getSettings().useHardwareAccel);
    const resolved = await resolveVideoEncoder(ctx, 'h264', useGpu);

    for (const file of inputs) {
      const out = uniquePath(path.join(nodeOutDir, `${path.basename(file, path.extname(file))}_sub.mp4`));
      await runFfmpegWithGpuFallback(
        ffmpeg,
        ['-i', file, '-vf', vf],
        (enc, isGpu) =>
          isGpu
            ? ['-c:v', enc, '-cq', '22', '-preset', 'p4']
            : ['-c:v', enc, '-crf', '22', '-preset', 'fast'],
        ['-c:a', 'copy', '-movflags', '+faststart', out],
        resolved,
        helpers.signal,
      );
      outputs.push(out);
    }
    return outputs;
  }

  if (op === 'video_gif') {
    const ffmpeg = await requireFfmpeg();
    const fps = Math.max(4, Math.min(30, Number(params.fps ?? 12)));
    const width = Math.max(120, Math.min(1280, Number(params.width ?? 480)));
    for (const file of inputs) {
      const out = uniquePath(path.join(nodeOutDir, `${path.basename(file, path.extname(file))}.gif`));
      const vf = `fps=${fps},scale=${width}:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse`;
      const res = await runCommand(ffmpeg, ['-y', '-hide_banner', '-i', file, '-vf', vf, out], helpers.signal);
      if (res.code !== 0) throw new Error(`GIF conversion failed: ${res.stderr.slice(-400)}`);
      outputs.push(out);
    }
    return outputs;
  }

  // ── Audio Nodes ──────────────────────────────────────────────────────────
  if (op === 'audio_extract') {
    const ffmpeg = await requireFfmpeg();
    const fmt = String(params.format ?? 'mp3').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'mp3';
    const bitrate = String(params.bitrate ?? '320k');
    for (const file of inputs) {
      const out = uniquePath(path.join(nodeOutDir, `${path.basename(file, path.extname(file))}.${fmt}`));
      const args = ['-y', '-hide_banner', '-i', file, '-vn'];
      if (fmt === 'wav') args.push('-c:a', 'pcm_s16le');
      else if (fmt === 'flac') args.push('-c:a', 'flac');
      else if (fmt === 'm4a' || fmt === 'aac') args.push('-c:a', 'aac', '-b:a', bitrate);
      else if (fmt === 'opus' || fmt === 'ogg') args.push('-c:a', 'libopus', '-b:a', bitrate);
      else args.push('-c:a', 'libmp3lame', '-b:a', bitrate);
      args.push(out);
      const res = await runCommand(ffmpeg, args, helpers.signal);
      if (res.code !== 0) throw new Error(`Audio extract failed: ${res.stderr.slice(-400)}`);
      outputs.push(out);
    }
    return outputs;
  }

  if (op === 'audio_normalize') {
    const ffmpeg = await requireFfmpeg();
    const targetLufs = Number(params.targetLufs ?? -14);
    const fmt = String(params.format ?? 'mp3').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'mp3';
    const bitrate = String(params.bitrate ?? '320k');
    for (const file of inputs) {
      const out = uniquePath(path.join(nodeOutDir, `${path.basename(file, path.extname(file))}_norm.${fmt}`));
      const args = [
        '-y',
        '-hide_banner',
        '-i',
        file,
        '-vn',
        '-af',
        `loudnorm=I=${targetLufs}:TP=-1.5:LRA=11`,
      ];
      if (fmt === 'wav') args.push('-c:a', 'pcm_s16le');
      else if (fmt === 'flac') args.push('-c:a', 'flac');
      else if (fmt === 'm4a') args.push('-c:a', 'aac', '-b:a', bitrate);
      else if (fmt === 'opus') args.push('-c:a', 'libopus', '-b:a', bitrate);
      else args.push('-c:a', 'libmp3lame', '-b:a', bitrate);
      args.push(out);
      const res = await runCommand(ffmpeg, args, helpers.signal);
      if (res.code !== 0) throw new Error(`Audio normalize failed: ${res.stderr.slice(-400)}`);
      outputs.push(out);
    }
    return outputs;
  }

  if (op === 'audio_eq') {
    const ffmpeg = await requireFfmpeg();
    const preset = String(params.eqPreset ?? 'podcast');
    const filter = eqFilterForPreset(preset);
    for (const file of inputs) {
      const ext = path.extname(file) || '.mp3';
      const out = uniquePath(path.join(nodeOutDir, `${path.basename(file, ext)}_eq${ext}`));
      const args = ['-y', '-hide_banner', '-i', file, '-af', filter];
      if (ext.toLowerCase() === '.mp3') args.push('-c:a', 'libmp3lame', '-b:a', '320k');
      args.push(out);
      const res = await runCommand(ffmpeg, args, helpers.signal);
      if (res.code !== 0) throw new Error(`Audio EQ failed: ${res.stderr.slice(-400)}`);
      outputs.push(out);
    }
    return outputs;
  }

  // ── Image Nodes ──────────────────────────────────────────────────────────
  if (op === 'image_convert') {
    const fmt = String(params.format ?? 'webp').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'webp';
    const quality = Math.max(10, Math.min(100, Number(params.quality ?? 85)));
    for (const file of inputs) {
      const outExt = fmt === 'jpeg' ? 'jpg' : fmt;
      const out = uniquePath(path.join(nodeOutDir, `${path.basename(file, path.extname(file))}.${outExt}`));
      const img = sharp(file).rotate();
      if (fmt === 'webp') await img.webp({ quality }).toFile(out);
      else if (fmt === 'avif') await img.avif({ quality }).toFile(out);
      else if (fmt === 'png') await img.png({ compressionLevel: 8 }).toFile(out);
      else if (fmt === 'tiff') await img.tiff({ quality }).toFile(out);
      else await img.jpeg({ quality, mozjpeg: true }).toFile(out);
      outputs.push(out);
    }
    return outputs;
  }

  if (op === 'image_resize') {
    const width = Number(params.width ?? 1920) || undefined;
    const height = Number(params.height ?? 1080) || undefined;
    const fit = (String(params.fit ?? 'inside') as keyof typeof sharp.fit) || 'inside';
    for (const file of inputs) {
      const ext = path.extname(file) || '.png';
      const out = uniquePath(path.join(nodeOutDir, `${path.basename(file, ext)}_resized${ext}`));
      await sharp(file)
        .rotate()
        .resize({ width, height, fit, withoutEnlargement: true })
        .toFile(out);
      outputs.push(out);
    }
    return outputs;
  }

  if (op === 'image_strip_exif') {
    for (const file of inputs) {
      const ext = path.extname(file) || '.png';
      const out = uniquePath(path.join(nodeOutDir, `${path.basename(file, ext)}_clean${ext}`));
      // Sharp strips EXIF/IPTC/XMP metadata by default when withMetadata() is not called
      const buf = await sharp(file).toBuffer();
      fs.writeFileSync(out, buf);
      outputs.push(out);
    }
    return outputs;
  }

  // ── PDF & File Nodes ─────────────────────────────────────────────────────
  if (op === 'pdf_compress') {
    for (const file of inputs) {
      const bytes = fs.readFileSync(file);
      const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
      const level = String(params.compressionLevel ?? 'medium');
      if (level === 'high') {
        doc.setTitle('');
        doc.setAuthor('');
        doc.setSubject('');
        doc.setKeywords([]);
        doc.setProducer('OmniBox');
        doc.setCreator('OmniBox');
      }
      const saved = await doc.save({ useObjectStreams: true, addDefaultPage: false });
      const out = uniquePath(path.join(nodeOutDir, `${path.basename(file, '.pdf')}_compressed.pdf`));
      fs.writeFileSync(out, saved);
      outputs.push(out);
    }
    return outputs;
  }

  if (op === 'archive_zip') {
    const bin7z = await ctx.engines.resolvePath('7z');
    if (!bin7z) throw new Error('7-Zip engine is required for archiving.');
    const format = String(params.format ?? 'zip').toLowerCase() === '7z' ? '7z' : 'zip';
    const archiveName = String(params.archiveName ?? 'pipeline_output').replace(/[^a-zA-Z0-9._-]/g, '_');
    const out = uniquePath(path.join(nodeOutDir, `${archiveName}.${format}`));
    const level = Math.max(0, Math.min(9, Number(params.compressionLevel ?? 5)));
    const args = ['a', `-t${format}`, `-mx=${level}`, out, ...inputs];
    const res = await runCommand(bin7z, args, helpers.signal);
    if (res.code !== 0) throw new Error(`7-Zip archive failed: ${res.stderr.slice(-400)}`);
    return [out];
  }

  if (op === 'hash_sha256') {
    const lines: string[] = [];
    for (const file of inputs) {
      const hash = crypto.createHash('sha256');
      hash.update(fs.readFileSync(file));
      lines.push(`${hash.digest('hex')}  ${path.basename(file)}`);
    }
    const manifest = uniquePath(path.join(nodeOutDir, 'checksums.sha256'));
    fs.writeFileSync(manifest, `${lines.join('\n')}\n`, 'utf8');
    // Keep downstream files plus checksum manifest
    return [...inputs, manifest];
  }

  // ── Output Node ──────────────────────────────────────────────────────────
  if (op === 'export_folder') {
    const targetDir = ensureDir(
      String(params.outputDir ?? '').trim() || ctx.store.getSettings().downloadDir,
    );
    const mode = String(params.mode ?? 'copy');
    const overwrite = Boolean(params.overwrite ?? false);
    for (const file of inputs) {
      const rawDest = path.join(targetDir, path.basename(file));
      const dest = overwrite ? rawDest : uniquePath(rawDest);
      if (mode === 'move') {
        try {
          fs.renameSync(file, dest);
        } catch {
          fs.copyFileSync(file, dest);
          try {
            fs.unlinkSync(file);
          } catch {
            // ignore
          }
        }
      } else {
        fs.copyFileSync(file, dest);
      }
      outputs.push(dest);
    }
    return outputs;
  }

  throw new Error(`Unsupported pipeline node operation: "${data.operation}"`);
}

export async function runPipelineGraph(
  ctx: MainContext,
  pipeline: PipelineGraph,
  inputPaths: string[],
): Promise<PipelineRunResult> {
  const startedAll = Date.now();
  const nodeStates: Record<string, PipelineNodeStatus> = {};
  for (const n of pipeline.nodes) nodeStates[n.id] = 'idle';

  const job = await new Promise<{ result: PipelineRunResult }>((resolve) => {
    ctx.queue.enqueue(
      {
        kind: 'pipeline',
        title: pipeline.name,
        subtitle: `0 / ${pipeline.nodes.length} nodes ready`,
        source: inputPaths[0] ?? pipeline.name,
        formatLabel: `${pipeline.nodes.length} nodes`,
        engineLabel: 'Pipeline Engine',
        meta: {
          pipelineId: pipeline.id,
          pipelineName: pipeline.name,
          nodeStates: { ...nodeStates },
          activeNodeId: null,
          stepResults: [],
        },
      },
      async (qJob, helpers) => {
        const workDir = ensureDir(
          path.join(ctx.store.getSettings().tempDir, `pipeline-${pipeline.id.slice(0, 8)}-${Date.now()}`),
        );
        const stepResults: StepResult[] = [];
        const nodeOutputs = new Map<string, string[]>();
        let finalOutputs: string[] = [];
        let ok = true;

        try {
          const ordered = topologicalSort(pipeline.nodes, pipeline.edges);
          const total = Math.max(1, ordered.length);

          for (let idx = 0; idx < ordered.length; idx++) {
            const node = ordered[idx];
            if (helpers.signal.aborted) {
              nodeStates[node.id] = 'skipped';
              stepResults.push({
                nodeId: node.id,
                label: node.data.label,
                status: 'skipped',
                durationMs: 0,
                outputPaths: [],
                error: 'Cancelled',
              });
              ok = false;
              continue;
            }

            const incomingIds = pipeline.edges
              .filter((e) => e.target === node.id)
              .map((e) => e.source);
            const upstreamFiles: string[] = [];
            for (const srcId of incomingIds) {
              for (const f of nodeOutputs.get(srcId) ?? []) {
                if (!upstreamFiles.includes(f)) upstreamFiles.push(f);
              }
            }

            nodeStates[node.id] = 'running';
            qJob.meta = {
              pipelineId: pipeline.id,
              pipelineName: pipeline.name,
              nodeStates: { ...nodeStates },
              activeNodeId: node.id,
              stepResults: [...stepResults],
            };
            helpers.reportProgress({
              progress: (idx / total) * 100,
              subtitle: `Step ${idx + 1}/${total}: ${node.data.label}`,
            });

            const t0 = Date.now();
            try {
              const out = await executeNode(ctx, node, upstreamFiles, inputPaths, workDir, helpers);
              nodeOutputs.set(node.id, out);
              finalOutputs = out;
              nodeStates[node.id] = 'done';
              stepResults.push({
                nodeId: node.id,
                label: node.data.label,
                status: 'completed',
                durationMs: Date.now() - t0,
                outputPaths: out,
              });
              qJob.meta = {
                pipelineId: pipeline.id,
                pipelineName: pipeline.name,
                nodeStates: { ...nodeStates },
                activeNodeId: node.id,
                stepResults: [...stepResults],
              };
              helpers.reportProgress({
                progress: ((idx + 1) / total) * 100,
                subtitle: `Completed ${node.data.label} (${out.length} file${out.length === 1 ? '' : 's'})`,
                outputPath: out[0],
              });
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              nodeStates[node.id] = 'error';
              ok = false;
              stepResults.push({
                nodeId: node.id,
                label: node.data.label,
                status: 'failed',
                durationMs: Date.now() - t0,
                outputPaths: [],
                error: msg,
              });
              // Mark remaining downstream nodes skipped
              for (let j = idx + 1; j < ordered.length; j++) {
                nodeStates[ordered[j].id] = 'skipped';
                stepResults.push({
                  nodeId: ordered[j].id,
                  label: ordered[j].data.label,
                  status: 'skipped',
                  durationMs: 0,
                  outputPaths: [],
                  error: `Blocked by failed node: ${node.data.label}`,
                });
              }
              qJob.meta = {
                pipelineId: pipeline.id,
                pipelineName: pipeline.name,
                nodeStates: { ...nodeStates },
                activeNodeId: node.id,
                stepResults: [...stepResults],
              };
              const runResult: PipelineRunResult = {
                ok: false,
                pipelineId: pipeline.id,
                steps: stepResults,
                finalOutputs: [],
                totalDurationMs: Date.now() - startedAll,
              };
              ctx.store.addHistory({
                kind: 'pipeline',
                title: pipeline.name,
                source: inputPaths[0],
                status: 'failed',
                durationMs: runResult.totalDurationMs,
              });
              resolve({ result: runResult });
              throw new Error(msg);
            }
          }

          const totalDurationMs = Date.now() - startedAll;
          const runResult: PipelineRunResult = {
            ok,
            pipelineId: pipeline.id,
            steps: stepResults,
            finalOutputs,
            totalDurationMs,
          };

          // Persist runCount & lastRunAt
          ctx.store.savePipeline({
            ...pipeline,
            lastRunAt: Date.now(),
            runCount: (pipeline.runCount ?? 0) + 1,
          });
          ctx.store.addHistory({
            kind: 'pipeline',
            title: pipeline.name,
            source: inputPaths[0],
            outputPath: finalOutputs[0],
            status: ok ? 'completed' : 'failed',
            durationMs: totalDurationMs,
          });
          ctx.showToast(
            ok ? 'success' : 'error',
            ok ? `Pipeline completed: ${pipeline.name}` : `Pipeline failed: ${pipeline.name}`,
            ok ? `${finalOutputs.length} output file(s) ready.` : undefined,
          );
          resolve({ result: runResult });
          return { outputPath: finalOutputs[0] };
        } catch (err) {
          if (stepResults.every((s) => s.status !== 'failed')) {
            const msg = err instanceof Error ? err.message : String(err);
            resolve({
              result: {
                ok: false,
                pipelineId: pipeline.id,
                steps: [
                  {
                    nodeId: 'graph',
                    label: 'Pipeline Graph',
                    status: 'failed',
                    durationMs: Date.now() - startedAll,
                    outputPaths: [],
                    error: msg,
                  },
                ],
                finalOutputs: [],
                totalDurationMs: Date.now() - startedAll,
              },
            });
          }
          throw err;
        }
      },
    );
  });

  return job.result;
}

export function registerPipelinesHandlers(ctx: MainContext): void {
  ipcMain.handle(IPC.PIPELINES_LIST, () => ctx.store.getPipelines());

  ipcMain.handle(
    IPC.PIPELINES_SAVE,
    (
      _e,
      pipeline: Omit<PipelineGraph, 'createdAt' | 'updatedAt' | 'runCount'> & {
        createdAt?: number;
        runCount?: number;
      },
    ) => {
      const normalized = {
        ...pipeline,
        id: pipeline.id || crypto.randomUUID(),
      };
      return ctx.store.savePipeline(normalized);
    },
  );

  ipcMain.handle(IPC.PIPELINES_DELETE, (_e, id: string) => ctx.store.deletePipeline(id));

  ipcMain.handle(
    IPC.PIPELINES_RUN,
    async (_e, id: string, inputPaths: string[] = []): Promise<PipelineRunResult> => {
      const list = ctx.store.getPipelines();
      const pipeline = list.find((p) => p.id === id);
      if (!pipeline) {
        return {
          ok: false,
          pipelineId: id,
          steps: [
            {
              nodeId: 'lookup',
              label: 'Pipeline Lookup',
              status: 'failed',
              durationMs: 0,
              outputPaths: [],
              error: `Pipeline "${id}" not found. Save the pipeline before running.`,
            },
          ],
          finalOutputs: [],
          totalDurationMs: 0,
        };
      }
      return runPipelineGraph(ctx, pipeline, Array.isArray(inputPaths) ? inputPaths : []);
    },
  );
}
