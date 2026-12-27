import { app, clipboard, dialog, ipcMain, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { MainContext } from './context';
import {
  IPC,
  type AppSettings,
  type FileStatInfo,
  type OpenDialogOptions,
  type PresetEntry,
  type SaveDialogOptions,
} from '../shared/ipc-schema';

// Wave 2 service modules — each worker edits ONLY its own file in src/main/services/.
import { registerDownloaderHandlers } from './services/downloader';
import { registerSnifferHandlers } from './services/sniffer';
import { registerExtensionBridgeHandlers } from './services/extension-bridge';
import { registerMediaHandlers } from './services/media';
import { registerPdfHandlers } from './services/pdf';
import { registerFilesHandlers } from './services/files';
import { registerSecurityHandlers } from './services/security';
import { registerNetworkHandlers } from './services/network';
import { registerPipelinesHandlers } from './services/pipelines';
import { registerWatchFoldersHandlers } from './services/watch-folders';

const EXECUTABLE_EXTENSIONS = new Set([
  '.exe', '.bat', '.cmd', '.com', '.scr', '.msi', '.ps1', '.vbs', '.js', '.jse', '.wsf', '.wsh', '.hta', '.lnk', '.reg', '.dll', '.sys',
  // Macro documents and association/control-panel launchers run code on open.
  '.docm', '.xlsm', '.pptm', '.dotm', '.xltm', '.sldm', '.url', '.msc', '.cpl', '.inf', '.scf', '.pif',
]);

const GPU_ENCODER_VALUES = new Set(['auto', 'nvenc', 'qsv', 'amf', 'videotoolbox', 'vaapi', 'cpu']);

/** Whitelist-filter a settings patch so stray keys (e.g. `__proto__`) from the renderer never persist. */
function sanitizeSettingsPatch(patch: Partial<AppSettings> | null | undefined): Partial<AppSettings> {
  if (!patch || typeof patch !== 'object') return {};
  const out: Record<string, unknown> = {};
  const stringKeys = ['theme', 'accent', 'density', 'downloadDir', 'tempDir', 'proxyUrl', 'userAgent', 'globalShortcut', 'defaultOutputFormat', 'cookiesFilePath'] as const;
  const numberKeys = ['maxConcurrentJobs', 'maxDownloadConnections', 'speedLimitKBps', 'autoCleanTempDays', 'extensionBridgePort'] as const;
  const boolKeys = ['glassmorphism', 'followSystemTheme', 'useHardwareAccel', 'embedChapters', 'embedSubtitles', 'embedThumbnail', 'removeSponsors', 'minimizeToTray', 'showNotifications', 'extensionBridgeEnabled'] as const;
  for (const key of stringKeys) {
    const value = (patch as Record<string, unknown>)[key];
    if (typeof value === 'string') out[key] = value;
  }
  for (const key of numberKeys) {
    const value = (patch as Record<string, unknown>)[key];
    if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
  }
  for (const key of boolKeys) {
    const value = (patch as Record<string, unknown>)[key];
    if (typeof value === 'boolean') out[key] = value;
  }
  const gpu = (patch as Record<string, unknown>).preferredGpuEncoder;
  if (typeof gpu === 'string' && GPU_ENCODER_VALUES.has(gpu)) out.preferredGpuEncoder = gpu;
  return out as Partial<AppSettings>;
}

function isSafeTempDir(resolved: string): boolean {
  const root = path.parse(resolved).root;
  if (resolved.toLowerCase() === root.toLowerCase()) return false;
  // Refuse to bulk-delete the user's home directory or a drive root child
  // with a single segment (e.g. "C:\\Users").
  const segments = resolved.slice(root.length).split(path.sep).filter(Boolean);
  return segments.length >= 2;
}

function statEntry(targetPath: string): FileStatInfo | null {
  try {
    const st = fs.statSync(targetPath);
    return {
      path: targetPath,
      name: path.basename(targetPath),
      sizeBytes: st.size,
      isDir: st.isDirectory(),
      isFile: st.isFile(),
      ext: st.isDirectory() ? '' : path.extname(targetPath).toLowerCase(),
      modifiedAt: st.mtimeMs,
      createdAt: st.birthtimeMs,
    };
  } catch {
    return null;
  }
}

export function registerCoreIpcHandlers(ctx: MainContext): void {
  const { store, engines, queue, getWindow } = ctx;

  // ── Settings & Store ─────────────────────────────────────────────────────
  ipcMain.handle(IPC.SETTINGS_GET, () => store.getSettings());
  ipcMain.handle(IPC.SETTINGS_UPDATE, (_e, patch: Partial<AppSettings>) => {
    const updated = store.updateSettings(sanitizeSettingsPatch(patch));
    if (typeof patch.maxConcurrentJobs === 'number') {
      queue.setConcurrency(updated.maxConcurrentJobs);
    }
    return updated;
  });
  ipcMain.handle(IPC.SETTINGS_RESET, () => {
    const reset = store.resetSettings();
    queue.setConcurrency(reset.maxConcurrentJobs);
    return reset;
  });

  ipcMain.handle(IPC.HISTORY_GET, (_e, limit?: number) => store.getHistory(limit));
  ipcMain.handle(IPC.HISTORY_CLEAR, () => store.clearHistory());

  ipcMain.handle(IPC.PRESETS_GET, (_e, category?: PresetEntry['category']) =>
    store.getPresets(category),
  );
  ipcMain.handle(
    IPC.PRESETS_SAVE,
    (_e, entry: Omit<PresetEntry, 'id' | 'createdAt'> & { id?: string }) =>
      store.savePreset(entry),
  );
  ipcMain.handle(IPC.PRESETS_DELETE, (_e, id: string) => store.deletePreset(id));

  ipcMain.handle(IPC.BOOKMARKS_GET, () => store.getBookmarks());
  ipcMain.handle(IPC.BOOKMARKS_SAVE, (_e, entry: { title: string; url: string }) =>
    store.saveBookmark(entry),
  );
  ipcMain.handle(IPC.BOOKMARKS_DELETE, (_e, id: string) => store.deleteBookmark(id));

  // ── Engines & System ─────────────────────────────────────────────────────
  ipcMain.handle(IPC.ENGINES_GET, () => engines.getReport(false));
  ipcMain.handle(IPC.ENGINES_REFRESH, () => engines.getReport(true));
  ipcMain.handle(IPC.DISK_INFO, (_e, targetPath?: string) =>
    engines.getDiskInfo(targetPath ?? store.getSettings().downloadDir),
  );
  ipcMain.handle(IPC.APP_INFO, () => ({
    name: 'OmniBox',
    version: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    userData: app.getPath('userData'),
  }));
  ipcMain.handle(IPC.TEMP_CLEAN, async () => {
    const tempDir = path.resolve(store.getSettings().tempDir);
    if (!isSafeTempDir(tempDir)) {
      return { removedFiles: 0, freedBytes: 0 };
    }
    let removedFiles = 0;
    let freedBytes = 0;
    try {
      const entries = await fs.promises.readdir(tempDir, { withFileTypes: true });
      for (let i = 0; i < entries.length; i += 28) {
        const chunk = entries.slice(i, i + 28);
        await Promise.all(
          chunk.map(async (entry) => {
            const full = path.join(tempDir, entry.name);
            try {
              const st = await fs.promises.lstat(full);
              if (entry.isDirectory() && !st.isSymbolicLink()) {
                await fs.promises.rm(full, { recursive: true, force: true });
              } else {
                freedBytes += st.size;
                await fs.promises.unlink(full);
              }
              removedFiles++;
            } catch {
              // ignore locked temp files
            }
          }),
        );
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    } catch {
      // ignore (missing/unreadable temp dir)
    }
    return { removedFiles, freedBytes };
  });

  // ── Window Controls ──────────────────────────────────────────────────────
  ipcMain.on(IPC.WINDOW_MINIMIZE, () => getWindow()?.minimize());
  ipcMain.on(IPC.WINDOW_MAXIMIZE, () => {
    const win = getWindow();
    if (!win) return;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });
  ipcMain.on(IPC.WINDOW_CLOSE, () => getWindow()?.close());
  ipcMain.handle(IPC.WINDOW_IS_MAXIMIZED, () => getWindow()?.isMaximized() ?? false);

  // ── Dialogs & Shell ──────────────────────────────────────────────────────
  ipcMain.handle(IPC.DIALOG_OPEN_FILE, async (_e, opts?: OpenDialogOptions) => {
    const win = getWindow();
    const res = win
      ? await dialog.showOpenDialog(win, {
          title: opts?.title ?? 'Select file',
          defaultPath: opts?.defaultPath,
          filters: opts?.filters,
          properties: ['openFile'],
        })
      : await dialog.showOpenDialog({
          title: opts?.title ?? 'Select file',
          defaultPath: opts?.defaultPath,
          filters: opts?.filters,
          properties: ['openFile'],
        });
    return res.canceled || res.filePaths.length === 0 ? null : res.filePaths[0];
  });

  ipcMain.handle(IPC.DIALOG_OPEN_FILES, async (_e, opts?: OpenDialogOptions) => {
    const win = getWindow();
    const res = win
      ? await dialog.showOpenDialog(win, {
          title: opts?.title ?? 'Select files',
          defaultPath: opts?.defaultPath,
          filters: opts?.filters,
          properties: ['openFile', 'multiSelections'],
        })
      : await dialog.showOpenDialog({
          title: opts?.title ?? 'Select files',
          defaultPath: opts?.defaultPath,
          filters: opts?.filters,
          properties: ['openFile', 'multiSelections'],
        });
    return res.canceled ? [] : res.filePaths;
  });

  ipcMain.handle(IPC.DIALOG_OPEN_FOLDER, async (_e, opts?: OpenDialogOptions) => {
    const win = getWindow();
    const res = win
      ? await dialog.showOpenDialog(win, {
          title: opts?.title ?? 'Select folder',
          defaultPath: opts?.defaultPath,
          properties: ['openDirectory', 'createDirectory'],
        })
      : await dialog.showOpenDialog({
          title: opts?.title ?? 'Select folder',
          defaultPath: opts?.defaultPath,
          properties: ['openDirectory', 'createDirectory'],
        });
    return res.canceled || res.filePaths.length === 0 ? null : res.filePaths[0];
  });

  ipcMain.handle(IPC.DIALOG_SAVE_FILE, async (_e, opts?: SaveDialogOptions) => {
    const win = getWindow();
    const res = win
      ? await dialog.showSaveDialog(win, {
          title: opts?.title ?? 'Save file',
          defaultPath: opts?.defaultPath,
          filters: opts?.filters,
        })
      : await dialog.showSaveDialog({
          title: opts?.title ?? 'Save file',
          defaultPath: opts?.defaultPath,
          filters: opts?.filters,
        });
    return res.canceled ? null : res.filePath ?? null;
  });

  ipcMain.handle(IPC.SHELL_SHOW_IN_FOLDER, (_e, targetPath: string) => {
    if (typeof targetPath !== 'string' || !targetPath || !path.isAbsolute(targetPath) || !fs.existsSync(targetPath)) return false;
    shell.showItemInFolder(targetPath);
    return true;
  });
  ipcMain.handle(IPC.SHELL_OPEN_PATH, async (_e, targetPath: string) => {
    if (typeof targetPath !== 'string' || !targetPath) return 'Empty path';
    // Never launch executables/scripts through the generic "open" action;
    // output folders and media/PDF documents remain openable.
    const ext = path.extname(targetPath).toLowerCase();
    if (EXECUTABLE_EXTENSIONS.has(ext)) {
      return 'Refusing to open executable file';
    }
    // Reject UNC shares (SMB/NTLM credential leak + association launch) and
    // Windows device paths outright.
    const normalized = targetPath.replace(/\//g, '\\');
    if (
      normalized.startsWith('\\\\') ||
      /^\\\\\?\\(UNC\\)?/i.test(normalized) ||
      /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)/i.test(path.basename(normalized))
    ) {
      return 'Refusing to open network or device path';
    }
    return shell.openPath(targetPath);
  });
  ipcMain.handle(IPC.SHELL_OPEN_EXTERNAL, async (_e, url: string) => {
    if (!url) return false;
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
      await shell.openExternal(parsed.toString());
      return true;
    } catch {
      return false;
    }
  });

  // ── Clipboard & Local FS helpers ─────────────────────────────────────────
  ipcMain.handle(IPC.CLIPBOARD_READ, () => clipboard.readText());
  ipcMain.handle(IPC.CLIPBOARD_WRITE, (_e, text: string) => {
    clipboard.writeText(text ?? '');
    return true;
  });

  const MAX_TEXT_BYTES = 16 * 1024 * 1024;
  ipcMain.handle(IPC.FS_READ_TEXT, async (_e, filePath: string) => {
    if (!filePath || !path.isAbsolute(filePath)) throw new Error('Absolute file path required');
    const st = await fs.promises.stat(filePath);
    if (!st.isFile()) throw new Error('Path is not a file');
    if (st.size > MAX_TEXT_BYTES) throw new Error('File exceeds the 16 MB text limit');
    return fs.promises.readFile(filePath, 'utf8');
  });
  ipcMain.handle(IPC.FS_WRITE_TEXT, async (_e, filePath: string, content: string) => {
    if (!filePath || !path.isAbsolute(filePath)) throw new Error('Absolute file path required');
    const text = typeof content === 'string' ? content : '';
    if (Buffer.byteLength(text, 'utf8') > MAX_TEXT_BYTES) throw new Error('Content exceeds the 16 MB text limit');
    await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
    await fs.promises.writeFile(filePath, text, 'utf8');
    return true;
  });
  ipcMain.handle(IPC.FS_STAT, (_e, filePath: string) => statEntry(filePath));
  ipcMain.handle(IPC.FS_LIST_DIR, async (_e, dirPath: string) => {
    try {
      const names = (await fs.promises.readdir(dirPath)).slice(0, 10000);
      const out: FileStatInfo[] = [];
      for (let i = 0; i < names.length; i += 28) {
        const chunk = names.slice(i, i + 28);
        const infos = await Promise.all(
          chunk.map(async (name) => {
            const full = path.join(dirPath, name);
            try {
              const st = await fs.promises.stat(full);
              return {
                path: full,
                name,
                sizeBytes: st.size,
                isDir: st.isDirectory(),
                isFile: st.isFile(),
                ext: st.isDirectory() ? '' : path.extname(full).toLowerCase(),
                modifiedAt: st.mtimeMs,
                createdAt: st.birthtimeMs,
              } satisfies FileStatInfo;
            } catch {
              return null;
            }
          }),
        );
        for (const info of infos) if (info) out.push(info);
      }
      return out;
    } catch {
      return [];
    }
  });

  // ── Queue ────────────────────────────────────────────────────────────────
  ipcMain.handle(IPC.QUEUE_GET, () => queue.getSnapshot());
  ipcMain.handle(IPC.QUEUE_PAUSE, (_e, jobId: string) => queue.pause(jobId));
  ipcMain.handle(IPC.QUEUE_RESUME, (_e, jobId: string) => queue.resume(jobId));
  ipcMain.handle(IPC.QUEUE_CANCEL, (_e, jobId: string) => queue.cancel(jobId));
  ipcMain.handle(IPC.QUEUE_RETRY, (_e, jobId: string) => queue.retry(jobId));
  ipcMain.handle(IPC.QUEUE_REMOVE, (_e, jobId: string) => queue.remove(jobId));
  ipcMain.handle(IPC.QUEUE_CLEAR_FINISHED, () => queue.clearFinished());
  ipcMain.handle(IPC.QUEUE_SET_CONCURRENCY, (_e, limit: number) => {
    const next = queue.setConcurrency(limit);
    store.updateSettings({ maxConcurrentJobs: next });
    return next;
  });

  // ── Register Service Modules (Wave 2) ────────────────────────────────────
  const registrations: Array<[string, () => void]> = [
    ['downloader', () => registerDownloaderHandlers(ctx)],
    ['sniffer', () => registerSnifferHandlers(ctx)],
    ['extension-bridge', () => registerExtensionBridgeHandlers(ctx)],
    ['media', () => registerMediaHandlers(ctx)],
    ['pdf', () => registerPdfHandlers(ctx)],
    ['files', () => registerFilesHandlers(ctx)],
    ['security', () => registerSecurityHandlers(ctx)],
    ['network', () => registerNetworkHandlers(ctx)],
    ['pipelines', () => registerPipelinesHandlers(ctx)],
    ['watch-folders', () => registerWatchFoldersHandlers(ctx)],
  ];

  for (const [name, register] of registrations) {
    try {
      register();
    } catch (err) {
      console.error(`[ipc] Failed to register service "${name}":`, err);
    }
  }
}
