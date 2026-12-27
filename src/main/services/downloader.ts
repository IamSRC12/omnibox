import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { URL } from 'node:url';
import { app, ipcMain } from 'electron';
import type { MainContext } from '../context';
import {
  IPC,
  type CookiesStatus,
  type DownloadFormat,
  type DownloadRequest,
  type MediaInfo,
  type MediaPreviewResult,
  type MediaSearchEntry,
  type OpResult,
  type PlexoAdapterInfo,
  type PlexoDownloadRequest,
} from '../../shared/ipc-schema';

// ── Helpers ────────────────────────────────────────────────────────────────

const DIRECT_FILE_EXTENSIONS = new Set([
  '.mp4',
  '.mkv',
  '.webm',
  '.mov',
  '.avi',
  '.m4v',
  '.flv',
  '.wmv',
  '.ts',
  '.mp3',
  '.m4a',
  '.flac',
  '.wav',
  '.ogg',
  '.opus',
  '.aac',
  '.srt',
  '.vtt',
  '.ass',
  '.zip',
  '.rar',
  '.7z',
  '.tar',
  '.gz',
  '.bz2',
  '.xz',
  '.pdf',
  '.iso',
  '.dmg',
  '.exe',
  '.msi',
  '.apk',
  '.deb',
  '.appimage',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.svg',
]);

const STREAM_EXTENSIONS = new Set(['.m3u8', '.mpd']);

export function isValidDownloadUrl(raw: string): boolean {
  const trimmed = (raw ?? '').trim();
  return /^(https?:\/\/|magnet:\?xt=urn:btih:)/i.test(trimmed);
}

export function isMagnetUrl(raw: string): boolean {
  return /^magnet:\?xt=urn:btih:/i.test((raw ?? '').trim());
}

export function isPlaylistUrl(raw: string): boolean {
  try {
    const u = new URL(raw.trim());
    const p = u.pathname.toLowerCase();
    if (p.includes('/playlist') || p.includes('/sets/') || p.includes('/album/')) return true;
    if (u.searchParams.has('list') && !u.searchParams.has('v')) return true;
    if (p.match(/^\/@[^/]+(\/(videos|shorts|streams|playlists))?\/?$/)) return true;
    if (p.match(/^\/(channel|c|user)\/[^/]+(\/(videos|shorts|streams|playlists))?\/?$/)) return true;
    return false;
  } catch {
    return false;
  }
}

export function isStreamManifestUrl(raw: string): boolean {
  try {
    const u = new URL(raw.trim());
    return STREAM_EXTENSIONS.has(path.extname(u.pathname).toLowerCase());
  } catch {
    return /\.(m3u8|mpd)(\?|$)/i.test(raw);
  }
}

export function isLikelyDirectFileUrl(raw: string): boolean {
  try {
    const u = new URL(raw.trim());
    const ext = path.extname(u.pathname).toLowerCase();
    return DIRECT_FILE_EXTENSIONS.has(ext);
  } catch {
    return false;
  }
}

// ── GrabTube-style URL Extraction, Tracking Param Cleaning & Deduplication ─

const SUPPORTED_EXTRACT_HOSTS: Record<string, string> = {
  'youtube.com': 'youtube',
  'youtu.be': 'youtube',
  'youtube-nocookie.com': 'youtube',
  'music.youtube.com': 'youtube',
  'facebook.com': 'facebook',
  'fb.watch': 'facebook',
  'fb.com': 'facebook',
  'instagram.com': 'instagram',
  'instagr.am': 'instagram',
  'twitter.com': 'twitter',
  'x.com': 'twitter',
  'tiktok.com': 'tiktok',
  'vm.tiktok.com': 'tiktok',
  'reddit.com': 'reddit',
  'redd.it': 'reddit',
  'vimeo.com': 'vimeo',
  'soundcloud.com': 'soundcloud',
  'twitch.tv': 'twitch',
  'clips.twitch.tv': 'twitch',
};

const DROP_YT_PARAMS = new Set(['si', 'feature', 'pp', 'ab_channel', 'app']);
const TRACKING_PARAMS = new Set([
  'fbclid',
  'gclid',
  'igshid',
  'igsh',
  'mibextid',
  'ref',
  'ref_src',
  'ref_url',
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  's',
]);

function detectPlatformHost(hostname: string): string | null {
  const h = hostname.toLowerCase().replace(/\.+$/, '');
  for (const [suffix, platform] of Object.entries(SUPPORTED_EXTRACT_HOSTS)) {
    if (h === suffix || h.endsWith(`.${suffix}`)) return platform;
  }
  return null;
}

export function extractYoutubeId(rawUrl: string): string | undefined {
  try {
    const u = new URL(rawUrl.trim());
    const host = u.hostname.toLowerCase().replace(/^(www|m|music)\./, '');
    if (host === 'youtu.be') {
      const id = u.pathname.split('/').filter(Boolean)[0];
      return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : undefined;
    }
    if (host.includes('youtube.com') || host.includes('youtube-nocookie.com')) {
      const v = u.searchParams.get('v');
      if (v && /^[A-Za-z0-9_-]{11}$/.test(v)) return v;
      const m = u.pathname.match(/\/(?:shorts|embed|live|v)\/([A-Za-z0-9_-]{11})/);
      if (m) return m[1];
    }
  } catch {
    // ignore
  }
  return undefined;
}

export function cleanMediaUrl(raw: string): string | null {
  let u = (raw ?? '').trim().replace(/^[<"'`]+|[>"'`.,;:!?)]+$/g, '');
  if (!u) return null;
  if (!/^https?:\/\//i.test(u)) {
    u = `https://${u.replace(/^\/+/, '')}`;
  }
  let parsed: URL;
  try {
    parsed = new URL(u);
  } catch {
    return null;
  }
  const platform = detectPlatformHost(parsed.hostname);
  if (!platform) return null;
  if ((parsed.pathname === '' || parsed.pathname === '/') && !parsed.searchParams.has('v')) {
    return null;
  }
  const nextParams = new URLSearchParams();
  for (const [k, v] of parsed.searchParams.entries()) {
    if (TRACKING_PARAMS.has(k)) continue;
    if (platform === 'youtube' && DROP_YT_PARAMS.has(k)) continue;
    if (platform === 'twitter' && k === 't') continue;
    nextParams.append(k, v);
  }
  parsed.protocol = 'https:';
  parsed.search = nextParams.toString() ? `?${nextParams.toString()}` : '';
  parsed.hash = '';
  return parsed.toString();
}

function canonicalMediaKey(u: string): string {
  try {
    const p = new URL(u);
    const host = p.hostname.toLowerCase().replace(/^(www|m|mobile|web)\./, '');
    const platform = detectPlatformHost(host) || host;
    const pathname = p.pathname.replace(/\/+$/, '');
    if (platform === 'youtube') {
      const vid = extractYoutubeId(u);
      if (vid) return `yt:${vid}|${p.searchParams.get('list') ?? ''}`;
    } else if (platform === 'twitter') {
      const m = pathname.match(/\/status(?:es)?\/(\d+)/);
      if (m) return `tw:${m[1]}`;
    } else if (platform === 'instagram') {
      const m = pathname.match(/\/(?:reel|reels|p|tv)\/([A-Za-z0-9_-]+)/);
      if (m) return `ig:${m[1]}`;
    } else if (platform === 'facebook') {
      if (host === 'fb.watch') return `fb:${pathname.replace(/^\/+/, '')}`;
      const m = pathname.match(/\/(?:videos|reel|watch)\/(?:[^/]+\/)?(\d+)/);
      if (m) return `fb:${m[1]}`;
      if (p.searchParams.get('v')) return `fb:${p.searchParams.get('v')}`;
    }
    return `${platform}${pathname}?${p.searchParams.toString()}`;
  } catch {
    return u;
  }
}

export function extractSupportedUrls(text: string): string[] {
  const regex = /(?<![\w.-])(?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}\/[^\s<>"'`\[\]{}|\\^]+/gi;
  const matches = (text ?? '').match(regex) ?? [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of matches) {
    const cleaned = cleanMediaUrl(m);
    if (!cleaned) continue;
    const key = canonicalMediaKey(cleaned);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
  }
  return out;
}

function getManagedCookiesPath(): string {
  try {
    return path.join(app.getPath('userData'), 'cookies.txt');
  } catch {
    return path.join(process.cwd(), '.omnibox-cookies.txt');
  }
}

function resolveActiveCookiesPath(ctx: MainContext, explicitPath?: string): string | undefined {
  if (explicitPath && fs.existsSync(explicitPath)) return explicitPath;
  const settings = ctx.store.getSettings();
  if (settings.cookiesFilePath && fs.existsSync(settings.cookiesFilePath)) {
    return settings.cookiesFilePath;
  }
  const managed = getManagedCookiesPath();
  if (fs.existsSync(managed)) {
    try {
      if (fs.statSync(managed).size > 0) return managed;
    } catch {
      // ignore
    }
  }
  return undefined;
}

function sanitizeFilename(name: string): string {
  const cleaned = name
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.+$/, '');
  return cleaned.slice(0, 180) || `omnibox-${Date.now()}`;
}

function formatDuration(seconds?: number): string | undefined {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return undefined;
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatBytesShort(bytes?: number): string {
  if (!bytes || bytes <= 0 || !Number.isFinite(bytes)) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 || i === 0 ? v.toFixed(0) : v.toFixed(v >= 10 ? 1 : 2)} ${units[i]}`;
}

function formatSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '0 B/s';
  return `${formatBytesShort(bytesPerSec)}/s`;
}

function formatEta(seconds?: number): string | undefined {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return undefined;
  const s = Math.floor(seconds);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

function parseSizeToBytes(sizeStr: string): number | undefined {
  const m = sizeStr.trim().match(/^([\d.]+)\s*(B|KiB|MiB|GiB|TiB|KB|MB|GB|TB)/i);
  if (!m) return undefined;
  const num = parseFloat(m[1]);
  const unit = m[2].toUpperCase();
  if (!Number.isFinite(num)) return undefined;
  const factors: Record<string, number> = {
    B: 1,
    KB: 1000,
    MB: 1000 ** 2,
    GB: 1000 ** 3,
    TB: 1000 ** 4,
    KIB: 1024,
    MIB: 1024 ** 2,
    GIB: 1024 ** 3,
    TIB: 1024 ** 4,
  };
  return Math.round(num * (factors[unit] ?? 1));
}

function killProcessTree(proc: ChildProcess): void {
  if (!proc.pid) return;
  // Already exited — taskkill by recycled PID could hit an unrelated process.
  if (proc.exitCode !== null || proc.signalCode !== null) return;
  try {
    if (process.platform === 'win32') {
      const killer = spawn('taskkill', ['/PID', String(proc.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
      killer.on('error', () => {
        try {
          proc.kill('SIGKILL');
        } catch {
          // ignore
        }
      });
    } else {
      proc.kill('SIGTERM');
      setTimeout(() => {
        try {
          // `.killed` is set by kill() itself, so it can never gate the
          // escalation; check whether the process actually exited.
          if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL');
        } catch {
          // ignore
        }
      }, 2000).unref();
    }
  } catch {
    try {
      proc.kill('SIGKILL');
    } catch {
      // ignore
    }
  }
}

function parseMagnetDisplayName(magnetUrl: string): string {
  try {
    const u = new URL(magnetUrl);
    const dn = u.searchParams.get('dn');
    if (dn) return dn.replace(/\+/g, ' ');
    const xt = u.searchParams.get('xt') ?? '';
    return xt ? `Magnet (${xt.slice(-10)})` : 'Magnet Download';
  } catch {
    return 'Magnet Download';
  }
}

function ensureDir(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function buildHeadersObject(
  ctx: MainContext,
  extraHeaders?: Record<string, string>,
): Record<string, string> {
  const settings = ctx.store.getSettings();
  const headers: Record<string, string> = {};
  if (settings.userAgent) headers['User-Agent'] = settings.userAgent;
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      if (v && k.trim()) headers[k.trim()] = v;
    }
  }
  return headers;
}

function headRequest(
  targetUrl: string,
  headers: Record<string, string>,
  redirects = 0,
): Promise<{
  finalUrl: string;
  contentType: string;
  contentLength: number;
  filename: string;
  acceptRanges: boolean;
}> {
  return new Promise((resolve, reject) => {
    if (redirects > 6) {
      reject(new Error('Too many redirects'));
      return;
    }
    let parsed: URL;
    try {
      parsed = new URL(targetUrl);
    } catch {
      reject(new Error('Invalid URL'));
      return;
    }

    const client = parsed.protocol === 'https:' ? https : http;
    const req = client.request(
      parsed,
      { method: 'HEAD', headers, timeout: 12000 },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          const next = new URL(res.headers.location, parsed).toString();
          res.resume();
          resolve(headRequest(next, headers, redirects + 1));
          return;
        }
        const contentType = String(res.headers['content-type'] ?? 'application/octet-stream');
        const contentLength = parseInt(String(res.headers['content-length'] ?? '0'), 10) || 0;
        const acceptRanges = String(res.headers['accept-ranges'] ?? '').toLowerCase() === 'bytes';
        let filename = '';
        const disp = String(res.headers['content-disposition'] ?? '');
        const utfMatch = disp.match(/filename\*=UTF-8''([^;]+)/i);
        const plainMatch = disp.match(/filename="?([^";]+)"?/i);
        if (utfMatch) filename = decodeURIComponent(utfMatch[1]);
        else if (plainMatch) filename = plainMatch[1];
        else filename = path.basename(decodeURIComponent(parsed.pathname)) || 'download.bin';
        res.resume();
        resolve({ finalUrl: parsed.toString(), contentType, contentLength, filename, acceptRanges });
      },
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy(new Error('HEAD request timed out'));
    });
    req.end();
  });
}

// ── Format Parsing (yt-dlp JSON → clean grouped presets) ───────────────────

interface RawYtdlpFormat {
  format_id?: string;
  ext?: string;
  resolution?: string;
  width?: number;
  height?: number;
  fps?: number;
  vcodec?: string;
  acodec?: string;
  abr?: number;
  tbr?: number;
  filesize?: number;
  filesize_approx?: number;
  format_note?: string;
  dynamic_range?: string;
  url?: string;
}

interface RawYtdlpJson {
  _type?: string;
  id?: string;
  title?: string;
  uploader?: string;
  channel?: string;
  extractor?: string;
  extractor_key?: string;
  webpage_url?: string;
  original_url?: string;
  duration?: number;
  thumbnail?: string;
  thumbnails?: Array<{ url?: string; width?: number }>;
  description?: string;
  view_count?: number;
  upload_date?: string;
  playlist_count?: number;
  entries?: Array<{
    id?: string;
    title?: string;
    url?: string;
    webpage_url?: string;
    duration?: number;
    thumbnail?: string;
    thumbnails?: Array<{ url?: string }>;
    uploader?: string;
    channel?: string;
  }>;
  formats?: RawYtdlpFormat[];
  subtitles?: Record<string, unknown[]>;
  automatic_captions?: Record<string, unknown[]>;
  chapters?: Array<unknown>;
  filesize?: number;
  filesize_approx?: number;
}

function buildGroupedFormats(rawFormats: RawYtdlpFormat[], duration?: number, hasSubs = false): {
  formats: DownloadFormat[];
  has4K: boolean;
  hasHdr: boolean;
  bestSizeBytes?: number;
} {
  let has4K = false;
  let hasHdr = false;
  let bestAudioBytes = 0;

  // Estimate best audio stream size for accurate muxed estimates
  const audioOnly = rawFormats.filter(
    (f) => f.acodec && f.acodec !== 'none' && (!f.vcodec || f.vcodec === 'none'),
  );
  audioOnly.sort((a, b) => (b.abr ?? b.tbr ?? 0) - (a.abr ?? a.tbr ?? 0));
  if (audioOnly[0]) {
    const af = audioOnly[0];
    bestAudioBytes =
      af.filesize ??
      af.filesize_approx ??
      (duration && af.abr ? Math.round((af.abr * 1000 * duration) / 8) : 0);
  }

  // Track best video per resolution tier
  const tiers = new Map<number, RawYtdlpFormat>();
  for (const f of rawFormats) {
    if (!f.vcodec || f.vcodec === 'none') continue;
    const h = f.height ?? 0;
    if (h <= 0) continue;
    if (h >= 2160) has4K = true;
    if (f.dynamic_range && f.dynamic_range !== 'SDR') hasHdr = true;

    const bucket =
      h >= 4000
        ? 4320
        : h >= 2000
          ? 2160
          : h >= 1350
            ? 1440
            : h >= 1000
              ? 1080
              : h >= 680
                ? 720
                : h >= 440
                  ? 480
                  : 360;

    const prev = tiers.get(bucket);
    const score = (x: RawYtdlpFormat) =>
      (x.ext === 'mp4' ? 50 : 0) +
      ((x.fps ?? 30) >= 50 ? 25 : 0) +
      (x.tbr ?? 0) / 100 +
      (x.filesize ?? x.filesize_approx ?? 0) / 1e9;
    if (!prev || score(f) > score(prev)) {
      tiers.set(bucket, f);
    }
  }

  const out: DownloadFormat[] = [];
  const sortedTiers = Array.from(tiers.entries()).sort((a, b) => b[0] - a[0]);

  for (const [bucket, f] of sortedTiers) {
    const resName =
      bucket === 4320 ? '8K' : bucket === 2160 ? '4K' : bucket === 1440 ? '1440p' : `${bucket}p`;
    const fpsPart = f.fps && f.fps >= 50 ? ` ${Math.round(f.fps)}fps` : '';
    const vSize =
      f.filesize ??
      f.filesize_approx ??
      (duration && f.tbr ? Math.round((f.tbr * 1000 * duration) / 8) : undefined);
    const muxedSize = vSize
      ? vSize + (!f.acodec || f.acodec === 'none' ? bestAudioBytes : 0)
      : undefined;

    out.push({
      formatId: `best-${bucket}p`,
      ext: 'mp4',
      resolution: `${f.width ?? ''}x${f.height ?? bucket}`,
      width: f.width,
      height: f.height ?? bucket,
      fps: f.fps,
      vcodec: f.vcodec,
      acodec: f.acodec !== 'none' ? f.acodec : audioOnly[0]?.acodec,
      tbr: f.tbr,
      filesize: muxedSize,
      filesizeApprox: muxedSize,
      note: f.dynamic_range && f.dynamic_range !== 'SDR' ? f.dynamic_range : f.format_note,
      hasVideo: true,
      hasAudio: true,
      label: `${resName}${fpsPart} MP4`,
    });
  }

  // Fallback video preset when format list lacked dimensions
  if (out.length === 0 && rawFormats.length > 0) {
    const first = rawFormats[0];
    out.push({
      formatId: first.format_id ?? 'best',
      ext: first.ext === 'webm' ? 'webm' : 'mp4',
      resolution: first.resolution ?? 'Best',
      hasVideo: true,
      hasAudio: true,
      filesize: first.filesize ?? first.filesize_approx,
      label: `Best Quality ${(first.ext ?? 'mp4').toUpperCase()}`,
    });
  }

  // Audio extraction presets
  const mp3Estimate = duration ? Math.round((320 * 1000 * duration) / 8) : undefined;
  const m4aEstimate =
    bestAudioBytes || (duration ? Math.round((256 * 1000 * duration) / 8) : undefined);
  const flacEstimate = duration ? Math.round((950 * 1000 * duration) / 8) : undefined;

  out.push(
    {
      formatId: 'audio-mp3-320',
      ext: 'mp3',
      abr: 320,
      acodec: 'mp3',
      hasVideo: false,
      hasAudio: true,
      filesizeApprox: mp3Estimate,
      label: 'MP3 320k',
    },
    {
      formatId: 'audio-flac',
      ext: 'flac',
      acodec: 'flac',
      hasVideo: false,
      hasAudio: true,
      filesizeApprox: flacEstimate,
      label: 'FLAC',
    },
    {
      formatId: 'audio-m4a',
      ext: 'm4a',
      abr: 256,
      acodec: 'aac',
      hasVideo: false,
      hasAudio: true,
      filesizeApprox: m4aEstimate,
      label: 'M4A 256k',
    },
  );

  if (hasSubs) {
    out.push({
      formatId: 'sub-srt',
      ext: 'srt',
      hasVideo: false,
      hasAudio: false,
      note: 'Subtitles',
      label: 'Subtitles SRT',
    });
  }

  const bestSizeBytes = out.find((x) => x.hasVideo)?.filesize ?? out[0]?.filesizeApprox;
  return { formats: out, has4K, hasHdr, bestSizeBytes };
}

// ── Public Service Functions ───────────────────────────────────────────────

function buildDirectMediaInfo(
  url: string,
  meta: { contentType: string; contentLength: number; filename: string },
): MediaInfo {
  const ext = path.extname(meta.filename).replace('.', '').toLowerCase() || 'bin';
  const isVideo = meta.contentType.startsWith('video/') || ['mp4', 'mkv', 'webm', 'mov', 'avi'].includes(ext);
  const isAudio = meta.contentType.startsWith('audio/') || ['mp3', 'flac', 'wav', 'm4a', 'ogg', 'opus'].includes(ext);
  const fmt: DownloadFormat = {
    formatId: 'direct',
    ext,
    hasVideo: isVideo,
    hasAudio: isAudio || isVideo,
    filesize: meta.contentLength || undefined,
    label: `Direct ${ext.toUpperCase()}`,
    note: meta.contentType,
  };
  return {
    id: `direct-${Date.now()}`,
    url,
    title: meta.filename,
    extractor: 'Direct HTTP',
    formats: [fmt],
    bestSizeBytes: meta.contentLength || undefined,
  };
}

function runYtdlpJson(
  ytdlpPath: string,
  args: string[],
  timeoutMs = 45000,
): Promise<RawYtdlpJson> {
  return new Promise((resolve, reject) => {
    const proc = spawn(ytdlpPath, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      killProcessTree(proc);
      reject(new Error('yt-dlp analysis timed out'));
    }, timeoutMs);

    proc.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    proc.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    proc.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    proc.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0 && !stdout.trim()) {
        const cleanErr = stderr.trim().split(/\r?\n/).slice(-3).join(' ') || `yt-dlp exited with code ${code}`;
        reject(new Error(cleanErr));
        return;
      }
      try {
        const lines = stdout.trim().split(/\r?\n/).filter(Boolean);
        const jsonLine = lines[lines.length - 1] ?? stdout;
        const parsed = JSON.parse(jsonLine) as RawYtdlpJson;
        resolve(parsed);
      } catch {
        reject(new Error('Failed to parse yt-dlp metadata JSON'));
      }
    });
  });
}

export async function analyzeMediaUrl(
  ctx: MainContext,
  rawUrl: string,
  extraHeaders?: Record<string, string>,
): Promise<MediaInfo> {
  const url = (rawUrl ?? '').trim();
  if (!isValidDownloadUrl(url)) {
    throw new Error('Please enter a valid http://, https://, or magnet: URL.');
  }

  if (isMagnetUrl(url)) {
    const aria2c = await ctx.engines.resolvePath('aria2c');
    return {
      id: `magnet-${Date.now()}`,
      url,
      title: parseMagnetDisplayName(url),
      extractor: 'BitTorrent Magnet',
      formats: [
        {
          formatId: 'direct',
          ext: 'torrent',
          hasVideo: false,
          hasAudio: false,
          note: aria2c ? 'aria2c ready' : 'Install aria2c for magnet links',
          label: aria2c ? 'Magnet via aria2c' : 'Magnet (aria2c missing)',
        },
      ],
    };
  }

  const headers = buildHeadersObject(ctx, extraHeaders);

  // Fast HEAD path for obvious direct files (unless HLS/DASH manifest)
  if (isLikelyDirectFileUrl(url) && !isStreamManifestUrl(url)) {
    try {
      const info = await headRequest(url, headers);
      if (!info.contentType.includes('text/html')) {
        return buildDirectMediaInfo(info.finalUrl, info);
      }
    } catch {
      // fall through to yt-dlp
    }
  }

  const ytdlpPath = await ctx.engines.resolvePath('yt-dlp');
  if (!ytdlpPath) {
    // Fallback to direct HEAD request
    const info = await headRequest(url, headers);
    return buildDirectMediaInfo(info.finalUrl, info);
  }

  const settings = ctx.store.getSettings();
  const args = [
    '--dump-single-json',
    '--no-warnings',
    '--skip-download',
    '--no-call-home',
  ];

  if (isPlaylistUrl(url)) {
    args.push('--flat-playlist');
  } else {
    args.push('--no-playlist');
  }

  if (settings.proxyUrl) args.push('--proxy', settings.proxyUrl);
  const activeCookies = resolveActiveCookiesPath(ctx);
  if (activeCookies) {
    args.push('--cookies', activeCookies);
  }
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === 'cookie') continue;
    args.push('--add-header', `${k}: ${v}`);
  }
  args.push(url);

  let raw: RawYtdlpJson;
  try {
    raw = await runYtdlpJson(ytdlpPath, args);
  } catch (ytdlpErr) {
    // Try direct HEAD fallback if yt-dlp doesn't support this link
    try {
      const info = await headRequest(url, headers);
      if (!info.contentType.includes('text/html')) {
        return buildDirectMediaInfo(info.finalUrl, info);
      }
    } catch {
      // ignore fallback failure
    }
    throw ytdlpErr;
  }

  const isPlaylist = raw._type === 'playlist' && Array.isArray(raw.entries);
  const subs = Array.from(
    new Set([
      ...Object.keys(raw.subtitles ?? {}),
      ...Object.keys(raw.automatic_captions ?? {}),
    ]),
  ).slice(0, 30);

  if (isPlaylist) {
    const entries = (raw.entries ?? [])
      .filter((e) => Boolean(e && (e.url || e.webpage_url || e.id)))
      .map((e, idx) => {
        const entryUrl = e.webpage_url ?? e.url ?? url;
        return {
          id: e.id ?? String(idx + 1),
          title: e.title ?? `Item ${idx + 1}`,
          url: entryUrl,
          duration: e.duration,
          thumbnail: e.thumbnail ?? e.thumbnails?.[0]?.url,
          uploader: e.uploader ?? e.channel,
          videoId: extractYoutubeId(entryUrl) ?? (e.id && /^[A-Za-z0-9_-]{11}$/.test(e.id) ? e.id : undefined),
        };
      });

    return {
      id: raw.id ?? `playlist-${Date.now()}`,
      url: raw.webpage_url ?? raw.original_url ?? url,
      title: raw.title ?? 'Untitled Playlist',
      uploader: raw.uploader ?? raw.channel,
      channel: raw.channel ?? raw.uploader,
      extractor: raw.extractor_key ?? raw.extractor ?? 'Playlist',
      platform: detectPlatformHost(new URL(url).hostname) ?? undefined,
      thumbnail: raw.thumbnail ?? raw.thumbnails?.[raw.thumbnails.length - 1]?.url ?? entries[0]?.thumbnail,
      isPlaylist: true,
      playlistCount: raw.playlist_count ?? entries.length,
      entries,
      formats: [
        { formatId: 'best-2160p', ext: 'mp4', hasVideo: true, hasAudio: true, label: '4K MP4 (Playlist)' },
        { formatId: 'best-1080p', ext: 'mp4', hasVideo: true, hasAudio: true, label: '1080p MP4 (Playlist)' },
        { formatId: 'best-720p', ext: 'mp4', hasVideo: true, hasAudio: true, label: '720p MP4 (Playlist)' },
        { formatId: 'audio-mp3-320', ext: 'mp3', hasVideo: false, hasAudio: true, label: 'MP3 320k' },
        { formatId: 'audio-flac', ext: 'flac', hasVideo: false, hasAudio: true, label: 'FLAC' },
      ],
    };
  }

  const grouped = buildGroupedFormats(raw.formats ?? [], raw.duration, subs.length > 0);
  const thumb = raw.thumbnail ?? raw.thumbnails?.[raw.thumbnails.length - 1]?.url;
  const resolvedUrl = raw.webpage_url ?? raw.original_url ?? url;
  const progressivePreview =
    (raw.formats ?? []).find(
      (f) =>
        f.url &&
        f.vcodec &&
        f.vcodec !== 'none' &&
        f.acodec &&
        f.acodec !== 'none' &&
        (f.ext === 'mp4' || f.ext === 'webm'),
    )?.url ??
    (raw.formats ?? []).find(
      (f) => f.url && f.acodec && f.acodec !== 'none' && (!f.vcodec || f.vcodec === 'none'),
    )?.url;

  return {
    id: raw.id ?? `media-${Date.now()}`,
    url: resolvedUrl,
    title: raw.title ?? 'Untitled Media',
    uploader: raw.uploader ?? raw.channel,
    channel: raw.channel ?? raw.uploader,
    extractor: raw.extractor_key ?? raw.extractor ?? 'Web',
    platform: detectPlatformHost(new URL(resolvedUrl).hostname) ?? undefined,
    videoId: extractYoutubeId(resolvedUrl),
    previewUrl: progressivePreview,
    duration: raw.duration,
    durationLabel: formatDuration(raw.duration),
    thumbnail: thumb,
    description: raw.description?.slice(0, 400),
    viewCount: raw.view_count,
    uploadDate: raw.upload_date,
    isPlaylist: false,
    formats: grouped.formats,
    subtitles: subs,
    chaptersCount: raw.chapters?.length ?? 0,
    bestSizeBytes: grouped.bestSizeBytes ?? raw.filesize ?? raw.filesize_approx,
    has4K: grouped.has4K,
    hasHdr: grouped.hasHdr,
  };
}

function buildYtdlpFormatArgs(req: DownloadRequest): string[] {
  const fmt = req.formatId ?? '';
  const container = req.container ?? 'mp4';

  if (req.mode === 'audio' || fmt.startsWith('audio-')) {
    const audioFmt =
      fmt === 'audio-flac' || container === 'flac'
        ? 'flac'
        : fmt === 'audio-m4a' || container === 'm4a'
          ? 'm4a'
          : fmt === 'audio-wav' || container === 'wav'
            ? 'wav'
            : fmt === 'audio-opus' || container === 'opus'
              ? 'opus'
              : 'mp3';
    return [
      '-f',
      'bestaudio/best',
      '-x',
      '--audio-format',
      audioFmt,
      '--audio-quality',
      audioFmt === 'mp3' ? '320K' : '0',
    ];
  }

  if (req.mode === 'subtitle' || fmt === 'sub-srt') {
    return [
      '--write-subs',
      '--write-auto-subs',
      '--sub-lang',
      'en.*,en',
      '--sub-format',
      container === 'vtt' ? 'vtt' : 'srt',
      '--skip-download',
    ];
  }

  if (req.mode === 'thumbnail') {
    return ['--write-thumbnail', '--convert-thumbnails', 'png', '--skip-download'];
  }

  const outExt = ['mp4', 'mkv', 'webm'].includes(container) ? container : 'mp4';
  const heightMatch = fmt.match(/^best-(\d+)p$/);
  if (req.videoOnly) {
    const vSel = heightMatch
      ? `bv*[height<=${parseInt(heightMatch[1], 10)}]`
      : 'bv*';
    return [
      '-f',
      `${vSel}[acodec=none][ext=${outExt}]/${vSel}[acodec=none]/${vSel}`,
      '--merge-output-format',
      outExt,
    ];
  }
  if (heightMatch) {
    const h = parseInt(heightMatch[1], 10);
    return [
      '-f',
      `bestvideo[height<=${h}][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<=${h}]+bestaudio/best[height<=${h}]/best`,
      '--merge-output-format',
      outExt,
    ];
  }

  if (fmt && fmt !== 'best' && fmt !== 'direct') {
    return ['-f', `${fmt}+bestaudio/best`, '--merge-output-format', outExt];
  }

  return [
    '-f',
    'bestvideo[ext=mp4]+bestaudio[ext=m4a]/bestvideo+bestaudio/best',
    '--merge-output-format',
    outExt,
  ];
}

function downloadWithNodeHttp(
  url: string,
  outputPath: string,
  headers: Record<string, string>,
  signal: AbortSignal,
  reportProgress: (p: {
    progress?: number;
    speedBytesPerSec?: number;
    speedLabel?: string;
    downloadedBytes?: number;
    totalBytes?: number;
    etaSeconds?: number;
    etaLabel?: string;
    outputPath?: string;
  }) => void,
  redirects = 0,
): Promise<{ outputPath: string; totalBytes: number }> {
  return new Promise((resolve, reject) => {
    if (redirects > 6) {
      reject(new Error('Too many redirects'));
      return;
    }
    if (signal.aborted) {
      reject(new Error('Aborted'));
      return;
    }

    const partPath = `${outputPath}.part`;
    let existingBytes = 0;
    try {
      if (fs.existsSync(partPath)) {
        existingBytes = fs.statSync(partPath).size;
      }
    } catch {
      existingBytes = 0;
    }

    const reqHeaders: Record<string, string> = { ...headers };
    if (existingBytes > 0) {
      reqHeaders.Range = `bytes=${existingBytes}-`;
    }

    const parsed = new URL(url);
    const client = parsed.protocol === 'https:' ? https : http;

    const req = client.get(parsed, { headers: reqHeaders }, (res) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        const nextUrl = new URL(res.headers.location, parsed).toString();
        res.resume();
        resolve(downloadWithNodeHttp(nextUrl, outputPath, headers, signal, reportProgress, redirects + 1));
        return;
      }

      if (status >= 400) {
        res.resume();
        reject(new Error(`HTTP ${status} ${res.statusMessage ?? ''}`.trim()));
        return;
      }

      const isResume = status === 206 && existingBytes > 0;
      const startOffset = isResume ? existingBytes : 0;
      const contentLen = parseInt(String(res.headers['content-length'] ?? '0'), 10) || 0;
      let totalBytes = startOffset + contentLen;

      const contentRange = String(res.headers['content-range'] ?? '');
      const rangeMatch = contentRange.match(/\/(\d+)$/);
      if (rangeMatch) {
        totalBytes = parseInt(rangeMatch[1], 10);
      }

      ensureDir(path.dirname(outputPath));
      const writeStream = fs.createWriteStream(partPath, {
        flags: isResume ? 'a' : 'w',
      });

      let downloaded = startOffset;
      let lastTickAt = Date.now();
      let lastTickBytes = downloaded;

      const onAbort = () => {
        res.destroy();
        writeStream.end();
        reject(new Error('Aborted'));
      };
      signal.addEventListener('abort', onAbort, { once: true });

      res.on('data', (chunk: Buffer) => {
        downloaded += chunk.length;
        const now = Date.now();
        const dt = (now - lastTickAt) / 1000;
        if (dt >= 0.25) {
          const speed = (downloaded - lastTickBytes) / dt;
          const pct = totalBytes > 0 ? Math.min(99.9, (downloaded / totalBytes) * 100) : 0;
          const etaSec = speed > 0 && totalBytes > 0 ? Math.max(0, (totalBytes - downloaded) / speed) : undefined;
          reportProgress({
            progress: pct,
            speedBytesPerSec: speed,
            speedLabel: formatSpeed(speed),
            downloadedBytes: downloaded,
            totalBytes: totalBytes || undefined,
            etaSeconds: etaSec,
            etaLabel: formatEta(etaSec),
            outputPath,
          });
          lastTickAt = now;
          lastTickBytes = downloaded;
        }
      });

      res.pipe(writeStream);

      writeStream.on('finish', () => {
        signal.removeEventListener('abort', onAbort);
        if (signal.aborted) return;
        try {
          if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath);
          fs.renameSync(partPath, outputPath);
        } catch {
          // keep part path fallback if rename fails
        }
        resolve({ outputPath, totalBytes: totalBytes || downloaded });
      });

      writeStream.on('error', (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      });
      res.on('error', (err) => {
        signal.removeEventListener('abort', onAbort);
        writeStream.destroy();
        reject(err);
      });
    });

    const onAbortReq = () => req.destroy(new Error('Aborted'));
    signal.addEventListener('abort', onAbortReq, { once: true });
    req.on('close', () => signal.removeEventListener('abort', onAbortReq));
    req.on('error', reject);
  });
}

function downloadWithAria2c(
  aria2cPath: string,
  url: string,
  outputDir: string,
  filename: string | undefined,
  connections: number,
  speedLimitKBps: number,
  headers: Record<string, string>,
  signal: AbortSignal,
  reportProgress: (p: {
    progress?: number;
    speedBytesPerSec?: number;
    speedLabel?: string;
    downloadedBytes?: number;
    totalBytes?: number;
    etaLabel?: string;
    outputPath?: string;
  }) => void,
): Promise<{ outputPath?: string; totalBytes?: number }> {
  return new Promise((resolve, reject) => {
    ensureDir(outputDir);
    const args = [
      '--dir',
      outputDir,
      '--continue=true',
      `--max-connection-per-server=${Math.max(1, Math.min(16, connections))}`,
      `--split=${Math.max(1, Math.min(16, connections))}`,
      '--summary-interval=1',
      '--seed-time=0',
      '--allow-overwrite=false',
      '--auto-file-renaming=true',
    ];
    if (speedLimitKBps > 0) {
      args.push(`--max-download-limit=${Math.round(speedLimitKBps)}K`);
    }
    if (filename && !isMagnetUrl(url)) {
      args.push('--out', sanitizeFilename(filename));
    }
    for (const [k, v] of Object.entries(headers)) {
      args.push(`--header=${k}: ${v}`);
    }
    args.push(url);

    const proc = spawn(aria2cPath, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let detectedOutput = filename ? path.join(outputDir, sanitizeFilename(filename)) : undefined;
    let totalBytes: number | undefined;
    let lastErr = '';

    const onAbort = () => killProcessTree(proc);
    signal.addEventListener('abort', onAbort, { once: true });

    const parseLine = (line: string) => {
      // [#abc123 12MiB/100MiB(12%) CN:8 DL:4.2MiB ETA:20s]
      const m = line.match(
        /([\d.]+\s*[KMGTP]?i?B)\/([\d.]+\s*[KMGTP]?i?B)\((\d+(?:\.\d+)?)%\)(?:.*DL:([\d.]+\s*[KMGTP]?i?B))?(?:.*ETA:(\S+?))?\]/i,
      );
      if (m) {
        const dlBytes = parseSizeToBytes(m[1]);
        const totBytes = parseSizeToBytes(m[2]);
        const pct = parseFloat(m[3]);
        const speedBytes = m[4] ? parseSizeToBytes(m[4]) : undefined;
        totalBytes = totBytes ?? totalBytes;
        reportProgress({
          progress: pct,
          downloadedBytes: dlBytes,
          totalBytes: totBytes,
          speedBytesPerSec: speedBytes,
          speedLabel: speedBytes ? formatSpeed(speedBytes) : undefined,
          etaLabel: m[5],
          outputPath: detectedOutput,
        });
      }
      const savedMatch = line.match(/Download complete:\s*(.+)$/i);
      if (savedMatch) {
        detectedOutput = savedMatch[1].trim();
      }
    };

    let stdoutBuf = '';
    proc.stdout.on('data', (chunk: Buffer) => {
      stdoutBuf += chunk.toString('utf8');
      const lines = stdoutBuf.split(/[\r\n]+/);
      stdoutBuf = lines.pop() ?? '';
      for (const l of lines) parseLine(l);
    });
    proc.stderr.on('data', (chunk: Buffer) => {
      const txt = chunk.toString('utf8').trim();
      if (txt) lastErr = txt.split(/\r?\n/).slice(-1)[0];
    });
    proc.on('error', (err) => {
      signal.removeEventListener('abort', onAbort);
      reject(err);
    });
    proc.on('close', (code) => {
      signal.removeEventListener('abort', onAbort);
      if (signal.aborted) {
        reject(new Error('Aborted'));
        return;
      }
      if (code === 0) {
        resolve({ outputPath: detectedOutput, totalBytes });
      } else {
        reject(new Error(lastErr || `aria2c exited with code ${code}`));
      }
    });
  });
}

export async function enqueueDirectDownload(
  ctx: MainContext,
  url: string,
  outputDir?: string,
  filename?: string,
  extraHeaders?: Record<string, string>,
): Promise<OpResult> {
  const trimmed = (url ?? '').trim();
  if (!isValidDownloadUrl(trimmed)) {
    return { ok: false, error: 'Invalid URL for direct download.' };
  }

  const settings = ctx.store.getSettings();
  const targetDir = ensureDir(outputDir || settings.downloadDir);
  const headers = buildHeadersObject(ctx, extraHeaders);
  const aria2cPath = await ctx.engines.resolvePath('aria2c');

  if (isMagnetUrl(trimmed) && !aria2cPath) {
    return {
      ok: false,
      error: 'aria2c is required for BitTorrent/magnet downloads. Install aria2c and refresh engines in Settings.',
    };
  }

  let initialName = filename ? sanitizeFilename(filename) : '';
  if (!initialName && !isMagnetUrl(trimmed)) {
    try {
      const u = new URL(trimmed);
      initialName = sanitizeFilename(path.basename(decodeURIComponent(u.pathname)) || `download-${Date.now()}`);
    } catch {
      initialName = `download-${Date.now()}`;
    }
  } else if (!initialName) {
    initialName = parseMagnetDisplayName(trimmed);
  }

  const job = ctx.queue.enqueue(
    {
      kind: 'download',
      title: initialName,
      subtitle: isMagnetUrl(trimmed) ? 'Magnet / BitTorrent' : 'Direct HTTP',
      source: trimmed,
      outputDir: targetDir,
      outputPath: isMagnetUrl(trimmed) ? undefined : path.join(targetDir, initialName),
      formatLabel: isMagnetUrl(trimmed) ? 'Magnet' : path.extname(initialName).replace('.', '').toUpperCase() || 'FILE',
      engineLabel: aria2cPath ? 'aria2c' : 'Node HTTP',
    },
    async (_job, helpers) => {
      if (aria2cPath) {
        return downloadWithAria2c(
          aria2cPath,
          trimmed,
          targetDir,
          isMagnetUrl(trimmed) ? undefined : initialName,
          settings.maxDownloadConnections || 8,
          settings.speedLimitKBps || 0,
          headers,
          helpers.signal,
          helpers.reportProgress,
        );
      }

      // Resolve actual filename via HEAD if none explicitly provided
      let finalName = initialName;
      if (!filename) {
        try {
          const info = await headRequest(trimmed, headers);
          if (info.filename) finalName = sanitizeFilename(info.filename);
        } catch {
          // ignore
        }
      }
      const outPath = path.join(targetDir, finalName);
      return downloadWithNodeHttp(trimmed, outPath, headers, helpers.signal, helpers.reportProgress);
    },
  );

  return { ok: true, jobId: job.id, message: `Queued direct download: ${initialName}` };
}

export async function enqueueMediaDownload(
  ctx: MainContext,
  req: DownloadRequest,
  extraHeaders?: Record<string, string>,
): Promise<OpResult> {
  const url = (req.url ?? '').trim();
  if (!isValidDownloadUrl(url)) {
    return { ok: false, error: 'Please provide a valid URL.' };
  }

  const settings = ctx.store.getSettings();
  const outputDir = ensureDir(req.outputDir || settings.downloadDir);

  if (
    req.mode === 'direct' ||
    isMagnetUrl(url) ||
    (isLikelyDirectFileUrl(url) && !isStreamManifestUrl(url) && req.mode !== 'audio' && req.mode !== 'subtitle')
  ) {
    return enqueueDirectDownload(ctx, url, outputDir, req.title, extraHeaders);
  }

  const ytdlpPath = await ctx.engines.resolvePath('yt-dlp');
  if (!ytdlpPath) {
    return enqueueDirectDownload(ctx, url, outputDir, req.title, extraHeaders);
  }

  const ffmpegPath = await ctx.engines.resolvePath('ffmpeg');
  const headers = buildHeadersObject(ctx, extraHeaders);
  const connections = req.connections ?? settings.maxDownloadConnections ?? 8;
  const speedLimit = req.speedLimitKBps ?? settings.speedLimitKBps ?? 0;

  const formatLabel =
    req.qualityLabel ||
    (req.mode === 'audio'
      ? (req.container ?? 'mp3').toUpperCase()
      : req.formatId === 'audio-mp3-320'
        ? 'MP3 320k'
        : req.formatId === 'audio-flac'
          ? 'FLAC'
          : req.formatId === 'audio-m4a'
            ? 'M4A 256k'
            : req.formatId === 'sub-srt' || req.mode === 'subtitle'
              ? 'SRT'
              : (req.container ?? 'MP4').toUpperCase());

  const job = ctx.queue.enqueue(
    {
      kind: 'download',
      title: req.title || url,
      subtitle: new URL(url).hostname.replace(/^www\./, ''),
      source: url,
      outputDir,
      formatLabel,
      engineLabel: ffmpegPath ? 'yt-dlp + FFmpeg' : 'yt-dlp',
      meta: { formatId: req.formatId, mode: req.mode, container: req.container },
    },
    async (_job, helpers) => {
      const outputTemplate = path.join(outputDir, '%(title).180B [%(id)s].%(ext)s');
      const args: string[] = [
        '--newline',
        '--progress',
        '--continue',
        '--no-warnings',
        '--ignore-errors',
        '--progress-template',
        'download:OMNIBOX|%(progress._percent_str)s|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s',
        '-N',
        String(Math.max(1, Math.min(16, connections))),
        '-o',
        outputTemplate,
      ];

      if (process.platform === 'win32') {
        args.push('--windows-filenames');
      }

      if (ffmpegPath) {
        args.push('--ffmpeg-location', path.dirname(ffmpegPath));
      }

      args.push(...buildYtdlpFormatArgs(req));

      const isAudioOnly = req.mode === 'audio' || (req.formatId ?? '').startsWith('audio-');
      const isSubOnly = req.mode === 'subtitle' || req.formatId === 'sub-srt';
      const isThumbOnly = req.mode === 'thumbnail';

      if (!isSubOnly && !isThumbOnly) {
        if (req.embedChapters ?? settings.embedChapters) {
          args.push('--embed-chapters');
        }
        if (req.embedThumbnail ?? settings.embedThumbnail) {
          args.push('--embed-thumbnail');
        }
        if (req.removeSponsors ?? settings.removeSponsors) {
          args.push('--sponsorblock-remove', 'all');
        }
        if (!isAudioOnly && (req.embedSubtitles ?? settings.embedSubtitles)) {
          args.push('--write-subs', '--write-auto-subs', '--sub-lang', 'en.*,en', '--embed-subs');
        }
      }

      if (req.clipStart || req.clipEnd) {
        const start = req.clipStart?.trim() || '00:00:00';
        const end = req.clipEnd?.trim() || 'inf';
        args.push('--download-sections', `*${start}-${end}`);
      }

      if (speedLimit > 0) {
        args.push('--limit-rate', `${Math.round(speedLimit)}K`);
      }

      if (req.playlistItems?.trim()) {
        args.push('--yes-playlist', '--playlist-items', req.playlistItems.trim());
      } else if (!isPlaylistUrl(url)) {
        args.push('--no-playlist');
      }

      const cookiesPath = resolveActiveCookiesPath(ctx, req.cookiesFilePath);
      if (cookiesPath) {
        args.push('--cookies', cookiesPath);
      }
      if (req.overwrite) {
        args.push('--force-overwrites');
      }
      args.push('--retries', '5', '--fragment-retries', '5');
      if (settings.proxyUrl) {
        args.push('--proxy', settings.proxyUrl);
      }
      for (const [k, v] of Object.entries(headers)) {
        // Passing browser cookies via --add-header Cookie is deprecated in yt-dlp and breaks YouTube/extractor auth
        if (k.toLowerCase() === 'cookie') continue;
        args.push('--add-header', `${k}: ${v}`);
      }

      args.push(url);

      return new Promise<{ outputPath?: string; totalBytes?: number }>((resolve, reject) => {
        const proc = spawn(ytdlpPath, args, {
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });

        let finalPath: string | undefined;
        let lastTotalBytes: number | undefined;
        const errLines: string[] = [];

        const onAbort = () => killProcessTree(proc);
        helpers.signal.addEventListener('abort', onAbort, { once: true });

        const handleLine = (line: string) => {
          const trimmed = line.trim();
          if (!trimmed) return;

          if (trimmed.startsWith('OMNIBOX|')) {
            const parts = trimmed.split('|');
            const pctStr = (parts[1] ?? '').replace('%', '').trim();
            const pct = parseFloat(pctStr);
            const dl = parseFloat(parts[2] ?? '');
            const tot = parseFloat(parts[3] ?? '');
            const totEst = parseFloat(parts[4] ?? '');
            const spd = parseFloat(parts[5] ?? '');
            const eta = parseFloat(parts[6] ?? '');

            const totalBytes = Number.isFinite(tot) && tot > 0 ? tot : Number.isFinite(totEst) && totEst > 0 ? totEst : undefined;
            if (totalBytes) lastTotalBytes = Math.round(totalBytes);

            helpers.reportProgress({
              progress: Number.isFinite(pct) ? pct : undefined,
              downloadedBytes: Number.isFinite(dl) ? Math.round(dl) : undefined,
              totalBytes: lastTotalBytes,
              speedBytesPerSec: Number.isFinite(spd) && spd > 0 ? spd : undefined,
              speedLabel: Number.isFinite(spd) && spd > 0 ? formatSpeed(spd) : undefined,
              etaSeconds: Number.isFinite(eta) && eta >= 0 ? eta : undefined,
              etaLabel: Number.isFinite(eta) && eta >= 0 ? formatEta(eta) : undefined,
              outputPath: finalPath,
            });
            return;
          }

          // Fallback regex for standard yt-dlp progress output
          const stdProg = trimmed.match(/\[download\]\s+([\d.]+)%\s+of\s+~?\s*([\d.]+\s*[KMGTP]?i?B)(?:\s+at\s+([\d.]+\s*[KMGTP]?i?B)\/s)?(?:\s+ETA\s+(\S+))?/i);
          if (stdProg) {
            const pct = parseFloat(stdProg[1]);
            const tot = parseSizeToBytes(stdProg[2]);
            const spd = stdProg[3] ? parseSizeToBytes(stdProg[3]) : undefined;
            if (tot) lastTotalBytes = tot;
            helpers.reportProgress({
              progress: Number.isFinite(pct) ? pct : undefined,
              totalBytes: tot,
              speedBytesPerSec: spd,
              speedLabel: spd ? formatSpeed(spd) : undefined,
              etaLabel: stdProg[4],
              outputPath: finalPath,
            });
            return;
          }

          const destMatch =
            trimmed.match(/\[Merger\]\s+Merging formats into\s+"(.+)"/i) ||
            trimmed.match(/\[ExtractAudio\]\s+Destination:\s+(.+)/i) ||
            trimmed.match(/\[EmbedSubtitle\]\s+Embedding subtitles in\s+"(.+)"/i) ||
            trimmed.match(/\[download\]\s+Destination:\s+(.+)/i) ||
            trimmed.match(/\[download\]\s+(.+?)\s+has already been downloaded/i);
          if (destMatch?.[1]) {
            finalPath = destMatch[1].trim();
            helpers.reportProgress({ outputPath: finalPath });
          }
        };

        let outBuf = '';
        proc.stdout.on('data', (chunk: Buffer) => {
          outBuf += chunk.toString('utf8');
          const lines = outBuf.split(/[\r\n]+/);
          outBuf = lines.pop() ?? '';
          for (const l of lines) handleLine(l);
        });

        let errBuf = '';
        proc.stderr.on('data', (chunk: Buffer) => {
          errBuf += chunk.toString('utf8');
          const lines = errBuf.split(/[\r\n]+/);
          errBuf = lines.pop() ?? '';
          for (const l of lines) {
            const t = l.trim();
            if (t) {
              errLines.push(t);
              if (errLines.length > 16) errLines.shift();
            }
          }
        });

        proc.on('error', (err) => {
          helpers.signal.removeEventListener('abort', onAbort);
          reject(err);
        });

        proc.on('close', (code) => {
          helpers.signal.removeEventListener('abort', onAbort);
          if (outBuf.trim()) handleLine(outBuf);
          if (helpers.signal.aborted) {
            reject(new Error('Aborted'));
            return;
          }
          if (code === 0) {
            if (finalPath && fs.existsSync(finalPath)) {
              try {
                lastTotalBytes = fs.statSync(finalPath).size;
              } catch {
                // ignore
              }
            }
            resolve({ outputPath: finalPath, totalBytes: lastTotalBytes });
          } else {
            if (errBuf.trim()) errLines.push(errBuf.trim());
            const errorTagged = errLines.filter((l) => /^ERROR:/i.test(l));
            const bestErr =
              errorTagged.length > 0
                ? errorTagged.slice(-2).join(' | ')
                : errLines.slice(-3).join(' | ');
            reject(new Error(bestErr || `yt-dlp failed with exit code ${code}`));
          }
        });
      });
    },
  );

  return { ok: true, jobId: job.id, message: `Queued download: ${req.title || url}` };
}

// ── GrabTube Merged Capabilities: Preview, Search, Cookies, ZIP Bundle ──────

export async function getMediaPreviewStream(
  ctx: MainContext,
  rawUrl: string,
): Promise<MediaPreviewResult> {
  const url = (rawUrl ?? '').trim();
  if (!isValidDownloadUrl(url)) {
    throw new Error('Invalid media URL for preview.');
  }
  const videoId = extractYoutubeId(url);
  const embedUrl = videoId ? `https://www.youtube-nocookie.com/embed/${videoId}?rel=0&autoplay=1` : undefined;

  if (isLikelyDirectFileUrl(url) && !isStreamManifestUrl(url)) {
    const ext = path.extname(new URL(url).pathname).toLowerCase();
    const isAudio = ['.mp3', '.m4a', '.wav', '.ogg', '.opus', '.flac', '.aac'].includes(ext);
    return {
      streamUrl: isAudio ? undefined : url,
      audioUrl: isAudio ? url : undefined,
      mimeType: isAudio ? `audio/${ext.slice(1)}` : `video/${ext.slice(1)}`,
      title: path.basename(new URL(url).pathname),
    };
  }

  const ytdlpPath = await ctx.engines.resolvePath('yt-dlp');
  if (!ytdlpPath) {
    return { embedUrl, videoId };
  }

  const settings = ctx.store.getSettings();
  const args = [
    '--no-playlist',
    '--no-warnings',
    '--no-call-home',
    '-f',
    'b[ext=mp4]/b/ba',
    '-g',
  ];
  const cookiesPath = resolveActiveCookiesPath(ctx);
  if (cookiesPath) args.push('--cookies', cookiesPath);
  if (settings.proxyUrl) args.push('--proxy', settings.proxyUrl);
  args.push(url);

  const streamUrl = await new Promise<string | undefined>((resolve) => {
    const proc = spawn(ytdlpPath, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const timer = setTimeout(() => {
      killProcessTree(proc);
      resolve(undefined);
    }, 18000);
    proc.stdout.on('data', (c: Buffer) => {
      out += c.toString('utf8');
    });
    proc.on('error', () => {
      clearTimeout(timer);
      resolve(undefined);
    });
    proc.on('close', () => {
      clearTimeout(timer);
      const line = out.trim().split(/\r?\n/).find((l) => /^https?:\/\//i.test(l.trim()));
      resolve(line?.trim());
    });
  });

  return {
    streamUrl,
    embedUrl,
    videoId,
  };
}

export async function searchYouTubeMedia(
  ctx: MainContext,
  query: string,
  opts?: { officialAudioOnly?: boolean; limit?: number },
): Promise<MediaSearchEntry[]> {
  const q = (query ?? '').trim();
  if (!q) return [];
  const ytdlpPath = await ctx.engines.resolvePath('yt-dlp');
  if (!ytdlpPath) {
    throw new Error('yt-dlp is required to search media.');
  }
  const limit = Math.max(1, Math.min(20, opts?.limit ?? 8));
  const searchTerm = opts?.officialAudioOnly ? `${q} official audio` : q;
  const settings = ctx.store.getSettings();
  const args = [
    '--dump-single-json',
    '--flat-playlist',
    '--no-warnings',
    '--no-call-home',
  ];
  const cookiesPath = resolveActiveCookiesPath(ctx);
  if (cookiesPath) args.push('--cookies', cookiesPath);
  if (settings.proxyUrl) args.push('--proxy', settings.proxyUrl);
  args.push(`ytsearch${limit}:${searchTerm}`);

  const raw = await runYtdlpJson(ytdlpPath, args, 35000);
  return (raw.entries ?? [])
    .filter((e) => Boolean(e && (e.id || e.url || e.webpage_url)))
    .map((e, idx) => {
      const entryUrl = e.webpage_url ?? (e.id ? `https://www.youtube.com/watch?v=${e.id}` : e.url ?? '');
      const vid = extractYoutubeId(entryUrl) ?? e.id;
      return {
        id: e.id ?? `search-${idx}`,
        title: e.title ?? `Result ${idx + 1}`,
        url: entryUrl,
        duration: e.duration,
        thumbnail:
          e.thumbnail ??
          e.thumbnails?.[e.thumbnails.length - 1]?.url ??
          (vid ? `https://i.ytimg.com/vi/${vid}/hqdefault.jpg` : undefined),
        uploader: e.uploader ?? e.channel,
        videoId: vid,
      };
    });
}

function getCookiesStatus(): CookiesStatus {
  const p = getManagedCookiesPath();
  if (!fs.existsSync(p)) return { present: false, lineCount: 0, path: p };
  try {
    const raw = fs.readFileSync(p, 'utf8');
    const lines = raw
      .split(/\r?\n/)
      .filter((l) => l.trim() && !l.trim().startsWith('#'));
    return { present: lines.length > 0, lineCount: lines.length, path: p };
  } catch {
    return { present: false, lineCount: 0, path: p };
  }
}

async function bundleDownloadsZip(
  ctx: MainContext,
  filePaths: string[],
  outputPath?: string,
): Promise<OpResult> {
  const existing = (filePaths ?? []).filter((f) => f && fs.existsSync(f));
  if (existing.length === 0) {
    return { ok: false, error: 'No completed files found on disk to zip.' };
  }
  const settings = ctx.store.getSettings();
  const targetDir = ensureDir(settings.downloadDir);
  const zipPath = outputPath || path.join(targetDir, `OmniBox-Bundle-${Date.now()}.zip`);
  const sevenZip = await ctx.engines.resolvePath('7z');
  if (!sevenZip) {
    return { ok: false, error: '7-Zip binary is not available to create ZIP bundles.' };
  }

  return new Promise((resolve) => {
    const proc = spawn(sevenZip, ['a', '-tzip', '-y', zipPath, ...existing], {
      windowsHide: true,
      // stdout must not be an unread pipe: 7z fills the 64 KB pipe buffer
      // and blocks forever waiting for a reader that never comes.
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let err = '';
    proc.stderr.on('data', (c: Buffer) => {
      if (err.length < 16384) err += c.toString('utf8');
    });
    proc.on('error', (e) => resolve({ ok: false, error: e.message }));
    proc.on('close', (code) => {
      if (code === 0 && fs.existsSync(zipPath)) {
        const sizeBytes = fs.statSync(zipPath).size;
        resolve({ ok: true, outputPath: zipPath, sizeBytes, message: `Bundled ${existing.length} files` });
      } else {
        resolve({ ok: false, error: err.trim() || `7z exited with code ${code}` });
      }
    });
  });
}

// ── Plexo Built-in Multi-Network Bonding Downloader ───────────────────────

function inferAdapterKind(name: string): PlexoAdapterInfo['kind'] {
  const n = name.toLowerCase();
  if (/(wi-?fi|wlan|wireless|airport|802\.11)/i.test(n)) return 'wifi';
  if (/(usb|rndis|tether|cellular|wwan|mobile|lte|5g|iphone|android)/i.test(n)) return 'usb';
  if (/(eth|lan|en\d|local area)/i.test(n)) return 'ethernet';
  return 'adapter';
}

export function listPlexoNetInterfaces(): PlexoAdapterInfo[] {
  const nets = os.networkInterfaces();
  const out: PlexoAdapterInfo[] = [];
  for (const [name, list] of Object.entries(nets)) {
    if (!list) continue;
    for (const iface of list) {
      if (iface.internal || iface.family !== 'IPv4') continue;
      if (iface.address.startsWith('169.254.')) continue; // skip link-local APIPA
      out.push({
        name,
        address: iface.address,
        netmask: iface.netmask,
        mac: iface.mac,
        kind: inferAdapterKind(name),
      });
    }
  }
  return out;
}

interface ByteChunk {
  index: number;
  start: number;
  end: number;
  retries: number;
}

function downloadChunkOverInterface(
  targetUrl: string,
  start: number,
  end: number,
  localAddress: string | undefined,
  headers: Record<string, string>,
  fd: number,
  signal: AbortSignal,
  speedLimitBps: number,
  onBytes: (n: number) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let parsed: URL;
    try {
      parsed = new URL(targetUrl);
    } catch {
      reject(new Error('Invalid chunk URL'));
      return;
    }

    const client = parsed.protocol === 'https:' ? https : http;
    const req = client.request(
      parsed,
      {
        method: 'GET',
        localAddress,
        headers: {
          ...headers,
          Range: `bytes=${start}-${end}`,
        },
        timeout: 25000,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          const next = new URL(res.headers.location, parsed).toString();
          resolve(
            downloadChunkOverInterface(
              next,
              start,
              end,
              localAddress,
              headers,
              fd,
              signal,
              speedLimitBps,
              onBytes,
            ),
          );
          return;
        }
        if (status !== 206 && status !== 200) {
          res.resume();
          reject(new Error(`HTTP ${status} for range ${start}-${end}`));
          return;
        }

        let offset = start;
        let windowStart = Date.now();
        let windowBytes = 0;

        res.on('data', (chunk: Buffer) => {
          if (signal.aborted) {
            req.destroy();
            return;
          }
          const writeLen = Math.min(chunk.length, end - offset + 1);
          if (writeLen <= 0) return;
          const slice = writeLen === chunk.length ? chunk : chunk.subarray(0, writeLen);
          try {
            fs.writeSync(fd, slice, 0, slice.length, offset);
          } catch (err) {
            req.destroy(err as Error);
            return;
          }
          offset += slice.length;
          windowBytes += slice.length;
          onBytes(slice.length);

          if (speedLimitBps > 0) {
            const elapsedSec = Math.max(0.001, (Date.now() - windowStart) / 1000);
            const expectedSec = windowBytes / speedLimitBps;
            if (expectedSec > elapsedSec) {
              const delayMs = Math.min(500, Math.round((expectedSec - elapsedSec) * 1000));
              res.pause();
              setTimeout(() => {
                windowStart = Date.now();
                windowBytes = 0;
                if (!signal.aborted) res.resume();
              }, delayMs);
            }
          }
        });

        res.on('end', () => {
          if (signal.aborted) {
            reject(new Error('Aborted'));
            return;
          }
          if (offset <= end) {
            reject(new Error(`Incomplete chunk: got ${offset - start}/${end - start + 1} bytes`));
            return;
          }
          resolve();
        });
        res.on('error', reject);
      },
    );

    const onAbort = () => req.destroy(new Error('Aborted'));
    signal.addEventListener('abort', onAbort, { once: true });
    req.on('close', () => signal.removeEventListener('abort', onAbort));
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('Chunk timed out')));
    req.end();
  });
}

export async function enqueuePlexoDownload(
  ctx: MainContext,
  req: PlexoDownloadRequest,
): Promise<OpResult> {
  const url = (req.url ?? '').trim();
  if (!isValidDownloadUrl(url) || isMagnetUrl(url)) {
    return { ok: false, error: 'Plexo Multi-Network mode requires a direct HTTP/HTTPS file URL.' };
  }

  const enabledAdapters = (req.adapters ?? []).filter((a) => a.enabled && a.address);
  if (enabledAdapters.length === 0) {
    return { ok: false, error: 'Enable at least one network adapter for Plexo mode.' };
  }

  const settings = ctx.store.getSettings();
  const targetDir = ensureDir(req.outputDir || settings.downloadDir);
  const headers = buildHeadersObject(ctx);

  let initialName = req.filename ? sanitizeFilename(req.filename) : '';
  if (!initialName) {
    try {
      const u = new URL(url);
      initialName = sanitizeFilename(path.basename(decodeURIComponent(u.pathname)) || `plexo-${Date.now()}`);
    } catch {
      initialName = `plexo-${Date.now()}`;
    }
  }

  const job = ctx.queue.enqueue(
    {
      kind: 'download',
      title: initialName,
      subtitle: `Plexo (${enabledAdapters.length} adapter${enabledAdapters.length > 1 ? 's' : ''})`,
      source: url,
      outputDir: targetDir,
      outputPath: path.join(targetDir, initialName),
      formatLabel: `PLEXO ${enabledAdapters.length}×`,
      engineLabel: 'Plexo Bonding',
      meta: {
        plexoAdapters: enabledAdapters.map((a) => ({
          name: a.name,
          address: a.address,
          bytes: 0,
          speedBps: 0,
          capped: false,
        })),
      },
    },
    async (_job, helpers) => {
      const meta = await headRequest(url, headers);
      const finalName = req.filename ? sanitizeFilename(req.filename) : sanitizeFilename(meta.filename || initialName);
      const outputPath = path.join(targetDir, finalName);

      if (!meta.acceptRanges || meta.contentLength <= 0) {
        return downloadWithNodeHttp(meta.finalUrl, outputPath, headers, helpers.signal, helpers.reportProgress);
      }

      const totalBytes = meta.contentLength;
      const chunkBytes = Math.max(1, Math.min(32, req.chunkSizeMB ?? 4)) * 1024 * 1024;
      const workersPerAdapter = Math.max(1, Math.min(8, req.workersPerAdapter ?? 2));

      const chunks: ByteChunk[] = [];
      for (let start = 0, idx = 0; start < totalBytes; start += chunkBytes, idx++) {
        chunks.push({
          index: idx,
          start,
          end: Math.min(totalBytes - 1, start + chunkBytes - 1),
          retries: 0,
        });
      }

      const tempPath = `${outputPath}.plexo.part`;
      const fd = fs.openSync(tempPath, 'w+');
      try {
        fs.ftruncateSync(fd, totalBytes);
      } catch {
        // fallback if filesystem ignores ftruncate
      }

      const adapterStats = enabledAdapters.map((a) => ({
        name: a.name,
        address: a.address,
        bytes: 0,
        lastBytes: 0,
        speedBps: 0,
        speedLimitBps: a.speedLimitKBps && a.speedLimitKBps > 0 ? a.speedLimitKBps * 1024 : 0,
        dataCapBytes: a.dataCapMB && a.dataCapMB > 0 ? a.dataCapMB * 1024 * 1024 : 0,
        capped: false,
      }));

      let downloadedBytes = 0;
      let lastTickTime = Date.now();
      let lastTickBytes = 0;

      const ticker = setInterval(() => {
        const now = Date.now();
        const dt = Math.max(0.1, (now - lastTickTime) / 1000);
        const speed = (downloadedBytes - lastTickBytes) / dt;
        for (const st of adapterStats) {
          st.speedBps = (st.bytes - st.lastBytes) / dt;
          st.lastBytes = st.bytes;
        }
        lastTickTime = now;
        lastTickBytes = downloadedBytes;
        const pct = Math.min(100, (downloadedBytes / totalBytes) * 100);
        const eta = speed > 0 ? Math.max(0, (totalBytes - downloadedBytes) / speed) : undefined;
        const adapterSummary = adapterStats
          .map((s) => `${s.name}: ${formatSpeed(s.speedBps)}${s.capped ? ' (cap)' : ''}`)
          .join(' · ');
        helpers.reportProgress({
          progress: pct,
          downloadedBytes,
          totalBytes,
          speedBytesPerSec: speed,
          speedLabel: formatSpeed(speed),
          etaSeconds: eta,
          etaLabel: eta !== undefined ? formatEta(eta) : undefined,
          subtitle: adapterSummary,
          outputPath,
        });
      }, 500);

      let fatalError: Error | null = null;
      const runWorker = async (adapterIdx: number) => {
        const st = adapterStats[adapterIdx];
        const perWorkerLimit = st.speedLimitBps > 0 ? Math.max(16384, st.speedLimitBps / workersPerAdapter) : 0;

        while (chunks.length > 0 && !helpers.signal.aborted && !fatalError) {
          if (st.dataCapBytes > 0 && st.bytes >= st.dataCapBytes) {
            st.capped = true;
            return;
          }
          const chunk = chunks.shift();
          if (!chunk) break;
          try {
            await downloadChunkOverInterface(
              meta.finalUrl,
              chunk.start,
              chunk.end,
              st.address,
              headers,
              fd,
              helpers.signal,
              perWorkerLimit,
              (n) => {
                downloadedBytes += n;
                st.bytes += n;
              },
            );
          } catch (err) {
            if (helpers.signal.aborted) return;
            chunk.retries += 1;
            if (chunk.retries <= 4) {
              chunks.unshift(chunk);
            } else {
              fatalError = err instanceof Error ? err : new Error(String(err));
              return;
            }
          }
        }
      };

      try {
        const tasks: Array<Promise<void>> = [];
        for (let i = 0; i < adapterStats.length; i++) {
          for (let w = 0; w < workersPerAdapter; w++) {
            tasks.push(runWorker(i));
          }
        }
        await Promise.all(tasks);
      } finally {
        clearInterval(ticker);
        try {
          fs.closeSync(fd);
        } catch {
          // ignore
        }
      }

      if (helpers.signal.aborted) {
        try {
          if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
        } catch {
          // ignore
        }
        throw new Error('Aborted');
      }
      if (fatalError) {
        throw fatalError;
      }
      if (fs.existsSync(outputPath)) {
        try {
          fs.unlinkSync(outputPath);
        } catch {
          // ignore
        }
      }
      fs.renameSync(tempPath, outputPath);
      return { outputPath, totalBytes };
    },
  );

  return {
    ok: true,
    jobId: job.id,
    message: `Started Plexo multi-network download (${enabledAdapters.length} adapter${enabledAdapters.length > 1 ? 's' : ''})`,
  };
}

// ── IPC Registration ───────────────────────────────────────────────────────

export function registerDownloaderHandlers(ctx: MainContext): void {
  ipcMain.handle(IPC.DL_CHECK_URL, (_e, url: string) => isValidDownloadUrl(url));

  ipcMain.handle(IPC.DL_ANALYZE, async (_e, url: string): Promise<MediaInfo> => {
    return analyzeMediaUrl(ctx, url);
  });

  ipcMain.handle(IPC.DL_START, async (_e, req: DownloadRequest): Promise<OpResult> => {
    return enqueueMediaDownload(ctx, req);
  });

  ipcMain.handle(
    IPC.DL_DIRECT,
    async (_e, url: string, outputDir?: string, filename?: string): Promise<OpResult> => {
      return enqueueDirectDownload(ctx, url, outputDir, filename);
    },
  );

  ipcMain.handle(IPC.DL_SEARCH, async (_e, query: string, opts?: { officialAudioOnly?: boolean; limit?: number }) => {
    return searchYouTubeMedia(ctx, query, opts);
  });

  ipcMain.handle(IPC.DL_EXTRACT_URLS, (_e, text: string): string[] => {
    return extractSupportedUrls(text);
  });

  ipcMain.handle(IPC.DL_PREVIEW_STREAM, async (_e, url: string): Promise<MediaPreviewResult> => {
    return getMediaPreviewStream(ctx, url);
  });

  ipcMain.handle(IPC.DL_COOKIES_STATUS, (): CookiesStatus => getCookiesStatus());

  ipcMain.handle(IPC.DL_COOKIES_SAVE, (_e, content: string) => {
    const p = getManagedCookiesPath();
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const text = (content ?? '').trim();
    fs.writeFileSync(p, text ? `${text}\n` : '', 'utf8');
    const status = getCookiesStatus();
    return { ok: status.present, lineCount: status.lineCount };
  });

  ipcMain.handle(IPC.DL_COOKIES_CLEAR, (): boolean => {
    const p = getManagedCookiesPath();
    if (fs.existsSync(p)) fs.unlinkSync(p);
    return true;
  });

  ipcMain.handle(IPC.DL_BUNDLE_ZIP, async (_e, filePaths: string[], outputPath?: string) => {
    return bundleDownloadsZip(ctx, filePaths, outputPath);
  });

  ipcMain.handle(IPC.DL_NET_INTERFACES, (): PlexoAdapterInfo[] => listPlexoNetInterfaces());

  ipcMain.handle(IPC.DL_PLEXO_START, async (_e, req: PlexoDownloadRequest): Promise<OpResult> => {
    return enqueuePlexoDownload(ctx, req);
  });

  ipcMain.handle(IPC.DL_UPDATE_YTDLP, async (): Promise<OpResult> => {
    const ytdlpPath = await ctx.engines.resolvePath('yt-dlp');
    if (!ytdlpPath) {
      return { ok: false, error: 'yt-dlp is not installed on this machine.' };
    }
    return new Promise((resolve) => {
      const proc = spawn(ytdlpPath, ['-U'], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let out = '';
      let err = '';
      proc.stdout.on('data', (c: Buffer) => {
        out += c.toString('utf8');
      });
      proc.stderr.on('data', (c: Buffer) => {
        err += c.toString('utf8');
      });
      proc.on('error', (e) => resolve({ ok: false, error: e.message }));
      proc.on('close', (code) => {
        const msg = `${out}\n${err}`.trim().split(/\r?\n/).slice(-3).join(' ');
        if (code === 0) resolve({ ok: true, message: msg || 'yt-dlp is up to date.' });
        else resolve({ ok: false, error: msg || `Update failed (exit code ${code})` });
      });
    });
  });
}
