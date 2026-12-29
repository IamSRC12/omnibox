import { describe, expect, it } from 'vitest';
import { JobQueue } from '../queue';
import { TOOLS_CATALOG } from '../../shared/tools-catalog';

describe('JobQueue', () => {
  it('clamps concurrency between 1 and 16', () => {
    const q = new JobQueue(0);
    expect(q.getConcurrency()).toBe(1);
    expect(q.setConcurrency(99)).toBe(16);
    expect(q.setConcurrency(4)).toBe(4);
    expect(q.setConcurrency(Number.NaN)).toBe(4);
  });

  it('executes jobs up to completion and tracks counts in snapshot', async () => {
    const q = new JobQueue(2);
    const done = new Promise<void>((resolve) => {
      q.on('updated', (snap) => {
        if (snap.completedCount === 2) resolve();
      });
    });

    q.enqueue({ kind: 'convert', title: 'Job A', priority: 1 }, async () => ({ outputPath: '/tmp/a.mp4' }));
    q.enqueue({ kind: 'convert', title: 'Job B', priority: 5 }, async () => ({ outputPath: '/tmp/b.mp4' }));

    await done;
    const snap = q.getSnapshot();
    expect(snap.completedCount).toBe(2);
    expect(snap.activeCount).toBe(0);
    expect(snap.pendingCount).toBe(0);
    expect(snap.failedCount).toBe(0);
    expect(snap.jobs[0].title).toBe('Job B');
  });

  it('pauses and aborts running jobs safely', async () => {
    const q = new JobQueue(1);
    let aborted = false;

    const job = q.enqueue({ kind: 'download', title: 'Long job' }, async (_j, helpers) => {
      await new Promise<void>((resolve) => {
        helpers.signal.addEventListener('abort', () => {
          aborted = true;
          resolve();
        });
      });
    });

    // Wait one tick so the executor starts and registers its abort listener.
    await new Promise((r) => setTimeout(r, 10));
    expect(q.pause(job.id)).toBe(true);
    await new Promise((r) => setTimeout(r, 20));
    expect(aborted).toBe(true);
    expect(q.getSnapshot().jobs.find((j) => j.id === job.id)?.status).toBe('paused');
  });
});

describe('TOOLS_CATALOG', () => {
  it('contains unique IDs and non-empty metadata', () => {
    expect(TOOLS_CATALOG.length).toBeGreaterThan(50);
    const ids = new Set(TOOLS_CATALOG.map((t) => t.id));
    expect(ids.size).toBe(TOOLS_CATALOG.length);
    for (const item of TOOLS_CATALOG) {
      expect(item.name.trim().length).toBeGreaterThan(0);
      expect(item.category.trim().length).toBeGreaterThan(0);
      expect(item.description.trim().length).toBeGreaterThan(0);
    }
  });
});
