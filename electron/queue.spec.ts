import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { QueueItem, QueueState } from '../shared/api';
import { Queue, writeQueueFile } from './queue';

/** A fake job per file that the test finishes or fails by hand. */
function setup() {
  const jobs = new Map<string, { resolve: (id: string) => void; reject: (err: Error) => void; signal: AbortSignal }>();
  const started: string[] = [];
  let state: QueueState = { items: [], paused: false };
  const queue = new Queue((item: QueueItem, signal) => new Promise<string>((resolve, reject) => {
    started.push(item.file);
    jobs.set(item.file, { resolve, reject, signal });
    signal.addEventListener('abort', () => reject(new Error('Cancelled.')));
  }), (s) => (state = s));
  const statuses = () => state.items.map((i) => `${i.file}:${i.status}`);
  const flush = () => new Promise((resolve) => setTimeout(resolve));
  return { queue, jobs, started, statuses, state: () => state, flush };
}

describe('Queue', () => {
  it('runs files one at a time, in order', async () => {
    const t = setup();
    t.queue.add(['a.mp4', 'b.mp4'], 'large-v3');
    expect(t.statuses()).toEqual(['a.mp4:running', 'b.mp4:waiting']);
    expect(t.started).toEqual(['a.mp4']);
    t.jobs.get('a.mp4')!.resolve('job-a');
    await t.flush();
    expect(t.statuses()).toEqual(['a.mp4:done', 'b.mp4:running']);
    expect(t.state().items[0].jobId).toBe('job-a');
  });

  it('keeps going after a failure, which can be retried', async () => {
    const t = setup();
    t.queue.add(['a.mp4', 'b.mp4'], 'large-v3');
    t.jobs.get('a.mp4')!.reject(new Error('The GPU ran out of memory.'));
    await t.flush();
    expect(t.statuses()).toEqual(['a.mp4:failed', 'b.mp4:running']);
    expect(t.state().items[0].error).toBe('The GPU ran out of memory.');
    const a = t.state().items[0].id;
    t.queue.retry(a);
    expect(t.statuses()).toEqual(['a.mp4:waiting', 'b.mp4:running']);
    expect(t.state().items[0].error).toBeUndefined();
    t.jobs.get('b.mp4')!.resolve('job-b');
    await t.flush();
    expect(t.statuses()).toEqual(['a.mp4:running', 'b.mp4:done']);
  });

  it('cancels the running file or a waiting one', async () => {
    const t = setup();
    t.queue.add(['a.mp4', 'b.mp4', 'c.mp4'], 'large-v3');
    const [a, b] = t.state().items.map((i) => i.id);
    t.queue.cancel(b);
    expect(t.statuses()).toEqual(['a.mp4:running', 'b.mp4:cancelled', 'c.mp4:waiting']);
    t.queue.cancel(a);
    await t.flush();
    expect(t.jobs.get('a.mp4')!.signal.aborted).toBe(true);
    expect(t.statuses()).toEqual(['a.mp4:cancelled', 'b.mp4:cancelled', 'c.mp4:running']);
  });

  it('removes finished items but not the running one, and rejects unknown ids', () => {
    const t = setup();
    t.queue.add(['a.mp4', 'b.mp4'], 'large-v3');
    const [a, b] = t.state().items.map((i) => i.id);
    expect(() => t.queue.remove(a)).toThrow(/Cancel this file/);
    t.queue.remove(b);
    expect(t.statuses()).toEqual(['a.mp4:running']);
    expect(() => t.queue.retry('nope')).toThrow(/no longer in the queue/);
  });

  it('after a crash, shows the running file as interrupted and waits for the user to restart the rest', async () => {
    const saved: unknown = [
      { id: '1', file: 'a.mp4', model: 'large-v3', status: 'done', jobId: 'job-a' },
      { id: '2', file: 'b.mp4', model: 'large-v3', status: 'running' },
      { id: '3', file: 'c.mp4', model: 'large-v3-turbo', status: 'waiting' },
      { id: '4', file: 'd.mp4', model: 'tiny', status: 'waiting' }, // damaged: dropped and reported
    ];
    const t = setup();
    expect(t.queue.restore(saved)).toHaveLength(1);
    expect(t.statuses()).toEqual(['a.mp4:done', 'b.mp4:interrupted', 'c.mp4:waiting']);
    expect(t.state().paused).toBe(true);
    expect(t.started).toEqual([]);
    t.queue.resume();
    expect(t.statuses()).toEqual(['a.mp4:done', 'b.mp4:interrupted', 'c.mp4:running']);
  });

  it('on quit, stops the job but leaves it marked running, so the next start shows it as interrupted', async () => {
    const t = setup();
    t.queue.add(['a.mp4', 'b.mp4'], 'large-v3');
    t.queue.quit();
    await t.flush();
    expect(t.jobs.get('a.mp4')!.signal.aborted).toBe(true);
    expect(t.statuses()).toEqual(['a.mp4:running', 'b.mp4:waiting']);
    expect(t.started).toEqual(['a.mp4']);
  });
});

describe('writeQueueFile', () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'queue-test-'));
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it('writes the items so restore() can read them back', async () => {
    const file = path.join(dir, 'queue.json');
    const items: QueueItem[] = [{ id: '1', file: 'D:\\Vidéos\\a.mp4', model: 'large-v3', status: 'waiting' }];
    writeQueueFile(file, { items, paused: false });
    const t = setup();
    t.queue.restore(JSON.parse(await readFile(file, 'utf8')));
    expect(t.state().items).toEqual(items);
  });
});
