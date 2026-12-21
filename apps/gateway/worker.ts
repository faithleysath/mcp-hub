import { DurableObject } from "cloudflare:workers";
import { Windows } from "./platform/limits";
export { default, FeedbackLedger } from "./index";
export class RateLimitDO extends DurableObject {
  private windows = new Windows();
  async fetch(r: Request) {
    return Response.json(
      this.windows.take(await r.json<Parameters<Windows["take"]>[0]>()),
    );
  }
}
