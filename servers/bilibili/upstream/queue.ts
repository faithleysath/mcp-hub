import { Fault, isRiskBlocked } from "./failure";
export class Queue {
  private active = 0;
  private starts: number[] = [];
  private waiting: (() => void)[] = [];
  private timer?: ReturnType<typeof setTimeout>;
  private risks: number[] = [];
  guard() {
    const seconds = Math.ceil((this.until - Date.now()) / 1000);
    if (seconds > 0) throw new Fault("429 cooldown", "RATE_LIMITED", seconds);
  }
  risk(err: unknown) {
    if (!isRiskBlocked(err) || !(err instanceof Fault)) return;
    const now = Date.now();
    this.risks = this.risks.filter((t) => t > now - 60000);
    this.risks.push(now);
    if (this.risks.length >= 3) {
      this.until = now + 300000;
      this.risks = [];
    }
    err.retry = Math.max(err.retry ?? 1, Math.ceil((this.until - now) / 1000));
  }
  private until = 0;
  private pump() {
    clearTimeout(this.timer);
    if (!this.waiting.length || this.active >= 3) return;
    const now = Date.now();
    this.starts = this.starts.filter((t) => t > now - 60000);
    const delay = Math.max(
      (this.starts.at(-1) ?? -Infinity) + 350 - now,
      this.starts.length >= 100 ? this.starts[0] + 60000 - now : 0,
    );
    if (delay > 0 && now >= this.until) {
      this.timer = setTimeout(() => this.pump(), delay);
      return;
    }
    this.waiting.shift()!();
    this.pump();
  }
  run<T>(job: () => Promise<T>, signal: AbortSignal): Promise<T> {
    return new Promise((resolve, reject) => {
      this.guard();
      if (this.waiting.length >= 16)
        return reject(new Fault("429 busy; retry later", "BUSY", 1));
      signal.throwIfAborted();
      const abort = () => {
        this.waiting.splice(this.waiting.indexOf(start), 1);
        reject(signal.reason);
      };
      const start = () => {
        signal.removeEventListener("abort", abort);
        try {
          this.guard();
        } catch (e) {
          return reject(e);
        }
        this.starts.push(Date.now());
        this.active++;
        Promise.resolve()
          .then(job)
          .then(resolve, (err) => {
            this.risk(err);
            reject(err);
          })
          .finally(() => {
            this.active--;
            this.pump();
          });
      };
      signal.addEventListener("abort", abort, { once: true });
      this.waiting.push(start);
      this.pump();
    });
  }
}
export const queue = new Queue();
