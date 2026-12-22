export class Busy extends Error {}
export class Expired extends Error {}
export function metrics() {
  return {
    queueMs: 0,
    execMs: 0,
    readsFailed: 0,
    writesFailed: 0,
    oversized: 0,
  };
}
let pending = 0,
  tail = Promise.resolve();
// A timeout must not release shared WASM memory while its guest is unwinding.
export async function serialize<T>(
  parent: AbortSignal,
  fn: (signal: AbortSignal) => Promise<T>,
  ms = 27000,
  stats = metrics(),
) {
  if (pending >= 9) throw new Busy();
  const queued = Date.now();
  let started: number | undefined;
  pending++;
  const abort = new AbortController(),
    signal = AbortSignal.any([parent, abort.signal]);
  const timer = setTimeout(() => abort.abort(new Expired()), ms);
  const job = tail.then(() => {
    signal.throwIfAborted();
    started = Date.now();
    return fn(signal);
  });
  tail = job
    .then(
      () => {},
      () => {},
    )
    .finally(() => {
      pending--;
    });
  let rejectTimeout: (reason: unknown) => void;
  const timeout = new Promise<never>((_, reject) => {
    rejectTimeout = reject;
  });
  const cancel = () => rejectTimeout(signal.reason);
  signal.addEventListener("abort", cancel, { once: true });
  try {
    return await Promise.race([job, timeout]);
  } finally {
    const end = Date.now();
    stats.queueMs = (started ?? end) - queued;
    stats.execMs = end - (started ?? end);
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
  }
}
