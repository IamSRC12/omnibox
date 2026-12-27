import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  FileArchive,
  FileText,
  Film,
  FolderOpen,
  FolderPlus,
  Gauge,
  Image as ImageIcon,
  Layers,
  Music,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Shield,
  Trash2,
  Workflow,
  X,
  XCircle,
} from 'lucide-react';
import type { ViewProps } from '../App';
import type {
  PipelineGraph,
  QueueJob,
  QueueJobKind,
  WatchFolder,
} from '../../shared/ipc-schema';
import { formatBytes, formatDuration, formatSpeed, getApi, hasElectronApi } from '../lib/api';

type FilterTab = 'all' | 'active' | 'queued' | 'completed' | 'failed';
type SortMode = 'priority' | 'newest' | 'progress' | 'name';

const WATCH_ACTIONS: Array<{ value: WatchFolder['action']; label: string; defaultPattern: string }> = [
  { value: 'convert-webp', label: 'Convert Images → WebP', defaultPattern: '*.png;*.jpg;*.jpeg' },
  { value: 'strip-exif', label: 'Strip EXIF Metadata', defaultPattern: '*.jpg;*.jpeg;*.png;*.webp' },
  { value: 'convert-mp4', label: 'Convert Video → MP4 (H.264)', defaultPattern: '*.mkv;*.mov;*.avi;*.webm' },
  { value: 'compress-pdf', label: 'Compress PDF', defaultPattern: '*.pdf' },
  { value: 'extract-archive', label: 'Extract Archive (7-Zip)', defaultPattern: '*.zip;*.7z;*.rar;*.tar' },
  { value: 'run-pipeline', label: 'Run Saved Pipeline', defaultPattern: '*' },
];

function getJobIcon(kind: QueueJobKind): React.ComponentType<{ className?: string }> {
  switch (kind) {
    case 'download':
      return Download;
    case 'video':
      return Film;
    case 'audio':
      return Music;
    case 'image':
      return ImageIcon;
    case 'pdf':
      return FileText;
    case 'archive':
      return FileArchive;
    case 'security':
      return Shield;
    case 'pipeline':
      return Workflow;
    case 'watch':
      return FolderOpen;
    case 'convert':
    default:
      return Layers;
  }
}

function formatActionLabel(action: WatchFolder['action']): string {
  return WATCH_ACTIONS.find((a) => a.value === action)?.label ?? action;
}

function formatRelativeTime(ts?: number): string {
  if (!ts) return 'Never';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

export const QueueView: React.FC<ViewProps> = ({
  queue,
  engines,
  settings,
  onUpdateSettings,
  onNavigate,
}) => {
  const [filter, setFilter] = useState<FilterTab>('all');
  const [sortMode, setSortMode] = useState<SortMode>('priority');
  const [query, setQuery] = useState('');
  const [priorityOverrides, setPriorityOverrides] = useState<Record<string, number>>({});
  const [expandedErrors, setExpandedErrors] = useState<Record<string, boolean>>({});
  const [watchFolders, setWatchFolders] = useState<WatchFolder[]>([]);
  const [pipelines, setPipelines] = useState<PipelineGraph[]>([]);
  const [watchPanelExpanded, setWatchPanelExpanded] = useState<boolean>(true);
  const [editingWatch, setEditingWatch] = useState<WatchFolder | null>(null);
  const [watchModalOpen, setWatchModalOpen] = useState(false);
  const [addTaskOpen, setAddTaskOpen] = useState(false);

  // Watch Folder form state
  const [wfPath, setWfPath] = useState('');
  const [wfPattern, setWfPattern] = useState('*.png;*.jpg;*.jpeg');
  const [wfAction, setWfAction] = useState<WatchFolder['action']>('convert-webp');
  const [wfPipelineId, setWfPipelineId] = useState('');
  const [wfOutputDir, setWfOutputDir] = useState('');
  const [wfDeleteOriginal, setWfDeleteOriginal] = useState(false);
  const [wfEnabled, setWfEnabled] = useState(true);
  const [wfSaving, setWfSaving] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const flash = (msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), 3000);
  };

  const loadWatchData = useCallback(async () => {
    if (!hasElectronApi()) return;
    try {
      const [wf, pls] = await Promise.all([
        getApi().watchFolders.list(),
        getApi().pipelines.list(),
      ]);
      setWatchFolders(wf);
      setPipelines(pls);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void loadWatchData();
    if (!hasElectronApi()) return;
    const unsub = getApi().watchFolders.onTriggered((payload) => {
      void loadWatchData();
      flash(`Watch folder triggered: ${payload.filePath.split(/[\\/]/).pop() ?? payload.filePath}`);
    });
    return unsub;
  }, [loadWatchData]);

  const jobs = queue?.jobs ?? [];
  const activeJobs = jobs.filter((j) => j.status === 'running');
  const queuedJobs = jobs.filter((j) => j.status === 'pending' || j.status === 'paused');
  const completedJobs = jobs.filter((j) => j.status === 'completed');
  const failedJobs = jobs.filter((j) => j.status === 'failed' || j.status === 'cancelled');

  const filteredJobs = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = jobs.filter((j) => {
      if (filter === 'active' && j.status !== 'running') return false;
      if (filter === 'queued' && j.status !== 'pending' && j.status !== 'paused') return false;
      if (filter === 'completed' && j.status !== 'completed') return false;
      if (filter === 'failed' && j.status !== 'failed' && j.status !== 'cancelled') return false;
      if (q) {
        const hay = `${j.title} ${j.subtitle ?? ''} ${j.source ?? ''} ${j.formatLabel ?? ''} ${j.engineLabel ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return [...list].sort((a, b) => {
      if (sortMode === 'name') return a.title.localeCompare(b.title);
      if (sortMode === 'progress') return b.progress - a.progress;
      if (sortMode === 'newest') return b.createdAt - a.createdAt;
      const pa = priorityOverrides[a.id] ?? a.priority;
      const pb = priorityOverrides[b.id] ?? b.priority;
      if (pa !== pb) return pb - pa;
      const order = { running: 0, pending: 1, paused: 2, failed: 3, cancelled: 4, completed: 5 };
      if (order[a.status] !== order[b.status]) return order[a.status] - order[b.status];
      return b.createdAt - a.createdAt;
    });
  }, [jobs, filter, query, sortMode, priorityOverrides]);

  const activeWatchCount = watchFolders.filter((w) => w.enabled).length;
  const firstActiveWatch = watchFolders.find((w) => w.enabled);

  // Real detected hardware encoder summary
  const gpuEncoders = engines?.gpuEncoders?.filter((g) => g.vendor !== 'cpu' && g.available) ?? [];
  const primaryGpu = gpuEncoders[0];
  const encodingJobsCount = activeJobs.filter(
    (j) => j.kind === 'video' || j.kind === 'pipeline' || j.kind === 'convert',
  ).length;
  const remainingBytes = jobs
    .filter((j) => j.status === 'running' || j.status === 'pending')
    .reduce((sum, j) => sum + Math.max(0, (j.totalBytes ?? 0) - (j.downloadedBytes ?? 0)), 0);

  const kindBreakdown = useMemo(() => {
    const dl = activeJobs.filter((j) => j.kind === 'download').length;
    const conv = activeJobs.filter((j) => j.kind === 'convert' || j.kind === 'video' || j.kind === 'audio' || j.kind === 'image').length;
    const pdf = activeJobs.filter((j) => j.kind === 'pdf').length;
    const parts: string[] = [];
    if (dl > 0) parts.push(`${dl} Download${dl === 1 ? '' : 's'}`);
    if (conv > 0) parts.push(`${conv} Media`);
    if (pdf > 0) parts.push(`${pdf} PDF`);
    if (parts.length === 0) return `${queuedJobs.length} queued · ${completedJobs.length} finished`;
    return parts.join(' · ');
  }, [activeJobs, queuedJobs.length, completedJobs.length]);

  const handlePauseAll = async () => {
    if (!hasElectronApi()) return;
    const api = getApi().queue;
    await Promise.all(
      jobs
        .filter((j) => j.status === 'running' || j.status === 'pending')
        .map((j) => api.pause(j.id)),
    );
  };

  const handleResumeAll = async () => {
    if (!hasElectronApi()) return;
    const api = getApi().queue;
    await Promise.all(
      jobs.filter((j) => j.status === 'paused').map((j) => api.resume(j.id)),
    );
  };

  const openNewWatchModal = () => {
    setEditingWatch(null);
    setWfPath('');
    setWfPattern('*.png;*.jpg;*.jpeg');
    setWfAction('convert-webp');
    setWfPipelineId(pipelines[0]?.id ?? '');
    setWfOutputDir('');
    setWfDeleteOriginal(false);
    setWfEnabled(true);
    setWatchModalOpen(true);
  };

  const openEditWatchModal = (wf: WatchFolder) => {
    setEditingWatch(wf);
    setWfPath(wf.path);
    setWfPattern(wf.filePattern);
    setWfAction(wf.action);
    setWfPipelineId(wf.pipelineId ?? pipelines[0]?.id ?? '');
    setWfOutputDir(wf.outputDir ?? '');
    setWfDeleteOriginal(wf.deleteOriginal);
    setWfEnabled(wf.enabled);
    setWatchModalOpen(true);
  };

  const handleSaveWatchFolder = async () => {
    if (!hasElectronApi() || !wfPath.trim()) return;
    setWfSaving(true);
    try {
      const payload = {
        path: wfPath.trim(),
        filePattern: wfPattern.trim() || '*',
        action: wfAction,
        pipelineId: wfAction === 'run-pipeline' ? wfPipelineId || undefined : undefined,
        outputDir: wfOutputDir.trim() || undefined,
        deleteOriginal: wfDeleteOriginal,
        enabled: wfEnabled,
      };
      if (editingWatch) {
        await getApi().watchFolders.update(editingWatch.id, payload);
        flash('Watch folder updated.');
      } else {
        await getApi().watchFolders.add(payload);
        flash('Watch folder added & active.');
      }
      await loadWatchData();
      setWatchModalOpen(false);
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Watch folder save failed.');
    } finally {
      setWfSaving(false);
    }
  };

  const handleToggleWatch = async (wf: WatchFolder) => {
    if (!hasElectronApi()) return;
    try {
      await getApi().watchFolders.update(wf.id, { enabled: !wf.enabled });
      await loadWatchData();
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Watch folder update failed.');
    }
  };

  const handleRemoveWatch = async (wf: WatchFolder) => {
    if (!hasElectronApi()) return;
    try {
      await getApi().watchFolders.remove(wf.id);
      await loadWatchData();
      flash('Watch folder removed.');
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Watch folder removal failed.');
    }
  };

  const hasPaused = jobs.some((j) => j.status === 'paused');

  return (
    <div className="d-pad space-y-4">
      {/* Header matching Mockup 14 */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight" style={{ color: 'var(--text-primary)' }}>
            Unified Batch Queue &amp; Activity Monitor
          </h1>
          <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
            Manage parallel background transfers, encoding, and watch-folder workflows
          </p>
        </div>

        <div className="flex items-center flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setAddTaskOpen(true)}
            className="ob-btn-ghost px-3 py-1.5 text-xs font-medium flex items-center gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Task
          </button>
          {hasPaused ? (
            <button
              type="button"
              onClick={() => void handleResumeAll()}
              className="ob-btn-ghost px-3 py-1.5 text-xs font-medium flex items-center gap-1.5"
              style={{ borderColor: 'var(--accent)', color: 'var(--accent)' }}
            >
              <Play className="w-3.5 h-3.5" />
              Resume All
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handlePauseAll()}
              disabled={activeJobs.length === 0 && queuedJobs.length === 0}
              className="ob-btn-ghost px-3 py-1.5 text-xs font-medium flex items-center gap-1.5"
            >
              <Pause className="w-3.5 h-3.5" />
              Pause All
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              if (hasElectronApi()) void getApi().queue.clearFinished();
            }}
            disabled={completedJobs.length === 0 && failedJobs.length === 0}
            className="ob-btn-ghost px-3 py-1.5 text-xs font-medium flex items-center gap-1.5"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Clear Completed
          </button>
          <select
            value={settings?.speedLimitKBps ?? 0}
            onChange={(e) => void onUpdateSettings({ speedLimitKBps: Number(e.target.value) })}
            className="ob-input px-2.5 py-1.5 text-xs font-medium"
            title="Download Speed Limit"
          >
            <option value={0}>Speed Limit: Unlimited</option>
            <option value={51200}>Speed Limit: 50 MB/s</option>
            <option value={20480}>Speed Limit: 20 MB/s</option>
            <option value={10240}>Speed Limit: 10 MB/s</option>
            <option value={5120}>Speed Limit: 5 MB/s</option>
          </select>
        </div>
      </div>

      {toastMsg && (
        <div
          className="px-3.5 py-2 rounded-lg border text-xs flex items-center justify-between"
          style={{
            backgroundColor: 'var(--accent-soft)',
            borderColor: 'var(--accent)',
            color: 'var(--accent)',
          }}
        >
          <span className="flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5" />
            {toastMsg}
          </span>
          <button type="button" onClick={() => setToastMsg(null)}>
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* 4 KPI Cards matching Mockup 14 */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
        {/* Card 1: Active Tasks */}
        <div className="ob-card d-card flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
              Active Tasks
            </span>
            <span
              className="px-2 py-0.5 rounded-full text-[10px] font-semibold"
              style={{
                backgroundColor: activeJobs.length > 0 ? 'var(--primary-soft)' : 'var(--bg-elevated)',
                color: activeJobs.length > 0 ? 'var(--primary)' : 'var(--text-subtle)',
              }}
            >
              {activeJobs.length > 0 ? 'Active' : 'Idle'}
            </span>
          </div>
          <div className="text-2xl font-bold tracking-tight mt-2 tabular-nums" style={{ color: 'var(--text-primary)' }}>
            {activeJobs.length} Running
          </div>
          <div className="text-[11px] mt-1 truncate" style={{ color: 'var(--text-subtle)' }}>
            {kindBreakdown}
          </div>
        </div>

        {/* Card 2: Download Speed */}
        <div className="ob-card d-card flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
              Download Speed
            </span>
            <Download className="w-4 h-4" style={{ color: 'var(--text-subtle)' }} />
          </div>
          <div className="text-2xl font-bold tracking-tight mt-2 tabular-nums" style={{ color: 'var(--text-primary)' }}>
            {formatSpeed(queue?.totalSpeedBytesPerSec ?? 0)}
          </div>
          <div className="text-[11px] mt-1 tabular-nums" style={{ color: 'var(--text-subtle)' }}>
            {remainingBytes > 0
              ? `${formatBytes(remainingBytes)} remaining`
              : `Concurrency: ${queue?.maxConcurrent ?? settings?.maxConcurrentJobs ?? 3} parallel`}
          </div>
        </div>

        {/* Card 3: GPU / Encoder Load */}
        <div className="ob-card d-card flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
              GPU / Encoder Load
            </span>
            <span
              className="px-2 py-0.5 rounded-full text-[10px] font-semibold"
              style={{
                backgroundColor: primaryGpu ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                color: primaryGpu ? 'var(--accent)' : 'var(--text-muted)',
              }}
            >
              {primaryGpu ? 'Hardware Accel.' : 'Software CPU'}
            </span>
          </div>
          <div className="text-xl font-bold tracking-tight mt-2 truncate" style={{ color: 'var(--text-primary)' }}>
            {primaryGpu ? primaryGpu.name : 'CPU (libx264)'}
          </div>
          <div className="text-[11px] mt-1 truncate" style={{ color: 'var(--text-subtle)' }}>
            {encodingJobsCount > 0
              ? `${encodingJobsCount} encode${encodingJobsCount === 1 ? '' : 's'} active`
              : primaryGpu
                ? `${primaryGpu.encoders.slice(0, 3).join(', ')}`
                : 'FFmpeg CPU encoder ready'}
          </div>
        </div>

        {/* Card 4: Watch Folders */}
        <div className="ob-card d-card flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
              Watch Folders
            </span>
            <div className="relative">
              <FolderOpen className="w-4 h-4" style={{ color: 'var(--text-subtle)' }} />
              {activeWatchCount > 0 && (
                <span
                  className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full"
                  style={{ backgroundColor: 'var(--accent)' }}
                />
              )}
            </div>
          </div>
          <div className="text-2xl font-bold tracking-tight mt-2 tabular-nums" style={{ color: 'var(--text-primary)' }}>
            {activeWatchCount} Active
          </div>
          <div className="text-[11px] mt-1 truncate" style={{ color: 'var(--text-subtle)' }}>
            {firstActiveWatch
              ? `${firstActiveWatch.path.split(/[\\/]/).slice(-2).join('/')} → ${formatActionLabel(firstActiveWatch.action)}`
              : 'No active rules — configure below'}
          </div>
        </div>
      </div>

      {/* Filter Tabs + Search + Concurrency + Sort */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div
          className="inline-flex items-center rounded-xl p-1 border gap-0.5"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border)' }}
        >
          {(
            [
              { id: 'all', label: 'All', count: jobs.length },
              { id: 'active', label: 'Active', count: activeJobs.length },
              { id: 'queued', label: 'Queued', count: queuedJobs.length },
              { id: 'completed', label: 'Completed', count: completedJobs.length },
              { id: 'failed', label: 'Failed', count: failedJobs.length },
            ] as const
          ).map((tab) => {
            const active = filter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className="px-3 py-1.5 rounded-lg text-xs font-medium transition-colors tabular-nums"
                style={{
                  backgroundColor: active ? 'var(--primary-soft)' : 'transparent',
                  color: active ? 'var(--primary)' : 'var(--text-muted)',
                  border: active ? '1px solid var(--primary)' : '1px solid transparent',
                }}
              >
                {tab.label} ({tab.count})
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <div className="relative">
            <Search
              className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2"
              style={{ color: 'var(--text-subtle)' }}
            />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search tasks..."
              className="ob-input pl-8 pr-3 py-1.5 text-xs w-48"
            />
          </div>

          <div
            className="flex items-center gap-1.5 px-2 py-1 rounded-lg border text-xs"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border)' }}
          >
            <Gauge className="w-3.5 h-3.5" style={{ color: 'var(--text-subtle)' }} />
            <span style={{ color: 'var(--text-muted)' }}>Parallel:</span>
            <select
              value={queue?.maxConcurrent ?? settings?.maxConcurrentJobs ?? 3}
              onChange={(e) => {
                const limit = Number(e.target.value);
                if (hasElectronApi()) void getApi().queue.setConcurrency(limit);
              }}
              className="bg-transparent font-semibold outline-none tabular-nums"
              style={{ color: 'var(--text-primary)' }}
            >
              {[1, 2, 3, 4, 6, 8].map((n) => (
                <option key={n} value={n} style={{ backgroundColor: 'var(--bg-surface)' }}>
                  {n}
                </option>
              ))}
            </select>
          </div>

          <select
            value={sortMode}
            onChange={(e) => setSortMode(e.target.value as SortMode)}
            className="ob-input px-2.5 py-1.5 text-xs"
          >
            <option value="priority">Sort by: Priority</option>
            <option value="newest">Sort by: Newest</option>
            <option value="progress">Sort by: Progress</option>
            <option value="name">Sort by: Name</option>
          </select>
        </div>
      </div>

      {/* Job Rows Table matching Mockup 14 */}
      <div className="ob-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr
                className="border-b text-[10px] font-semibold uppercase tracking-wider"
                style={{ borderColor: 'var(--border)', color: 'var(--text-subtle)', backgroundColor: 'var(--bg-elevated)' }}
              >
                <th className="py-2.5 px-4">Task Name &amp; Type</th>
                <th className="py-2.5 px-3 w-[250px]">Progress</th>
                <th className="py-2.5 px-3 w-[190px]">Speed</th>
                <th className="py-2.5 px-3 w-[100px]">ETA</th>
                <th className="py-2.5 px-4 text-right w-[190px]">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredJobs.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-12 px-4 text-center">
                    <Activity className="w-7 h-7 mx-auto mb-2" style={{ color: 'var(--text-subtle)' }} />
                    <div className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
                      {jobs.length === 0 ? 'Queue is empty' : 'No matching tasks'}
                    </div>
                    <div className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
                      Downloads, conversions, pipelines, and watch-folder jobs appear here in real time.
                    </div>
                  </td>
                </tr>
              ) : (
                filteredJobs.map((job) => {
                  const Icon = getJobIcon(job.kind);
                  const errOpen = Boolean(expandedErrors[job.id]);
                  const speedText =
                    job.speedLabel ||
                    (job.speedBytesPerSec && job.speedBytesPerSec > 0
                      ? formatSpeed(job.speedBytesPerSec)
                      : job.status === 'completed'
                        ? job.totalBytes
                          ? `${formatBytes(job.totalBytes)} · Finished`
                          : 'Finished'
                        : job.engineLabel || job.status);
                  const etaText =
                    job.etaLabel ||
                    (job.etaSeconds && job.etaSeconds > 0
                      ? formatDuration(job.etaSeconds)
                      : job.status === 'completed'
                        ? 'Completed'
                        : job.status === 'failed'
                          ? 'Failed'
                          : job.status === 'cancelled'
                            ? 'Cancelled'
                            : '—');

                  return (
                    <React.Fragment key={job.id}>
                      <tr
                        className="border-b transition-colors hover:bg-[var(--bg-hover)]"
                        style={{ borderColor: 'var(--border)' }}
                      >
                        <td className="py-3 px-4">
                          <div className="flex items-center gap-3 min-w-0">
                            <div
                              className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0"
                              style={{
                                backgroundColor:
                                  job.status === 'running'
                                    ? 'var(--primary-soft)'
                                    : job.status === 'completed'
                                      ? 'var(--accent-soft)'
                                      : job.status === 'failed'
                                        ? 'rgba(244,63,94,0.14)'
                                        : 'var(--bg-elevated)',
                                color:
                                  job.status === 'running'
                                    ? 'var(--primary)'
                                    : job.status === 'completed'
                                      ? 'var(--accent)'
                                      : job.status === 'failed'
                                        ? 'var(--danger)'
                                        : 'var(--text-muted)',
                              }}
                            >
                              <Icon className="w-4 h-4" />
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span
                                  className="text-[13px] font-medium truncate max-w-[300px]"
                                  style={{ color: 'var(--text-primary)' }}
                                  title={job.title}
                                >
                                  {job.title}
                                </span>
                                {job.error && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setExpandedErrors((prev) => ({
                                        ...prev,
                                        [job.id]: !prev[job.id],
                                      }))
                                    }
                                    className="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded"
                                    style={{
                                      backgroundColor: 'rgba(244,63,94,0.14)',
                                      color: 'var(--danger)',
                                    }}
                                  >
                                    {errOpen ? (
                                      <ChevronDown className="w-2.5 h-2.5" />
                                    ) : (
                                      <ChevronRight className="w-2.5 h-2.5" />
                                    )}
                                    Log
                                  </button>
                                )}
                              </div>
                              <div className="text-[11px] truncate max-w-[340px]" style={{ color: 'var(--text-subtle)' }}>
                                {job.subtitle || job.formatLabel || job.kind} · {Math.round(job.progress)}%
                              </div>
                              {job.status === 'failed' && job.error && !errOpen && (
                                <div
                                  className="text-[10.5px] font-mono truncate max-w-[380px] mt-0.5"
                                  style={{ color: 'var(--danger)' }}
                                  title={job.error}
                                >
                                  {job.error}
                                </div>
                              )}
                            </div>
                          </div>
                        </td>

                        <td className="py-3 px-3">
                          <div className="flex items-center gap-2.5">
                            <div
                              className="flex-1 h-2 rounded-full overflow-hidden"
                              style={{ backgroundColor: 'var(--bg-canvas)' }}
                            >
                              <div
                                className="h-full rounded-full transition-all duration-200"
                                style={{
                                  width: `${Math.max(job.status === 'pending' ? 0 : 2, job.progress)}%`,
                                  background:
                                    job.status === 'failed' || job.status === 'cancelled'
                                      ? 'var(--danger)'
                                      : job.status === 'completed'
                                        ? 'var(--accent)'
                                        : 'linear-gradient(90deg, var(--primary), var(--accent))',
                                }}
                              />
                            </div>
                            <span
                              className="text-xs font-mono font-semibold tabular-nums w-10 text-right shrink-0"
                              style={{
                                color:
                                  job.status === 'completed'
                                    ? 'var(--accent)'
                                    : job.status === 'failed'
                                      ? 'var(--danger)'
                                      : 'var(--primary)',
                              }}
                            >
                              {Math.round(job.progress)}%
                            </span>
                          </div>
                        </td>

                        <td className="py-3 px-3 text-xs tabular-nums" style={{ color: 'var(--text-muted)' }}>
                          <div className="truncate max-w-[180px]">{speedText}</div>
                          {job.downloadedBytes && job.totalBytes ? (
                            <div className="text-[10px]" style={{ color: 'var(--text-subtle)' }}>
                              {formatBytes(job.downloadedBytes)} / {formatBytes(job.totalBytes)}
                            </div>
                          ) : null}
                        </td>

                        <td className="py-3 px-3 text-xs font-mono tabular-nums" style={{ color: 'var(--text-primary)' }}>
                          {etaText}
                        </td>

                        <td className="py-3 px-4">
                          <div className="flex items-center justify-end gap-1">
                            {/* Priority Up/Down (only meaningful for pending/paused tasks) */}
                            {(job.status === 'pending' || job.status === 'paused') && (
                              <>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setPriorityOverrides((prev) => ({
                                      ...prev,
                                      [job.id]: (prev[job.id] ?? job.priority) + 1,
                                    }))
                                  }
                                  className="p-1.5 rounded-md border hover:opacity-80"
                                  style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                                  title="Increase priority"
                                >
                                  <ArrowUp className="w-3 h-3" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setPriorityOverrides((prev) => ({
                                      ...prev,
                                      [job.id]: (prev[job.id] ?? job.priority) - 1,
                                    }))
                                  }
                                  className="p-1.5 rounded-md border hover:opacity-80"
                                  style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
                                  title="Decrease priority"
                                >
                                  <ArrowDown className="w-3 h-3" />
                                </button>
                              </>
                            )}

                            {job.status === 'running' || job.status === 'pending' ? (
                              <button
                                type="button"
                                onClick={() => hasElectronApi() && void getApi().queue.pause(job.id)}
                                className="p-1.5 rounded-md border hover:opacity-80"
                                style={{ borderColor: 'var(--border)', color: 'var(--text-primary)' }}
                                title="Pause"
                              >
                                <Pause className="w-3 h-3" />
                              </button>
                            ) : job.status === 'paused' ? (
                              <button
                                type="button"
                                onClick={() => hasElectronApi() && void getApi().queue.resume(job.id)}
                                className="p-1.5 rounded-md border hover:opacity-80"
                                style={{ borderColor: 'var(--accent)', color: 'var(--accent)' }}
                                title="Resume"
                              >
                                <Play className="w-3 h-3" />
                              </button>
                            ) : job.status === 'failed' || job.status === 'cancelled' ? (
                              <button
                                type="button"
                                onClick={() => hasElectronApi() && void getApi().queue.retry(job.id)}
                                className="p-1.5 rounded-md border hover:opacity-80"
                                style={{ borderColor: 'var(--primary)', color: 'var(--primary)' }}
                                title="Retry"
                              >
                                <RotateCcw className="w-3 h-3" />
                              </button>
                            ) : null}

                            {job.status === 'running' || job.status === 'pending' || job.status === 'paused' ? (
                              <button
                                type="button"
                                onClick={() => hasElectronApi() && void getApi().queue.cancel(job.id)}
                                className="p-1.5 rounded-md border hover:opacity-80"
                                style={{ borderColor: 'var(--border)', color: 'var(--danger)' }}
                                title="Cancel"
                              >
                                <X className="w-3 h-3" />
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => hasElectronApi() && void getApi().queue.remove(job.id)}
                                className="p-1.5 rounded-md border hover:opacity-80"
                                style={{ borderColor: 'var(--border)', color: 'var(--text-subtle)' }}
                                title="Remove from queue"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            )}

                            {job.outputPath && (
                              <button
                                type="button"
                                onClick={() => hasElectronApi() && void getApi().shell.showItemInFolder(job.outputPath!)}
                                className="p-1.5 rounded-md border hover:opacity-80"
                                style={{ borderColor: 'var(--border)', color: 'var(--accent)' }}
                                title="Reveal in folder"
                              >
                                <FolderOpen className="w-3 h-3" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>

                      {errOpen && job.error && (
                        <tr style={{ backgroundColor: 'rgba(244,63,94,0.06)' }}>
                          <td colSpan={5} className="px-4 py-2.5 border-b" style={{ borderColor: 'var(--border)' }}>
                            <div className="flex items-start gap-2 text-xs font-mono" style={{ color: 'var(--danger)' }}>
                              <XCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                              <pre className="whitespace-pre-wrap break-words flex-1">{job.error}</pre>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Integrated Watch Folder Automation Panel matching Mockup 14 */}
      <div className="ob-card overflow-hidden">
        <div
          className="px-4 py-3 flex flex-wrap items-center justify-between gap-3"
          style={{ backgroundColor: 'var(--bg-surface)' }}
        >
          <div className="flex items-center gap-3 min-w-0">
            <div
              className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0 relative"
              style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
            >
              <FolderOpen className="w-4 h-4" />
              {activeWatchCount > 0 && (
                <span
                  className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full"
                  style={{ backgroundColor: 'var(--accent)' }}
                />
              )}
            </div>
            <div className="min-w-0">
              <div className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                Watch Folder Automation
              </div>
              <div className="text-xs truncate" style={{ color: 'var(--text-muted)' }}>
                {firstActiveWatch
                  ? `${firstActiveWatch.path} → ${formatActionLabel(firstActiveWatch.action)} (${activeWatchCount} active · polling via chokidar)`
                  : 'Automatically process new files dropped into monitored local folders'}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setWatchPanelExpanded((v) => !v)}
              className="ob-btn-ghost px-3 py-1.5 text-xs font-medium"
            >
              {watchPanelExpanded ? 'Hide Rules' : 'Configure Rules'}
            </button>
            <button
              type="button"
              onClick={() => void loadWatchData()}
              className="ob-btn-ghost p-1.5"
              title="Refresh watch folders"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
            {firstActiveWatch && (
              <button
                type="button"
                onClick={() => hasElectronApi() && void getApi().shell.openPath(firstActiveWatch.path)}
                className="ob-btn-ghost px-3 py-1.5 text-xs font-medium flex items-center gap-1.5"
              >
                <FolderOpen className="w-3.5 h-3.5" />
                Open Folder
              </button>
            )}
            <button
              type="button"
              onClick={openNewWatchModal}
              className="ob-btn-primary px-3 py-1.5 text-xs font-medium flex items-center gap-1.5"
            >
              <FolderPlus className="w-3.5 h-3.5" />
              Add Watch Folder
            </button>
          </div>
        </div>

        {watchPanelExpanded && (
          <div className="border-t px-4 py-3 space-y-2" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-canvas)' }}>
            {watchFolders.length === 0 ? (
              <div
                className="rounded-lg border border-dashed py-6 px-4 text-center"
                style={{ borderColor: 'var(--border-strong)', color: 'var(--text-muted)' }}
              >
                <div className="text-xs font-medium" style={{ color: 'var(--text-primary)' }}>
                  No Watch Folders configured yet
                </div>
                <div className="text-[11px] mt-1">
                  Monitor any folder (e.g. Downloads or Screenshots) to auto-convert images, compress PDFs, strip EXIF, or run a saved Pipeline.
                </div>
              </div>
            ) : (
              watchFolders.map((wf) => (
                <div
                  key={wf.id}
                  className="rounded-xl border px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3"
                  style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border)' }}
                >
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <button
                      type="button"
                      onClick={() => void handleToggleWatch(wf)}
                      className="w-9 h-5 rounded-full relative transition-colors shrink-0"
                      style={{
                        backgroundColor: wf.enabled ? 'var(--accent)' : 'var(--border-strong)',
                      }}
                      title={wf.enabled ? 'Disable watcher' : 'Enable watcher'}
                    >
                      <span
                        className="absolute top-0.5 w-4 h-4 rounded-full bg-white transition-all"
                        style={{ left: wf.enabled ? '18px' : '2px' }}
                      />
                    </button>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-xs font-semibold font-mono truncate max-w-[320px]" style={{ color: 'var(--text-primary)' }}>
                          {wf.path}
                        </span>
                        <span
                          className="px-2 py-0.5 rounded-full text-[10px] font-medium"
                          style={{ backgroundColor: 'var(--primary-soft)', color: 'var(--primary)' }}
                        >
                          {wf.filePattern}
                        </span>
                        <span
                          className="px-2 py-0.5 rounded-full text-[10px] font-medium"
                          style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
                        >
                          {wf.action === 'run-pipeline'
                            ? `Pipeline: ${pipelines.find((p) => p.id === wf.pipelineId)?.name ?? 'Missing'}`
                            : formatActionLabel(wf.action)}
                        </span>
                      </div>
                      <div className="text-[11px] mt-0.5 flex items-center gap-3 tabular-nums" style={{ color: 'var(--text-subtle)' }}>
                        <span>Out: {wf.outputDir || `${wf.path}\\OmniBox_Output`}</span>
                        <span>·</span>
                        <span>{wf.processedCount} processed</span>
                        <span>·</span>
                        <span>Last: {formatRelativeTime(wf.lastTriggeredAt)}</span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => hasElectronApi() && void getApi().shell.openPath(wf.path)}
                      className="ob-btn-ghost p-1.5"
                      title="Open folder"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditWatchModal(wf)}
                      className="ob-btn-ghost px-2.5 py-1 text-[11px]"
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleRemoveWatch(wf)}
                      className="ob-btn-ghost p-1.5"
                      style={{ color: 'var(--danger)' }}
                      title="Remove watch folder"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </div>

      {/* Add / Edit Watch Folder Modal */}
      {watchModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setWatchModalOpen(false)}
        >
          <div
            className="w-full max-w-lg rounded-xl border shadow-2xl overflow-hidden"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className="px-5 py-3.5 border-b flex items-center justify-between"
              style={{ borderColor: 'var(--border)' }}
            >
              <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                {editingWatch ? 'Edit Watch Folder Rule' : 'Add Watch Folder Rule'}
              </h2>
              <button type="button" onClick={() => setWatchModalOpen(false)} style={{ color: 'var(--text-muted)' }}>
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-3.5">
              <div>
                <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--text-muted)' }}>
                  Source Folder to Watch
                </label>
                <div className="flex gap-1.5">
                  <input
                    value={wfPath}
                    onChange={(e) => setWfPath(e.target.value)}
                    placeholder="C:\Users\...\Downloads"
                    className="ob-input flex-1 px-2.5 py-1.5 text-xs font-mono"
                  />
                  <button
                    type="button"
                    onClick={async () => {
                      if (!hasElectronApi()) return;
                      const picked = await getApi().dialog.openFolder({ title: 'Select folder to watch' });
                      if (picked) setWfPath(picked);
                    }}
                    className="ob-btn-ghost px-3 text-xs flex items-center gap-1"
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                    Browse
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--text-muted)' }}>
                  Automatic Action
                </label>
                <select
                  value={wfAction}
                  onChange={(e) => {
                    const next = e.target.value as WatchFolder['action'];
                    setWfAction(next);
                    const def = WATCH_ACTIONS.find((a) => a.value === next);
                    if (def && !editingWatch) setWfPattern(def.defaultPattern);
                  }}
                  className="ob-input w-full px-2.5 py-2 text-xs"
                >
                  {WATCH_ACTIONS.map((a) => (
                    <option key={a.value} value={a.value}>
                      {a.label}
                    </option>
                  ))}
                </select>
              </div>

              {wfAction === 'run-pipeline' && (
                <div>
                  <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--text-muted)' }}>
                    Saved Pipeline
                  </label>
                  <select
                    value={wfPipelineId}
                    onChange={(e) => setWfPipelineId(e.target.value)}
                    className="ob-input w-full px-2.5 py-2 text-xs"
                  >
                    {pipelines.length === 0 ? (
                      <option value="">No saved pipelines yet — save one in Pipelines view</option>
                    ) : (
                      pipelines.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))
                    )}
                  </select>
                </div>
              )}

              <div>
                <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--text-muted)' }}>
                  File Filter Pattern (globs separated by ;)
                </label>
                <input
                  value={wfPattern}
                  onChange={(e) => setWfPattern(e.target.value)}
                  placeholder="*.png;*.jpg"
                  className="ob-input w-full px-2.5 py-1.5 text-xs font-mono"
                />
              </div>

              <div>
                <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--text-muted)' }}>
                  Destination Folder (optional — defaults to OmniBox_Output inside source)
                </label>
                <div className="flex gap-1.5">
                  <input
                    value={wfOutputDir}
                    onChange={(e) => setWfOutputDir(e.target.value)}
                    placeholder="Leave blank for <source>\OmniBox_Output"
                    className="ob-input flex-1 px-2.5 py-1.5 text-xs font-mono"
                  />
                  <button
                    type="button"
                    onClick={async () => {
                      if (!hasElectronApi()) return;
                      const picked = await getApi().dialog.openFolder({ title: 'Select destination folder' });
                      if (picked) setWfOutputDir(picked);
                    }}
                    className="ob-btn-ghost px-3 text-xs"
                  >
                    Browse
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between pt-1">
                <label className="flex items-center gap-2 text-xs cursor-pointer" style={{ color: 'var(--text-primary)' }}>
                  <input
                    type="checkbox"
                    checked={wfEnabled}
                    onChange={(e) => setWfEnabled(e.target.checked)}
                    className="accent-[var(--accent)]"
                  />
                  Enable watcher immediately
                </label>
                <label className="flex items-center gap-2 text-xs cursor-pointer" style={{ color: 'var(--text-muted)' }}>
                  <input
                    type="checkbox"
                    checked={wfDeleteOriginal}
                    onChange={(e) => setWfDeleteOriginal(e.target.checked)}
                  />
                  Delete original after success
                </label>
              </div>
            </div>

            <div
              className="px-5 py-3 border-t flex items-center justify-end gap-2"
              style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-elevated)' }}
            >
              <button type="button" onClick={() => setWatchModalOpen(false)} className="ob-btn-ghost px-3 py-1.5 text-xs">
                Cancel
              </button>
              <button
                type="button"
                disabled={wfSaving || !wfPath.trim()}
                onClick={() => void handleSaveWatchFolder()}
                className="ob-btn-primary px-4 py-1.5 text-xs font-semibold"
              >
                {wfSaving ? 'Saving…' : editingWatch ? 'Save Changes' : 'Create Watcher'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Quick Add Task Modal */}
      {addTaskOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setAddTaskOpen(false)}
        >
          <div
            className="w-full max-w-md rounded-xl border shadow-2xl overflow-hidden"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 border-b flex items-center justify-between" style={{ borderColor: 'var(--border)' }}>
              <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                Add Task to Batch Queue
              </h2>
              <button type="button" onClick={() => setAddTaskOpen(false)} style={{ color: 'var(--text-muted)' }}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-2">
              {[
                { label: 'Download Media URL', desc: 'Analyze & queue video/audio with yt-dlp', route: 'downloader' as const, icon: Download },
                { label: 'Universal File Converter', desc: 'Batch convert video, audio, images, data', route: 'converters' as const, icon: Layers },
                { label: 'Run Visual Pipeline', desc: 'Chain trim, reframe, compress & export', route: 'pipelines' as const, icon: Workflow },
                { label: 'Add Watch Folder Rule', desc: 'Auto-process incoming files with chokidar', route: null, icon: FolderPlus },
              ].map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.label}
                    type="button"
                    onClick={() => {
                      setAddTaskOpen(false);
                      if (item.route) onNavigate(item.route);
                      else openNewWatchModal();
                    }}
                    className="w-full flex items-center gap-3 px-3.5 py-2.5 rounded-lg border text-left transition-colors hover:opacity-90"
                    style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border)' }}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <div>
                      <div className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                        {item.label}
                      </div>
                      <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        {item.desc}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
