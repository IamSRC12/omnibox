import { app, ipcMain } from 'electron';
import chokidar, { type FSWatcher } from 'chokidar';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';
import type { MainContext } from '../context';
import { IPC, type WatchFolder } from '../../shared/ipc-schema';
import { runPipelineGraph } from './pipelines';

const IGNORED_EXTENSIONS = new Set(['.crdownload', '.part', '.tmp', '.opdownload', '.download']);
const watchers = new Map<string, FSWatcher>();
const recentOutputs = new Set<string>();

function markOutput(filePath: string): void {
  const normalized = path.resolve(filePath).toLowerCase();
  recentOutputs.add(normalized);
  const timer = setTimeout(() => {
    recentOutputs.delete(normalized);
  }, 10_000);
  timer.unref();
}

function isRecentOutput(filePath: string): boolean {
  return recentOutputs.has(path.resolve(filePath).toLowerCase());
}

function patternToRegexes(pattern: string): RegExp[] {
  const cleaned = (pattern || '*').trim();
  if (!cleaned || cleaned === '*' || cleaned === '*.*') return [/.*/i];
  return cleaned
    .split(/[;,]/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((glob) => {
      const escaped = glob
        .replace(/[.+^${}()|[\]\\]/g, '\\$&')
        .replace(/\*/g, '.*')
        .replace(/\?/g, '.');
      return new RegExp(`^${escaped}$`, 'i');
    });
}

function matchesPattern(filePath: string, pattern: string): boolean {
  const name = path.basename(filePath);
  const ext = path.extname(filePath).toLowerCase();
  if (IGNORED_EXTENSIONS.has(ext)) return false;
  const regexes = patternToRegexes(pattern);
  return regexes.some((rx) => rx.test(name));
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

function runSpawn(bin: string, args: string[], signal?: AbortSignal): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Cancelled'));
      return;
    }
    const child = spawn(bin, args, { windowsHide: true });
    let stderr = '';
    const MAX_STDERR = 64 * 1024;
    const killTimer = setTimeout(() => {
      try {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      } catch {
        // ignore
      }
    }, 600000);
    killTimer.unref();
    const onAbort = () => {
      clearTimeout(killTimer);
      try {
        child.kill('SIGTERM');
        setTimeout(() => {
          try {
            if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
          } catch {
            // ignore
          }
        }, 2000).unref();
      } catch {
        // ignore
      }
      reject(new Error('Cancelled'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stderr?.on('data', (d) => {
      if (stderr.length < MAX_STDERR) stderr += String(d).slice(0, MAX_STDERR - stderr.length);
    });
    child.stdout?.on('data', () => undefined); // drain so verbose tools cannot deadlock on a full pipe
    child.on('error', (err) => {
      clearTimeout(killTimer);
      signal?.removeEventListener('abort', onAbort);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(killTimer);
      signal?.removeEventListener('abort', onAbort);
      resolve({ code: code ?? -1, stderr });
    });
  });
}

function actionLabel(action: WatchFolder['action']): string {
  switch (action) {
    case 'convert-webp':
      return 'Convert to WebP';
    case 'convert-mp4':
      return 'Convert to MP4';
    case 'compress-pdf':
      return 'Compress PDF';
    case 'extract-archive':
      return 'Extract Archive';
    case 'strip-exif':
      return 'Strip EXIF';
    case 'run-pipeline':
      return 'Run Pipeline';
    default:
      return action;
  }
}

function recordTrigger(ctx: MainContext, folderId: string, filePath: string, action: string): void {
  const list = ctx.store.getWatchFolders();
  const idx = list.findIndex((f) => f.id === folderId);
  if (idx >= 0) {
    list[idx] = {
      ...list[idx],
      processedCount: (list[idx].processedCount ?? 0) + 1,
      lastTriggeredAt: Date.now(),
    };
    ctx.store.setWatchFolders(list);
  }
  ctx.emit(IPC.WATCH_TRIGGERED, { folderId, filePath, action });
}

function dispatchWatchJob(ctx: MainContext, folder: WatchFolder, filePath: string): void {
  if (isRecentOutput(filePath)) return;
  if (!fs.existsSync(filePath)) return;
  try {
    if (!fs.statSync(filePath).isFile()) return;
  } catch {
    return;
  }
  if (!matchesPattern(filePath, folder.filePattern)) return;

  recordTrigger(ctx, folder.id, filePath, folder.action);

  const outDir = folder.outputDir?.trim() || path.join(folder.path, 'OmniBox_Output');
  const fileName = path.basename(filePath);
  const baseName = path.basename(filePath, path.extname(filePath));

  if (folder.action === 'run-pipeline') {
    const pipeline = ctx.store.getPipelines().find((p) => p.id === folder.pipelineId);
    if (!pipeline) {
      ctx.showToast(
        'warning',
        'Watch Folder skipped',
        `Referenced pipeline not found for "${fileName}".`,
      );
      return;
    }
    void runPipelineGraph(ctx, pipeline, [filePath])
      .then((res) => {
        if (res.ok && folder.deleteOriginal && fs.existsSync(filePath)) {
          try {
            fs.unlinkSync(filePath);
          } catch {
            // ignore
          }
        }
      })
      .catch((err: unknown) => {
        console.error('[watch-folders] pipeline run failed:', err);
        ctx.showToast(
          'error',
          'Watch Folder pipeline failed',
          err instanceof Error ? err.message : 'Pipeline run failed.',
        );
      });
    return;
  }

  ctx.queue.enqueue(
    {
      kind: 'watch',
      title: fileName,
      subtitle: `Watch Folder · ${actionLabel(folder.action)}`,
      source: filePath,
      outputDir: outDir,
      formatLabel: actionLabel(folder.action),
      engineLabel:
        folder.action === 'convert-mp4'
          ? 'FFmpeg'
          : folder.action === 'compress-pdf'
            ? 'pdf-lib'
            : folder.action === 'extract-archive'
              ? '7-Zip'
              : 'Sharp',
    },
    async (_job, helpers) => {
      fs.mkdirSync(outDir, { recursive: true });
      helpers.reportProgress({ progress: 15, subtitle: `Processing ${fileName}...` });

      let outPath = '';
      if (folder.action === 'convert-webp') {
        outPath = uniquePath(path.join(outDir, `${baseName}.webp`));
        markOutput(outPath);
        await sharp(filePath).rotate().webp({ quality: 85 }).toFile(outPath);
      } else if (folder.action === 'strip-exif') {
        const ext = path.extname(filePath) || '.jpg';
        outPath = uniquePath(path.join(outDir, `${baseName}_clean${ext}`));
        markOutput(outPath);
        const buf = await sharp(filePath).toBuffer();
        fs.writeFileSync(outPath, buf);
      } else if (folder.action === 'compress-pdf') {
        outPath = uniquePath(path.join(outDir, `${baseName}_compressed.pdf`));
        markOutput(outPath);
        const doc = await PDFDocument.load(fs.readFileSync(filePath), { ignoreEncryption: true });
        const saved = await doc.save({ useObjectStreams: true, addDefaultPage: false });
        fs.writeFileSync(outPath, saved);
      } else if (folder.action === 'convert-mp4') {
        const ffmpeg = await ctx.engines.resolvePath('ffmpeg');
        if (!ffmpeg) throw new Error('FFmpeg not found for Watch Folder video conversion.');
        outPath = uniquePath(path.join(outDir, `${baseName}.mp4`));
        markOutput(outPath);
        const res = await runSpawn(
          ffmpeg,
          [
            '-y',
            '-hide_banner',
            '-i',
            filePath,
            '-c:v',
            'libx264',
            '-crf',
            '22',
            '-preset',
            'fast',
            '-c:a',
            'aac',
            '-b:a',
            '192k',
            '-movflags',
            '+faststart',
            outPath,
          ],
          helpers.signal,
        );
        if (res.code !== 0) {
          throw new Error(`FFmpeg convert failed: ${res.stderr.slice(-300)}`);
        }
      } else if (folder.action === 'extract-archive') {
        const bin7z = await ctx.engines.resolvePath('7z');
        if (!bin7z) throw new Error('7-Zip not found for Watch Folder archive extraction.');
        const extractDir = uniquePath(path.join(outDir, baseName));
        fs.mkdirSync(extractDir, { recursive: true });
        outPath = extractDir;
        const res = await runSpawn(
          bin7z,
          ['x', filePath, `-o${extractDir}`, '-y'],
          helpers.signal,
        );
        if (res.code !== 0) {
          throw new Error(`7-Zip extract failed: ${res.stderr.slice(-300)}`);
        }
      }

      helpers.reportProgress({ progress: 95, outputPath: outPath });
      // A cancelled job must never delete the user's original file.
      if (
        !helpers.signal.aborted &&
        folder.deleteOriginal &&
        fs.existsSync(filePath) &&
        outPath &&
        outPath !== filePath
      ) {
        try {
          fs.unlinkSync(filePath);
        } catch {
          // ignore
        }
      }
      ctx.store.addHistory({
        kind: 'file',
        title: `Watch: ${fileName}`,
        source: filePath,
        outputPath: outPath,
        status: 'completed',
      });
      return { outputPath: outPath };
    },
  );
}

function stopWatcher(id: string): void {
  const existing = watchers.get(id);
  if (existing) {
    void existing.close().catch(() => {});
    watchers.delete(id);
  }
}

function startWatcher(ctx: MainContext, folder: WatchFolder): void {
  stopWatcher(folder.id);
  if (!folder.enabled || !folder.path || !fs.existsSync(folder.path)) return;

  try {
    const watcher = chokidar.watch(folder.path, {
      ignoreInitial: true,
      depth: 0,
      persistent: true,
      awaitWriteFinish: {
        stabilityThreshold: 1200,
        pollInterval: 200,
      },
      ignored: (targetPath) => {
        if (targetPath === folder.path) return false;
        const base = path.basename(targetPath);
        if (base === 'OmniBox_Output') return true;
        return IGNORED_EXTENSIONS.has(path.extname(base).toLowerCase());
      },
    });

    watcher.on('add', (addedPath) => {
      const latest = ctx.store.getWatchFolders().find((f) => f.id === folder.id);
      if (!latest || !latest.enabled) return;
      dispatchWatchJob(ctx, latest, addedPath);
    });

    watcher.on('error', (err) => {
      console.error(`[watch-folders] Watcher error for ${folder.path}:`, err);
    });

    watchers.set(folder.id, watcher);
  } catch (err) {
    console.error(`[watch-folders] Failed to watch ${folder.path}:`, err);
  }
}

export function registerWatchFoldersHandlers(ctx: MainContext): void {
  app.on('before-quit', () => {
    for (const id of [...watchers.keys()]) stopWatcher(id);
    recentOutputs.clear();
  });

  // Boot enabled watchers on startup
  for (const folder of ctx.store.getWatchFolders()) {
    if (folder.enabled) {
      startWatcher(ctx, folder);
    }
  }

  ipcMain.handle(IPC.WATCH_LIST, () => ctx.store.getWatchFolders());

  ipcMain.handle(
    IPC.WATCH_ADD,
    (_e, folder: Omit<WatchFolder, 'id' | 'processedCount'>): WatchFolder => {
      const list = ctx.store.getWatchFolders();
      const created: WatchFolder = {
        ...folder,
        id: crypto.randomUUID(),
        processedCount: 0,
      };
      list.push(created);
      ctx.store.setWatchFolders(list);
      if (created.enabled) startWatcher(ctx, created);
      return created;
    },
  );

  ipcMain.handle(
    IPC.WATCH_UPDATE,
    (_e, id: string, patch: Partial<WatchFolder>): WatchFolder | null => {
      const list = ctx.store.getWatchFolders();
      const idx = list.findIndex((f) => f.id === id);
      if (idx < 0) return null;
      const updated: WatchFolder = { ...list[idx], ...patch, id };
      list[idx] = updated;
      ctx.store.setWatchFolders(list);
      if (updated.enabled) startWatcher(ctx, updated);
      else stopWatcher(id);
      return updated;
    },
  );

  ipcMain.handle(IPC.WATCH_REMOVE, (_e, id: string): boolean => {
    stopWatcher(id);
    const list = ctx.store.getWatchFolders();
    const next = list.filter((f) => f.id !== id);
    if (next.length === list.length) return false;
    ctx.store.setWatchFolders(next);
    return true;
  });
}
