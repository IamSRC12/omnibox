import { app, BrowserWindow, Menu, nativeTheme, protocol, shell, Tray } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { AppStore } from './store';
import { EngineManager } from './engines';
import { JobQueue } from './queue';
import { registerCoreIpcHandlers } from './ipc-handlers';
import type { MainContext } from './context';
import { IPC } from '../shared/ipc-schema';
import { getThemeById } from '../shared/themes';

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'omnibox-file',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true,
      bypassCSP: true,
    },
  },
]);

const LOCAL_MIME_TYPES: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.avi': 'video/x-msvideo',
  '.ts': 'video/mp2t',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.flac': 'audio/flac',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/opus',
  '.aac': 'audio/aac',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.avif': 'image/avif',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
};

function registerLocalFileProtocol(): void {
  protocol.handle('omnibox-file', (request) => {
    try {
      const reqUrl = new URL(request.url);
      const rawPath = reqUrl.searchParams.get('path');
      if (!rawPath) {
        return new Response('Missing path parameter', { status: 400 });
      }
      const filePath = path.resolve(rawPath);
      if (!fs.existsSync(filePath)) {
        return new Response('File not found', { status: 404 });
      }
      const stat = fs.statSync(filePath);
      if (!stat.isFile()) {
        return new Response('Not a file', { status: 400 });
      }

      // Only media/document types the renderer legitimately previews may be
      // served. Anything else (text, config, credentials, executables) is
      // refused so a compromised renderer/webview cannot exfiltrate
      // arbitrary local files through this privileged protocol.
      const ext = path.extname(filePath).toLowerCase();
      const contentType = LOCAL_MIME_TYPES[ext];
      if (!contentType) {
        return new Response('Unsupported file type', { status: 403 });
      }
      const total = stat.size;
      const rangeHeader = request.headers.get('range');

      if (rangeHeader && total > 0) {
        const match = rangeHeader.match(/bytes=(\d*)-(\d*)/i);
        if (match) {
          let start = match[1] ? parseInt(match[1], 10) : 0;
          let end = match[2] ? Math.min(parseInt(match[2], 10), total - 1) : total - 1;
          // Suffix range ("bytes=-500" = last 500 bytes).
          if (!match[1] && match[2]) {
            const suffixLen = parseInt(match[2], 10);
            start = Math.max(0, total - suffixLen);
            end = total - 1;
          }
          if (start >= total || start > end) {
            return new Response('Range Not Satisfiable', {
              status: 416,
              headers: { 'Content-Range': `bytes */${total}` },
            });
          }
          if (start >= 0 && start <= end && start < total) {
            const chunkSize = end - start + 1;
            const nodeStream = fs.createReadStream(filePath, { start, end });
            const webStream = Readable.toWeb(nodeStream) as ReadableStream;
            nodeStream.on('error', () => {
              try {
                (webStream as unknown as { cancel?: () => Promise<void> }).cancel?.().catch(() => {});
              } catch {
                // ignore cancel errors
              }
            });
            return new Response(webStream, {
              status: 206,
              headers: {
                'Content-Type': contentType,
                'Content-Length': String(chunkSize),
                'Content-Range': `bytes ${start}-${end}/${total}`,
                'Accept-Ranges': 'bytes',
                'Cache-Control': 'no-store',
                'X-Content-Type-Options': 'nosniff',
                'Access-Control-Allow-Origin': '*',
              },
            });
          }
        }
      }

      const nodeStream = fs.createReadStream(filePath);
      const webStream = Readable.toWeb(nodeStream) as ReadableStream;
      nodeStream.on('error', () => {
        try {
          (webStream as unknown as { cancel?: () => Promise<void> }).cancel?.().catch(() => {});
        } catch {
          // ignore cancel errors
        }
      });
      return new Response(webStream, {
        status: 200,
        headers: {
          'Content-Type': contentType,
          'Content-Length': String(total),
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
                'Access-Control-Allow-Origin': '*',
        },
      });
    } catch {
      return new Response('Error reading file', { status: 500 });
    }
  });
}

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;
let activeQueue: JobQueue | null = null;
let flushQueuePersist: (() => void) | null = null;

const VALID_ROUTES = new Set([
  'home', 'downloader', 'sniffer', 'converters', 'pdf', 'video', 'audio',
  'image', 'files', 'dev', 'security', 'network', 'pipelines', 'queue', 'settings',
]);

/** Parse a deep-link/navigation request from a second-instance argv. */
function parseNavigateArgv(argv: string[]): { route: string; subTool?: string; initialInput?: string } | null {
  for (const arg of argv) {
    try {
      if (arg.startsWith('omnibox://')) {
        const u = new URL(arg);
        const route = u.hostname || u.pathname.replace(/^\//, '');
        if (VALID_ROUTES.has(route)) {
          return {
            route,
            subTool: u.searchParams.get('sub') ?? undefined,
            initialInput: u.searchParams.get('input') ?? undefined,
          };
        }
      }
    } catch {
      // ignore malformed argv entries
    }
    const m = arg.match(/^--route=([a-z]+)$/);
    if (m && VALID_ROUTES.has(m[1])) return { route: m[1] };
  }
  return null;
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
      const nav = parseNavigateArgv(argv);
      if (nav && !mainWindow.webContents.isDestroyed()) {
        mainWindow.webContents.send(IPC.NAVIGATE, nav);
      }
    }
  });
}

function createWindow(store: AppStore): BrowserWindow {
  const theme = getThemeById(store.getSettings().theme);
  const win = new BrowserWindow({
    width: 1400,
    height: 860,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    backgroundColor: theme.colors.canvas,
    title: 'OmniBox — Unified Flagship Toolkit',
    frame: false,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      // The preload bundle only requires 'electron', so it is safe to run
      // sandboxed (no Node.js access from the renderer process).
      sandbox: true,
      webviewTag: true,
      spellcheck: false,
    },
  });

  // Harden sniffing webview guests: never give untrusted pages a preload,
  // Node access, or popup windows.
  win.webContents.on('will-attach-webview', (_event, webPreferences) => {
    delete webPreferences.preload;
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
    webPreferences.webSecurity = true;
  });

  win.once('ready-to-show', () => {
    win.show();
  });

  win.on('close', (e) => {
    if (!isQuitting && tray && store.getSettings().minimizeToTray) {
      e.preventDefault();
      win.hide();
    }
  });

  win.on('closed', () => {
    mainWindow = null;
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;

  // The main window must only ever display the app itself. Block navigation
  // to arbitrary URLs (e.g. via a malicious link) and route external
  // http(s) window.open() calls to the system browser instead. The embedded
  // sniffer <webview> has its own webContents and is unaffected.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url).catch(() => undefined);
    }
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    const allowed = devUrl ? url === devUrl || url.startsWith(`${devUrl}/`) || url.startsWith(`${devUrl}?`) : url.startsWith('file://');
    if (!allowed) {
      event.preventDefault();
    }
  });

  if (devUrl) {
    win.loadURL(devUrl).catch((err) => console.error('[main] loadURL failed:', err));
  } else {
    const indexHtml = path.join(__dirname, '../renderer/index.html');
    win.loadFile(indexHtml).catch((err) => console.error('[main] loadFile failed:', err));
  }

  return win;
}

function setupTrayStub(getWindow: () => BrowserWindow | null): void {
  // Tray icon file is optional during dev; create tray only if an icon exists.
  const iconCandidates = [
    path.join(__dirname, '../renderer/icon.png'),
    path.join(process.cwd(), 'resources', 'icon.png'),
  ];
  const iconPath = iconCandidates.find((p) => fs.existsSync(p));
  if (!iconPath) return;

  try {
    tray = new Tray(iconPath);
    tray.setToolTip('OmniBox — 100% Offline Toolkit');
    tray.setContextMenu(
      Menu.buildFromTemplate([
        {
          label: 'Show OmniBox',
          click: () => {
            const win = getWindow();
            if (win) {
              win.show();
              win.focus();
            }
          },
        },
        { type: 'separator' },
        {
          label: 'Quit OmniBox',
          click: () => {
            isQuitting = true;
            app.quit();
          },
        },
      ]),
    );
    tray.on('double-click', () => {
      const win = getWindow();
      if (win) {
        win.show();
        win.focus();
      }
    });
  } catch {
    tray = null;
  }
}

// Last-resort crash logging: surface stray async failures instead of
// silently dying with an unhandled rejection.
process.on('unhandledRejection', (reason) => {
  console.error('[main] unhandledRejection:', reason);
});
process.on('uncaughtException', (err) => {
  console.error('[main] uncaughtException:', err);
});

app.whenReady().then(async () => {
  if (!gotLock) return;
  Menu.setApplicationMenu(null);
  registerLocalFileProtocol();

  const store = new AppStore();
  const settings = store.getSettings();
  try {
    fs.mkdirSync(settings.downloadDir, { recursive: true });
    fs.mkdirSync(settings.tempDir, { recursive: true });
  } catch {
    // ignore mkdir errors at startup
  }

  const engines = new EngineManager();
  const queue = new JobQueue(settings.maxConcurrentJobs);
  const interruptedJobs = queue.restoreSnapshot(store.getQueueJobs());
  activeQueue = queue;

  const emit = (channel: string, payload?: unknown) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(channel, payload);
    }
  };

  const ctx: MainContext = {
    getWindow: () => mainWindow,
    store,
    engines,
    queue,
    emit,
    showToast: (type, title, message) => emit(IPC.TOAST, { type, title, message }),
  };

  let lastQueueSave = 0;
  let queueSaveTimer: NodeJS.Timeout | null = null;
  const persistQueueNow = () => {
    lastQueueSave = Date.now();
    store.setQueueJobs(queue.getSnapshot().jobs);
  };
  flushQueuePersist = () => {
    if (queueSaveTimer) {
      clearTimeout(queueSaveTimer);
      queueSaveTimer = null;
    }
    persistQueueNow();
  };
  queue.on('updated', (snapshot) => {
    emit(IPC.QUEUE_UPDATED, snapshot);
    const now = Date.now();
    if (now - lastQueueSave >= 500) {
      if (queueSaveTimer) {
        clearTimeout(queueSaveTimer);
        queueSaveTimer = null;
      }
      persistQueueNow();
    } else if (!queueSaveTimer) {
      queueSaveTimer = setTimeout(() => {
        queueSaveTimer = null;
        persistQueueNow();
      }, 500);
      queueSaveTimer.unref();
    }
  });
  if (interruptedJobs > 0) {
    console.warn(`[queue] Recovered ${interruptedJobs} interrupted job(s) from previous session.`);
  }

  queue.on('job:completed', (job) => {
    store.addHistory({
      kind: job.kind === 'archive' ? 'file' : job.kind === 'watch' ? 'pipeline' : job.kind,
      title: job.title,
      source: job.source,
      outputPath: job.outputPath,
      status: 'completed',
      sizeBytes: job.totalBytes,
      durationMs: job.startedAt && job.completedAt ? job.completedAt - job.startedAt : undefined,
    });
  });
  queue.on('job:failed', (job) => {
    store.addHistory({
      kind: job.kind === 'archive' ? 'file' : job.kind === 'watch' ? 'pipeline' : job.kind,
      title: job.title,
      source: job.source,
      outputPath: job.outputPath,
      status: 'failed',
    });
  });

  nativeTheme.on('updated', () => {
    emit(IPC.APP_THEME_CHANGED, nativeTheme.shouldUseDarkColors);
  });

  registerCoreIpcHandlers(ctx);

  mainWindow = createWindow(store);
  setupTrayStub(() => mainWindow);

  // Warm engine detection cache asynchronously so startup stays instant.
  engines.getReport(false).catch((err) => console.error('[engines] probe failed:', err));

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createWindow(store);
    }
  });
});

// Clean shutdown (single handler): cancel active/pending/paused jobs so
// spawned child processes (yt-dlp/ffmpeg/aria2c) are signalled instead of
// orphaned, then tear down the tray. Service-owned servers (extension
// bridge, LAN share) register their own before-quit listeners and close
// themselves.
app.on('before-quit', () => {
  isQuitting = true;
  try {
    const snapshot = activeQueue?.getSnapshot();
    for (const job of snapshot?.jobs ?? []) {
      if (job.status === 'running' || job.status === 'pending' || job.status === 'paused') {
        activeQueue?.cancel(job.id);
      }
    }
    activeQueue?.cancelAll();
    flushQueuePersist?.();
  } catch (err) {
    console.error('[main] job cancel on quit failed:', err);
  }
  try {
    tray?.destroy();
  } catch {
    // ignore tray teardown errors
  }
  tray = null;
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
