// Prioritized preparation work (plan §3). One in-flight task per key:
// re-requesting a key that is already preparing returns the same promise
// (and may promote its priority) instead of starting duplicate work — this
// is what makes manual Next reuse an in-progress preload.

export type PreparationPriority = 'critical' | 'veryHigh' | 'high' | 'medium' | 'low' | 'background';

export const PRIORITY_ORDER: PreparationPriority[] = ['critical', 'veryHigh', 'high', 'medium', 'low', 'background'];

export interface SchedulerContext {
  /** Current song is playing healthily. */
  playbackHealthy?: boolean;
  /** Playback is wanted but currently buffering/recovering. */
  playbackRecovering?: boolean;
  paused?: boolean;
  /** Metered (mobile data) connection. */
  metered?: boolean;
  batterySaver?: boolean;
  reduceMobileData?: boolean;
  batterySaverAware?: boolean;
  online?: boolean;
}

export type PreparationTask<T = unknown> = {
  key: string;
  priority: PreparationPriority;
  run: (signal: AbortSignal) => Promise<T>;
};

interface Entry {
  key: string;
  priority: PreparationPriority;
  run: (signal: AbortSignal) => Promise<unknown>;
  controller: AbortController;
  promise: Promise<unknown>;
  state: 'queued' | 'running' | 'done' | 'failed' | 'canceled';
}

export function priorityAllowed(priority: PreparationPriority, ctx: SchedulerContext): boolean {
  if (ctx.online === false && priority !== 'critical') return false;
  switch (priority) {
    case 'critical':
    case 'veryHigh':
      return true;
    case 'high':
      // Preparing the next queue entry: fine while paused or healthy, but
      // never compete with an active recovery.
      return !ctx.playbackRecovering;
    case 'medium':
      if (ctx.playbackRecovering) return false;
      if (ctx.metered && ctx.reduceMobileData) return false;
      if (ctx.batterySaver && ctx.batterySaverAware) return false;
      return true;
    case 'low':
    case 'background':
      // Speculative work only on a healthy, unmetered, non-saver connection.
      if (!ctx.playbackHealthy && !ctx.paused) return false;
      if (ctx.playbackRecovering) return false;
      if (ctx.metered && ctx.reduceMobileData) return false;
      if (ctx.batterySaver && ctx.batterySaverAware) return false;
      return true;
    default:
      return true;
  }
}

export class PreparationScheduler {
  private entries = new Map<string, Entry>();
  private context: SchedulerContext = {};
  private running = 0;
  private maxParallel = 2;

  constructor(maxParallel = 2) { this.maxParallel = Math.max(1, maxParallel); }

  setContext(ctx: SchedulerContext): void {
    this.context = { ...this.context, ...ctx };
    this.pump();
  }

  /** Queue (or reuse/promote) preparation for `key`. */
  enqueue<T>(task: PreparationTask<T>): Promise<T> {
    const existing = this.entries.get(task.key);
    if (existing && (existing.state === 'queued' || existing.state === 'running')) {
      if (PRIORITY_ORDER.indexOf(task.priority) < PRIORITY_ORDER.indexOf(existing.priority)) {
        existing.priority = task.priority;
      }
      return existing.promise as Promise<T>;
    }
    const controller = new AbortController();
    const entry: Entry = {
      key: task.key, priority: task.priority, run: task.run as PreparationTask['run'],
      controller, promise: null as unknown as Promise<unknown>, state: 'queued',
    };
    entry.promise = new Promise<unknown>((resolve, reject) => {
      controller.signal.addEventListener('abort', () => reject(Object.assign(new Error('Canceled'), { name: 'AbortError' })), { once: true });
      entry.run = async (signal) => {
        try {
          const value = await task.run(signal);
          entry.state = 'done';
          resolve(value);
          return value;
        } catch (error) {
          entry.state = signal.aborted ? 'canceled' : 'failed';
          reject(error);
          throw error;
        }
      };
    });
    // Callers that only fire-and-forget must not produce unhandled rejections.
    entry.promise.catch(() => {});
    this.entries.set(task.key, entry);
    this.pump();
    return entry.promise as Promise<T>;
  }

  cancel(key: string): boolean {
    const entry = this.entries.get(key);
    if (!entry || entry.state === 'done' || entry.state === 'failed' || entry.state === 'canceled') return false;
    entry.state = 'canceled';
    entry.controller.abort();
    this.entries.delete(key);
    return true;
  }

  /** Cancel everything not in `keep` (rapid skipping obsoletes old prepares). */
  cancelObsolete(keep: Iterable<string>): void {
    const keepSet = new Set(keep);
    for (const key of [...this.entries.keys()]) if (!keepSet.has(key)) this.cancel(key);
  }

  has(key: string): boolean {
    const entry = this.entries.get(key);
    return Boolean(entry && (entry.state === 'queued' || entry.state === 'running'));
  }

  status(key: string): { state: string; priority: PreparationPriority } | null {
    const entry = this.entries.get(key);
    return entry ? { state: entry.state, priority: entry.priority } : null;
  }

  private pump(): void {
    while (this.running < this.maxParallel) {
      const queued = [...this.entries.values()]
        .filter((e) => e.state === 'queued')
        .sort((a, b) => PRIORITY_ORDER.indexOf(a.priority) - PRIORITY_ORDER.indexOf(b.priority));
      const next = queued.find((e) => priorityAllowed(e.priority, this.context));
      if (!next) return;
      next.state = 'running';
      this.running++;
      const done = () => { this.running--; this.pump(); };
      next.run(next.controller.signal).then(done, done);
    }
  }
}
