import crypto from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { app, ipcMain } from 'electron';
import type { MainContext } from '../context';
import { IPC, type ExtensionBridgeStatus } from '../../shared/ipc-schema';
import { analyzeMediaUrl, enqueueMediaDownload } from './downloader';
import { addSniffedMedia } from './sniffer';

interface BridgeState {
  server: http.Server | null;
  running: boolean;
  port: number;
  host: string;
  connectedClients: number;
  receivedCount: number;
  lastEventAt?: number;
  recentClients: Map<string, number>;
}

const HOST = '127.0.0.1';
const CLIENT_TTL_MS = 5 * 60 * 1000;

function resolveExtensionPath(): string {
  const candidates = [
    path.resolve(process.cwd(), 'extension'),
    path.resolve(__dirname, '../../extension'),
    path.resolve(process.resourcesPath ?? '', 'extension'),
  ];
  return candidates.find((p) => fs.existsSync(path.join(p, 'manifest.json'))) ?? candidates[0];
}

function isAllowedOrigin(origin: string | undefined): boolean {
  if (!origin) return true;
  if (
    origin.startsWith('chrome-extension://') ||
    origin.startsWith('moz-extension://') ||
    origin.startsWith('edge-extension://') ||
    origin.startsWith('extension://')
  ) {
    return true;
  }
  try {
    const parsed = new URL(origin);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')
    );
  } catch {
    return false;
  }
}

function setCorsHeaders(req: http.IncomingMessage, res: http.ServerResponse): void {
  const origin = req.headers.origin;
  if (origin && isAllowedOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-OmniBox-Token');
  res.setHeader('Access-Control-Max-Age', '600');
}

function isValidBridgeToken(expected: string, providedRaw: string | string[] | undefined): boolean {
  if (!expected) return false;
  const provided = Array.isArray(providedRaw) ? providedRaw[0] : providedRaw;
  if (typeof provided !== 'string' || !provided.trim()) return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(provided.trim(), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function readJsonBody(req: http.IncomingMessage, maxBytes = 256 * 1024): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        reject(new Error('Request body too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(JSON.parse(text) as Record<string, unknown>);
      } catch {
        reject(new Error('Invalid JSON payload'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function formatCookiesHeader(cookies: unknown): string | undefined {
  if (!cookies) return undefined;
  if (typeof cookies === 'string' && cookies.trim()) return cookies.trim();
  if (Array.isArray(cookies)) {
    const pairs = cookies
      .filter((c): c is { name?: string; value?: string } => Boolean(c && typeof c === 'object'))
      .filter((c) => Boolean(c.name && c.value !== undefined))
      .map((c) => `${c.name}=${c.value}`);
    return pairs.length > 0 ? pairs.join('; ') : undefined;
  }
  return undefined;
}

function mapQualityToFormat(quality: unknown): {
  formatId?: string;
  mode?: 'video' | 'audio' | 'subtitle';
  container?: 'mp4' | 'mp3' | 'flac' | 'm4a' | 'srt';
  qualityLabel?: string;
} {
  const q = typeof quality === 'string' ? quality.toLowerCase() : '';
  if (q.includes('mp3')) return { formatId: 'audio-mp3-320', mode: 'audio', container: 'mp3', qualityLabel: 'MP3 320k' };
  if (q.includes('flac')) return { formatId: 'audio-flac', mode: 'audio', container: 'flac', qualityLabel: 'FLAC' };
  if (q.includes('m4a')) return { formatId: 'audio-m4a', mode: 'audio', container: 'm4a', qualityLabel: 'M4A 256k' };
  if (q.includes('srt') || q.includes('sub')) return { formatId: 'sub-srt', mode: 'subtitle', container: 'srt', qualityLabel: 'SRT' };
  if (q.includes('8k') || q.includes('4320')) return { formatId: 'best-4320p', mode: 'video', container: 'mp4', qualityLabel: '8K MP4' };
  if (q.includes('4k') || q.includes('2160')) return { formatId: 'best-2160p', mode: 'video', container: 'mp4', qualityLabel: '4K MP4' };
  if (q.includes('1440')) return { formatId: 'best-1440p', mode: 'video', container: 'mp4', qualityLabel: '1440p MP4' };
  if (q.includes('720')) return { formatId: 'best-720p', mode: 'video', container: 'mp4', qualityLabel: '720p MP4' };
  if (q.includes('1080')) return { formatId: 'best-1080p', mode: 'video', container: 'mp4', qualityLabel: '1080p MP4' };
  return { formatId: 'best-2160p', mode: 'video', container: 'mp4', qualityLabel: 'Best MP4' };
}

export function registerExtensionBridgeHandlers(ctx: MainContext): void {
  const state: BridgeState = {
    server: null,
    running: false,
    port: ctx.store.getSettings().extensionBridgePort || 48291,
    host: HOST,
    connectedClients: 0,
    receivedCount: 0,
    recentClients: new Map<string, number>(),
  };

  const pruneRecentClients = (): number => {
    const cutoff = Date.now() - CLIENT_TTL_MS;
    for (const [key, ts] of state.recentClients.entries()) {
      if (ts < cutoff) state.recentClients.delete(key);
    }
    state.connectedClients = state.recentClients.size;
    return state.connectedClients;
  };

  const recordClient = (req: http.IncomingMessage): void => {
    const origin = req.headers.origin ?? 'local';
    const remote = req.socket.remoteAddress ?? 'loopback';
    state.recentClients.set(`${origin}|${remote}`, Date.now());
    pruneRecentClients();
  };

  const getStatus = (): ExtensionBridgeStatus => ({
    running: state.running,
    port: state.port,
    host: state.host,
    token: ctx.store.getExtensionBridgeToken(),
    connectedClients: pruneRecentClients(),
    receivedCount: state.receivedCount,
    lastEventAt: state.lastEventAt,
    extensionPath: resolveExtensionPath(),
  });

  const stopServer = (): Promise<ExtensionBridgeStatus> =>
    new Promise((resolve) => {
      if (!state.server) {
        state.running = false;
        resolve(getStatus());
        return;
      }
      const s = state.server;
      state.server = null;
      state.running = false;
      let settled = false;
      const finish = (): void => {
        if (!settled) {
          settled = true;
          resolve(getStatus());
        }
      };
      try {
        s.close(finish);
        s.closeAllConnections?.();
      } catch {
        finish();
        return;
      }
      setTimeout(finish, 2000).unref?.();
    });

  let startPromise: Promise<ExtensionBridgeStatus> | null = null;

  const startServer = (portOverride?: number): Promise<ExtensionBridgeStatus> => {
    if (startPromise) return startPromise;
    startPromise = startServerInner(portOverride).finally(() => {
      startPromise = null;
    });
    return startPromise;
  };

  const startServerInner = (portOverride?: number): Promise<ExtensionBridgeStatus> =>
    new Promise((resolve) => {
      const rawPort = portOverride ?? ctx.store.getSettings().extensionBridgePort ?? 48291;
      const targetPort =
        typeof rawPort === 'number' && Number.isFinite(rawPort) && rawPort > 0
          ? Math.max(1024, Math.min(65535, Math.round(rawPort)))
          : 48291;
      if (state.running && state.port === targetPort && state.server) {
        resolve(getStatus());
        return;
      }

      const proceed = async () => {
        if (state.server) await stopServer();

        const server = http.createServer(async (req, res) => {
          const origin = req.headers.origin;
          if (origin && !isAllowedOrigin(origin)) {
            sendJson(res, 403, { ok: false, error: 'Origin not allowed' });
            return;
          }

          setCorsHeaders(req, res);

          if (req.method === 'OPTIONS') {
            res.writeHead(204);
            res.end();
            return;
          }

          const urlPath = (req.url ?? '/').split('?')[0];
          recordClient(req);

          try {
            if (req.method === 'GET' && urlPath === '/health') {
              sendJson(res, 200, {
                ok: true,
                app: 'OmniBox',
                version: '1.4.0',
                receivedCount: state.receivedCount,
                tokenRequired: Boolean(ctx.store.getExtensionBridgeToken()),
              });
              return;
            }

            if (req.method === 'POST' && (urlPath === '/analyze' || urlPath === '/download')) {
              const expectedToken = ctx.store.getExtensionBridgeToken();
              if (!expectedToken || !isValidBridgeToken(expectedToken, req.headers['x-omnibox-token'])) {
                sendJson(res, 401, {
                  ok: false,
                  error: 'Invalid or missing X-OmniBox-Token. Paste the Bridge Auth Token from OmniBox Settings into the extension popup.',
                });
                return;
              }
            }

            if (req.method === 'POST' && urlPath === '/analyze') {
              const body = await readJsonBody(req);
              if (!body || typeof body !== 'object' || Array.isArray(body)) {
                sendJson(res, 400, { ok: false, error: 'Invalid JSON body: expected an object' });
                return;
              }
              const targetUrl = String(body.url ?? '').trim();
              if (!targetUrl) {
                sendJson(res, 400, { ok: false, error: 'Missing url field' });
                return;
              }
              const headers: Record<string, string> = {};
              const cookieHeader = formatCookiesHeader(body.cookies);
              if (cookieHeader) headers.Cookie = cookieHeader;
              if (typeof body.referer === 'string' && body.referer) headers.Referer = body.referer;
              if (typeof body.userAgent === 'string' && body.userAgent) headers['User-Agent'] = body.userAgent;

              const media = await analyzeMediaUrl(ctx, targetUrl, headers);
              state.receivedCount++;
              state.lastEventAt = Date.now();
              sendJson(res, 200, { ok: true, media });
              return;
            }

            if (req.method === 'POST' && urlPath === '/download') {
              const body = await readJsonBody(req);
              if (!body || typeof body !== 'object' || Array.isArray(body)) {
                sendJson(res, 400, { ok: false, error: 'Invalid JSON body: expected an object' });
                return;
              }
              const targetUrl = String(body.url ?? '').trim();
              if (!targetUrl) {
                sendJson(res, 400, { ok: false, error: 'Missing url field' });
                return;
              }
              const title = typeof body.title === 'string' ? body.title.trim() : undefined;
              const referer = typeof body.referer === 'string' ? body.referer.trim() : undefined;
              const cookieHeader = formatCookiesHeader(body.cookies);
              const headers: Record<string, string> = {};
              if (cookieHeader) headers.Cookie = cookieHeader;
              if (referer) headers.Referer = referer;
              if (typeof body.userAgent === 'string' && body.userAgent) headers['User-Agent'] = body.userAgent;

              const fmt = mapQualityToFormat(body.quality);
              const result = await enqueueMediaDownload(
                ctx,
                {
                  url: targetUrl,
                  title,
                  formatId: fmt.formatId,
                  mode: fmt.mode,
                  container: fmt.container,
                  qualityLabel: fmt.qualityLabel,
                },
                headers,
              );

              if (result.ok) {
                state.receivedCount++;
                state.lastEventAt = Date.now();
                addSniffedMedia(ctx, {
                  url: targetUrl,
                  pageUrl: referer || targetUrl,
                  pageTitle: title,
                  filename: title || 'extension-capture.mp4',
                  mimeType: fmt.mode === 'audio' ? 'audio/mpeg' : 'video/mp4',
                  mediaType: fmt.mode === 'audio' ? 'audio' : fmt.mode === 'subtitle' ? 'subtitle' : 'video',
                  ext: fmt.container ?? 'mp4',
                  headers,
                  source: 'extension',
                });
                ctx.showToast(
                  'success',
                  'Queued from Browser Extension',
                  title || targetUrl.slice(0, 72),
                );
              }

              sendJson(res, result.ok ? 200 : 400, result);
              return;
            }

            sendJson(res, 404, { ok: false, error: `Unknown endpoint: ${req.method} ${urlPath}` });
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            try {
              if (!res.writableEnded && !res.destroyed) {
                sendJson(res, 500, { ok: false, error: message });
              }
            } catch {
              // response already gone — nothing to send
            }
          }
        });

        server.on('error', (err: NodeJS.ErrnoException) => {
          state.running = false;
          state.server = null;
          if (err.code === 'EADDRINUSE') {
            console.warn(`[extension-bridge] Port ${targetPort} already in use; bridge disabled cleanly.`);
          } else {
            console.error('[extension-bridge] Server error:', err.message);
          }
          resolve(getStatus());
        });

        server.listen(targetPort, HOST, () => {
          state.server = server;
          state.running = true;
          state.port = targetPort;
          state.host = HOST;
          resolve(getStatus());
        });
      };

      proceed().catch((err: unknown) => {
        console.error('[extension-bridge] Failed to start:', err);
        resolve(getStatus());
      });
    });

  ipcMain.handle(IPC.EXT_BRIDGE_STATUS, () => getStatus());
  ipcMain.handle(IPC.EXT_BRIDGE_START, (_e, port?: number) => startServer(port));
  ipcMain.handle(IPC.EXT_BRIDGE_STOP, () => stopServer());
  ipcMain.handle(IPC.EXT_BRIDGE_REGEN_TOKEN, () => {
    ctx.store.regenerateExtensionBridgeToken();
    return getStatus();
  });
  ipcMain.handle(IPC.EXT_BRIDGE_EXPORT_PATH, () => resolveExtensionPath());

  // Graceful shutdown when app quits
  app.on('before-quit', () => {
    if (state.server) {
      try {
        state.server.close();
      } catch {
        // ignore
      }
      state.server = null;
      state.running = false;
    }
  });

  // Auto-start bridge if enabled in settings
  if (ctx.store.getSettings().extensionBridgeEnabled !== false) {
    startServer(ctx.store.getSettings().extensionBridgePort || 48291).catch((err) => {
      console.error('[extension-bridge] Auto-start failed:', err);
    });
  }
}
