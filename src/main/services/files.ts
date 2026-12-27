import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { Worker } from 'node:worker_threads';
import { ipcMain, shell } from 'electron';
import type { MainContext } from '../context';
import {
  IPC,
  type ArchiveOperation,
  type ArchiveRequest,
  type DuplicateGroup,
  type FolderSizeNode,
  type OpResult,
  type RenamePreviewItem,
} from '../../shared/ipc-schema';

const execFileAsync = promisify(execFile);

export type ExtendedArchiveOperation =
  | ArchiveOperation
  | 'folder-sync'
  | 'delete-duplicates'
  | 'undo-rename';

export interface ExtendedArchiveRequest extends Omit<ArchiveRequest, 'operation'> {
  operation: ExtendedArchiveOperation;
  encryptFileNames?: boolean;
  volumeSizeMb?: number;
  selectedEntries?: string[];
  recursive?: boolean;
  undoMap?: Array<{ from: string; to: string }>;
  syncMode?: 'one-way' | 'mirror';
  dryRun?: boolean;
  deletePaths?: string[];
  saveManifest?: boolean;
}

export interface ArchiveEntry {
  path: string;
  name: string;
  isDir: boolean;
  sizeBytes: number;
  packedBytes: number;
  ratio: number;
  modified: string;
  encrypted: boolean;
  crc: string;
  method: string;
}

export interface SplitManifest {
  version: 1;
  originalName: string;
  originalSize: number;
  originalSha256: string;
  chunkSizeBytes: number;
  parts: Array<{ name: string; sizeBytes: number; sha256: string }>;
  createdAt: string;
}

export interface SyncDiffItem {
  relPath: string;
  sourcePath?: string;
  targetPath?: string;
  sizeBytes: number;
  reason?: string;
}

export interface SyncPlan {
  sourceDir: string;
  targetDir: string;
  mode: 'one-way' | 'mirror';
  copyNew: SyncDiffItem[];
  overwriteModified: SyncDiffItem[];
  deleteExtra: SyncDiffItem[];
  unchangedCount: number;
  transferBytes: number;
}

async function resolve7zPath(ctx: MainContext): Promise<string | null> {
  const fromEngine = await ctx.engines.resolvePath('7z');
  if (fromEngine && fs.existsSync(fromEngine)) return fromEngine;

  const candidates: string[] = [];
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local');
    candidates.push(
      path.join(localAppData, 'Programs', '7-Zip', '7z.exe'),
      'C:\\Program Files\\7-Zip\\7z.exe',
      'C:\\Program Files (x86)\\7-Zip\\7z.exe',
    );
  }
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }

  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const sevenBin = require('7zip-bin') as { path7za?: string };
    if (sevenBin?.path7za && fs.existsSync(sevenBin.path7za)) return sevenBin.path7za;
  } catch {
    // ignore
  }
  return null;
}

function parse7zSltOutput(stdout: string): ArchiveEntry[] {
  const entries: ArchiveEntry[] = [];
  const separatorIdx = stdout.indexOf('----------');
  const body = separatorIdx >= 0 ? stdout.slice(separatorIdx + 10) : stdout;
  const blocks = body.split(/\r?\n\r?\n/);

  for (const block of blocks) {
    const map: Record<string, string> = {};
    for (const line of block.split(/\r?\n/)) {
      const eq = line.indexOf(' = ');
      if (eq > 0) {
        map[line.slice(0, eq).trim()] = line.slice(eq + 3).trim();
      }
    }
    if (!map.Path) continue;
    const isDir = map.Folder === '+' || (map.Attributes ?? '').startsWith('D');
    const sizeBytes = parseInt(map.Size || '0', 10) || 0;
    const packedBytes = parseInt(map['Packed Size'] || '0', 10) || 0;
    const ratio = sizeBytes > 0 ? Math.round((packedBytes / sizeBytes) * 1000) / 10 : isDir ? 0 : 100;
    entries.push({
      path: map.Path,
      name: path.basename(map.Path),
      isDir,
      sizeBytes,
      packedBytes,
      ratio,
      modified: map.Modified || '',
      encrypted: map.Encrypted === '+',
      crc: map.CRC || '',
      method: map.Method || '',
    });
  }
  return entries;
}

function applyCaseMode(text: string, mode: string | undefined): string {
  switch (mode) {
    case 'lower':
      return text.toLowerCase();
    case 'upper':
      return text.toUpperCase();
    case 'title':
      return text.replace(/\w\S*/g, (w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());
    case 'kebab':
      return text
        .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
        .replace(/[\s_]+/g, '-')
        .replace(/-+/g, '-')
        .toLowerCase();
    case 'snake':
      return text
        .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
        .replace(/[\s-]+/g, '_')
        .replace(/_+/g, '_')
        .toLowerCase();
    default:
      return text;
  }
}

function hashFileStream(filePath: string, algorithm: 'md5' | 'sha1' | 'sha256' | 'sha512' = 'sha256'): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash(algorithm);
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

// ── Async, junction-safe, iterative directory traversal ────────────────────
// The previous synchronous recursive walkers (`readdirSync` + `statSync` on
// Electron's main thread) froze the UI for the whole scan and followed NTFS
// junctions/reparse points that `Dirent.isSymbolicLink()` misses on Windows,
// causing infinite recursion / stack overflow / OOM on real-world trees
// (e.g. C:\Users with AppData junctions). Everything below is iterative
// (breadth-first over an explicit work list, so JS call-stack depth never
// grows with tree depth), uses `lstat(..., { bigint: true })` (which DOES
// flag junctions as symbolic links), tracks visited (dev, ino) pairs to make
// cycles/devices loops impossible, caps depth/files, bounds concurrency,
// yields to the event loop, and honours AbortSignal at every step.

const SCAN_CONCURRENCY = 28;
const MAX_DEPTH_TRAVERSE = 32;
const MAX_TREE_DEPTH = 4;
const MAX_FILES_SCAN = 500_000;
const SCAN_REPORT_MS = 250;
const SCAN_YIELD_MS = 20;

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const err = new Error('Cancelled');
    err.name = 'AbortError';
    throw err;
  }
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function visitedKey(dev: bigint, ino: bigint): string {
  return `${dev.toString()}:${ino.toString()}`;
}

function formatScanBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/** Chunked async map: at most `limit` promises in flight. Results keep input order. */
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  for (let i = 0; i < items.length; i += limit) {
    const chunk = items.slice(i, i + limit);
    const results = await Promise.all(chunk.map((item) => fn(item)));
    for (let j = 0; j < results.length; j++) out[i + j] = results[j];
  }
  return out;
}

interface WalkOptions {
  signal?: AbortSignal;
  maxDepth?: number;
  maxFiles?: number;
}

export async function walkFilesAsync(rootDir: string, recursive = true, opts: WalkOptions = {}): Promise<string[]> {
  const maxDepth = opts.maxDepth ?? MAX_DEPTH_TRAVERSE;
  const maxFiles = opts.maxFiles ?? MAX_FILES_SCAN;
  const out: string[] = [];
  const visited = new Set<string>();

  let rootStat: Awaited<ReturnType<typeof fs.promises.lstat>>;
  try {
    rootStat = await fs.promises.lstat(rootDir, { bigint: true });
  } catch {
    return out;
  }
  if (rootStat.ino !== 0n) visited.add(visitedKey(rootStat.dev, rootStat.ino));

  interface DirTask { dir: string; depth: number }
  const queue: DirTask[] = [{ dir: rootDir, depth: 0 }];
  let cursor = 0;
  let lastYield = Date.now();

  while (cursor < queue.length) {
    throwIfAborted(opts.signal);
    if (out.length >= maxFiles) break;
    const batch = queue.slice(cursor, cursor + SCAN_CONCURRENCY);
    cursor += batch.length;

    await Promise.all(
      batch.map(async ({ dir, depth }) => {
        let entries: fs.Dirent[];
        try {
          entries = await fs.promises.readdir(dir, { withFileTypes: true });
        } catch {
          return; // EACCES / EPERM / EBUSY / ENOENT on locked or system dirs
        }
        const stats = await mapLimit(entries, SCAN_CONCURRENCY, async (entry) => {
          const full = path.join(dir, entry.name);
          try {
            const st = await fs.promises.lstat(full, { bigint: true });
            return st.isSymbolicLink() ? null : { full, st };
          } catch {
            return null;
          }
        });
        for (const item of stats) {
          if (!item) continue;
          if (item.st.isDirectory()) {
            if (!recursive || depth >= maxDepth) continue;
            const key = item.st.ino !== 0n ? visitedKey(item.st.dev, item.st.ino) : null;
            if (key) {
              if (visited.has(key)) continue;
              visited.add(key);
            }
            queue.push({ dir: item.full, depth: depth + 1 });
          } else if (item.st.isFile() && out.length < maxFiles) {
            out.push(item.full);
          }
        }
      }),
    );

    const now = Date.now();
    if (now - lastYield >= SCAN_YIELD_MS) {
      await yieldToEventLoop();
      lastYield = Date.now();
    }
  }
  return out;
}

interface DirScanRecord {
  path: string;
  name: string;
  depth: number;
  parent: number;
  directBytes: number;
  directFiles: number;
  totalBytes: number;
  totalFiles: number;
  childDirs: number[];
  /** Direct files kept only when depth < maxTreeDepth (visible in the tree). */
  files: Array<{ path: string; name: string; sizeBytes: number }>;
}

interface ScanFolderResult {
  tree: FolderSizeNode;
  extMap: Map<string, { bytes: number; count: number }>;
  truncated: boolean;
  scannedFiles: number;
  scannedBytes: number;
}

/**
 * Fast, non-blocking, iterative folder-size scan.
 * - `fs.promises.readdir` + `lstat(..., { bigint: true })`: junctions are
 *   detected via `isSymbolicLink()` and skipped; the root itself is always
 *   traversed because the user explicitly picked it.
 * - Visited (dev, ino) set guarantees zero infinite loops/cycles.
 * - Breadth-first over an explicit record list: no call-stack recursion.
 * - Bounded concurrency (28 dirs / 28 lstats at a time), event-loop yields
 *   every ~20ms, throttled progress every ~250ms, AbortSignal throughout.
 * - Guardrails: depth > 32 or > 500k files stops gracefully with
 *   `truncated: true` instead of crashing/OOMing.
 * - Sizes aggregate bottom-up; visible children capped to top 60 per node.
 */
export async function scanFolderSizeAsync(
  rootDir: string,
  opts: {
    signal?: AbortSignal;
    report?: (pct: number, sub?: string) => void;
    maxDepthTraverse?: number;
    maxTreeDepth?: number;
    maxFiles?: number;
  } = {},
): Promise<ScanFolderResult> {
  const maxDepthTraverse = opts.maxDepthTraverse ?? MAX_DEPTH_TRAVERSE;
  const maxTreeDepth = opts.maxTreeDepth ?? MAX_TREE_DEPTH;
  const maxFiles = opts.maxFiles ?? MAX_FILES_SCAN;
  const extMap = new Map<string, { bytes: number; count: number }>();
  const visited = new Set<string>();

  const rootStat = await fs.promises.lstat(rootDir, { bigint: true });
  if (rootStat.ino !== 0n) visited.add(visitedKey(rootStat.dev, rootStat.ino));

  const records: DirScanRecord[] = [
    {
      path: rootDir,
      name: path.basename(rootDir) || rootDir,
      depth: 0,
      parent: -1,
      directBytes: 0,
      directFiles: 0,
      totalBytes: 0,
      totalFiles: 0,
      childDirs: [],
      files: [],
    },
  ];

  let truncated = false;
  let scannedFiles = 0;
  let scannedBytes = 0;
  let cursor = 0;
  let lastYield = Date.now();
  let lastReport = 0;

  while (cursor < records.length) {
    throwIfAborted(opts.signal);
    if (truncated) break;
    const batchStart = cursor;
    const batch = records.slice(cursor, cursor + SCAN_CONCURRENCY);
    cursor += batch.length;
    const batchBaseIndex = batchStart;

    await Promise.all(
      batch.map(async (rec, batchIdx) => {
        const recIndex = batchBaseIndex + batchIdx;
        if (truncated) return;
        let entries: fs.Dirent[];
        try {
          entries = await fs.promises.readdir(rec.path, { withFileTypes: true });
        } catch {
          return; // unreadable/locked/system-denied: skip silently and fast
        }
        const stats = await mapLimit(entries, SCAN_CONCURRENCY, async (entry) => {
          const full = path.join(rec.path, entry.name);
          try {
            const st = await fs.promises.lstat(full, { bigint: true });
            return st.isSymbolicLink() ? null : { entry, full, st };
          } catch {
            return null;
          }
        });
        for (const item of stats) {
          if (!item) continue;
          if (item.st.isDirectory()) {
            if (rec.depth >= maxDepthTraverse) {
              truncated = true;
              continue;
            }
            const key = item.st.ino !== 0n ? visitedKey(item.st.dev, item.st.ino) : null;
            if (key) {
              if (visited.has(key)) continue; // cycle / junction target already seen
              visited.add(key);
            }
            const childIndex = records.length;
            records.push({
              path: item.full,
              name: item.entry.name,
              depth: rec.depth + 1,
              parent: recIndex,
              directBytes: 0,
              directFiles: 0,
              totalBytes: 0,
              totalFiles: 0,
              childDirs: [],
              files: [],
            });
            rec.childDirs.push(childIndex);
          } else if (item.st.isFile()) {
            if (scannedFiles >= maxFiles) {
              truncated = true;
              continue;
            }
            const size = Number(item.st.size);
            rec.directBytes += size;
            rec.directFiles += 1;
            scannedFiles += 1;
            scannedBytes += size;
            const ext = (path.extname(item.entry.name) || '(none)').toLowerCase();
            const prev = extMap.get(ext) ?? { bytes: 0, count: 0 };
            extMap.set(ext, { bytes: prev.bytes + size, count: prev.count + 1 });
            if (rec.depth < maxTreeDepth) {
              rec.files.push({ path: item.full, name: item.entry.name, sizeBytes: size });
            }
          }
        }
      }),
    );

    const now = Date.now();
    if (opts.report && now - lastReport >= SCAN_REPORT_MS) {
      lastReport = now;
      const pct = Math.min(90, Math.round((cursor / Math.max(1, records.length)) * 90));
      opts.report(pct, `Scanned ${scannedFiles.toLocaleString()} files (${formatScanBytes(scannedBytes)})...`);
    }
    if (now - lastYield >= SCAN_YIELD_MS) {
      await yieldToEventLoop();
      lastYield = Date.now();
    }
  }

  // Bottom-up aggregation: parents always precede children in `records`
  // (breadth-first discovery), so a reverse pass propagates totals fully.
  for (const rec of records) {
    rec.totalBytes = rec.directBytes;
    rec.totalFiles = rec.directFiles;
  }
  for (let i = records.length - 1; i > 0; i--) {
    const rec = records[i];
    if (rec.parent >= 0) {
      records[rec.parent].totalBytes += rec.totalBytes;
      records[rec.parent].totalFiles += rec.totalFiles;
    }
  }

  // Build the visible tree (depth <= maxTreeDepth), top 60 children per node.
  const nodeByIndex = new Map<number, FolderSizeNode>();
  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    if (rec.depth > maxTreeDepth) continue;
    nodeByIndex.set(i, {
      path: rec.path,
      name: rec.name,
      sizeBytes: rec.totalBytes,
      fileCount: rec.totalFiles,
      isDir: true,
      children: [],
    });
  }
  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    const node = nodeByIndex.get(i);
    if (!node) continue;
    const children: FolderSizeNode[] = [];
    for (const childIndex of rec.childDirs) {
      const childNode = nodeByIndex.get(childIndex);
      if (childNode) children.push(childNode);
    }
    for (const f of rec.files) {
      children.push({ path: f.path, name: f.name, sizeBytes: f.sizeBytes, fileCount: 1, isDir: false });
    }
    children.sort((a, b) => b.sizeBytes - a.sizeBytes);
    node.children = children.slice(0, 60);
  }

  const tree = nodeByIndex.get(0) ?? {
    path: rootDir,
    name: path.basename(rootDir) || rootDir,
    sizeBytes: 0,
    fileCount: 0,
    isDir: true,
    children: [],
  };
  return { tree, extMap, truncated, scannedFiles, scannedBytes };
}

export async function findEmptyDirsAsync(rootDir: string, opts: WalkOptions = {}): Promise<string[]> {
  const maxDepth = opts.maxDepth ?? MAX_DEPTH_TRAVERSE;
  const visited = new Set<string>();

  interface EmptyRec {
    path: string;
    parent: number;
    depth: number;
    childDirs: number[];
    entryCount: number;
    hasNonDir: boolean;
    unreadable: boolean;
    effectiveEmpty: boolean;
  }
  const records: EmptyRec[] = [
    { path: rootDir, parent: -1, depth: 0, childDirs: [], entryCount: -1, hasNonDir: false, unreadable: false, effectiveEmpty: false },
  ];
  try {
    const rootStat = await fs.promises.lstat(rootDir, { bigint: true });
    if (rootStat.ino !== 0n) visited.add(visitedKey(rootStat.dev, rootStat.ino));
  } catch {
    return [];
  }

  let cursor = 0;
  let lastYield = Date.now();
  while (cursor < records.length) {
    throwIfAborted(opts.signal);
    const batchStart = cursor;
    const batch = records.slice(cursor, cursor + SCAN_CONCURRENCY);
    cursor += batch.length;
    await Promise.all(
      batch.map(async (rec, batchIdx) => {
        const recIndex = batchStart + batchIdx;
        let entries: fs.Dirent[];
        try {
          entries = await fs.promises.readdir(rec.path, { withFileTypes: true });
        } catch {
          rec.unreadable = true;
          rec.entryCount = -1;
          return;
        }
        rec.entryCount = entries.length;
        const stats = await mapLimit(entries, SCAN_CONCURRENCY, async (entry) => {
          const full = path.join(rec.path, entry.name);
          try {
            return { full, st: await fs.promises.lstat(full, { bigint: true }) };
          } catch {
            return null;
          }
        });
        for (const item of stats) {
          if (!item || item.st.isSymbolicLink() || !item.st.isDirectory()) {
            rec.hasNonDir = true;
            continue;
          }
          if (rec.depth >= maxDepth) {
            rec.hasNonDir = true;
            continue;
          }
          const key = item.st.ino !== 0n ? visitedKey(item.st.dev, item.st.ino) : null;
          if (key) {
            if (visited.has(key)) {
              rec.hasNonDir = true;
              continue;
            }
            visited.add(key);
          }
          const childIndex = records.length;
          records.push({
            path: item.full,
            parent: recIndex,
            depth: rec.depth + 1,
            childDirs: [],
            entryCount: -1,
            hasNonDir: false,
            unreadable: false,
            effectiveEmpty: false,
          });
          rec.childDirs.push(childIndex);
        }
      }),
    );
    const now = Date.now();
    if (now - lastYield >= SCAN_YIELD_MS) {
      await yieldToEventLoop();
      lastYield = Date.now();
    }
  }

  for (let i = records.length - 1; i >= 0; i--) {
    const rec = records[i];
    rec.effectiveEmpty =
      !rec.unreadable && !rec.hasNonDir && rec.childDirs.every((c) => records[c].effectiveEmpty);
  }
  // Preserve the original semantics: only truly empty leaf dirs are listed.
  return records.filter((r) => r.entryCount === 0).map((r) => r.path);
}

async function buildRelFileMap(
  rootDir: string,
  files: string[],
  signal?: AbortSignal,
): Promise<Map<string, { full: string; size: number; mtime: number }>> {
  const map = new Map<string, { full: string; size: number; mtime: number }>();
  const stats = await mapLimit(files, SCAN_CONCURRENCY, async (f) => {
    try {
      const st = await fs.promises.stat(f);
      return { f, size: st.size, mtime: st.mtimeMs };
    } catch {
      return null;
    }
  });
  void signal;
  for (const item of stats) {
    if (!item) continue;
    const rel = path.relative(rootDir, item.f).replace(/\\/g, '/');
    map.set(rel, { full: item.f, size: item.size, mtime: item.mtime });
  }
  return map;
}

async function computeSyncPlanAsync(
  sourceDir: string,
  targetDir: string,
  mode: 'one-way' | 'mirror',
  signal?: AbortSignal,
): Promise<SyncPlan> {
  const srcFiles = await walkFilesAsync(sourceDir, true, { signal });
  const srcRelMap = await buildRelFileMap(sourceDir, srcFiles, signal);

  let tgtExists = false;
  try {
    await fs.promises.lstat(targetDir);
    tgtExists = true;
  } catch {
    tgtExists = false;
  }
  const tgtFiles = tgtExists ? await walkFilesAsync(targetDir, true, { signal }) : [];
  const tgtRelMap = await buildRelFileMap(targetDir, tgtFiles, signal);

  const copyNew: SyncDiffItem[] = [];
  const overwriteModified: SyncDiffItem[] = [];
  const deleteExtra: SyncDiffItem[] = [];
  let unchangedCount = 0;
  let transferBytes = 0;

  for (const [rel, srcInfo] of srcRelMap.entries()) {
    const tgtInfo = tgtRelMap.get(rel);
    const destPath = path.join(targetDir, rel);
    if (!tgtInfo) {
      copyNew.push({ relPath: rel, sourcePath: srcInfo.full, targetPath: destPath, sizeBytes: srcInfo.size, reason: 'New in source' });
      transferBytes += srcInfo.size;
    } else if (srcInfo.size !== tgtInfo.size || Math.abs(srcInfo.mtime - tgtInfo.mtime) > 2000) {
      const reason = srcInfo.size !== tgtInfo.size ? 'Size differs' : 'Modified time differs';
      overwriteModified.push({ relPath: rel, sourcePath: srcInfo.full, targetPath: destPath, sizeBytes: srcInfo.size, reason });
      transferBytes += srcInfo.size;
    } else {
      unchangedCount++;
    }
  }

  if (mode === 'mirror') {
    for (const [rel, tgtInfo] of tgtRelMap.entries()) {
      if (!srcRelMap.has(rel)) {
        deleteExtra.push({ relPath: rel, targetPath: tgtInfo.full, sizeBytes: tgtInfo.size, reason: 'Missing in source' });
      }
    }
  }

  return {
    sourceDir,
    targetDir,
    mode,
    copyNew,
    overwriteModified,
    deleteExtra,
    unchangedCount,
    transferBytes,
  };
}

async function runInQueue(
  ctx: MainContext,
  title: string,
  subtitle: string,
  source: string | undefined,
  engineLabel: string,
  worker: (report: (pct: number, sub?: string) => void, signal: AbortSignal) => Promise<OpResult>,
): Promise<OpResult> {
  return new Promise<OpResult>((resolve) => {
    let settled = false;
    let jobId = '';
    const finish = (res: OpResult) => {
      if (!settled) {
        settled = true;
        try {
          ctx.queue.off('updated', onQueueUpdated);
        } catch {
          // queue may not expose off() in exotic test doubles
        }
        resolve(res);
      }
    };
    // Settle cleanly if the job is cancelled while still PENDING (executor
    // never invoked, so its AbortSignal listener would never register).
    const onQueueUpdated = (snapshot: { jobs: Array<{ id: string; status: string }> }) => {
      if (!jobId || settled) return;
      const job = snapshot.jobs.find((j) => j.id === jobId);
      if (job && job.status === 'cancelled') {
        finish({ ok: false, error: 'Cancelled', jobId });
      }
    };
    try {
      ctx.queue.on('updated', onQueueUpdated);
    } catch {
      // non-EventEmitter fallback: the abort listener below still covers
      // the running case.
    }
    const enqueued = ctx.queue.enqueue(
      { kind: 'archive', title, subtitle, source, engineLabel },
      async (job, helpers) => {
        const onAbort = () => finish({ ok: false, error: 'Cancelled', jobId: job.id });
        if (helpers.signal.aborted) {
          onAbort();
          return undefined;
        }
        helpers.signal.addEventListener('abort', onAbort, { once: true });
        try {
          helpers.reportProgress({ progress: 10, subtitle: 'Starting...' });
          const res = await worker(
            (pct, sub) => helpers.reportProgress({ progress: pct, subtitle: sub }),
            helpers.signal,
          );
          if (helpers.signal.aborted) {
            onAbort();
            return { outputPath: res.outputPath, totalBytes: res.sizeBytes };
          }
          const withJob = { ...res, jobId: job.id };
          finish(withJob);
          if (!res.ok) {
            throw new Error(res.error || 'Operation failed');
          }
          return { outputPath: res.outputPath, totalBytes: res.sizeBytes };
        } catch (err) {
          if (helpers.signal.aborted) {
            onAbort();
          } else {
            const msg = err instanceof Error ? err.message : String(err);
            finish({ ok: false, error: msg === 'Cancelled' ? 'Cancelled' : msg, jobId: job.id });
          }
          throw err;
        } finally {
          helpers.signal.removeEventListener('abort', onAbort);
        }
      },
    );
    jobId = enqueued.id;
  });
}

function resolveDiskScanWorkerPath(): string {
  const candidates = [
    path.join(__dirname, 'disk-scan-worker.cjs'),
    path.join(__dirname, 'services', 'disk-scan-worker.cjs'),
    path.join(process.cwd(), 'dist', 'main', 'disk-scan-worker.cjs'),
  ];
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) {
    throw new Error('Disk scan worker bundle (disk-scan-worker.cjs) not found. Rebuild with npm run build:main.');
  }
  return found;
}

function runDiskScanWorker<T>(
  workerData: Record<string, unknown>,
  signal?: AbortSignal,
  report?: (pct: number, sub?: string) => void,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted) {
      const err = new Error('Cancelled');
      err.name = 'AbortError';
      reject(err);
      return;
    }

    let workerPath: string;
    try {
      workerPath = resolveDiskScanWorkerPath();
    } catch (err) {
      reject(err);
      return;
    }

    const worker = new Worker(workerPath, { workerData });
    let settled = false;
    let terminateTimer: NodeJS.Timeout | null = null;

    const cleanup = () => {
      if (terminateTimer) {
        clearTimeout(terminateTimer);
        terminateTimer = null;
      }
      signal?.removeEventListener('abort', onAbort);
    };

    const settleOk = (value: T) => {
      if (settled) return;
      settled = true;
      cleanup();
      void worker.terminate().catch(() => undefined);
      resolve(value);
    };

    const settleErr = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (err.name !== 'AbortError') {
        void worker.terminate().catch(() => undefined);
      }
      reject(err);
    };

    const onAbort = () => {
      try {
        worker.postMessage({ type: 'cancel' });
      } catch {
        // ignore postMessage failure during shutdown
      }
      terminateTimer = setTimeout(() => {
        void worker.terminate().catch(() => undefined);
      }, 400);
      terminateTimer.unref();
      const err = new Error('Cancelled');
      err.name = 'AbortError';
      settleErr(err);
    };

    signal?.addEventListener('abort', onAbort, { once: true });

    worker.on('message', (msg: unknown) => {
      if (!msg || typeof msg !== 'object') return;
      const payload = msg as {
        type?: string;
        pct?: number;
        sub?: string;
        result?: T;
        error?: string;
        cancelled?: boolean;
      };
      if (payload.type === 'progress') {
        if (report && typeof payload.pct === 'number') {
          report(payload.pct, payload.sub);
        }
      } else if (payload.type === 'done') {
        settleOk(payload.result as T);
      } else if (payload.type === 'error') {
        const err = new Error(payload.error || 'Disk scan worker failed');
        if (payload.cancelled) err.name = 'AbortError';
        settleErr(err);
      }
    });

    worker.on('error', (err) => {
      settleErr(err instanceof Error ? err : new Error(String(err)));
    });

    worker.on('exit', (code) => {
      if (!settled) {
        settleErr(new Error(code === 0 ? 'Disk scan worker exited unexpectedly' : `Disk scan worker exited with code ${code}`));
      }
    });
  });
}

export function registerFilesHandlers(ctx: MainContext): void {
  ipcMain.handle(IPC.FILES_OP, async (_event, rawReq: ArchiveRequest): Promise<OpResult> => {
    const req = rawReq as unknown as ExtendedArchiveRequest;
    const op = req?.operation;
    const inputs = (req?.inputPaths ?? []).filter((p) => typeof p === 'string' && p.length > 0);

    if (!op) return { ok: false, error: 'Missing files/archive operation' };

    try {
      switch (op) {
        case 'list': {
          if (!inputs[0] || !fs.existsSync(inputs[0])) {
            return { ok: false, error: 'Select an existing archive file' };
          }
          const sevenZ = await resolve7zPath(ctx);
          if (!sevenZ) {
            return { ok: false, error: '7-Zip binary not found. Install 7-Zip or check Engines in Settings.' };
          }
          const args = ['l', '-slt', '-sccUTF-8'];
          if (req.password) args.push(`-p${req.password}`);
          args.push('--', inputs[0]);

          const { stdout } = await execFileAsync(sevenZ, args, {
            timeout: 60000,
            windowsHide: true,
            maxBuffer: 16 * 1024 * 1024,
          });
          const entries = parse7zSltOutput(stdout);
          const totalSize = entries.filter((e) => !e.isDir).reduce((s, e) => s + e.sizeBytes, 0);
          const totalPacked = entries.filter((e) => !e.isDir).reduce((s, e) => s + e.packedBytes, 0);
          const fileCount = entries.filter((e) => !e.isDir).length;
          const folderCount = entries.filter((e) => e.isDir).length;
          const archiveSize = fs.statSync(inputs[0]).size;

          return {
            ok: true,
            sizeBytes: archiveSize,
            message: `Listed ${fileCount} file(s), ${folderCount} folder(s)`,
            meta: {
              entries,
              archivePath: inputs[0],
              archiveName: path.basename(inputs[0]),
              archiveSize,
              totalSize,
              totalPacked,
              fileCount,
              folderCount,
              enginePath: sevenZ,
            },
          };
        }

        case 'test': {
          if (!inputs[0] || !fs.existsSync(inputs[0])) {
            return { ok: false, error: 'Select an archive file to test' };
          }
          const sevenZ = await resolve7zPath(ctx);
          if (!sevenZ) return { ok: false, error: '7-Zip binary not found' };
          return await runInQueue(ctx, 'Test Archive Integrity', path.basename(inputs[0]), inputs[0], '7-Zip', async (_report, signal) => {
            const args = ['t'];
            if (req.password) args.push(`-p${req.password}`);
            args.push('--', inputs[0]);
            const { stdout, stderr } = await execFileAsync(sevenZ, args, {
              timeout: 120000,
              windowsHide: true,
              maxBuffer: 8 * 1024 * 1024,
              signal,
            });
            const ok = stdout.includes('Everything is Ok');
            return {
              ok,
              message: ok ? 'Archive integrity verified: Everything is Ok' : (stderr || stdout.slice(-400)),
              error: ok ? undefined : 'Archive integrity check reported errors',
              meta: { output: stdout.slice(-2000) },
            };
          });
        }

        case 'extract': {
          if (!inputs[0] || !fs.existsSync(inputs[0])) {
            return { ok: false, error: 'Select an archive file to extract' };
          }
          const sevenZ = await resolve7zPath(ctx);
          if (!sevenZ) return { ok: false, error: '7-Zip binary not found' };
          const defaultDir = path.join(
            path.dirname(inputs[0]),
            path.basename(inputs[0], path.extname(inputs[0])),
          );
          const outDir = req.outputDir || defaultDir;
          fs.mkdirSync(outDir, { recursive: true });

          return await runInQueue(ctx, `Extract ${path.basename(inputs[0])}`, outDir, inputs[0], '7-Zip', async (_report, signal) => {
            const args = ['x', inputs[0], `-o${outDir}`, '-y'];
            if (req.password) args.push(`-p${req.password}`);
            if (req.selectedEntries && req.selectedEntries.length > 0) {
              // Renderer-supplied member names become trailing 7z arguments:
              // a leading-dash value would be parsed as a switch (e.g.
              // -o<elsewhere>) and redirect extraction outside outDir.
              const safeEntries = req.selectedEntries.filter(
                (e) =>
                  typeof e === 'string' &&
                  e.length > 0 &&
                  !e.startsWith('-') &&
                  !/^[a-zA-Z]:[\\/]/.test(e) &&
                  !e.startsWith('\\') &&
                  !e.startsWith('/') &&
                  !e.split(/[\\/]/).includes('..'),
              );
              if (safeEntries.length !== req.selectedEntries.length) {
                return { ok: false, error: 'Refusing unsafe archive member names in extraction request.' };
              }
              args.push(...safeEntries.slice(0, 1000));
            }
            const { stdout } = await execFileAsync(sevenZ, args, {
              timeout: 300000,
              windowsHide: true,
              maxBuffer: 8 * 1024 * 1024,
              signal,
            });
            return {
              ok: true,
              outputPath: outDir,
              message: req.selectedEntries?.length
                ? `Extracted ${req.selectedEntries.length} selected item(s) to ${outDir}`
                : `Extracted archive to ${outDir}`,
              meta: { output: stdout.slice(-1500) },
            };
          });
        }

        case 'create': {
          if (inputs.length === 0) return { ok: false, error: 'Add at least one file or folder to archive' };
          const sevenZ = await resolve7zPath(ctx);
          if (!sevenZ) return { ok: false, error: '7-Zip binary not found' };

          const fmt = req.format ?? '7z';
          const level = req.compressionLevel ?? 5;
          const baseName = path.basename(inputs[0], path.extname(inputs[0])) || 'archive';
          const ext = fmt === 'gzip' ? '.tar.gz' : `.${fmt}`;
          let outPath = req.outputPath || path.join(req.outputDir || path.dirname(inputs[0]), `${baseName}${ext}`);
          fs.mkdirSync(path.dirname(outPath), { recursive: true });

          return await runInQueue(ctx, `Create ${fmt.toUpperCase()} Archive`, path.basename(outPath), inputs[0], '7-Zip', async (report, signal) => {
            if (fmt === 'gzip') {
              // Two-step TAR -> GZIP so 7z produces a valid .tar.gz
              const tarOut = outPath.replace(/\.tar\.gz$/i, '').replace(/\.tgz$/i, '') + '.tar';
              report(25, 'Building TAR bundle...');
              await execFileAsync(sevenZ, ['a', '-ttar', '-y', tarOut, ...inputs], {
                timeout: 300000,
                windowsHide: true,
                signal,
              });
              const gzOut = outPath.endsWith('.gz') ? outPath : `${tarOut}.gz`;
              if (fs.existsSync(gzOut)) fs.unlinkSync(gzOut);
              report(65, 'Compressing with GZIP...');
              await execFileAsync(sevenZ, ['a', '-tgzip', `-mx=${level}`, '-y', gzOut, tarOut], {
                timeout: 300000,
                windowsHide: true,
                signal,
              });
              try { fs.unlinkSync(tarOut); } catch { /* ignore */ }
              outPath = gzOut;
            } else {
              const args = ['a', `-t${fmt}`, `-mx=${level}`, '-y'];
              if (req.password) {
                args.push(`-p${req.password}`);
                if (fmt === '7z' && req.encryptFileNames) {
                  args.push('-mhe=on');
                }
              }
              if (req.volumeSizeMb && req.volumeSizeMb > 0) {
                args.push(`-v${req.volumeSizeMb}m`);
              }
              args.push(outPath, ...inputs);
              report(35, `Compressing (${fmt.toUpperCase()} level ${level})...`);
              await execFileAsync(sevenZ, args, {
                timeout: 600000,
                windowsHide: true,
                maxBuffer: 8 * 1024 * 1024,
                signal,
              });
            }

            let actualOut = outPath;
            let totalSize = 0;
            const splitParts: string[] = [];
            if (req.volumeSizeMb && req.volumeSizeMb > 0 && fmt !== 'gzip') {
              const dir = path.dirname(outPath);
              const prefix = path.basename(outPath) + '.';
              const names = (await fs.promises.readdir(dir)).sort();
              for (const n of names) {
                if (n.startsWith(prefix)) {
                  const full = path.join(dir, n);
                  splitParts.push(full);
                  totalSize += (await fs.promises.stat(full)).size;
                }
              }
              actualOut = splitParts[0] ?? outPath;
            } else if (fs.existsSync(outPath)) {
              totalSize = fs.statSync(outPath).size;
            }

            return {
              ok: true,
              outputPath: actualOut,
              outputPaths: splitParts.length > 0 ? splitParts : [actualOut],
              sizeBytes: totalSize,
              message: splitParts.length > 0
                ? `Created ${splitParts.length}-volume ${fmt.toUpperCase()} archive`
                : `Created ${path.basename(actualOut)}`,
              meta: { format: fmt, level, encrypted: Boolean(req.password), splitPartsCount: splitParts.length },
            };
          });
        }

        case 'bulk-rename': {
          if (inputs.length === 0) return { ok: false, error: 'Select files or a folder to rename' };
          const rules = req.renameRules ?? {};
          const fileList: string[] = [];
          for (const p of inputs) {
            let st: Awaited<ReturnType<typeof fs.promises.stat>>;
            try {
              st = await fs.promises.stat(p);
            } catch {
              continue;
            }
            if (st.isDirectory()) {
              fileList.push(...(await walkFilesAsync(p, Boolean(req.recursive))));
            } else {
              fileList.push(p);
            }
          }
          fileList.sort((a, b) => a.localeCompare(b));

          if (fileList.length === 0) return { ok: true, message: 'No files found to rename', meta: { preview: [], conflictCount: 0 } };

          let regex: RegExp | null = null;
          if (rules.find && rules.useRegex) {
            try {
              regex = new RegExp(rules.find, 'g');
            } catch (e) {
              return { ok: false, error: `Invalid RegExp: ${e instanceof Error ? e.message : String(e)}` };
            }
          }

          const preview: RenamePreviewItem[] = [];
          const seenTargets = new Map<string, number>();
          const sourceSet = new Set(fileList.map((f) => path.resolve(f).toLowerCase()));
          const seqStart = rules.sequenceStart;
          const seqPad = Math.max(1, rules.sequencePad ?? 3);

          fileList.forEach((oldPath, idx) => {
            const dir = path.dirname(oldPath);
            const ext = path.extname(oldPath);
            let stem = path.basename(oldPath, ext);

            if (rules.find) {
              if (regex) stem = stem.replace(regex, rules.replace ?? '');
              else stem = stem.split(rules.find).join(rules.replace ?? '');
            }
            stem = applyCaseMode(stem, rules.caseMode);
            if (rules.prefix) stem = `${rules.prefix}${stem}`;
            if (rules.suffix) stem = `${stem}${rules.suffix}`;
            if (typeof seqStart === 'number' && Number.isFinite(seqStart)) {
              const numStr = String(seqStart + idx).padStart(seqPad, '0');
              stem = stem.includes('{n}') ? stem.replace(/\{n\}/g, numStr) : `${stem}${numStr}`;
            }

            // Rename rules must never inject separators/traversal into the
            // target name — renames stay inside the source directory.
            const safeStem = stem.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
            const newName = `${safeStem}${ext}`;
            const newPath = path.join(dir, newName);
            const key = path.resolve(newPath).toLowerCase();
            seenTargets.set(key, (seenTargets.get(key) ?? 0) + 1);
            preview.push({
              oldPath,
              newPath,
              oldName: path.basename(oldPath),
              newName,
              conflict: false,
            });
          });

          let conflictCount = 0;
          for (const item of preview) {
            const key = path.resolve(item.newPath).toLowerCase();
            const isSame = path.resolve(item.oldPath).toLowerCase() === key;
            const dupTarget = (seenTargets.get(key) ?? 0) > 1;
            const existsOutside = !isSame && !sourceSet.has(key) && fs.existsSync(item.newPath);
            const escapesDir =
              path.dirname(key) !== path.dirname(path.resolve(item.oldPath).toLowerCase());
            if (dupTarget || existsOutside || escapesDir || !item.newName.trim()) {
              item.conflict = true;
              conflictCount++;
            }
          }

          if (rules.dryRun !== false) {
            return {
              ok: true,
              message: `Previewed ${preview.length} file(s)${conflictCount ? ` (${conflictCount} conflict(s))` : ''}`,
              meta: { preview, conflictCount, dryRun: true },
            };
          }

          if (conflictCount > 0) {
            return {
              ok: false,
              error: `Cannot execute rename: ${conflictCount} name collision(s) detected. Resolve conflicts in preview first.`,
              meta: { preview, conflictCount },
            };
          }

          const toChange = preview.filter((p) => p.oldPath !== p.newPath);
          if (toChange.length === 0) {
            return { ok: true, message: 'All filenames already match the rule', meta: { preview, undoMap: [] } };
          }

          // Two-phase atomic rename via temp tokens to handle swaps safely
          const token = `__ob_tmp_${Date.now()}_`;
          const tempEntries: Array<{ oldPath: string; tmpPath: string; newPath: string }> = [];
          try {
            for (let i = 0; i < toChange.length; i++) {
              const item = toChange[i];
              const tmpPath = path.join(path.dirname(item.oldPath), `${token}${i}${path.extname(item.oldPath)}`);
              await fs.promises.rename(item.oldPath, tmpPath);
              tempEntries.push({ oldPath: item.oldPath, tmpPath, newPath: item.newPath });
            }
            for (const te of tempEntries) {
              await fs.promises.rename(te.tmpPath, te.newPath);
            }
          } catch (err) {
            // Rollback any moved files
            for (const te of tempEntries.reverse()) {
              try {
                if (fs.existsSync(te.tmpPath)) await fs.promises.rename(te.tmpPath, te.oldPath);
                else if (fs.existsSync(te.newPath)) await fs.promises.rename(te.newPath, te.oldPath);
              } catch { /* ignore */ }
            }
            return { ok: false, error: `Rename failed and rolled back: ${err instanceof Error ? err.message : String(err)}` };
          }

          const undoMap = toChange.map((c) => ({ from: c.newPath, to: c.oldPath }));
          return {
            ok: true,
            message: `Renamed ${toChange.length} file(s) atomically`,
            meta: { renamedCount: toChange.length, undoMap },
          };
        }

        case 'undo-rename': {
          const map = req.undoMap ?? [];
          if (map.length === 0) return { ok: false, error: 'No rename history to undo' };
          const token = `__ob_undo_${Date.now()}_`;
          const temps: Array<{ tmp: string; to: string }> = [];
          for (let i = 0; i < map.length; i++) {
            const { from, to } = map[i];
            if (!fs.existsSync(from)) continue;
            const tmp = path.join(path.dirname(from), `${token}${i}`);
            await fs.promises.rename(from, tmp);
            temps.push({ tmp, to });
          }
          for (const t of temps) await fs.promises.rename(t.tmp, t.to);
          return { ok: true, message: `Reverted ${temps.length} filename(s)` };
        }

        case 'find-duplicates': {
          if (!inputs[0] || !fs.existsSync(inputs[0])) {
            return { ok: false, error: 'Select a valid folder to scan' };
          }
          const minSize = Math.max(1, req.minSizeBytes ?? 1);
          return await runInQueue(ctx, 'Duplicate File Scan', inputs[0], inputs[0], 'SHA-256', async (report, signal) => {
            const files: string[] = [];
            for (const dir of inputs) {
              throwIfAborted(signal);
              try {
                const st = await fs.promises.stat(dir);
                if (st.isDirectory()) files.push(...(await walkFilesAsync(dir, true, { signal })));
                else files.push(dir);
              } catch (err) {
                if (signal.aborted) throw err;
                // ignore unreadable input
              }
            }
            report(20, `Grouped ${files.length} files by byte size...`);
            const bySize = new Map<number, string[]>();
            const fileStats = await mapLimit(files, SCAN_CONCURRENCY, async (f) => {
              try {
                const st = await fs.promises.stat(f);
                return { f, size: st.size };
              } catch {
                return null;
              }
            });
            throwIfAborted(signal);
            for (const item of fileStats) {
              if (!item || item.size < minSize) continue;
              const list = bySize.get(item.size) ?? [];
              list.push(item.f);
              bySize.set(item.size, list);
            }

            const candidates = Array.from(bySize.entries()).filter(([, list]) => list.length > 1);
            const groups: DuplicateGroup[] = [];
            let processed = 0;

            for (const [sizeBytes, list] of candidates) {
              throwIfAborted(signal);
              const byHash = new Map<string, string[]>();
              for (const f of list) {
                throwIfAborted(signal);
                try {
                  const hash = await hashFileStream(f, 'sha256');
                  const arr = byHash.get(hash) ?? [];
                  arr.push(f);
                  byHash.set(hash, arr);
                } catch { /* ignore */ }
              }
              for (const [hash, dupFiles] of byHash.entries()) {
                if (dupFiles.length > 1) {
                  groups.push({ hash, sizeBytes, files: dupFiles.sort() });
                }
              }
              processed++;
              if (processed % 5 === 0 || processed === candidates.length) {
                report(25 + Math.round((processed / Math.max(1, candidates.length)) * 70), `Hashed ${processed}/${candidates.length} size buckets`);
              }
            }

            groups.sort((a, b) => b.sizeBytes * (b.files.length - 1) - a.sizeBytes * (a.files.length - 1));
            const wastedBytes = groups.reduce((acc, g) => acc + g.sizeBytes * (g.files.length - 1), 0);
            const duplicateFilesCount = groups.reduce((acc, g) => acc + (g.files.length - 1), 0);

            return {
              ok: true,
              sizeBytes: wastedBytes,
              message: `Scanned ${files.length} files — found ${groups.length} duplicate group(s)`,
              meta: { groups, scannedCount: files.length, wastedBytes, duplicateFilesCount },
            };
          });
        }

        case 'delete-duplicates': {
          const targets = (req.deletePaths ?? inputs).filter((p) => fs.existsSync(p));
          if (targets.length === 0) return { ok: false, error: 'No existing files selected to remove' };
          let removed = 0;
          let freedBytes = 0;
          const errors: string[] = [];
          for (const target of targets) {
            try {
              const sz = fs.statSync(target).size;
              await shell.trashItem(target);
              removed++;
              freedBytes += sz;
            } catch (err) {
              errors.push(`${path.basename(target)}: ${err instanceof Error ? err.message : String(err)}`);
            }
          }
          return {
            ok: errors.length === 0,
            sizeBytes: freedBytes,
            message: `Moved ${removed} file(s) to Recycle Bin / Trash`,
            error: errors.length > 0 ? errors.slice(0, 3).join('; ') : undefined,
            meta: { removed, freedBytes, errors },
          };
        }

        case 'folder-size': {
          const root = inputs[0];
          if (!root || !fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
            return { ok: false, error: 'Select a valid folder to analyze' };
          }
          return await runInQueue(ctx, 'Analyze Disk Space', root, root, 'Worker Thread', async (report, signal) => {
            const { tree, extensions, truncated, scannedFiles } = await runDiskScanWorker<{
              tree: FolderSizeNode;
              extensions: Array<{ ext: string; bytes: number; count: number; percent: number }>;
              truncated: boolean;
              scannedFiles: number;
              scannedBytes: number;
            }>(
              {
                op: 'folder-size',
                rootDir: root,
                maxDepthTraverse: MAX_DEPTH_TRAVERSE,
                maxTreeDepth: MAX_TREE_DEPTH,
                maxFiles: MAX_FILES_SCAN,
              },
              signal,
              report,
            );
            report(
              100,
              `${root} · ${tree.fileCount.toLocaleString()} files (${formatScanBytes(tree.sizeBytes)})${truncated ? ' (limit)' : ''}`,
            );
            return {
              ok: true,
              sizeBytes: tree.sizeBytes,
              message: truncated
                ? `Analyzed ${tree.fileCount.toLocaleString()} files (stopped at safety limit — scan a subfolder for exact totals)`
                : `Analyzed ${tree.fileCount.toLocaleString()} files`,
              meta: { tree, extensions, truncated, scannedFiles },
            };
          });
        }

        case 'split-file': {
          const srcFile = inputs[0];
          if (!srcFile || !fs.existsSync(srcFile) || !fs.statSync(srcFile).isFile()) {
            return { ok: false, error: 'Select a valid file to split' };
          }
          const chunkMb = Math.max(1, req.splitSizeMb ?? 25);
          const chunkBytes = Math.round(chunkMb * 1024 * 1024);
          const outDir = req.outputDir || path.dirname(srcFile);
          fs.mkdirSync(outDir, { recursive: true });
          const baseName = path.basename(srcFile);
          const totalSize = fs.statSync(srcFile).size;

          return await runInQueue(ctx, `Split File (${chunkMb} MB chunks)`, baseName, srcFile, 'Node fs + SHA-256', async (report, signal) => {
            const fullHash = crypto.createHash('sha256');
            const parts: SplitManifest['parts'] = [];
            const outputPaths: string[] = [];

            const fd = fs.openSync(srcFile, 'r');
            const buf = Buffer.alloc(1024 * 1024); // 1 MB read buffer
            let partIndex = 1;
            let bytesReadTotal = 0;

            try {
              while (bytesReadTotal < totalSize) {
                const partName = `${baseName}.part${String(partIndex).padStart(3, '0')}`;
                const partPath = path.join(outDir, partName);
                const outFd = fs.openSync(partPath, 'w');
                const partHash = crypto.createHash('sha256');
                let partWritten = 0;

                try {
                  while (partWritten < chunkBytes && bytesReadTotal < totalSize) {
                    throwIfAborted(signal);
                    const toRead = Math.min(buf.length, chunkBytes - partWritten, totalSize - bytesReadTotal);
                    const n = fs.readSync(fd, buf, 0, toRead, bytesReadTotal);
                    if (n <= 0) break;
                    const slice = buf.subarray(0, n);
                    fs.writeSync(outFd, slice);
                    partHash.update(slice);
                    fullHash.update(slice);
                    partWritten += n;
                    bytesReadTotal += n;
                    // Yield between 1MB chunks so a multi-GB split never
                    // pins the main thread / freezes the window.
                    await yieldToEventLoop();
                  }
                } finally {
                  fs.closeSync(outFd);
                }

                parts.push({ name: partName, sizeBytes: partWritten, sha256: partHash.digest('hex') });
                outputPaths.push(partPath);
                partIndex++;
                report(Math.round((bytesReadTotal / Math.max(1, totalSize)) * 90), `Wrote ${partName}`);
              }
            } finally {
              fs.closeSync(fd);
            }

            const manifest: SplitManifest = {
              version: 1,
              originalName: baseName,
              originalSize: totalSize,
              originalSha256: fullHash.digest('hex'),
              chunkSizeBytes: chunkBytes,
              parts,
              createdAt: new Date().toISOString(),
            };
            const manifestPath = path.join(outDir, `${baseName}.manifest.json`);
            fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
            outputPaths.push(manifestPath);

            return {
              ok: true,
              outputPath: manifestPath,
              outputPaths,
              sizeBytes: totalSize,
              message: `Split into ${parts.length} chunk(s) + SHA-256 manifest`,
              meta: { manifest, manifestPath },
            };
          });
        }

        case 'join-file': {
          const input = inputs[0];
          if (!input || !fs.existsSync(input)) {
            return { ok: false, error: 'Select a .manifest.json or .part001 file' };
          }
          const dir = path.dirname(input);
          let partPaths: string[] = [];
          let targetName = 'rejoined.bin';
          let expectedSha256: string | null = null;

          if (input.toLowerCase().endsWith('.manifest.json')) {
            const manifest = JSON.parse(fs.readFileSync(input, 'utf8')) as SplitManifest;
            // Manifest fields are attacker-controlled JSON — confine to dir.
            targetName = path.basename(manifest.originalName || 'rejoined.bin');
            expectedSha256 = manifest.originalSha256;
            partPaths = manifest.parts.map((p) => path.join(dir, path.basename(p.name)));
          } else {
            const m = path.basename(input).match(/^(.*)\.part\d+$/i);
            if (!m) return { ok: false, error: 'Expected a .manifest.json or .part001 chunk file' };
            targetName = m[1];
            const prefix = `${targetName}.part`;
            partPaths = (await fs.promises.readdir(dir))
              .filter((n) => n.startsWith(prefix))
              .sort()
              .map((n) => path.join(dir, n));
            const manifestCandidate = path.join(dir, `${targetName}.manifest.json`);
            if (fs.existsSync(manifestCandidate)) {
              try {
                const mf = JSON.parse(fs.readFileSync(manifestCandidate, 'utf8')) as SplitManifest;
                expectedSha256 = mf.originalSha256;
              } catch { /* ignore */ }
            }
          }

          if (partPaths.length === 0) return { ok: false, error: 'No matching chunk parts found' };
          for (const pp of partPaths) {
            if (!fs.existsSync(pp)) return { ok: false, error: `Missing chunk file: ${path.basename(pp)}` };
          }

          const outPath = req.outputPath || path.join(req.outputDir || dir, targetName);
          let finalOut = outPath;
          if (partPaths.includes(outPath)) {
            finalOut = path.join(path.dirname(outPath), `rejoined_${targetName}`);
          }
          fs.mkdirSync(path.dirname(finalOut), { recursive: true });

          return await runInQueue(ctx, `Join ${partPaths.length} Parts`, path.basename(finalOut), input, 'Node fs + SHA-256', async (report, signal) => {
            const hash = crypto.createHash('sha256');
            const outStream = fs.createWriteStream(finalOut);
            let totalWritten = 0;

            for (let i = 0; i < partPaths.length; i++) {
              if (signal.aborted) {
                outStream.destroy();
                throwIfAborted(signal);
              }
              const pp = partPaths[i];
              report(Math.round(((i) / partPaths.length) * 90), `Appending ${path.basename(pp)}`);
              await new Promise<void>((resolve, reject) => {
                const rs = fs.createReadStream(pp);
                rs.on('data', (chunk) => {
                  hash.update(chunk);
                  totalWritten += chunk.length;
                });
                rs.on('end', resolve);
                rs.on('error', reject);
                rs.pipe(outStream, { end: false });
              });
            }
            await new Promise<void>((resolve, reject) => {
              outStream.end(() => resolve());
              outStream.on('error', reject);
            });

            const actualSha256 = hash.digest('hex');
            const verified = expectedSha256 ? actualSha256.toLowerCase() === expectedSha256.toLowerCase() : null;

            return {
              ok: verified !== false,
              outputPath: finalOut,
              sizeBytes: totalWritten,
              message: verified === true
                ? `Rejoined ${partPaths.length} parts — SHA-256 verified!`
                : verified === false
                  ? 'Rejoined file SHA-256 mismatch!'
                  : `Rejoined ${partPaths.length} parts (no manifest for hash check)`,
              error: verified === false ? `Expected SHA-256 ${expectedSha256}, got ${actualSha256}` : undefined,
              meta: { actualSha256, expectedSha256, verified, partsCount: partPaths.length },
            };
          });
        }

        case 'empty-folders': {
          const root = inputs[0];
          if (!root || !fs.existsSync(root)) return { ok: false, error: 'Select a valid folder' };
          return await runInQueue(ctx, 'Find Empty Folders', root, root, 'Worker Thread', async (_report, signal) => {
            const { emptyFolders } = await runDiskScanWorker<{ emptyFolders: string[] }>(
              {
                op: 'empty-folders',
                rootDir: root,
                maxDepth: MAX_DEPTH_TRAVERSE,
              },
              signal,
            );
            return {
              ok: true,
              message: `Found ${emptyFolders.length} empty folder(s)`,
              meta: { emptyFolders },
            };
          });
        }

        case 'checksum-tree': {
          const root = inputs[0];
          if (!root || !fs.existsSync(root)) return { ok: false, error: 'Select a valid folder' };
          const alg = req.algorithm ?? 'sha256';
          return await runInQueue(ctx, `Checksum Tree (${alg.toUpperCase()})`, root, root, alg.toUpperCase(), async (report, signal) => {
            const rootIsDir = (await fs.promises.stat(root)).isDirectory();
            const files = rootIsDir ? await walkFilesAsync(root, true, { signal }) : [root];
            const lines: string[] = [];
            for (let i = 0; i < files.length; i++) {
              throwIfAborted(signal);
              const f = files[i];
              const h = await hashFileStream(f, alg);
              const rel = path.relative(root, f).replace(/\\/g, '/') || path.basename(f);
              lines.push(`${h}  ${rel}`);
              if (i % 10 === 0) report(Math.round((i / Math.max(1, files.length)) * 95), `Hashed ${i}/${files.length}`);
            }
            let outPath: string | undefined;
            if (req.saveManifest !== false && rootIsDir) {
              outPath = path.join(root, `checksums.${alg}`);
              await fs.promises.writeFile(outPath, lines.join('\n') + '\n', 'utf8');
            }
            return {
              ok: true,
              outputPath: outPath,
              message: `Computed ${alg.toUpperCase()} for ${files.length} file(s)`,
              meta: { count: files.length, lines: lines.slice(0, 200), algorithm: alg },
            };
          });
        }

        case 'folder-sync': {
          const sourceDir = inputs[0];
          const targetDir = req.outputDir || inputs[1];
          const mode = req.syncMode === 'mirror' ? 'mirror' : 'one-way';
          if (!sourceDir || !fs.existsSync(sourceDir) || !fs.statSync(sourceDir).isDirectory()) {
            return { ok: false, error: 'Select a valid source folder' };
          }
          if (!targetDir) {
            return { ok: false, error: 'Select a target folder' };
          }
          if (path.resolve(sourceDir).toLowerCase() === path.resolve(targetDir).toLowerCase()) {
            return { ok: false, error: 'Source and target folders must be different' };
          }

          const plan = await computeSyncPlanAsync(sourceDir, targetDir, mode);
          if (req.dryRun !== false) {
            return {
              ok: true,
              sizeBytes: plan.transferBytes,
              message: `Sync preview (${mode}): ${plan.copyNew.length} new, ${plan.overwriteModified.length} modified, ${plan.deleteExtra.length} extra`,
              meta: { plan, dryRun: true },
            };
          }

          return await runInQueue(ctx, `Folder Sync (${mode})`, `${path.basename(sourceDir)} → ${path.basename(targetDir)}`, sourceDir, 'Node fs', async (report, signal) => {
            await fs.promises.mkdir(targetDir, { recursive: true });
            const toCopy = [...plan.copyNew, ...plan.overwriteModified];
            const totalOps = Math.max(1, toCopy.length + plan.deleteExtra.length);
            let done = 0;

            for (const item of toCopy) {
              throwIfAborted(signal);
              if (!item.sourcePath || !item.targetPath) continue;
              await fs.promises.mkdir(path.dirname(item.targetPath), { recursive: true });
              await fs.promises.copyFile(item.sourcePath, item.targetPath);
              try {
                const st = await fs.promises.stat(item.sourcePath);
                await fs.promises.utimes(item.targetPath, st.atime, st.mtime);
              } catch { /* ignore */ }
              done++;
              report(Math.round((done / totalOps) * 95), `Synced ${item.relPath}`);
            }

            let trashed = 0;
            if (mode === 'mirror') {
              for (const item of plan.deleteExtra) {
                throwIfAborted(signal);
                if (!item.targetPath || !fs.existsSync(item.targetPath)) continue;
                try {
                  await shell.trashItem(item.targetPath);
                  trashed++;
                } catch { /* ignore */ }
                done++;
                report(Math.round((done / totalOps) * 95), `Trashed ${item.relPath}`);
              }
            }

            return {
              ok: true,
              outputPath: targetDir,
              sizeBytes: plan.transferBytes,
              message: `Synced ${toCopy.length} file(s)${trashed ? `, moved ${trashed} extra to Trash` : ''}`,
              meta: { copied: toCopy.length, trashed, unchanged: plan.unchangedCount, mode },
            };
          });
        }

        default:
          return { ok: false, error: `Unsupported files operation: ${String(op)}` };
      }
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });
}
