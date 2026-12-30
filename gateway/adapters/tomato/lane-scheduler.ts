import { TomatoError } from "../../../servers/tomato-novel/errors";

type Timer = ReturnType<typeof setTimeout>;

type Entry<T> = {
  exclusive: boolean;
  pacingMs: number;
  run: () => Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
  signal: AbortSignal | undefined;
  abort: (() => void) | undefined;
};

export type LaneSchedulerOptions = {
  now?: () => number;
  setTimer?: (callback: () => void, ms: number) => Timer;
  clearTimer?: (timer: Timer) => void;
  maxConcurrency?: number;
  queueLimit?: number;
};

export class LaneScheduler {
  private readonly now: () => number;
  private readonly setTimer: (callback: () => void, ms: number) => Timer;
  private readonly clearTimer: (timer: Timer) => void;
  private readonly maxConcurrency: number;
  private readonly queueLimit: number;
  private readonly queue: Entry<unknown>[] = [];
  private active = 0;
  private exclusive = false;
  private timer: Timer | undefined;
  private lastStartAt = 0;

  constructor(options: LaneSchedulerOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.setTimer =
      options.setTimer ?? ((callback, ms) => setTimeout(callback, ms));
    this.clearTimer = options.clearTimer ?? ((timer) => clearTimeout(timer));
    this.maxConcurrency = options.maxConcurrency ?? 3;
    this.queueLimit = options.queueLimit ?? 16;
  }

  get snapshot() {
    return {
      queued: this.queue.length,
      active: this.active,
      exclusive: this.exclusive,
    };
  }

  run<T>(
    run: () => Promise<T>,
    options: {
      pacingMs?: number;
      exclusive?: boolean;
      signal?: AbortSignal;
    } = {},
  ): Promise<T> {
    if (this.queue.length + this.active >= this.queueLimit)
      return Promise.reject(
        new TomatoError("BUSY", "Runtime lane queue is full", {
          retryable: true,
          retryAfterSec: 3,
        }),
      );
    return new Promise<T>((resolve, reject) => {
      const entry: Entry<T> = {
        run,
        resolve,
        reject,
        exclusive: options.exclusive ?? false,
        pacingMs: options.pacingMs ?? 0,
        signal: options.signal,
        abort: undefined,
      };
      const abort = () => {
        const index = this.queue.indexOf(entry as Entry<unknown>);
        if (index >= 0) this.queue.splice(index, 1);
        reject(new TomatoError("INTERRUPTED", "Cancelled before dispatch"));
        this.drain();
      };
      entry.abort = abort;
      if (options.signal?.aborted) return abort();
      options.signal?.addEventListener("abort", abort, { once: true });
      this.queue.push(entry as Entry<unknown>);
      this.drain();
    });
  }

  private drain() {
    if (this.timer !== undefined) this.clearTimer(this.timer);
    this.timer = undefined;
    const head = this.queue[0];
    if (
      !head ||
      this.exclusive ||
      (head.exclusive && this.active > 0) ||
      this.active >= this.maxConcurrency
    )
      return;
    const wait = this.lastStartAt + head.pacingMs - this.now();
    if (wait > 0) {
      this.timer = this.setTimer(() => this.drain(), wait);
      return;
    }
    this.queue.shift();
    this.lastStartAt = this.now();
    this.active++;
    this.exclusive = head.exclusive;
    head.signal?.removeEventListener("abort", head.abort as () => void);
    const execute = async () => {
      try {
        return await head.run();
      } finally {
        this.active--;
        this.exclusive = false;
        this.drain();
      }
    };
    void execute().then(head.resolve, head.reject);
    if (this.queue.length) this.drain();
  }
}
