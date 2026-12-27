import fs from 'node:fs';
import path from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import type { FolderSizeNode } from '../../shared/ipc-schema';

type WorkerRequest =
  | {
      op: 'folder-size';
      rootDir: string;
      maxDepthTraverse?: number;
      maxTreeDepth?: number;
      maxFiles?: number;
    }
  | {
      op: 'empty-folders';
      rootDir: string;
      maxDepth?: number;
    };

const SCAN_CONCURRENCY = 28;
const DEFAULT_MAX_DEPTH_TRAVERSE = 32;
const DEFAULT_MAX_TREE_DEPTH = 4;
const DEFAULT_MAX_FILES = 500_000;
const SCAN_REPORT_MS = 250;
const SCAN_YIELD_MS = 20;

let cancelled = false;

parentPort?.on('message', (msg: unknown) => {
  if (msg && typeof msg === 'object' && (msg as { type?: string }).type === 'cancel') {
    cancelled = true;
  }
});

function throwIfCancelled(): void {
  if (cancelled) {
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

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  for (let i = 0; i < items.length; i += limit) {
    const chunk = items.slice(i, i + limit);
    const results = await Promise.all(chunk.map((item) => fn(item)));
    for (let j = 0; j < results.length; j++) out[i + j] = results[j];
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
  files: Array<{ path: string; name: string; sizeBytes: number }>;
}

async function scanFolderSizeWorker(
  rootDir: string,
  maxDepthTraverse: number,
  maxTreeDepth: number,
  maxFiles: number,
) {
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
    throwIfCancelled();
    if (truncated) break;
    const batchStart = cursor;
    const batch = records.slice(cursor, cursor + SCAN_CONCURRENCY);
    cursor += batch.length;
    const batchBaseIndex = batchStart;

    await Promise.all(
      batch.map(async (rec, batchIdx) => {
        const recIndex = batchBaseIndex + batchIdx;
        if (truncated || cancelled) return;
        let entries: fs.Dirent[];
        try {
          entries = await fs.promises.readdir(rec.path, { withFileTypes: true });
        } catch {
          return;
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
              if (visited.has(key)) continue;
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
    if (now - lastReport >= SCAN_REPORT_MS) {
      lastReport = now;
      const pct = Math.min(90, Math.round((cursor / Math.max(1, records.length)) * 90));
      parentPort?.postMessage({
        type: 'progress',
        pct,
        sub: `Scanned ${scannedFiles.toLocaleString()} files (${formatScanBytes(scannedBytes)})...`,
      });
    }
    if (now - lastYield >= SCAN_YIELD_MS) {
      await yieldToEventLoop();
      lastYield = Date.now();
    }
  }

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

  const tree: FolderSizeNode = nodeByIndex.get(0) ?? {
    path: rootDir,
    name: path.basename(rootDir) || rootDir,
    sizeBytes: 0,
    fileCount: 0,
    isDir: true,
    children: [],
  };

  const extensions = Array.from(extMap.entries())
    .map(([ext, v]) => ({
      ext,
      bytes: v.bytes,
      count: v.count,
      percent: tree.sizeBytes > 0 ? Math.round((v.bytes / tree.sizeBytes) * 1000) / 10 : 0,
    }))
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, 20);

  return { tree, extensions, truncated, scannedFiles, scannedBytes };
}

async function findEmptyDirsWorker(rootDir: string, maxDepth: number): Promise<string[]> {
  const visited = new Set<string>();
  interface EmptyRec {
    path: string;
    depth: number;
    entryCount: number;
    unreadable: boolean;
  }
  const records: EmptyRec[] = [{ path: rootDir, depth: 0, entryCount: -1, unreadable: false }];
  try {
    const rootStat = await fs.promises.lstat(rootDir, { bigint: true });
    if (rootStat.ino !== 0n) visited.add(visitedKey(rootStat.dev, rootStat.ino));
  } catch {
    return [];
  }

  let cursor = 0;
  let lastYield = Date.now();
  while (cursor < records.length) {
    throwIfCancelled();
    const batch = records.slice(cursor, cursor + SCAN_CONCURRENCY);
    cursor += batch.length;
    await Promise.all(
      batch.map(async (rec) => {
        if (cancelled) return;
        let entries: fs.Dirent[];
        try {
          entries = await fs.promises.readdir(rec.path, { withFileTypes: true });
        } catch {
          rec.unreadable = true;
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
          if (!item || item.st.isSymbolicLink() || !item.st.isDirectory()) continue;
          if (rec.depth >= maxDepth) continue;
          const key = item.st.ino !== 0n ? visitedKey(item.st.dev, item.st.ino) : null;
          if (key) {
            if (visited.has(key)) continue;
            visited.add(key);
          }
          records.push({ path: item.full, depth: rec.depth + 1, entryCount: -1, unreadable: false });
        }
      }),
    );
    const now = Date.now();
    if (now - lastYield >= SCAN_YIELD_MS) {
      await yieldToEventLoop();
      lastYield = Date.now();
    }
  }
  return records.filter((r) => !r.unreadable && r.entryCount === 0).map((r) => r.path);
}

async function run(): Promise<void> {
  const req = workerData as WorkerRequest;
  if (!req || !req.rootDir) {
    throw new Error('Missing worker scan request');
  }
  if (req.op === 'folder-size') {
    const result = await scanFolderSizeWorker(
      req.rootDir,
      req.maxDepthTraverse ?? DEFAULT_MAX_DEPTH_TRAVERSE,
      req.maxTreeDepth ?? DEFAULT_MAX_TREE_DEPTH,
      req.maxFiles ?? DEFAULT_MAX_FILES,
    );
    parentPort?.postMessage({ type: 'done', result });
  } else if (req.op === 'empty-folders') {
    const emptyFolders = await findEmptyDirsWorker(req.rootDir, req.maxDepth ?? DEFAULT_MAX_DEPTH_TRAVERSE);
    parentPort?.postMessage({ type: 'done', result: { emptyFolders } });
  } else {
    throw new Error('Unsupported disk scan worker operation');
  }
}

run()
  .catch((err: unknown) => {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    parentPort?.postMessage({
      type: 'error',
      cancelled: isAbort,
      error: err instanceof Error ? err.message : String(err),
    });
  })
  .finally(() => {
    parentPort?.close();
  });
