import crypto from 'node:crypto';
import dns from 'node:dns';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { app, ipcMain } from 'electron';
import QRCode from 'qrcode';
import type { MainContext } from '../context';
import {
  IPC,
  type LanInterfaceInfo,
  type NetworkServerStatus,
  type QrGenerateRequest,
} from '../../shared/ipc-schema';

interface SharedEntry {
  name: string;
  sizeBytes: number;
  absPath: string;
  source: 'dir' | 'extra';
  modifiedAt: number;
}

interface ReceivedFileLog {
  name: string;
  sizeBytes: number;
  fromIp: string;
  timestamp: number;
}

interface ExtendedServerStatus extends NetworkServerStatus {
  activeClients: number;
  sharedFiles: Array<{ name: string; sizeBytes: number; source: 'dir' | 'extra' }>;
  receivedFiles: ReceivedFileLog[];
}

interface StartServerOptions {
  dir: string;
  port?: number;
  allowUpload?: boolean;
  pin?: string;
  extraFiles?: string[];
}

const MIME_MAP: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.flac': 'audio/flac',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.zip': 'application/zip',
  '.7z': 'application/x-7z-compressed',
  '.apk': 'application/vnd.android.package-archive',
};

function getLanInterfaces(): LanInterfaceInfo[] {
  const map = os.networkInterfaces();
  const out: LanInterfaceInfo[] = [];
  for (const [name, list] of Object.entries(map)) {
    if (!list) continue;
    for (const info of list) {
      if (!info.internal && info.family === 'IPv4') {
        out.push({
          name,
          address: info.address,
          netmask: info.netmask,
          mac: info.mac,
          family: info.family,
        });
      }
    }
  }
  return out;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatBytesHuman(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

/** decodeURIComponent that never throws on malformed % escapes (attacker-controlled input). */
function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function parseCookies(header?: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    out[k] = safeDecode(v);
  }
  return out;
}

function timingSafeMatch(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
  } catch {
    return false;
  }
}

function sanitizeUploadName(name: string): string {
  const base = path.basename(name || 'upload.bin').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();
  return base || `upload_${Date.now()}.bin`;
}

function renderPinGateHtml(errorMsg?: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>OmniBox LAN Drop — PIN Required</title>
<style>
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px;background:#0f1117;color:#f1f5f9;font-family:system-ui,-apple-system,sans-serif}
.card{width:100%;max-width:360px;background:#161923;border:1px solid #262b3d;border-radius:16px;padding:28px;text-align:center}
h1{margin:0 0 6px;font-size:20px}
p{margin:0 0 20px;font-size:13px;color:#94a3b8}
input{width:100%;padding:12px 14px;border-radius:10px;border:1px solid #343b54;background:#0f1117;color:#f1f5f9;font-size:20px;text-align:center;letter-spacing:6px;margin-bottom:14px}
button{width:100%;padding:12px;border-radius:10px;border:0;background:#6366f1;color:#fff;font-size:14px;font-weight:600;cursor:pointer}
.err{color:#fb7185;font-size:12px;margin-bottom:12px}
</style>
</head>
<body>
<form class="card" method="POST" action="/auth">
  <h1>OmniBox LAN Drop</h1>
  <p>Enter the PIN shown on your desktop to access files</p>
  ${errorMsg ? `<div class="err">${escapeHtml(errorMsg)}</div>` : ''}
  <input type="password" name="pin" inputmode="numeric" placeholder="••••" autofocus required />
  <button type="submit">Unlock Share</button>
</form>
</body>
</html>`;
}

function renderMobilePageHtml(files: SharedEntry[], allowUpload: boolean): string {
  const rows = files.length
    ? files
        .map(
          (f) => `<div class="item">
  <div class="meta">
    <div class="name">${escapeHtml(f.name)}</div>
    <div class="size">${formatBytesHuman(f.sizeBytes)}</div>
  </div>
  <a class="dl" href="/download/${encodeURIComponent(f.name)}">Download</a>
</div>`,
        )
        .join('\n')
    : '<div class="empty">No files shared yet.</div>';

  const uploadBlock = allowUpload
    ? `<div class="card">
  <h2>Send Files to Desktop</h2>
  <p class="sub">Select one or more files from your phone to drop directly over Wi-Fi.</p>
  <label class="dropzone" for="fileInput">
    <span id="dropLabel">Tap to choose files or photos</span>
    <input id="fileInput" type="file" multiple hidden />
  </label>
  <div id="status" class="status"></div>
</div>
<script>
const input = document.getElementById('fileInput');
const status = document.getElementById('status');
const label = document.getElementById('dropLabel');
input.addEventListener('change', async () => {
  const list = Array.from(input.files || []);
  if (!list.length) return;
  for (let i = 0; i < list.length; i++) {
    const file = list[i];
    label.textContent = 'Uploading ' + (i + 1) + '/' + list.length + ': ' + file.name;
    status.textContent = 'Sending ' + file.name + '...';
    const res = await fetch('/api/upload?name=' + encodeURIComponent(file.name), {
      method: 'PUT',
      headers: { 'X-Filename': encodeURIComponent(file.name) },
      body: file
    });
    if (!res.ok) {
      status.textContent = 'Failed to upload ' + file.name;
      status.style.color = '#fb7185';
      return;
    }
  }
  status.style.color = '#10b981';
  status.textContent = 'Sent ' + list.length + ' file(s) to desktop!';
  setTimeout(() => location.reload(), 900);
});
</script>`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>OmniBox LAN File Drop</title>
<style>
*{box-sizing:border-box}
body{margin:0;padding:18px;background:#0f1117;color:#f1f5f9;font-family:system-ui,-apple-system,sans-serif}
.wrap{max-width:640px;margin:0 auto;display:flex;flex-direction:column;gap:14px}
header{display:flex;align-items:center;justify-content:space-between;padding:4px 2px}
.brand{font-size:18px;font-weight:700}
.badge{font-size:11px;padding:4px 10px;border-radius:999px;background:rgba(16,185,129,.16);color:#10b981;border:1px solid rgba(16,185,129,.35)}
.card{background:#161923;border:1px solid #262b3d;border-radius:16px;padding:16px}
h2{margin:0 0 4px;font-size:15px}
.sub{margin:0 0 12px;font-size:12px;color:#94a3b8}
.item{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 12px;border-radius:12px;background:#1e2230;border:1px solid #262b3d;margin-top:8px}
.meta{min-width:0;flex:1}
.name{font-size:13px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.size{font-size:11px;color:#94a3b8;margin-top:2px}
.dl{flex-shrink:0;padding:7px 14px;border-radius:8px;background:#6366f1;color:#fff;text-decoration:none;font-size:12px;font-weight:600}
.empty{text-align:center;color:#64748b;font-size:13px;padding:20px 0}
.dropzone{display:block;border:1.5px dashed #343b54;border-radius:12px;padding:22px;text-align:center;color:#cbd5e1;font-size:13px;cursor:pointer;background:#0f1117}
.status{margin-top:10px;font-size:12px;color:#94a3b8;text-align:center}
footer{text-align:center;font-size:11px;color:#64748b;padding:8px 0}
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div class="brand">OmniBox LAN Drop</div>
    <div class="badge">Direct Wi-Fi · Offline</div>
  </header>
  ${uploadBlock}
  <div class="card">
    <h2>Shared Files (${files.length})</h2>
    <p class="sub">Tap Download to save directly to your device.</p>
    ${rows}
  </div>
  <footer>Zero cloud · Local network transfer only</footer>
</div>
</body>
</html>`;
}

export function registerNetworkHandlers(_ctx: MainContext): void {
  let server: http.Server | null = null;
  let activePort = 48292;
  let sharedDir = '';
  let extraFiles: string[] = [];
  let allowUpload = true;
  let activePin = '';
  let pinToken = '';
  let requestCount = 0;
  let cachedQr = '';
  const recentClients = new Map<string, number>();
  const receivedFiles: ReceivedFileLog[] = [];

  const listSharedEntries = (): SharedEntry[] => {
    const out: SharedEntry[] = [];
    const seen = new Set<string>();

    if (sharedDir && fs.existsSync(sharedDir)) {
      try {
        const entries = fs.readdirSync(sharedDir, { withFileTypes: true });
        for (const e of entries) {
          if (!e.isFile()) continue;
          const abs = path.join(sharedDir, e.name);
          const st = fs.statSync(abs);
          seen.add(e.name);
          out.push({
            name: e.name,
            sizeBytes: st.size,
            absPath: abs,
            source: 'dir',
            modifiedAt: st.mtimeMs,
          });
        }
      } catch {
        // ignore read error
      }
    }

    for (const p of extraFiles) {
      try {
        if (!fs.existsSync(p)) continue;
        const st = fs.statSync(p);
        if (!st.isFile()) continue;
        const name = path.basename(p);
        if (seen.has(name)) continue;
        seen.add(name);
        out.push({
          name,
          sizeBytes: st.size,
          absPath: p,
          source: 'extra',
          modifiedAt: st.mtimeMs,
        });
      } catch {
        // ignore
      }
    }

    return out.sort((a, b) => b.modifiedAt - a.modifiedAt);
  };

  const buildUrls = (): string[] => {
    const ifaces = getLanInterfaces();
    const urls = ifaces.map((i) => `http://${i.address}:${activePort}`);
    if (urls.length === 0) urls.push(`http://127.0.0.1:${activePort}`);
    return urls;
  };

  const getStatus = (): ExtendedServerStatus => {
    const now = Date.now();
    for (const [ip, ts] of recentClients.entries()) {
      if (now - ts > 120_000) recentClients.delete(ip);
    }
    const files = listSharedEntries();
    return {
      running: Boolean(server),
      port: activePort,
      host: '0.0.0.0',
      urls: server ? buildUrls() : [],
      sharedDir,
      allowUpload,
      pinEnabled: Boolean(activePin),
      pin: activePin || undefined,
      qrDataUrl: server ? cachedQr : undefined,
      requestCount,
      filesCount: files.length,
      activeClients: recentClients.size,
      sharedFiles: files.map((f) => ({ name: f.name, sizeBytes: f.sizeBytes, source: f.source })),
      receivedFiles: receivedFiles.slice(0, 50),
    };
  };

  const stopServer = async (): Promise<void> => {
    if (!server) return;
    const srv = server;
    server = null;
    cachedQr = '';
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = (): void => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };
      srv.close(finish);
      try {
        srv.closeAllConnections?.();
      } catch {
        // older Node or already closed — timeout below still resolves
      }
      setTimeout(finish, 2000).unref?.();
    });
  };

  app.on('before-quit', () => {
    void stopServer();
  });

  ipcMain.handle(IPC.NETWORK_SERVER_STATUS, () => getStatus());

  ipcMain.handle(IPC.NETWORK_SERVER_START, async (_event, opts: StartServerOptions): Promise<ExtendedServerStatus> => {
    await stopServer();

    const targetDir = opts.dir && fs.existsSync(opts.dir) ? opts.dir : path.join(os.homedir(), 'Downloads', 'OmniBox');
    fs.mkdirSync(targetDir, { recursive: true });

    sharedDir = path.resolve(targetDir);
    extraFiles = Array.isArray(opts.extraFiles) ? opts.extraFiles : [];
    activePort = Math.max(1024, Math.min(65535, Math.floor(opts.port ?? 48292)));
    allowUpload = opts.allowUpload !== false;
    activePin = (opts.pin ?? '').trim();
    pinToken = crypto.randomBytes(16).toString('hex');
    requestCount = 0;
    recentClients.clear();

    const isAuthorized = (req: http.IncomingMessage): boolean => {
      if (!activePin) return true;
      const cookies = parseCookies(req.headers.cookie);
      if (cookies.omnibox_pin && timingSafeMatch(cookies.omnibox_pin, pinToken)) return true;
      const headerPin = req.headers['x-omnibox-pin'];
      if (typeof headerPin === 'string' && timingSafeMatch(headerPin, activePin)) return true;
      return false;
    };

    const srv = http.createServer((req, res) => {
      requestCount++;
      const clientIp = (req.socket.remoteAddress ?? 'unknown').replace(/^::ffff:/, '');
      recentClients.set(clientIp, Date.now());

      const parsedUrl = new URL(req.url ?? '/', `http://localhost:${activePort}`);
      const pathname = parsedUrl.pathname;

      if (pathname === '/auth' && req.method === 'POST') {
        let body = '';
        req.on('data', (chunk) => {
          body += chunk.toString('utf8');
          if (body.length > 4096) req.destroy();
        });
        req.on('end', () => {
          const params = new URLSearchParams(body);
          const entered = (params.get('pin') ?? '').trim();
          if (timingSafeMatch(entered, activePin)) {
            res.writeHead(302, {
              'Set-Cookie': `omnibox_pin=${pinToken}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400`,
              Location: '/',
            });
            res.end();
          } else {
            res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(renderPinGateHtml('Incorrect PIN. Please check the OmniBox desktop window.'));
          }
        });
        return;
      }

      if (!isAuthorized(req)) {
        res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(renderPinGateHtml());
        return;
      }

      if (pathname === '/' && req.method === 'GET') {
        const files = listSharedEntries();
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(renderMobilePageHtml(files, allowUpload));
        return;
      }

      if (pathname === '/api/files' && req.method === 'GET') {
        const files = listSharedEntries().map((f) => ({ name: f.name, sizeBytes: f.sizeBytes }));
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ files, allowUpload }));
        return;
      }

      if (pathname.startsWith('/download/') && req.method === 'GET') {
        const requested = safeDecode(pathname.slice('/download/'.length));
        const match = listSharedEntries().find((f) => f.name === requested);
        if (!match || !fs.existsSync(match.absPath)) {
          res.writeHead(404, { 'Content-Type': 'text/plain' });
          res.end('File not found');
          return;
        }
        const ext = path.extname(match.name).toLowerCase();
        const mime = MIME_MAP[ext] ?? 'application/octet-stream';
        const safeAsciiName = match.name
          .replace(/[\r\n"\\\x00-\x1f\x7f]/g, '_')
          .replace(/[^\x20-\x7e]/g, '_');
        const rfc5987Name = encodeURIComponent(match.name.replace(/[\r\n\x00-\x1f\x7f]/g, '_'))
          .replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
        res.writeHead(200, {
          'Content-Type': mime,
          'Content-Length': match.sizeBytes,
          'Content-Disposition': `attachment; filename="${safeAsciiName}"; filename*=UTF-8''${rfc5987Name}`,
        });
        const fileStream = fs.createReadStream(match.absPath);
        fileStream.on('error', () => {
          try {
            res.destroy();
          } catch {
            // ignore
          }
        });
        fileStream.pipe(res);
        return;
      }

      if (pathname === '/api/upload' && (req.method === 'PUT' || req.method === 'POST')) {
        if (!allowUpload) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Uploads are disabled by host.' }));
          return;
        }
        const rawName =
          parsedUrl.searchParams.get('name') ||
          (typeof req.headers['x-filename'] === 'string' ? safeDecode(req.headers['x-filename'] as string) : '') ||
          `upload_${Date.now()}.bin`;
        const safeName = sanitizeUploadName(rawName);
        let targetPath = path.join(sharedDir, safeName);
        if (fs.existsSync(targetPath)) {
          const ext = path.extname(safeName);
          const stem = path.basename(safeName, ext);
          targetPath = path.join(sharedDir, `${stem}_${Date.now()}${ext}`);
        }
        const resolved = path.resolve(targetPath);
        if (!resolved.startsWith(sharedDir + path.sep)) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Invalid filename.' }));
          return;
        }

        const MAX_UPLOAD_BYTES = 4 * 1024 * 1024 * 1024; // 4 GB cap
        const contentLenHeader = req.headers['content-length'];
        const declaredLen = contentLenHeader ? Number(contentLenHeader) : 0;
        if (Number.isFinite(declaredLen) && declaredLen > MAX_UPLOAD_BYTES) {
          res.writeHead(413, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'File exceeds the 4 GB upload limit.' }));
          req.resume();
          return;
        }

        const ws = fs.createWriteStream(resolved);
        let bytesReceived = 0;
        let failed = false;

        const cleanupPartial = () => {
          try {
            ws.destroy();
          } catch {
            // ignore
          }
          try {
            if (fs.existsSync(resolved)) fs.unlinkSync(resolved);
          } catch {
            // ignore
          }
        };

        const failUpload = (status: number, message: string) => {
          if (failed) return;
          failed = true;
          cleanupPartial();
          if (!res.headersSent) {
            res.writeHead(status, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: message }));
          }
        };

        req.on('data', (chunk: Buffer) => {
          if (failed) return;
          bytesReceived += chunk.length;
          if (bytesReceived > MAX_UPLOAD_BYTES) {
            failUpload(413, 'Upload exceeded the 4 GB size limit.');
            req.destroy();
          }
        });
        req.on('error', () => {
          failUpload(400, 'Upload stream interrupted.');
        });
        req.on('aborted', () => {
          failUpload(499, 'Upload aborted by client.');
        });
        ws.on('finish', () => {
          if (failed) return;
          receivedFiles.unshift({
            name: path.basename(resolved),
            sizeBytes: bytesReceived,
            fromIp: clientIp,
            timestamp: Date.now(),
          });
          if (!res.headersSent) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, name: path.basename(resolved), sizeBytes: bytesReceived }));
          }
        });
        ws.on('error', () => {
          failUpload(500, 'Failed to save uploaded file.');
        });
        req.pipe(ws);
        return;
      }

      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
    });

    await new Promise<void>((resolve, reject) => {
      srv.once('error', reject);
      srv.listen(activePort, '0.0.0.0', () => resolve());
    });

    server = srv;
    const urls = buildUrls();
    try {
      cachedQr = await QRCode.toDataURL(urls[0], {
        width: 240,
        margin: 2,
        errorCorrectionLevel: 'M',
        color: { dark: '#0f1117', light: '#ffffff' },
      });
    } catch {
      cachedQr = '';
    }

    return getStatus();
  });

  ipcMain.handle(IPC.NETWORK_SERVER_STOP, async () => {
    await stopServer();
    return getStatus();
  });

  ipcMain.handle(IPC.NETWORK_INTERFACES, (): LanInterfaceInfo[] => getLanInterfaces());

  ipcMain.handle(
    IPC.NETWORK_QR_GENERATE,
    async (_event, req: QrGenerateRequest): Promise<{ ok: boolean; data: string; error?: string }> => {
      try {
        const text = req.text ?? '';
        if (!text) return { ok: false, data: '', error: 'Enter text or URL to encode.' };
        const opts = {
          width: Math.max(128, Math.min(2048, req.size ?? 320)),
          margin: Math.max(0, Math.min(10, req.margin ?? 2)),
          errorCorrectionLevel: req.errorCorrectionLevel ?? 'M',
          color: {
            dark: req.darkColor || '#000000',
            light: req.lightColor || '#ffffff',
          },
        };
        if (req.format === 'svg') {
          const svg = await QRCode.toString(text, { ...opts, type: 'svg' });
          return { ok: true, data: svg };
        }
        const dataUrl = await QRCode.toDataURL(text, opts);
        return { ok: true, data: dataUrl };
      } catch (err) {
        return { ok: false, data: '', error: err instanceof Error ? err.message : String(err) };
      }
    },
  );

  ipcMain.handle(
    IPC.NETWORK_PORT_CHECK,
    async (
      _event,
      host: string,
      port: number,
    ): Promise<{
      open: boolean;
      latencyMs?: number;
      resolvedIp?: string;
      records?: Record<string, string[]>;
      error?: string;
    }> => {
      const target = (host ?? '').trim();
      if (!target) return { open: false, error: 'Host or domain is required.' };

      // port === 0 triggers real DNS lookup via Node dns.promises
      if (port === 0) {
        const t0 = Date.now();
        const records: Record<string, string[]> = {};
        const resolver = dns.promises;
        const safe = async (fn: () => Promise<string[]>, key: string) => {
          try {
            const r = await fn();
            if (r.length > 0) records[key] = r;
          } catch {
            // record type absent
          }
        };
        await Promise.all([
          safe(() => resolver.resolve4(target), 'A'),
          safe(() => resolver.resolve6(target), 'AAAA'),
          safe(async () => (await resolver.resolveMx(target)).map((m) => `${m.priority} ${m.exchange}`), 'MX'),
          safe(async () => (await resolver.resolveTxt(target)).map((t) => t.join('')), 'TXT'),
          safe(() => resolver.resolveNs(target), 'NS'),
          safe(() => resolver.resolveCname(target), 'CNAME'),
        ]);
        const hasAny = Object.keys(records).length > 0;
        return {
          open: hasAny,
          latencyMs: Date.now() - t0,
          records,
          error: hasAny ? undefined : 'No DNS records found for this host.',
        };
      }

      // Real TCP socket connect ping
      const p = Math.max(1, Math.min(65535, Math.floor(port)));
      const t0 = Date.now();
      return await new Promise((resolve) => {
        const socket = new net.Socket();
        let settled = false;
        const finish = (res: { open: boolean; latencyMs?: number; resolvedIp?: string; error?: string }) => {
          if (settled) return;
          settled = true;
          socket.destroy();
          resolve(res);
        };
        socket.setTimeout(4000);
        socket.once('connect', () => {
          finish({
            open: true,
            latencyMs: Date.now() - t0,
            resolvedIp: socket.remoteAddress?.replace(/^::ffff:/, ''),
          });
        });
        socket.once('timeout', () => {
          finish({ open: false, latencyMs: Date.now() - t0, error: 'Connection timed out (4000ms).' });
        });
        socket.once('error', (err) => {
          finish({ open: false, latencyMs: Date.now() - t0, error: err.message });
        });
        socket.connect(p, target);
      });
    },
  );
}
