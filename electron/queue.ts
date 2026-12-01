import { randomUUID } from 'node:crypto';
import { renameSync, writeFileSync } from 'node:fs';
import type { ModelId, QueueItem, QueueState, QueueStatus } from '../shared/api';
import { validateModel } from './transcribe';

/** Runs one item and resolves to its project id. */
export type RunJob = (item: QueueItem, signal: AbortSignal) => Promise<string>;

const STATUSES: QueueStatus[] = ['waiting', 'running', 'done', 'failed', 'cancelled', 'interrupted'];
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * Files are transcribed one at a time, in order (one job keeps the VRAM free for it). Every change is reported
 * through `changed`, which also saves the list, so it survives a crash or restart: the item that was running comes
 * back as "interrupted" (retry it), and waiting items wait for the user to start the queue again.
 */
export class Queue {
  private items: QueueItem[] = [];
  private paused = false;
  private running: AbortController | null = null;
  private quitting = false;

  constructor(private readonly runJob: RunJob, private readonly changed: (state: QueueState) => void) {}

  get state(): QueueState {
    return { items: this.items.map((i) => ({ ...i })), paused: this.paused };
  }

  /** Restores a saved list. Items that do not look like queue items are dropped and returned for the log. */
  restore(saved: unknown): unknown[] {
    const dropped: unknown[] = [];
    for (const item of Array.isArray(saved) ? saved : []) {
      try {
        const { id, file, status, error, jobId } = item as Record<string, unknown>;
        if (typeof id !== 'string' || typeof file !== 'string' || !STATUSES.includes(status as QueueStatus)) throw new Error('bad item');
        const restored: QueueItem = { id, file, model: validateModel((item as Record<string, unknown>)['model']), status: status as QueueStatus };
        if (typeof error === 'string') restored.error = error;
        if (typeof jobId === 'string') restored.jobId = jobId;
        if (restored.status === 'running') {
          restored.status = 'interrupted';
          restored.error = 'The app closed while this file was being transcribed.';
        }
        this.items.push(restored);
      } catch {
        dropped.push(item);
      }
    }
    this.paused = this.items.some((i) => i.status === 'waiting');
    this.changed(this.state);
    return dropped;
  }

  add(files: string[], model: ModelId): void {
    for (const file of files) this.items.push({ id: randomUUID(), file, model, status: 'waiting' });
    this.resume();
  }

  cancel(id: unknown): void {
    const item = this.find(id);
    if (item.status === 'running') this.running?.abort(); // the runner marks it cancelled
    else if (item.status === 'waiting') this.set(item, 'cancelled');
  }

  retry(id: unknown): void {
    const item = this.find(id);
    if (item.status !== 'failed' && item.status !== 'cancelled' && item.status !== 'interrupted') return;
    this.set(item, 'waiting');
    this.resume();
  }

  remove(id: unknown): void {
    const item = this.find(id);
    if (item.status === 'running') throw new Error('Cancel this file before removing it from the queue.');
    this.items = this.items.filter((i) => i !== item);
    this.changed(this.state);
  }

  resume(): void {
    this.paused = false;
    this.changed(this.state);
    this.next();
  }

  /** The app is quitting: stop the running job but leave it marked running, so the next start shows it as interrupted. */
  quit(): void {
    this.quitting = true;
    this.running?.abort();
  }

  private find(id: unknown): QueueItem {
    const item = this.items.find((i) => i.id === id);
    if (!item) throw new Error('This file is no longer in the queue.');
    return item;
  }

  private set(item: QueueItem, status: QueueStatus, extra: Partial<QueueItem> = {}): void {
    delete item.error;
    Object.assign(item, { status }, extra);
    this.changed(this.state);
  }

  private next(): void {
    if (this.running || this.paused || this.quitting) return;
    const item = this.items.find((i) => i.status === 'waiting');
    if (!item) return;
    const abort = new AbortController();
    this.running = abort;
    this.set(item, 'running');
    this.runJob({ ...item }, abort.signal).then(
      (jobId) => this.set(item, 'done', { jobId }),
      (err: unknown) => {
        if (this.quitting) return;
        if (abort.signal.aborted) this.set(item, 'cancelled');
        else this.set(item, 'failed', { error: message(err) });
      },
    ).finally(() => {
      this.running = null;
      this.next();
    });
  }
}

/** Saves the list synchronously (it is small), via a temp file + rename so a crash never leaves half a file. */
export function writeQueueFile(file: string, state: QueueState): void {
  writeFileSync(`${file}.tmp`, JSON.stringify(state.items, null, 2), 'utf8');
  renameSync(`${file}.tmp`, file);
}
