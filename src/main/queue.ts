import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import type { QueueJob, QueueJobKind, QueueSnapshot } from '../shared/ipc-schema';

export interface JobRunHelpers {
  signal: AbortSignal;
  reportProgress: (patch: {
    progress?: number;
    speedBytesPerSec?: number;
    speedLabel?: string;
    downloadedBytes?: number;
    totalBytes?: number;
    etaSeconds?: number;
    etaLabel?: string;
    subtitle?: string;
    outputPath?: string;
  }) => void;
}

export type JobExecutor = (job: QueueJob, helpers: JobRunHelpers) => Promise<{
  outputPath?: string;
  totalBytes?: number;
} | void>;

interface InternalJob {
  data: QueueJob;
  executor: JobExecutor;
  abortController: AbortController | null;
  /** Live executor invocation, if any. Held until it settles so a paused/
   *  cancelled job whose worker ignores the AbortSignal cannot have its
   *  slot reused (and a second writer started) while it still runs. */
  execution: Promise<unknown> | null;
  /** Monotonic per-entry invocation token; stale completions are ignored. */
  executionToken: number;
  /** True when restored from disk after a crash/restart (no live closure). */
  recovered?: boolean;
}

export class JobQueue extends EventEmitter {
  private jobs = new Map<string, InternalJob>();
  private maxConcurrent: number;
  private emitTimer: NodeJS.Timeout | null = null;
  private lastEmitAt = 0;

  constructor(maxConcurrent = 3) {
    super();
    const safe = Number.isFinite(maxConcurrent) ? maxConcurrent : 3;
    this.maxConcurrent = Math.max(1, Math.min(16, Math.round(safe)));
  }

  setConcurrency(limit: number): number {
    const safe = Number.isFinite(limit) ? limit : this.maxConcurrent;
    this.maxConcurrent = Math.max(1, Math.min(16, Math.round(safe)));
    this.scheduleEmit(true);
    this.pump();
    return this.maxConcurrent;
  }

  getConcurrency(): number {
    return this.maxConcurrent;
  }

  enqueue(
    spec: {
      kind: QueueJobKind;
      title: string;
      subtitle?: string;
      source?: string;
      outputPath?: string;
      outputDir?: string;
      formatLabel?: string;
      engineLabel?: string;
      priority?: number;
      totalBytes?: number;
      meta?: Record<string, unknown>;
    },
    executor: JobExecutor,
  ): QueueJob {
    const id = crypto.randomUUID();
    const job: QueueJob = {
      id,
      kind: spec.kind,
      title: spec.title,
      subtitle: spec.subtitle,
      source: spec.source,
      outputPath: spec.outputPath,
      outputDir: spec.outputDir,
      formatLabel: spec.formatLabel,
      engineLabel: spec.engineLabel,
      status: 'pending',
      priority: spec.priority ?? 0,
      progress: 0,
      totalBytes: spec.totalBytes,
      createdAt: Date.now(),
      meta: spec.meta,
    };

    this.jobs.set(id, { data: job, executor, abortController: null, execution: null, executionToken: 0 });
    this.scheduleEmit(true);
    this.pump();
    return { ...job };
  }

  getSnapshot(): QueueSnapshot {
    const list = Array.from(this.jobs.values())
      .map((j) => ({ ...j.data }))
      .sort((a, b) => {
        const order = { running: 0, pending: 1, paused: 2, failed: 3, cancelled: 4, completed: 5 };
        if (order[a.status] !== order[b.status]) return order[a.status] - order[b.status];
        if (a.priority !== b.priority) return b.priority - a.priority;
        return b.createdAt - a.createdAt;
      });

    let activeCount = 0;
    let pendingCount = 0;
    let completedCount = 0;
    let failedCount = 0;
    let totalSpeedBytesPerSec = 0;

    for (const j of list) {
      if (j.status === 'running') {
        activeCount++;
        totalSpeedBytesPerSec += j.speedBytesPerSec ?? 0;
      } else if (j.status === 'pending') pendingCount++;
      else if (j.status === 'completed') completedCount++;
      else if (j.status === 'failed') failedCount++;
    }

    return {
      jobs: list,
      activeCount,
      pendingCount,
      completedCount,
      failedCount,
      totalSpeedBytesPerSec,
      maxConcurrent: this.maxConcurrent,
    };
  }

  pause(jobId: string): boolean {
    const entry = this.jobs.get(jobId);
    if (!entry) return false;
    if (entry.data.status === 'pending') {
      entry.data.status = 'paused';
      this.scheduleEmit(true);
      return true;
    }
    if (entry.data.status === 'running') {
      entry.data.status = 'paused';
      entry.abortController?.abort();
      entry.abortController = null;
      this.scheduleEmit(true);
      // The slot frees when the executor actually settles (settle handler
      // pumps), not immediately — signal-blind workers may still be writing.
      if (!entry.execution) this.pump();
      return true;
    }
    return false;
  }

  resume(jobId: string): boolean {
    const entry = this.jobs.get(jobId);
    if (!entry || entry.data.status !== 'paused') return false;
    entry.data.status = 'pending';
    entry.data.error = undefined;
    this.scheduleEmit(true);
    this.pump();
    return true;
  }

  cancel(jobId: string): boolean {
    const entry = this.jobs.get(jobId);
    if (!entry) return false;
    if (entry.data.status === 'completed' || entry.data.status === 'cancelled') return false;
    entry.data.status = 'cancelled';
    entry.data.speedBytesPerSec = 0;
    entry.data.speedLabel = undefined;
    entry.abortController?.abort();
    entry.abortController = null;
    this.scheduleEmit(true);
    if (!entry.execution) this.pump();
    return true;
  }

  retry(jobId: string): boolean {
    const entry = this.jobs.get(jobId);
    if (!entry || entry.recovered) return false;
    if (entry.data.status !== 'failed' && entry.data.status !== 'cancelled') return false;
    entry.data.status = 'pending';
    entry.data.progress = 0;
    entry.data.error = undefined;
    entry.data.speedBytesPerSec = 0;
    entry.data.speedLabel = undefined;
    entry.data.startedAt = undefined;
    entry.data.completedAt = undefined;
    this.scheduleEmit(true);
    this.pump();
    return true;
  }

  remove(jobId: string): boolean {
    const entry = this.jobs.get(jobId);
    if (!entry) return false;
    if (entry.data.status === 'running') {
      entry.data.status = 'cancelled';
      entry.abortController?.abort();
    }
    this.jobs.delete(jobId);
    this.scheduleEmit(true);
    this.pump();
    return true;
  }

  /** Restore persisted jobs after crash/restart. Running/pending jobs cannot
   *  resume dead closures safely, so they are surfaced as failed with a clear
   *  restart-recovery message and blocked from fake retries. */
  restoreSnapshot(jobs: QueueJob[]): number {
    let interrupted = 0;
    const now = Date.now();
    for (const raw of jobs.slice(0, 200)) {
      if (!raw || !raw.id || this.jobs.has(raw.id)) continue;
      const wasActive = raw.status === 'running' || raw.status === 'pending' || raw.status === 'paused';
      const restored: QueueJob = {
        ...raw,
        status: wasActive ? 'failed' : raw.status,
        speedBytesPerSec: 0,
        speedLabel: undefined,
        etaLabel: undefined,
        completedAt: wasActive ? now : raw.completedAt,
        error: wasActive
          ? raw.error || 'Interrupted by app restart — re-run from the source tool.'
          : raw.error,
        meta: { ...(raw.meta ?? {}), recovered: true },
      };
      if (wasActive) interrupted++;
      this.jobs.set(restored.id, {
        data: restored,
        executor: async () => {
          throw new Error('Job was interrupted by an app restart; please re-start it from its tool view.');
        },
        abortController: null,
        execution: null,
        executionToken: 0,
        recovered: true,
      });
    }
    if (this.jobs.size > 0) this.scheduleEmit(true);
    return interrupted;
  }

  /** Abort every running job and clear the emit timer (app quit path). */
  cancelAll(): void {
    for (const entry of this.jobs.values()) {
      if (entry.data.status === 'running' || entry.data.status === 'pending') {
        entry.data.status = 'cancelled';
        entry.data.speedBytesPerSec = 0;
        entry.abortController?.abort();
        entry.abortController = null;
      }
    }
    if (this.emitTimer) {
      clearTimeout(this.emitTimer);
      this.emitTimer = null;
    }
  }

  clearFinished(): number {
    let removed = 0;
    for (const [id, entry] of this.jobs.entries()) {
      if (
        entry.data.status === 'completed' ||
        entry.data.status === 'failed' ||
        entry.data.status === 'cancelled'
      ) {
        this.jobs.delete(id);
        removed++;
      }
    }
    if (removed > 0) this.scheduleEmit(true);
    return removed;
  }

  private pump(): void {
    // A slot is occupied while an executor invocation is live, even if the
    // job was paused/cancelled meanwhile (status no longer 'running').
    const running = Array.from(this.jobs.values()).filter(
      (j) => j.data.status === 'running' || j.execution !== null,
    ).length;
    const slots = this.maxConcurrent - running;
    if (slots <= 0) return;

    const pending = Array.from(this.jobs.values())
      .filter((j) => j.data.status === 'pending')
      .sort((a, b) => b.data.priority - a.data.priority || a.data.createdAt - b.data.createdAt)
      .slice(0, slots);

    for (const entry of pending) {
      this.startJob(entry);
    }
  }

  private startJob(entry: InternalJob): void {
    const ac = new AbortController();
    entry.abortController = ac;
    entry.data.status = 'running';
    entry.data.startedAt = Date.now();
    entry.data.error = undefined;
    this.scheduleEmit(true);

    const helpers: JobRunHelpers = {
      signal: ac.signal,
      reportProgress: (patch) => {
        if (entry.data.status !== 'running') return;
        if (entry.abortController !== ac) return;
        if (typeof patch.progress === 'number') {
          entry.data.progress = Math.max(0, Math.min(100, Math.round(patch.progress * 10) / 10));
        }
        if (patch.speedBytesPerSec !== undefined) entry.data.speedBytesPerSec = patch.speedBytesPerSec;
        if (patch.speedLabel !== undefined) entry.data.speedLabel = patch.speedLabel;
        if (patch.downloadedBytes !== undefined) entry.data.downloadedBytes = patch.downloadedBytes;
        if (patch.totalBytes !== undefined) entry.data.totalBytes = patch.totalBytes;
        if (patch.etaSeconds !== undefined) entry.data.etaSeconds = patch.etaSeconds;
        if (patch.etaLabel !== undefined) entry.data.etaLabel = patch.etaLabel;
        if (patch.subtitle !== undefined) entry.data.subtitle = patch.subtitle;
        if (patch.outputPath !== undefined) entry.data.outputPath = patch.outputPath;
        this.scheduleEmit(false);
      },
    };

    const token = ++entry.executionToken;
    entry.execution = Promise.resolve()
      .then(() => {
        // Cancelled/paused before the executor even started: do not invoke.
        if (ac.signal.aborted) return undefined;
        return entry.executor(entry.data, helpers);
      })
      .then((res) => {
        const isCurrent = entry.executionToken === token;
        if (isCurrent) entry.execution = null;
        if (!isCurrent || ac.signal.aborted || entry.data.status !== 'running') {
          this.pump();
          return;
        }
        entry.data.status = 'completed';
        entry.data.progress = 100;
        entry.data.completedAt = Date.now();
        entry.data.speedBytesPerSec = 0;
        entry.data.speedLabel = undefined;
        entry.data.etaLabel = undefined;
        if (res?.outputPath) entry.data.outputPath = res.outputPath;
        if (res?.totalBytes) entry.data.totalBytes = res.totalBytes;
        entry.abortController = null;
        this.emit('job:completed', { ...entry.data });
        this.scheduleEmit(true);
        this.pump();
      })
      .catch((err: unknown) => {
        const isCurrent = entry.executionToken === token;
        if (isCurrent) entry.execution = null;
        if (
          !isCurrent ||
          ac.signal.aborted ||
          entry.data.status === 'paused' ||
          entry.data.status === 'cancelled'
        ) {
          this.pump();
          return;
        }
        entry.data.status = 'failed';
        entry.data.completedAt = Date.now();
        entry.data.speedBytesPerSec = 0;
        entry.data.speedLabel = undefined;
        entry.data.error = err instanceof Error ? err.message : String(err);
        entry.abortController = null;
        this.emit('job:failed', { ...entry.data });
        this.scheduleEmit(true);
        this.pump();
      });
  }

  private scheduleEmit(immediate: boolean): void {
    const now = Date.now();
    if (immediate || now - this.lastEmitAt > 120) {
      if (this.emitTimer) {
        clearTimeout(this.emitTimer);
        this.emitTimer = null;
      }
      this.lastEmitAt = now;
      this.emit('updated', this.getSnapshot());
      return;
    }
    if (!this.emitTimer) {
      this.emitTimer = setTimeout(() => {
        this.emitTimer = null;
        this.lastEmitAt = Date.now();
        this.emit('updated', this.getSnapshot());
      }, 120);
    }
  }
}
