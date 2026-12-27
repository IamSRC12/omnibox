import path from 'node:path';
import { URL } from 'node:url';
import { ipcMain, session } from 'electron';
import type { MainContext } from '../context';
import { IPC, type OpResult, type SniffedMediaItem } from '../../shared/ipc-schema';
import { enqueueDirectDownload, enqueueMediaDownload } from './downloader';

const SNIFFER_PARTITION = 'persist:omnibox-sniffer';
const MAX_ITEMS = 400;

const captured: SniffedMediaItem[] = [];
const capturedByUrl = new Map<string, SniffedMediaItem>();
const requestHeadersCache = new Map<string, Record<string, string>>();
const attachedSessions = new WeakSet<Electron.Session>();

const VIDEO_EXTS = new Set(['.mp4', '.webm', '.mkv', '.mov', '.m4v', '.flv', '.avi', '.ts']);
const AUDIO_EXTS = new Set(['.m4a', '.mp3', '.aac', '.ogg', '.opus', '.flac', '.wav']);
const STREAM_EXTS = new Set(['.m3u8', '.mpd']);
const SUB_EXTS = new Set(['.vtt', '.srt', '.ass']);

const IGNORED_HOST_SUBSTRINGS = [
  'doubleclick.net',
  'googlesyndication.com',
  'google-analytics.com',
  'googletagmanager.com',
  'fonts.googleapis.com',
  'fonts.gstatic.com',
];

function normalizeKey(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    u.hash = '';
    return u.toString();
  } catch {
    return rawUrl.split('#')[0];
  }
}

function getHeaderValue(
  headers: Record<string, string | string[]> | undefined,
  name: string,
): string | undefined {
  if (!headers) return undefined;
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) {
      return Array.isArray(v) ? v[0] : v;
    }
  }
  return undefined;
}

function parseResolutionFromUrl(rawUrl: string): string | undefined {
  const m = rawUrl.match(/(?:^|[\W_])(4320p|8k|2160p|4k|1440p|2k|1080p|720p|480p|360p)(?:[\W_]|$)/i);
  if (!m) return undefined;
  const token = m[1].toLowerCase();
  if (token === '4320p' || token === '8k') return '8K UHD';
  if (token === '2160p' || token === '4k') return '4K UHD';
  if (token === '1440p' || token === '2k') return '1440p';
  return token;
}

function inferFilename(rawUrl: string, ext: string): string {
  const cleanExt = (ext || 'mp4').replace(/^\./, '');
  try {
    const u = new URL(rawUrl);
    const base = path.basename(decodeURIComponent(u.pathname));
    if (base && base !== '/' && base.length <= 120) {
      const hasExt = /\.[a-z0-9]{2,5}$/i.test(base);
      return hasExt ? base : `${base}.${cleanExt}`;
    }
    return `${u.hostname.replace(/^www\./, '')}-stream.${cleanExt}`;
  } catch {
    return `stream-${Date.now()}.${cleanExt}`;
  }
}

function classifyMedia(
  rawUrl: string,
  mimeRaw: string,
  sizeBytes?: number,
): {
  mediaType: SniffedMediaItem['mediaType'];
  ext: string;
  isM3u8: boolean;
  isMpd: boolean;
} | null {
  const lowerUrl = rawUrl.toLowerCase();
  if (!lowerUrl.startsWith('http://') && !lowerUrl.startsWith('https://')) return null;

  for (const ignored of IGNORED_HOST_SUBSTRINGS) {
    if (lowerUrl.includes(ignored)) return null;
  }

  let ext = '';
  try {
    const u = new URL(rawUrl);
    ext = path.extname(u.pathname).toLowerCase();
  } catch {
    // ignore
  }

  const mime = (mimeRaw ?? '').split(';')[0].trim().toLowerCase();
  const isM3u8 =
    ext === '.m3u8' ||
    mime === 'application/vnd.apple.mpegurl' ||
    mime === 'application/x-mpegurl' ||
    mime === 'audio/mpegurl';
  const isMpd = ext === '.mpd' || mime === 'application/dash+xml';

  if (isM3u8) {
    return { mediaType: 'stream', ext: 'm3u8', isM3u8: true, isMpd: false };
  }
  if (isMpd) {
    return { mediaType: 'stream', ext: 'mpd', isM3u8: false, isMpd: true };
  }
  if (SUB_EXTS.has(ext) || mime === 'text/vtt' || mime === 'application/x-subrip') {
    return { mediaType: 'subtitle', ext: ext.replace('.', '') || (mime.includes('vtt') ? 'vtt' : 'srt'), isM3u8: false, isMpd: false };
  }
  if (VIDEO_EXTS.has(ext) || mime.startsWith('video/')) {
    // Skip tiny HLS .ts segments so manifests stay prominent
    if (ext === '.ts' && sizeBytes !== undefined && sizeBytes > 0 && sizeBytes < 250_000) {
      return null;
    }
    const resolvedExt = ext.replace('.', '') || mime.split('/')[1]?.replace('x-', '') || 'mp4';
    return { mediaType: 'video', ext: resolvedExt === 'quicktime' ? 'mov' : resolvedExt, isM3u8: false, isMpd: false };
  }
  if (AUDIO_EXTS.has(ext) || mime.startsWith('audio/')) {
    const resolvedExt = ext.replace('.', '') || mime.split('/')[1]?.replace('mpeg', 'mp3').replace('mp4', 'm4a') || 'm4a';
    return { mediaType: 'audio', ext: resolvedExt, isM3u8: false, isMpd: false };
  }
  if (STREAM_EXTS.has(ext)) {
    return { mediaType: 'stream', ext: ext.replace('.', ''), isM3u8: ext === '.m3u8', isMpd: ext === '.mpd' };
  }

  return null;
}

function cacheRequestHeaders(url: string, headers: Record<string, string>): void {
  const key = normalizeKey(url);
  if (requestHeadersCache.size > 1000) {
    const firstKey = requestHeadersCache.keys().next().value;
    if (firstKey) requestHeadersCache.delete(firstKey);
  }
  const kept: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    const low = k.toLowerCase();
    if (low === 'referer' || low === 'user-agent' || low === 'cookie' || low === 'origin') {
      kept[k] = v;
    }
  }
  if (Object.keys(kept).length > 0) {
    requestHeadersCache.set(key, kept);
  }
}

export function addSniffedMedia(
  ctx: MainContext,
  item: Omit<SniffedMediaItem, 'id' | 'detectedAt'>,
): SniffedMediaItem {
  const key = normalizeKey(item.url);
  const existing = capturedByUrl.get(key);
  if (existing) {
    // Merge better metadata (sizeBytes, headers, resolution) without duplicating
    let changed = false;
    if (!existing.sizeBytes && item.sizeBytes) {
      existing.sizeBytes = item.sizeBytes;
      changed = true;
    }
    if (!existing.resolution && item.resolution) {
      existing.resolution = item.resolution;
      changed = true;
    }
    if (item.headers && Object.keys(item.headers).length > 0) {
      existing.headers = { ...(existing.headers ?? {}), ...item.headers };
      changed = true;
    }
    if (changed) {
      ctx.emit(IPC.SNIFFER_DETECTED, { ...existing });
    }
    return existing;
  }

  const full: SniffedMediaItem = {
    ...item,
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    detectedAt: Date.now(),
  };

  captured.unshift(full);
  capturedByUrl.set(key, full);
  if (captured.length > MAX_ITEMS) {
    const dropped = captured.pop();
    if (dropped) capturedByUrl.delete(normalizeKey(dropped.url));
  }

  ctx.emit(IPC.SNIFFER_DETECTED, full);
  return full;
}

function attachSessionSniffer(ctx: MainContext, ses: Electron.Session): void {
  if (attachedSessions.has(ses)) return;
  attachedSessions.add(ses);

  ses.webRequest.onBeforeSendHeaders((details, callback) => {
    try {
      if (details.url && /^https?:\/\//i.test(details.url) && details.requestHeaders) {
        cacheRequestHeaders(details.url, details.requestHeaders);
      }
    } catch {
      // ignore
    }
    callback({});
  });

  ses.webRequest.onBeforeRequest((details, callback) => {
    try {
      const url = details.url;
      if (url && /^https?:\/\//i.test(url)) {
        const lower = url.toLowerCase();
        if (/\.(m3u8|mpd)(\?|$)/i.test(lower)) {
          const isM3u8 = lower.includes('.m3u8');
          const reqHeaders = requestHeadersCache.get(normalizeKey(url));
          const pageUrl = details.referrer || reqHeaders?.Referer || reqHeaders?.referer || undefined;
          addSniffedMedia(ctx, {
            url,
            pageUrl,
            filename: inferFilename(url, isM3u8 ? 'm3u8' : 'mpd'),
            mimeType: isM3u8 ? 'application/vnd.apple.mpegurl' : 'application/dash+xml',
            mediaType: 'stream',
            ext: isM3u8 ? 'm3u8' : 'mpd',
            resolution: parseResolutionFromUrl(url),
            isM3u8,
            isMpd: !isM3u8,
            headers: reqHeaders,
            source: 'webview',
          });
        }
      }
    } catch {
      // ignore
    }
    callback({});
  });

  ses.webRequest.onHeadersReceived((details, callback) => {
    try {
      if (details.url && /^https?:\/\//i.test(details.url) && details.statusCode >= 200 && details.statusCode < 400) {
        const contentType = getHeaderValue(details.responseHeaders, 'content-type') ?? '';
        const contentLengthStr = getHeaderValue(details.responseHeaders, 'content-length');
        const contentRangeStr = getHeaderValue(details.responseHeaders, 'content-range');
        let sizeBytes = contentLengthStr ? parseInt(contentLengthStr, 10) : undefined;
        if (contentRangeStr) {
          const m = contentRangeStr.match(/\/(\d+)$/);
          if (m) sizeBytes = parseInt(m[1], 10);
        }
        if (sizeBytes !== undefined && (!Number.isFinite(sizeBytes) || sizeBytes <= 0)) {
          sizeBytes = undefined;
        }

        const classified = classifyMedia(details.url, contentType, sizeBytes);
        if (classified) {
          const reqHeaders = requestHeadersCache.get(normalizeKey(details.url));
          const pageUrl = details.referrer || reqHeaders?.Referer || reqHeaders?.referer || undefined;
          addSniffedMedia(ctx, {
            url: details.url,
            pageUrl,
            filename: inferFilename(details.url, classified.ext),
            mimeType: contentType.split(';')[0].trim() || `${classified.mediaType}/${classified.ext}`,
            mediaType: classified.mediaType,
            ext: classified.ext,
            sizeBytes,
            resolution: parseResolutionFromUrl(details.url),
            isM3u8: classified.isM3u8,
            isMpd: classified.isMpd,
            headers: reqHeaders,
            source: 'webview',
          });
        }
      }
    } catch {
      // ignore
    }
    callback({});
  });
}

export function registerSnifferHandlers(ctx: MainContext): void {
  try {
    attachSessionSniffer(ctx, session.defaultSession);
    attachSessionSniffer(ctx, session.fromPartition(SNIFFER_PARTITION));
  } catch (err) {
    console.error('[sniffer] Failed to attach session hooks:', err);
  }

  ipcMain.handle(IPC.SNIFFER_LIST, () => [...captured]);

  ipcMain.handle(IPC.SNIFFER_ADD, (_e, item: Omit<SniffedMediaItem, 'id' | 'detectedAt'>) =>
    addSniffedMedia(ctx, item),
  );

  ipcMain.handle(IPC.SNIFFER_REMOVE, (_e, id: string) => {
    const idx = captured.findIndex((c) => c.id === id);
    if (idx >= 0) {
      const [removed] = captured.splice(idx, 1);
      capturedByUrl.delete(normalizeKey(removed.url));
      return true;
    }
    return false;
  });

  ipcMain.handle(IPC.SNIFFER_CLEAR, () => {
    captured.length = 0;
    capturedByUrl.clear();
    return true;
  });

  ipcMain.handle(
    IPC.SNIFFER_DOWNLOAD,
    async (_e, item: SniffedMediaItem, outputDir?: string): Promise<OpResult> => {
      if (!item || !item.url) {
        return { ok: false, error: 'Invalid sniffed media item.' };
      }

      const extraHeaders: Record<string, string> = { ...(item.headers ?? {}) };
      if (item.pageUrl && !extraHeaders.Referer && !extraHeaders.referer) {
        extraHeaders.Referer = item.pageUrl;
      }

      if (item.isM3u8 || item.isMpd || item.mediaType === 'stream') {
        return enqueueMediaDownload(
          ctx,
          {
            url: item.url,
            title: item.pageTitle || item.filename,
            outputDir,
            mode: 'video',
            container: 'mp4',
            qualityLabel: item.isM3u8 ? 'HLS MP4' : item.isMpd ? 'DASH MP4' : 'STREAM',
          },
          extraHeaders,
        );
      }

      return enqueueDirectDownload(
        ctx,
        item.url,
        outputDir,
        item.filename,
        extraHeaders,
      );
    },
  );
}
