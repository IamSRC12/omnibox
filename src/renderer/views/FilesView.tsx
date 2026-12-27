import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  ChevronRight,
  Copy,
  Edit3,
  Eye,
  EyeOff,
  File,
  FileCheck2,
  Folder,
  FolderArchive,
  FolderOpen,
  FolderSync,
  HardDrive,
  Loader2,
  PieChart,
  Plus,
  RefreshCw,
  Scissors,
  Search,
  ShieldCheck,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import type { ViewProps } from '../App';
import type {
  ArchiveRequest,
  DuplicateGroup,
  FolderSizeNode,
  OpResult,
  RenamePreviewItem,
} from '../../shared/ipc-schema';
import { formatBytes, getApi, hasElectronApi } from '../lib/api';

type FilesTab = 'archive' | 'rename' | 'duplicates' | 'disk' | 'split' | 'sync';

interface ArchiveEntry {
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

interface ExtBreakdown {
  ext: string;
  bytes: number;
  count: number;
  percent: number;
}

interface SyncDiffItem {
  relPath: string;
  sourcePath?: string;
  targetPath?: string;
  sizeBytes: number;
  reason?: string;
}

interface SyncPlan {
  sourceDir: string;
  targetDir: string;
  mode: 'one-way' | 'mirror';
  copyNew: SyncDiffItem[];
  overwriteModified: SyncDiffItem[];
  deleteExtra: SyncDiffItem[];
  unchangedCount: number;
  transferBytes: number;
}

const TABS: Array<{ id: FilesTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'archive', label: 'Archive Manager (ZIP/7Z/RAR)', icon: FolderArchive },
  { id: 'rename', label: 'Bulk Renamer', icon: Edit3 },
  { id: 'duplicates', label: 'Duplicate Finder', icon: Copy },
  { id: 'disk', label: 'Disk Space Analyzer', icon: PieChart },
  { id: 'split', label: 'File Splitter', icon: Scissors },
  { id: 'sync', label: 'Folder Sync', icon: FolderSync },
];

const COMPRESSION_LEVELS: Array<{ value: 0 | 1 | 3 | 5 | 7 | 9; label: string; desc: string }> = [
  { value: 0, label: 'Store', desc: 'No compression (fastest)' },
  { value: 1, label: 'Fastest', desc: 'Quick LZMA2 / Deflate' },
  { value: 3, label: 'Fast', desc: 'Balanced speed' },
  { value: 5, label: 'Normal', desc: 'Default optimal ratio' },
  { value: 7, label: 'Maximum', desc: 'High compression ratio' },
  { value: 9, label: 'Ultra', desc: 'LZMA2 · Max dictionary' },
];

function mapSubToolToTab(sub?: string): FilesTab | null {
  if (!sub) return null;
  const s = sub.toLowerCase();
  if (s.includes('rename') || s.includes('case') || s.includes('sequence') || s.includes('find-replace')) return 'rename';
  if (s.includes('dup')) return 'duplicates';
  if (s.includes('size') || s.includes('disk') || s.includes('empty')) return 'disk';
  if (s.includes('split') || s.includes('join')) return 'split';
  if (s.includes('sync')) return 'sync';
  return 'archive';
}

export const FilesView: React.FC<ViewProps> = ({ subTool, initialInput, queue }) => {
  const [tab, setTab] = useState<FilesTab>(() => mapSubToolToTab(subTool) ?? 'archive');
  const [busy, setBusy] = useState<boolean>(false);
  const [banner, setBanner] = useState<OpResult | null>(null);

  // Archive Manager State
  const [archivePath, setArchivePath] = useState<string>('');
  const [archiveEntries, setArchiveEntries] = useState<ArchiveEntry[]>([]);
  const [archiveMeta, setArchiveMeta] = useState<{ totalSize: number; totalPacked: number; fileCount: number; folderCount: number; archiveSize: number } | null>(null);
  const [selectedEntries, setSelectedEntries] = useState<Set<string>>(new Set());
  const [archiveSearch, setArchiveSearch] = useState<string>('');
  const [archivePassword, setArchivePassword] = useState<string>('');
  // Create Archive panel
  const [createInputs, setCreateInputs] = useState<string[]>([]);
  const [createOutput, setCreateOutput] = useState<string>('');
  const [createFormat, setCreateFormat] = useState<'7z' | 'zip' | 'tar' | 'gzip'>('7z');
  const [compLevelIdx, setCompLevelIdx] = useState<number>(5);
  const [useEncrypt, setUseEncrypt] = useState<boolean>(false);
  const [createPw, setCreatePw] = useState<string>('');
  const [createPwConfirm, setCreatePwConfirm] = useState<string>('');
  const [showPw, setShowPw] = useState<boolean>(false);
  const [encryptNames, setEncryptNames] = useState<boolean>(true);
  const [volumeMb, setVolumeMb] = useState<number>(0);

  // Bulk Renamer State
  const [renameInputs, setRenameInputs] = useState<string[]>([]);
  const [renameFind, setRenameFind] = useState<string>('');
  const [renameReplace, setRenameReplace] = useState<string>('');
  const [renameRegex, setRenameRegex] = useState<boolean>(false);
  const [renamePrefix, setRenamePrefix] = useState<string>('');
  const [renameSuffix, setRenameSuffix] = useState<string>('');
  const [renameCase, setRenameCase] = useState<'keep' | 'lower' | 'upper' | 'title' | 'kebab' | 'snake'>('keep');
  const [renameSeqOn, setRenameSeqOn] = useState<boolean>(false);
  const [renameSeqStart, setRenameSeqStart] = useState<number>(1);
  const [renameSeqPad, setRenameSeqPad] = useState<number>(3);
  const [renamePreview, setRenamePreview] = useState<RenamePreviewItem[]>([]);
  const [renameConflicts, setRenameConflicts] = useState<number>(0);
  const [undoMap, setUndoMap] = useState<Array<{ from: string; to: string }>>([]);

  // Duplicate Finder State
  const [dupDir, setDupDir] = useState<string>('');
  const [dupMinKb, setDupMinKb] = useState<number>(1);
  const [dupGroups, setDupGroups] = useState<DuplicateGroup[]>([]);
  const [dupStats, setDupStats] = useState<{ scanned: number; wasted: number; count: number } | null>(null);
  const [dupSelected, setDupSelected] = useState<Set<string>>(new Set());

  // Disk Analyzer State
  const [diskRoot, setDiskRoot] = useState<string>('');
  const [diskTree, setDiskTree] = useState<FolderSizeNode | null>(null);
  const [diskNodeStack, setDiskNodeStack] = useState<FolderSizeNode[]>([]);
  const [diskExts, setDiskExts] = useState<ExtBreakdown[]>([]);
  const [diskTruncated, setDiskTruncated] = useState<boolean>(false);

  // File Splitter & Joiner State
  const [splitFilePath, setSplitFilePath] = useState<string>('');
  const [splitChunkMb, setSplitChunkMb] = useState<number>(25);
  const [splitOutDir, setSplitOutDir] = useState<string>('');
  const [joinInputPath, setJoinInputPath] = useState<string>('');

  // Folder Sync State
  const [syncSrc, setSyncSrc] = useState<string>('');
  const [syncDst, setSyncDst] = useState<string>('');
  const [syncMode, setSyncMode] = useState<'one-way' | 'mirror'>('one-way');
  const [syncPlan, setSyncPlan] = useState<SyncPlan | null>(null);

  useEffect(() => {
    const mapped = mapSubToolToTab(subTool);
    if (mapped) setTab(mapped);
  }, [subTool]);

  useEffect(() => {
    if (initialInput && /\.(zip|7z|rar|tar|gz|bz2|xz|iso)$/i.test(initialInput)) {
      setArchivePath(initialInput);
      void loadArchive(initialInput);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialInput]);

  const callFiles = async (payload: Record<string, unknown>): Promise<OpResult> => {
    if (!hasElectronApi()) return { ok: false, error: 'Electron bridge unavailable' };
    try {
      return await getApi().files.run(payload as unknown as ArchiveRequest);
    } catch (err) {
      // IPC rejections (main-process crash/handler throw) become a clean
      // banner result instead of an unhandled promise rejection.
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  };

  const toBannerError = (err: unknown): OpResult => ({
    ok: false,
    error: err instanceof Error ? err.message : String(err),
  });

  // Archive helpers
  const loadArchive = async (target: string, pw?: string) => {
    setBusy(true);
    setBanner(null);
    try {
      const res = await callFiles({ operation: 'list', inputPaths: [target], password: pw ?? archivePassword });
      if (res.ok && res.meta) {
        const entries = (res.meta.entries as ArchiveEntry[]) ?? [];
        setArchiveEntries(entries);
        setSelectedEntries(new Set(entries.map((e) => e.path)));
        setArchiveMeta({
          totalSize: Number(res.meta.totalSize ?? 0),
          totalPacked: Number(res.meta.totalPacked ?? 0),
          fileCount: Number(res.meta.fileCount ?? 0),
          folderCount: Number(res.meta.folderCount ?? 0),
          archiveSize: Number(res.meta.archiveSize ?? 0),
        });
      } else {
        setBanner(res);
      }
    } catch (err) {
      setBanner(toBannerError(err));
    } finally {
      setBusy(false);
    }
  };

  const openArchive = async () => {
    if (!hasElectronApi()) return;
    const p = await getApi().dialog.openFile({
      title: 'Open Archive',
      filters: [{ name: 'Archives', extensions: ['zip', '7z', 'rar', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'iso'] }],
    });
    if (p) {
      setArchivePath(p);
      await loadArchive(p);
    }
  };

  const extractArchive = async (onlySelected: boolean) => {
    if (!archivePath || !hasElectronApi()) return;
    const outDir = await getApi().dialog.openFolder({ title: 'Extract Archive To...' });
    if (!outDir) return;
    setBusy(true);
    setBanner(null);
    try {
      const res = await callFiles({
        operation: 'extract',
        inputPaths: [archivePath],
        outputDir: outDir,
        password: archivePassword || undefined,
        selectedEntries: onlySelected ? Array.from(selectedEntries) : undefined,
      });
      setBanner(res);
    } catch (err) {
      setBanner(toBannerError(err));
    } finally {
      setBusy(false);
    }
  };

  const testArchive = async () => {
    if (!archivePath) return;
    setBusy(true);
    setBanner(null);
    try {
      const res = await callFiles({ operation: 'test', inputPaths: [archivePath], password: archivePassword || undefined });
      setBanner(res);
    } catch (err) {
      setBanner(toBannerError(err));
    } finally {
      setBusy(false);
    }
  };

  const createArchive = async () => {
    if (createInputs.length === 0) {
      setBanner({ ok: false, error: 'Add files or folders first to create an archive.' });
      return;
    }
    if (useEncrypt && createPw !== createPwConfirm) {
      setBanner({ ok: false, error: 'Password confirmation does not match.' });
      return;
    }
    setBusy(true);
    setBanner(null);
    try {
      const level = COMPRESSION_LEVELS[compLevelIdx].value;
      const res = await callFiles({
        operation: 'create',
        inputPaths: createInputs,
        outputPath: createOutput || undefined,
        format: createFormat,
        compressionLevel: level,
        password: useEncrypt && createPw ? createPw : undefined,
        encryptFileNames: useEncrypt && createFormat === '7z' && encryptNames,
        volumeSizeMb: volumeMb > 0 ? volumeMb : undefined,
      });
      setBanner(res);
      if (res.ok && res.outputPath && volumeMb === 0) {
        setArchivePath(res.outputPath);
        await loadArchive(res.outputPath, useEncrypt ? createPw : undefined);
      }
    } catch (err) {
      setBanner(toBannerError(err));
    } finally {
      setBusy(false);
    }
  };

  const filteredEntries = useMemo(() => {
    const q = archiveSearch.trim().toLowerCase();
    if (!q) return archiveEntries;
    return archiveEntries.filter((e) => e.path.toLowerCase().includes(q));
  }, [archiveEntries, archiveSearch]);

  // Bulk Rename live preview
  const runRenamePreview = async (dryRun: boolean) => {
    if (renameInputs.length === 0) return;
    if (!dryRun) setBusy(true);
    try {
      const res = await callFiles({
        operation: 'bulk-rename',
        inputPaths: renameInputs,
        renameRules: {
          find: renameFind || undefined,
          replace: renameReplace,
          useRegex: renameRegex,
          prefix: renamePrefix || undefined,
          suffix: renameSuffix || undefined,
          caseMode: renameCase,
          sequenceStart: renameSeqOn ? renameSeqStart : undefined,
          sequencePad: renameSeqPad,
          dryRun,
        },
      });
      if (dryRun) {
        if (res.ok && res.meta) {
          setRenamePreview((res.meta.preview as RenamePreviewItem[]) ?? []);
          setRenameConflicts(Number(res.meta.conflictCount ?? 0));
        } else {
          setBanner(res);
        }
      } else {
        setBanner(res);
        if (res.ok && res.meta?.undoMap) {
          setUndoMap(res.meta.undoMap as Array<{ from: string; to: string }>);
          setRenamePreview([]);
        }
      }
    } catch (err) {
      if (!dryRun) setBanner(toBannerError(err));
    } finally {
      if (!dryRun) setBusy(false);
    }
  };

  useEffect(() => {
    if (tab !== 'rename' || renameInputs.length === 0) return;
    const t = setTimeout(() => {
      void runRenamePreview(true);
    }, 180);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, renameInputs, renameFind, renameReplace, renameRegex, renamePrefix, renameSuffix, renameCase, renameSeqOn, renameSeqStart, renameSeqPad]);

  const undoRename = async () => {
    if (undoMap.length === 0) return;
    setBusy(true);
    try {
      const res = await callFiles({ operation: 'undo-rename', inputPaths: [], undoMap });
      setBanner(res);
      if (res.ok) setUndoMap([]);
    } catch (err) {
      setBanner(toBannerError(err));
    } finally {
      setBusy(false);
    }
  };

  // Duplicate scan
  const scanDuplicates = async () => {
    if (!dupDir) return;
    setBusy(true);
    setBanner(null);
    try {
      const res = await callFiles({
        operation: 'find-duplicates',
        inputPaths: [dupDir],
        minSizeBytes: Math.max(1, dupMinKb * 1024),
      });
      if (res.ok && res.meta) {
        const groups = (res.meta.groups as DuplicateGroup[]) ?? [];
        setDupGroups(groups);
        setDupStats({
          scanned: Number(res.meta.scannedCount ?? 0),
          wasted: Number(res.meta.wastedBytes ?? 0),
          count: Number(res.meta.duplicateFilesCount ?? 0),
        });
        setDupSelected(new Set());
      } else {
        setBanner(res);
      }
    } catch (err) {
      setBanner(toBannerError(err));
    } finally {
      setBusy(false);
    }
  };

  const selectAllExtraDuplicates = () => {
    const next = new Set<string>();
    for (const g of dupGroups) {
      // Keep index 0, mark remaining duplicates
      g.files.slice(1).forEach((f) => next.add(f));
    }
    setDupSelected(next);
  };

  const trashSelectedDuplicates = async () => {
    if (dupSelected.size === 0) return;
    setBusy(true);
    try {
      const res = await callFiles({
        operation: 'delete-duplicates',
        inputPaths: [],
        deletePaths: Array.from(dupSelected),
      });
      setBanner(res);
      if (res.ok) {
        await scanDuplicates();
      }
    } catch (err) {
      setBanner(toBannerError(err));
    } finally {
      setBusy(false);
    }
  };

  // Disk analyzer
  const analyzeDisk = async (targetDir?: string) => {
    const root = targetDir ?? diskRoot;
    if (!root) return;
    setBusy(true);
    setBanner(null);
    setDiskTruncated(false);
    try {
      const res = await callFiles({ operation: 'folder-size', inputPaths: [root] });
      if (res.ok && res.meta) {
        const tree = res.meta.tree as FolderSizeNode;
        setDiskTree(tree);
        setDiskNodeStack([tree]);
        setDiskExts((res.meta.extensions as ExtBreakdown[]) ?? []);
        setDiskTruncated(Boolean(res.meta.truncated));
      } else {
        setBanner(res);
      }
    } catch (err) {
      setBanner(toBannerError(err));
    } finally {
      setBusy(false);
    }
  };

  const activeDiskNode = diskNodeStack[diskNodeStack.length - 1] ?? diskTree;

  // Live queue job for the running disk scan (progress subtitle + Cancel).
  const activeDiskJob =
    queue?.jobs.find(
      (j) => j.title === 'Analyze Disk Space' && (j.status === 'running' || j.status === 'pending'),
    ) ?? null;

  const cancelDiskAnalysis = async () => {
    if (!activeDiskJob || !hasElectronApi()) return;
    try {
      await getApi().queue.cancel(activeDiskJob.id);
    } catch {
      // Job may have just finished; the pending IPC result clears `busy`.
    }
  };

  // Folder Sync
  const runSync = async (dryRun: boolean) => {
    if (!syncSrc || !syncDst) {
      setBanner({ ok: false, error: 'Select both source and target folders.' });
      return;
    }
    setBusy(true);
    setBanner(null);
    try {
      const res = await callFiles({
        operation: 'folder-sync',
        inputPaths: [syncSrc],
        outputDir: syncDst,
        syncMode,
        dryRun,
      });
      if (dryRun) {
        if (res.ok && res.meta?.plan) {
          setSyncPlan(res.meta.plan as SyncPlan);
        } else {
          setBanner(res);
        }
      } else {
        setBanner(res);
        if (res.ok) {
          const refreshed = await callFiles({ operation: 'folder-sync', inputPaths: [syncSrc], outputDir: syncDst, syncMode, dryRun: true });
          if (refreshed.ok && refreshed.meta?.plan) setSyncPlan(refreshed.meta.plan as SyncPlan);
        }
      }
    } catch (err) {
      setBanner(toBannerError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="h-full flex flex-col overflow-hidden bg-canvas">
      {/* Top Tab Bar (faithful to 09_Archive_and_Files.png) */}
      <div className="shrink-0 px-4 pt-3 pb-2 border-b border-border bg-surface">
        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
          {TABS.map((t) => {
            const Icon = t.icon;
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  setTab(t.id);
                  setBanner(null);
                }}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-colors shrink-0 ${
                  active
                    ? 'bg-primary text-white shadow-sm'
                    : 'text-muted hover:text-ink hover:bg-hover border border-transparent'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {t.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Feedback Banner */}
      {banner && (
        <div
          className={`shrink-0 mx-4 mt-3 px-3.5 py-2 rounded-lg border text-xs flex items-center justify-between gap-3 ${
            banner.ok ? 'bg-success/10 border-success/30 text-ink' : 'bg-danger/10 border-danger/30 text-ink'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            {banner.ok ? (
              <CheckCircle2 className="w-4 h-4 text-success shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-danger shrink-0" />
            )}
            <span className="truncate">{banner.ok ? banner.message : banner.error}</span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {banner.ok && banner.outputPath && (
              <button
                type="button"
                onClick={() => hasElectronApi() && getApi().shell.showItemInFolder(banner.outputPath!)}
                className="ob-btn-ghost px-2 py-0.5 text-[11px]"
              >
                Reveal
              </button>
            )}
            <button type="button" onClick={() => setBanner(null)} className="text-subtle hover:text-ink">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
        {/* ── TAB 1: Archive Manager ────────────────────────────────────── */}
        {tab === 'archive' && (
          <>
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              {/* Left: Archive Explorer */}
              <section className="lg:col-span-7 ob-card flex flex-col overflow-hidden">
                <div className="px-4 py-3 border-b border-border flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <h2 className="text-sm font-semibold text-ink truncate">
                      Archive Explorer{archivePath ? ` — ${archivePath.split(/[\\/]/).pop()}` : ''}
                    </h2>
                    <div className="text-[11px] text-subtle mt-0.5">
                      {archiveMeta
                        ? `${formatBytes(archiveMeta.archiveSize)} · ${archiveMeta.fileCount} Files, ${archiveMeta.folderCount} Folders`
                        : 'Open a ZIP, 7Z, RAR, TAR, GZ, or ISO archive via 7-Zip engine'}
                    </div>
                  </div>
                  <button type="button" onClick={openArchive} className="ob-btn-ghost px-2.5 py-1.5 text-xs flex items-center gap-1.5 shrink-0">
                    <FolderOpen className="w-3.5 h-3.5" /> Open Archive
                  </button>
                </div>

                {/* Explorer Toolbar */}
                <div className="px-4 py-2 border-b border-border flex items-center gap-2 flex-wrap bg-elevated/40">
                  <button
                    type="button"
                    disabled={!archivePath || busy}
                    onClick={() => extractArchive(selectedEntries.size > 0 && selectedEntries.size < archiveEntries.length)}
                    className="ob-btn-ghost px-2.5 py-1 text-[11px] flex items-center gap-1 disabled:opacity-40"
                  >
                    <FolderOpen className="w-3 h-3" /> Extract To...
                  </button>
                  <button
                    type="button"
                    disabled={!archivePath || busy}
                    onClick={testArchive}
                    className="ob-btn-ghost px-2.5 py-1 text-[11px] flex items-center gap-1 disabled:opacity-40"
                  >
                    <ShieldCheck className="w-3 h-3" /> Test Archive
                  </button>
                  <button
                    type="button"
                    disabled={!archivePath}
                    onClick={() => {
                      setArchivePath('');
                      setArchiveEntries([]);
                      setArchiveMeta(null);
                      setSelectedEntries(new Set());
                    }}
                    className="ob-btn-ghost px-2.5 py-1 text-[11px] flex items-center gap-1 disabled:opacity-40"
                  >
                    <Trash2 className="w-3 h-3" /> Close
                  </button>
                  <div className="relative flex-1 min-w-[160px]">
                    <Search className="w-3 h-3 text-subtle absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={archiveSearch}
                      onChange={(e) => setArchiveSearch(e.target.value)}
                      placeholder="Search files in archive..."
                      className="ob-input w-full pl-7 pr-2 py-1 text-[11px]"
                    />
                  </div>
                </div>

                {/* Optional decrypt password bar when archive has encrypted entries */}
                {archiveEntries.some((e) => e.encrypted) && (
                  <div className="px-4 py-1.5 bg-warning/10 border-b border-warning/30 flex items-center gap-2 text-[11px]">
                    <span className="text-warning font-medium">Encrypted archive:</span>
                    <input
                      type="password"
                      value={archivePassword}
                      onChange={(e) => setArchivePassword(e.target.value)}
                      placeholder="Enter password to extract/test"
                      className="ob-input px-2 py-0.5 text-[11px] flex-1 max-w-[200px]"
                    />
                  </div>
                )}

                {/* Archive Table */}
                <div className="flex-1 overflow-auto min-h-[260px] max-h-[380px]">
                  {archiveEntries.length === 0 ? (
                    <div className="h-full flex flex-col items-center justify-center py-12 text-center px-6">
                      <Archive className="w-9 h-9 text-subtle mb-2" />
                      <div className="text-xs font-medium text-ink">No archive opened</div>
                      <div className="text-[11px] text-subtle mt-1">Click &ldquo;Open Archive&rdquo; to inspect, test CRC, or extract selectively.</div>
                    </div>
                  ) : (
                    <table className="w-full text-left border-collapse text-xs">
                      <thead className="sticky top-0 bg-surface border-b border-border text-[11px] text-subtle">
                        <tr>
                          <th className="py-2 pl-3 pr-2 w-7">
                            <input
                              type="checkbox"
                              checked={selectedEntries.size === archiveEntries.length && archiveEntries.length > 0}
                              onChange={(e) => {
                                if (e.target.checked) setSelectedEntries(new Set(archiveEntries.map((x) => x.path)));
                                else setSelectedEntries(new Set());
                              }}
                            />
                          </th>
                          <th className="py-2 px-2">Name</th>
                          <th className="py-2 px-2 text-right">Original</th>
                          <th className="py-2 px-2 text-right">Packed</th>
                          <th className="py-2 px-2 text-right">Ratio</th>
                          <th className="py-2 pr-3 pl-2 text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border/60">
                        {filteredEntries.map((entry) => {
                          const checked = selectedEntries.has(entry.path);
                          return (
                            <tr key={entry.path} className="hover:bg-hover/60 transition-colors">
                              <td className="py-1.5 pl-3 pr-2">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={(e) => {
                                    setSelectedEntries((prev) => {
                                      const next = new Set(prev);
                                      if (e.target.checked) next.add(entry.path);
                                      else next.delete(entry.path);
                                      return next;
                                    });
                                  }}
                                />
                              </td>
                              <td className="py-1.5 px-2 max-w-[260px]">
                                <div className="flex items-center gap-1.5 truncate">
                                  {entry.isDir ? (
                                    <Folder className="w-3.5 h-3.5 text-warning shrink-0" />
                                  ) : (
                                    <File className="w-3.5 h-3.5 text-muted shrink-0" />
                                  )}
                                  <span className="truncate text-ink" title={entry.path}>{entry.path}</span>
                                </div>
                              </td>
                              <td className="py-1.5 px-2 text-right font-mono text-[11px] text-muted">{entry.isDir ? '—' : formatBytes(entry.sizeBytes)}</td>
                              <td className="py-1.5 px-2 text-right font-mono text-[11px] text-muted">{entry.isDir ? '—' : formatBytes(entry.packedBytes)}</td>
                              <td className="py-1.5 px-2 text-right font-mono text-[11px] text-subtle">{entry.isDir ? '—' : `${entry.ratio}%`}</td>
                              <td className="py-1.5 pr-3 pl-2 text-right">
                                <button
                                  type="button"
                                  onClick={async () => {
                                    if (!hasElectronApi()) return;
                                    setBusy(true);
                                    setBanner(null);
                                    try {
                                      const dir = await getApi().dialog.openFolder({ title: `Extract ${entry.name} to...` });
                                      if (!dir) return;
                                      const res = await callFiles({
                                        operation: 'extract',
                                        inputPaths: [archivePath],
                                        outputDir: dir,
                                        password: archivePassword || undefined,
                                        selectedEntries: [entry.path],
                                      });
                                      setBanner(res);
                                    } catch (err) {
                                      setBanner(toBannerError(err));
                                    } finally {
                                      setBusy(false);
                                    }
                                  }}
                                  className="px-2 py-0.5 rounded bg-elevated border border-border hover:border-primary text-[10.5px] text-ink"
                                >
                                  Extract
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  )}
                </div>

                <div className="px-4 py-2 border-t border-border text-[11px] text-subtle flex items-center justify-between">
                  <span>
                    {selectedEntries.size} items selected
                    {archiveMeta ? ` · ${formatBytes(archiveMeta.totalSize)} uncompressed (${formatBytes(archiveMeta.totalPacked)} compressed)` : ''}
                  </span>
                  {busy && <Loader2 className="w-3.5 h-3.5 animate-spin text-primary" />}
                </div>
              </section>

              {/* Right: Create / Compress Archive */}
              <section className="lg:col-span-5 ob-card p-4 flex flex-col gap-3.5">
                <h2 className="text-sm font-semibold text-ink flex items-center gap-2">
                  <Archive className="w-4 h-4 text-primary" />
                  Create / Compress Archive
                </h2>

                {/* Source Files */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-muted">Source Items ({createInputs.length})</span>
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        onClick={async () => {
                          if (!hasElectronApi()) return;
                          const picked = await getApi().dialog.openFiles({ title: 'Add Files to Archive' });
                          if (picked.length > 0) setCreateInputs((p) => Array.from(new Set([...p, ...picked])));
                        }}
                        className="text-primary hover:underline flex items-center gap-0.5"
                      >
                        <Plus className="w-3 h-3" /> Files
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          if (!hasElectronApi()) return;
                          const dir = await getApi().dialog.openFolder({ title: 'Add Folder to Archive' });
                          if (dir) setCreateInputs((p) => Array.from(new Set([...p, dir])));
                        }}
                        className="text-primary hover:underline flex items-center gap-0.5"
                      >
                        <Plus className="w-3 h-3" /> Folder
                      </button>
                    </div>
                  </div>
                  {createInputs.length > 0 && (
                    <div className="flex flex-wrap gap-1 max-h-20 overflow-y-auto p-1.5 rounded-lg bg-canvas border border-border">
                      {createInputs.map((item) => (
                        <span key={item} className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-elevated text-[10.5px] text-ink max-w-[180px]">
                          <span className="truncate">{item.split(/[\\/]/).pop()}</span>
                          <button type="button" onClick={() => setCreateInputs((p) => p.filter((x) => x !== item))} className="text-subtle hover:text-danger">
                            <X className="w-2.5 h-2.5" />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {/* Output Path */}
                <div className="space-y-1">
                  <label className="text-[11px] text-muted">Output Path (optional)</label>
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={createOutput}
                      onChange={(e) => setCreateOutput(e.target.value)}
                      placeholder="Auto-saved beside source file..."
                      className="ob-input flex-1 px-2.5 py-1.5 text-xs font-mono"
                    />
                    <button
                      type="button"
                      onClick={async () => {
                        if (!hasElectronApi()) return;
                        const ext = createFormat === 'gzip' ? 'tar.gz' : createFormat;
                        const p = await getApi().dialog.saveFile({
                          title: 'Save Archive As',
                          defaultPath: `archive.${ext}`,
                        });
                        if (p) setCreateOutput(p);
                      }}
                      className="ob-btn-ghost px-2.5 py-1.5 text-xs shrink-0"
                    >
                      Browse...
                    </button>
                  </div>
                </div>

                {/* Archive Format Segmented */}
                <div className="space-y-1">
                  <label className="text-[11px] text-muted">Archive Format</label>
                  <div className="grid grid-cols-4 bg-canvas border border-border rounded-lg p-0.5">
                    {(['7z', 'zip', 'tar', 'gzip'] as const).map((fmt) => (
                      <button
                        key={fmt}
                        type="button"
                        onClick={() => setCreateFormat(fmt)}
                        className={`py-1.5 rounded-md text-[11px] font-semibold uppercase transition-colors ${
                          createFormat === fmt ? 'bg-primary text-white' : 'text-muted hover:text-ink'
                        }`}
                      >
                        {fmt === 'gzip' ? 'TAR.GZ' : fmt.toUpperCase()}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Compression Level Slider */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-ink font-medium">Compression Level: {COMPRESSION_LEVELS[compLevelIdx].label}</span>
                    <span className="text-subtle">mx={COMPRESSION_LEVELS[compLevelIdx].value}</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={COMPRESSION_LEVELS.length - 1}
                    step={1}
                    value={compLevelIdx}
                    onChange={(e) => setCompLevelIdx(Number(e.target.value))}
                    className="w-full"
                  />
                  <div className="flex justify-between text-[9.5px] text-subtle">
                    <span>Store</span>
                    <span>Fast</span>
                    <span>Normal</span>
                    <span>Max</span>
                    <span>Ultra</span>
                  </div>
                  <div className="text-[10.5px] text-subtle">
                    {createFormat === '7z' ? 'Method: LZMA2' : createFormat === 'zip' ? 'Method: Deflate' : 'Method: GNU TAR'} · {COMPRESSION_LEVELS[compLevelIdx].desc}
                  </div>
                </div>

                {/* AES-256 Encryption */}
                <div className="space-y-2 pt-1 border-t border-border">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-ink">AES-256 Password Protect</span>
                    <button
                      type="button"
                      onClick={() => setUseEncrypt((v) => !v)}
                      className={`w-9 h-5 rounded-full transition-colors p-0.5 ${useEncrypt ? 'bg-accent' : 'bg-elevated border border-border'}`}
                    >
                      <div className={`w-4 h-4 rounded-full bg-white transition-transform ${useEncrypt ? 'translate-x-4' : ''}`} />
                    </button>
                  </div>
                  {useEncrypt && (
                    <div className="space-y-2">
                      <div className="grid grid-cols-2 gap-2">
                        <div className="relative">
                          <input
                            type={showPw ? 'text' : 'password'}
                            value={createPw}
                            onChange={(e) => setCreatePw(e.target.value)}
                            placeholder="Password"
                            className="ob-input w-full px-2.5 pr-7 py-1.5 text-xs"
                          />
                          <button type="button" onClick={() => setShowPw((v) => !v)} className="absolute right-2 top-1/2 -translate-y-1/2 text-subtle">
                            {showPw ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                          </button>
                        </div>
                        <input
                          type={showPw ? 'text' : 'password'}
                          value={createPwConfirm}
                          onChange={(e) => setCreatePwConfirm(e.target.value)}
                          placeholder="Confirm password"
                          className="ob-input w-full px-2.5 py-1.5 text-xs"
                        />
                      </div>
                      {createFormat === '7z' && (
                        <label className="flex items-center gap-1.5 text-[11px] text-muted cursor-pointer">
                          <input type="checkbox" checked={encryptNames} onChange={(e) => setEncryptNames(e.target.checked)} />
                          Encrypt file names (-mhe=on)
                        </label>
                      )}
                    </div>
                  )}
                </div>

                {/* Split into Volumes */}
                <div className="space-y-1">
                  <label className="text-[11px] text-muted">Split into Volumes</label>
                  <select value={volumeMb} onChange={(e) => setVolumeMb(Number(e.target.value))} className="ob-input w-full px-2.5 py-1.5 text-xs">
                    <option value={0}>None (Single archive file)</option>
                    <option value={10}>10 MB volumes</option>
                    <option value={25}>25 MB volumes</option>
                    <option value={50}>50 MB volumes</option>
                    <option value={100}>100 MB volumes</option>
                    <option value={500}>500 MB volumes</option>
                    <option value={1024}>1 GB volumes</option>
                    <option value={4096}>4 GB volumes (FAT32 safe)</option>
                  </select>
                </div>

                <div className="flex items-center justify-end gap-2 mt-auto pt-2">
                  <button
                    type="button"
                    disabled={!archivePath || busy}
                    onClick={() => extractArchive(false)}
                    className="ob-btn-accent px-3.5 py-2 text-xs flex items-center gap-1.5 disabled:opacity-40"
                  >
                    <FolderOpen className="w-3.5 h-3.5" /> Extract All
                  </button>
                  <button
                    type="button"
                    disabled={busy || createInputs.length === 0}
                    onClick={createArchive}
                    className="ob-btn-primary px-4 py-2 text-xs font-medium flex items-center gap-1.5"
                  >
                    {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Archive className="w-3.5 h-3.5" />}
                    Create Archive
                  </button>
                </div>
              </section>
            </div>

            {/* Bottom Quick Preview Strip (matching 09_Archive_and_Files.png) */}
            <div className="ob-card px-4 py-3 flex items-center justify-between gap-4">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-ink">Quick Preview: Bulk Renamer</div>
                <div className="text-[11px] text-subtle font-mono truncate mt-0.5">
                  Rule: regex find/replace + sequence numbering • Atomic two-phase rename with collision detection &amp; undo map
                </div>
              </div>
              <button type="button" onClick={() => setTab('rename')} className="ob-btn-primary px-3 py-1.5 text-xs shrink-0">
                Open Bulk Renamer Studio
              </button>
            </div>
          </>
        )}

        {/* ── TAB 2: Bulk Renamer ───────────────────────────────────────── */}
        {tab === 'rename' && (
          <div className="space-y-4">
            <div className="ob-card p-4 space-y-3">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-ink">Bulk File Renamer (Regex + Live Dry-Run)</h2>
                  <p className="text-[11px] text-subtle">Atomic two-phase rename with instant collision detection and undo support.</p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={async () => {
                      if (!hasElectronApi()) return;
                      const picked = await getApi().dialog.openFiles({ title: 'Select Files to Rename' });
                      if (picked.length > 0) setRenameInputs(picked);
                    }}
                    className="ob-btn-ghost px-2.5 py-1.5 text-xs flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add Files
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      if (!hasElectronApi()) return;
                      const dir = await getApi().dialog.openFolder({ title: 'Select Folder to Rename Files In' });
                      if (dir) setRenameInputs([dir]);
                    }}
                    className="ob-btn-ghost px-2.5 py-1.5 text-xs flex items-center gap-1"
                  >
                    <FolderOpen className="w-3.5 h-3.5" /> Pick Folder
                  </button>
                  {undoMap.length > 0 && (
                    <button type="button" disabled={busy} onClick={undoRename} className="ob-btn-ghost px-2.5 py-1.5 text-xs flex items-center gap-1 text-warning">
                      <Undo2 className="w-3.5 h-3.5" /> Undo ({undoMap.length})
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busy || renamePreview.length === 0 || renameConflicts > 0}
                    onClick={() => runRenamePreview(false)}
                    className="ob-btn-primary px-3.5 py-1.5 text-xs font-medium"
                  >
                    Apply Rename
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                <div>
                  <label className="text-[11px] text-muted flex items-center justify-between">
                    <span>Find</span>
                    <label className="inline-flex items-center gap-1 cursor-pointer">
                      <input type="checkbox" checked={renameRegex} onChange={(e) => setRenameRegex(e.target.checked)} />
                      Regex
                    </label>
                  </label>
                  <input type="text" value={renameFind} onChange={(e) => setRenameFind(e.target.value)} placeholder={renameRegex ? 'IMG_(\\d+)' : 'old text'} className="ob-input w-full px-2.5 py-1.5 text-xs font-mono mt-1" />
                </div>
                <div>
                  <label className="text-[11px] text-muted">Replace With</label>
                  <input type="text" value={renameReplace} onChange={(e) => setRenameReplace(e.target.value)} placeholder={renameRegex ? 'Trip_$1' : 'new text'} className="ob-input w-full px-2.5 py-1.5 text-xs font-mono mt-1" />
                </div>
                <div>
                  <label className="text-[11px] text-muted">Prefix / Suffix</label>
                  <div className="grid grid-cols-2 gap-1.5 mt-1">
                    <input type="text" value={renamePrefix} onChange={(e) => setRenamePrefix(e.target.value)} placeholder="Prefix" className="ob-input px-2 py-1.5 text-xs font-mono" />
                    <input type="text" value={renameSuffix} onChange={(e) => setRenameSuffix(e.target.value)} placeholder="Suffix" className="ob-input px-2 py-1.5 text-xs font-mono" />
                  </div>
                </div>
                <div>
                  <label className="text-[11px] text-muted">Case Mode</label>
                  <select value={renameCase} onChange={(e) => setRenameCase(e.target.value as typeof renameCase)} className="ob-input w-full px-2.5 py-1.5 text-xs mt-1">
                    <option value="keep">Keep Original</option>
                    <option value="lower">lowercase</option>
                    <option value="upper">UPPERCASE</option>
                    <option value="title">Title Case</option>
                    <option value="kebab">kebab-case</option>
                    <option value="snake">snake_case</option>
                  </select>
                </div>
              </div>

              <div className="flex items-center gap-4 text-xs pt-1">
                <label className="flex items-center gap-1.5 text-muted cursor-pointer">
                  <input type="checkbox" checked={renameSeqOn} onChange={(e) => setRenameSeqOn(e.target.checked)} />
                  Append sequence number (or use <code className="text-primary">{'{n}'}</code> in suffix)
                </label>
                {renameSeqOn && (
                  <div className="flex items-center gap-2">
                    <span className="text-subtle">Start:</span>
                    <input type="number" value={renameSeqStart} onChange={(e) => setRenameSeqStart(Number(e.target.value))} className="ob-input w-16 px-2 py-0.5 text-xs font-mono" />
                    <span className="text-subtle">Pad:</span>
                    <input type="number" min={1} max={8} value={renameSeqPad} onChange={(e) => setRenameSeqPad(Number(e.target.value))} className="ob-input w-14 px-2 py-0.5 text-xs font-mono" />
                  </div>
                )}
              </div>
            </div>

            <div className="ob-card overflow-hidden">
              <div className="px-4 py-2 border-b border-border flex items-center justify-between text-xs">
                <span className="font-semibold text-ink">Dry-Run Preview ({renamePreview.length} files)</span>
                {renameConflicts > 0 && (
                  <span className="px-2 py-0.5 rounded bg-danger/15 text-danger font-medium">
                    {renameConflicts} collision(s) detected
                  </span>
                )}
              </div>
              <div className="max-h-96 overflow-auto">
                {renamePreview.length === 0 ? (
                  <div className="py-12 text-center text-xs text-subtle">Select files or a folder to preview live rename transformations.</div>
                ) : (
                  <table className="w-full text-left text-xs border-collapse">
                    <thead className="sticky top-0 bg-surface border-b border-border text-[11px] text-subtle">
                      <tr>
                        <th className="py-2 px-4">Current Name</th>
                        <th className="py-2 px-2 w-8"></th>
                        <th className="py-2 px-4">New Name</th>
                        <th className="py-2 px-4 text-right">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/60 font-mono text-[11.5px]">
                      {renamePreview.map((item) => {
                        const changed = item.oldName !== item.newName;
                        return (
                          <tr key={item.oldPath} className={item.conflict ? 'bg-danger/10' : 'hover:bg-hover/50'}>
                            <td className="py-1.5 px-4 text-muted truncate max-w-[300px]">{item.oldName}</td>
                            <td className="py-1.5 px-2 text-subtle">→</td>
                            <td className={`py-1.5 px-4 truncate max-w-[300px] ${item.conflict ? 'text-danger font-semibold' : changed ? 'text-success' : 'text-subtle'}`}>
                              {item.newName}
                            </td>
                            <td className="py-1.5 px-4 text-right font-sans text-[10.5px]">
                              {item.conflict ? (
                                <span className="text-danger font-medium">Conflict</span>
                              ) : changed ? (
                                <span className="text-success">Ready</span>
                              ) : (
                                <span className="text-subtle">Unchanged</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          </div>
        )}

        {/* ── TAB 3: Duplicate Finder ───────────────────────────────────── */}
        {tab === 'duplicates' && (
          <div className="space-y-4">
            <div className="ob-card p-4 flex items-center gap-3 flex-wrap">
              <button
                type="button"
                onClick={async () => {
                  if (!hasElectronApi()) return;
                  const dir = await getApi().dialog.openFolder({ title: 'Select Folder to Scan for Duplicates' });
                  if (dir) setDupDir(dir);
                }}
                className="ob-btn-ghost px-3 py-1.5 text-xs flex items-center gap-1.5"
              >
                <FolderOpen className="w-3.5 h-3.5" /> {dupDir ? dupDir : 'Choose Folder...'}
              </button>
              <div className="flex items-center gap-1.5 text-xs text-muted">
                <span>Min KB:</span>
                <input type="number" min={1} value={dupMinKb} onChange={(e) => setDupMinKb(Math.max(1, Number(e.target.value)))} className="ob-input w-20 px-2 py-1 text-xs font-mono" />
              </div>
              <button type="button" disabled={busy || !dupDir} onClick={scanDuplicates} className="ob-btn-primary px-4 py-1.5 text-xs flex items-center gap-1.5">
                {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
                Scan SHA-256
              </button>
              {dupGroups.length > 0 && (
                <>
                  <button type="button" onClick={selectAllExtraDuplicates} className="ob-btn-ghost px-2.5 py-1.5 text-xs ml-auto">
                    Select All Extras
                  </button>
                  <button
                    type="button"
                    disabled={dupSelected.size === 0 || busy}
                    onClick={trashSelectedDuplicates}
                    className="px-3 py-1.5 rounded-lg bg-danger text-white text-xs font-medium disabled:opacity-40 flex items-center gap-1.5"
                  >
                    <Trash2 className="w-3.5 h-3.5" /> Move {dupSelected.size} to Trash
                  </button>
                </>
              )}
            </div>

            {dupStats && (
              <div className="grid grid-cols-3 gap-3">
                <div className="ob-card p-3">
                  <div className="text-[11px] text-subtle">Files Scanned</div>
                  <div className="text-lg font-semibold text-ink font-mono">{dupStats.scanned.toLocaleString()}</div>
                </div>
                <div className="ob-card p-3">
                  <div className="text-[11px] text-subtle">Duplicate Copies</div>
                  <div className="text-lg font-semibold text-warning font-mono">{dupStats.count} ({dupGroups.length} groups)</div>
                </div>
                <div className="ob-card p-3">
                  <div className="text-[11px] text-subtle">Wasted Space</div>
                  <div className="text-lg font-semibold text-danger font-mono">{formatBytes(dupStats.wasted)}</div>
                </div>
              </div>
            )}

            <div className="space-y-3">
              {dupGroups.map((g) => (
                <div key={g.hash} className="ob-card overflow-hidden">
                  <div className="px-4 py-2 bg-elevated/50 border-b border-border flex items-center justify-between text-xs">
                    <span className="font-mono text-[11px] text-muted truncate">SHA-256: {g.hash.slice(0, 24)}…</span>
                    <span className="text-ink font-medium shrink-0">
                      {g.files.length} copies · {formatBytes(g.sizeBytes)} each ({formatBytes(g.sizeBytes * (g.files.length - 1))} wasted)
                    </span>
                  </div>
                  <div className="divide-y divide-border/50">
                    {g.files.map((fp, idx) => (
                      <label key={fp} className="flex items-center gap-3 px-4 py-2 text-xs hover:bg-hover/40 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={dupSelected.has(fp)}
                          onChange={(e) => {
                            setDupSelected((prev) => {
                              const next = new Set(prev);
                              if (e.target.checked) next.add(fp);
                              else next.delete(fp);
                              return next;
                            });
                          }}
                        />
                        <span className="font-mono text-[11px] text-ink truncate flex-1">{fp}</span>
                        {idx === 0 && (
                          <span className="px-1.5 py-0.5 rounded bg-success/15 text-success text-[10px] font-medium shrink-0">Original</span>
                        )}
                      </label>
                    ))}
                  </div>
                </div>
              ))}
              {dupStats && dupGroups.length === 0 && (
                <div className="ob-card py-10 text-center text-xs text-success flex flex-col items-center gap-2">
                  <FileCheck2 className="w-7 h-7" />
                  No exact byte-identical duplicates found!
                </div>
              )}
            </div>
          </div>
        )}

        {/* ── TAB 4: Disk Space Analyzer ────────────────────────────────── */}
        {tab === 'disk' && (
          <div className="space-y-4">
            <div className="ob-card p-4 flex items-center gap-3 flex-wrap">
              <button
                type="button"
                onClick={async () => {
                  if (!hasElectronApi()) return;
                  const dir = await getApi().dialog.openFolder({ title: 'Select Folder to Analyze' });
                  if (dir) {
                    setDiskRoot(dir);
                    await analyzeDisk(dir);
                  }
                }}
                className="ob-btn-ghost px-3 py-1.5 text-xs flex items-center gap-1.5"
              >
                <HardDrive className="w-3.5 h-3.5" /> {diskRoot || 'Choose Folder...'}
              </button>
              <button type="button" disabled={busy || !diskRoot} onClick={() => analyzeDisk()} className="ob-btn-primary px-4 py-1.5 text-xs flex items-center gap-1.5">
                {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                Analyze Disk
              </button>
              {activeDiskJob && (
                <>
                  <span className="text-xs text-primary font-mono" role="status">
                    {activeDiskJob.subtitle || 'Scanning...'}
                    {activeDiskJob.progress > 0 ? ` · ${activeDiskJob.progress}%` : ''}
                  </span>
                  <button
                    type="button"
                    onClick={() => void cancelDiskAnalysis()}
                    className="px-3 py-1.5 rounded-lg bg-danger text-white text-xs font-medium flex items-center gap-1.5 shrink-0"
                  >
                    <X className="w-3.5 h-3.5" /> Cancel
                  </button>
                </>
              )}
              {activeDiskNode && !activeDiskJob && (
                <span className="text-xs text-muted ml-auto font-mono">
                  {formatBytes(activeDiskNode.sizeBytes)} · {activeDiskNode.fileCount.toLocaleString()} files
                </span>
              )}
            </div>

            {diskTruncated && (
              <div className="px-3.5 py-2 rounded-lg border border-warning/30 bg-warning/10 text-[11px] text-ink flex items-center gap-2" role="status">
                <AlertTriangle className="w-3.5 h-3.5 text-warning shrink-0" />
                <span>
                  Scan reached the safety limit (depth/file cap), so totals may be partial. Click a subfolder below to scan it directly for exact results.
                </span>
              </div>
            )}

            {activeDiskNode && (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                <div className="lg:col-span-8 ob-card overflow-hidden">
                  {/* Breadcrumb */}
                  <div className="px-4 py-2 border-b border-border flex items-center gap-1 text-xs overflow-x-auto bg-elevated/40">
                    {diskNodeStack.map((node, i) => (
                      <React.Fragment key={node.path}>
                        {i > 0 && <ChevronRight className="w-3 h-3 text-subtle shrink-0" />}
                        <button
                          type="button"
                          onClick={() => setDiskNodeStack((s) => s.slice(0, i + 1))}
                          className={`hover:text-primary whitespace-nowrap ${i === diskNodeStack.length - 1 ? 'font-semibold text-ink' : 'text-muted'}`}
                        >
                          {node.name}
                        </button>
                      </React.Fragment>
                    ))}
                  </div>
                  <div className="divide-y divide-border/60 max-h-[420px] overflow-y-auto">
                    {(activeDiskNode.children ?? []).map((child) => {
                      const pct = activeDiskNode.sizeBytes > 0 ? Math.round((child.sizeBytes / activeDiskNode.sizeBytes) * 1000) / 10 : 0;
                      return (
                        <div
                          key={child.path}
                          onClick={() => {
                            if (!child.isDir || busy) return;
                            if (child.children && child.children.length > 0) {
                              setDiskNodeStack((s) => [...s, child]);
                            } else {
                              // Deeper than the preloaded tree (depth > 4) or an
                              // empty-looking leaf: scan this subfolder directly.
                              setDiskRoot(child.path);
                              void analyzeDisk(child.path);
                            }
                          }}
                          className={`px-4 py-2.5 flex items-center gap-3 ${child.isDir ? 'cursor-pointer hover:bg-hover/50' : ''}`}
                        >
                          {child.isDir ? (
                            <Folder className="w-4 h-4 text-warning shrink-0" />
                          ) : (
                            <File className="w-4 h-4 text-muted shrink-0" />
                          )}
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center justify-between text-xs gap-2 mb-1">
                              <span className="truncate text-ink font-medium">
                                {child.name}
                                {child.isDir && !(child.children && child.children.length > 0) && (
                                  <span className="ml-2 text-[10px] font-normal text-primary">Scan folder →</span>
                                )}
                              </span>
                              <span className="font-mono text-[11px] text-muted shrink-0">
                                {formatBytes(child.sizeBytes)} ({pct}%)
                              </span>
                            </div>
                            <div className="h-1.5 rounded-full bg-canvas overflow-hidden">
                              <div
                                className="h-full rounded-full transition-all"
                                style={{
                                  width: `${Math.max(1, pct)}%`,
                                  backgroundColor: child.isDir ? 'var(--primary)' : 'var(--accent)',
                                }}
                              />
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="lg:col-span-4 ob-card p-4 space-y-3">
                  <h3 className="text-xs font-semibold text-ink">Breakdown by Extension</h3>
                  <div className="space-y-2.5 max-h-[380px] overflow-y-auto">
                    {diskExts.map((ex) => (
                      <div key={ex.ext} className="space-y-1">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="font-mono text-ink font-medium">{ex.ext} <span className="text-subtle">({ex.count})</span></span>
                          <span className="font-mono text-muted">{formatBytes(ex.bytes)} · {ex.percent}%</span>
                        </div>
                        <div className="h-1.5 rounded-full bg-canvas overflow-hidden">
                          <div className="h-full bg-primary rounded-full" style={{ width: `${Math.max(1, ex.percent)}%` }} />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ── TAB 5: File Splitter & Joiner ─────────────────────────────── */}
        {tab === 'split' && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <section className="ob-card p-5 space-y-4">
              <div>
                <h2 className="text-sm font-semibold text-ink">Split Large File</h2>
                <p className="text-[11px] text-subtle mt-0.5">Binary chunks (.part001...) + SHA-256 manifest JSON for exact verification.</p>
              </div>
              <button
                type="button"
                onClick={async () => {
                  if (!hasElectronApi()) return;
                  const p = await getApi().dialog.openFile({ title: 'Select File to Split' });
                  if (p) setSplitFilePath(p);
                }}
                className="ob-btn-ghost w-full py-2.5 text-xs truncate px-3"
              >
                {splitFilePath || 'Choose File to Split...'}
              </button>
              <div className="space-y-1.5">
                <label className="text-[11px] text-muted">Chunk Size (MB)</label>
                <div className="flex gap-1.5 flex-wrap">
                  {[10, 25, 50, 100, 500, 1024].map((mb) => (
                    <button
                      key={mb}
                      type="button"
                      onClick={() => setSplitChunkMb(mb)}
                      className={`px-2.5 py-1 rounded text-[11px] border ${splitChunkMb === mb ? 'bg-primary text-white border-primary' : 'bg-elevated text-muted border-border'}`}
                    >
                      {mb >= 1024 ? '1 GB' : `${mb} MB`}
                    </button>
                  ))}
                  <input
                    type="number"
                    min={1}
                    value={splitChunkMb}
                    onChange={(e) => setSplitChunkMb(Math.max(1, Number(e.target.value)))}
                    className="ob-input w-20 px-2 py-1 text-xs font-mono"
                  />
                </div>
              </div>
              <button
                type="button"
                onClick={async () => {
                  if (!hasElectronApi()) return;
                  const d = await getApi().dialog.openFolder({ title: 'Optional Output Folder' });
                  if (d) setSplitOutDir(d);
                }}
                className="ob-btn-ghost w-full py-2 text-xs truncate px-3"
              >
                Output: {splitOutDir || 'Same folder as source'}
              </button>
              <button
                type="button"
                disabled={busy || !splitFilePath}
                onClick={async () => {
                  setBusy(true);
                  setBanner(null);
                  try {
                    const res = await callFiles({
                      operation: 'split-file',
                      inputPaths: [splitFilePath],
                      splitSizeMb: splitChunkMb,
                      outputDir: splitOutDir || undefined,
                    });
                    setBanner(res);
                  } catch (err) {
                    setBanner(toBannerError(err));
                  } finally {
                    setBusy(false);
                  }
                }}
                className="ob-btn-primary w-full py-2 text-xs font-medium"
              >
                Split File &amp; Write Manifest
              </button>
            </section>

            <section className="ob-card p-5 space-y-4">
              <div>
                <h2 className="text-sm font-semibold text-ink">Join Split Parts</h2>
                <p className="text-[11px] text-subtle mt-0.5">Select a .manifest.json or .part001 file to reassemble byte-for-byte with SHA-256 check.</p>
              </div>
              <button
                type="button"
                onClick={async () => {
                  if (!hasElectronApi()) return;
                  const p = await getApi().dialog.openFile({
                    title: 'Select .manifest.json or .part001',
                    filters: [{ name: 'Split Manifest / Parts', extensions: ['json', 'part001', '*'] }],
                  });
                  if (p) setJoinInputPath(p);
                }}
                className="ob-btn-ghost w-full py-2.5 text-xs truncate px-3"
              >
                {joinInputPath || 'Choose .manifest.json or .part001...'}
              </button>
              <button
                type="button"
                disabled={busy || !joinInputPath}
                onClick={async () => {
                  setBusy(true);
                  setBanner(null);
                  try {
                    const res = await callFiles({ operation: 'join-file', inputPaths: [joinInputPath] });
                    setBanner(res);
                  } catch (err) {
                    setBanner(toBannerError(err));
                  } finally {
                    setBusy(false);
                  }
                }}
                className="ob-btn-accent w-full py-2 text-xs font-semibold"
              >
                Rejoin &amp; Verify SHA-256
              </button>
            </section>
          </div>
        )}

        {/* ── TAB 6: Folder Sync ────────────────────────────────────────── */}
        {tab === 'sync' && (
          <div className="space-y-4">
            <div className="ob-card p-4 space-y-3">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={async () => {
                    if (!hasElectronApi()) return;
                    const d = await getApi().dialog.openFolder({ title: 'Select Source Folder' });
                    if (d) setSyncSrc(d);
                  }}
                  className="ob-btn-ghost py-2.5 px-3 text-xs text-left flex items-center gap-2 truncate"
                >
                  <Folder className="w-4 h-4 text-primary shrink-0" />
                  <span className="truncate">Source: {syncSrc || 'Choose folder...'}</span>
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    if (!hasElectronApi()) return;
                    const d = await getApi().dialog.openFolder({ title: 'Select Target Folder' });
                    if (d) setSyncDst(d);
                  }}
                  className="ob-btn-ghost py-2.5 px-3 text-xs text-left flex items-center gap-2 truncate"
                >
                  <Folder className="w-4 h-4 text-accent shrink-0" />
                  <span className="truncate">Target: {syncDst || 'Choose folder...'}</span>
                </button>
              </div>
              <div className="flex items-center gap-3 flex-wrap">
                <div className="grid grid-cols-2 bg-canvas border border-border rounded-lg p-0.5 text-xs">
                  <button type="button" onClick={() => setSyncMode('one-way')} className={`px-3 py-1 rounded-md ${syncMode === 'one-way' ? 'bg-primary text-white font-medium' : 'text-muted'}`}>
                    One-Way (Copy &amp; Update)
                  </button>
                  <button type="button" onClick={() => setSyncMode('mirror')} className={`px-3 py-1 rounded-md ${syncMode === 'mirror' ? 'bg-primary text-white font-medium' : 'text-muted'}`}>
                    Mirror (Trash Extras)
                  </button>
                </div>
                <button type="button" disabled={busy || !syncSrc || !syncDst} onClick={() => runSync(true)} className="ob-btn-ghost px-3.5 py-1.5 text-xs ml-auto">
                  Preview Diff (Dry Run)
                </button>
                <button type="button" disabled={busy || !syncSrc || !syncDst} onClick={() => runSync(false)} className="ob-btn-primary px-4 py-1.5 text-xs font-medium">
                  Execute Sync
                </button>
              </div>
            </div>

            {syncPlan && (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div className="ob-card p-3 space-y-2">
                  <div className="text-xs font-semibold text-success">New to Copy ({syncPlan.copyNew.length})</div>
                  <div className="max-h-56 overflow-y-auto space-y-1 text-[11px] font-mono text-muted">
                    {syncPlan.copyNew.map((i) => <div key={i.relPath} className="truncate">+ {i.relPath}</div>)}
                    {syncPlan.copyNew.length === 0 && <div className="text-subtle font-sans">None</div>}
                  </div>
                </div>
                <div className="ob-card p-3 space-y-2">
                  <div className="text-xs font-semibold text-warning">Modified ({syncPlan.overwriteModified.length})</div>
                  <div className="max-h-56 overflow-y-auto space-y-1 text-[11px] font-mono text-muted">
                    {syncPlan.overwriteModified.map((i) => <div key={i.relPath} className="truncate">~ {i.relPath}</div>)}
                    {syncPlan.overwriteModified.length === 0 && <div className="text-subtle font-sans">None</div>}
                  </div>
                </div>
                <div className="ob-card p-3 space-y-2">
                  <div className="text-xs font-semibold text-danger">Extra in Target ({syncPlan.deleteExtra.length})</div>
                  <div className="max-h-56 overflow-y-auto space-y-1 text-[11px] font-mono text-muted">
                    {syncPlan.deleteExtra.map((i) => <div key={i.relPath} className="truncate">- {i.relPath}</div>)}
                    {syncPlan.deleteExtra.length === 0 && <div className="text-subtle font-sans">None ({syncPlan.unchangedCount} unchanged)</div>}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
