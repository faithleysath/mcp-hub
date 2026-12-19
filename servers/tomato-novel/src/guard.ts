export class Busy extends Error {}
export class Expired extends Error {}
let pending = 0,
  tail = Promise.resolve();
// A timeout must not release shared WASM memory while its guest is unwinding.
export async function serialize<T>(
  parent: AbortSignal,
  fn: (signal: AbortSignal) => Promise<T>,
  ms = 27000,
) {
  if (pending >= 9) throw new Busy();
  pending++;
  const abort = new AbortController(),
    signal = AbortSignal.any([parent, abort.signal]);
  const timer = setTimeout(() => abort.abort(new Expired()), ms);
  const job = tail.then(() => {
    signal.throwIfAborted();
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
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
  }
}
