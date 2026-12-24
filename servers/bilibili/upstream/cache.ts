import { makeFreshness } from "../../../shared/contracts";
import { valid } from "../contracts";
import { fit } from "../result";
type Entry = {
  value: string;
  fetched_at_ms: number;
  expires_at_ms: number;
  size: number;
};
const entries = new Map<string, Entry>(),
  pending = new Map<string, Promise<Entry>>();
let bytes = 0;
function remove(key: string) {
  bytes -= entries.get(key)?.size ?? 0;
  entries.delete(key);
}
export async function waitFor<T>(job: Promise<T>, signal: AbortSignal) {
  signal.throwIfAborted();
  let abort: () => void;
  const stop = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([job, stop]);
  } finally {
    signal.removeEventListener("abort", abort!);
  }
}
// Stage writes until the public output schema and payload budget have both passed.
export class Dependencies {
  freshness?: ReturnType<typeof makeFreshness>;
  maxAge = Infinity;
  private fetched = Infinity;
  private expires = Infinity;
  private cached = true;
  private writes = new Map<string, Entry>();
  async load(
    key: string,
    seconds: number,
    signal: AbortSignal,
    read: () => Promise<any>,
    admit?: (data: any) => boolean,
  ) {
    signal.throwIfAborted();
    let entry = entries.get(key);
    if (
      entry &&
      Math.min(entry.expires_at_ms, entry.fetched_at_ms + this.maxAge * 1000) >
        Date.now()
    ) {
      entries.delete(key);
      entries.set(key, entry);
    } else {
      this.cached = false;
      let job = pending.get(key);
      if (!job) {
        job = read()
          .then((data) => {
            const fetched_at_ms = Date.now(),
              value = JSON.stringify(data);
            return {
              value,
              fetched_at_ms,
              expires_at_ms: fetched_at_ms + seconds * 1000,
              size: Buffer.byteLength(value) + Buffer.byteLength(key),
            };
          })
          .finally(() => pending.delete(key));
        pending.set(key, job);
      }
      entry = await waitFor(job, signal);
    }
    this.fetched = Math.min(this.fetched, entry.fetched_at_ms);
    this.expires = Math.min(this.expires, entry.expires_at_ms);
    const data = JSON.parse(entry.value);
    if (entries.get(key) !== entry && (!admit || admit(data)))
      this.writes.set(key, entry);
    return data;
  }
  finish(data: Record<string, any>, seconds: number) {
    const fetched = Number.isFinite(this.fetched) ? this.fetched : Date.now();
    const ttl = valid(data)
      ? Math.min(seconds, Math.floor((this.expires - fetched) / 1000))
      : 0;
    data.freshness = makeFreshness(
      ttl,
      this.cached && Number.isFinite(this.fetched),
      new Date(fetched).toISOString(),
    );
    const result = fit(data);
    this.freshness = data.freshness;
    if (valid(result) && ttl > 0) {
      for (const [key, entry] of this.writes) {
        remove(key);
        entries.set(key, entry);
        bytes += entry.size;
      }
      while (entries.size > 512 || bytes > 16 * 1024 * 1024)
        remove(entries.keys().next().value!);
    }
    return result;
  }
}
