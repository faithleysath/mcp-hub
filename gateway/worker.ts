import { DurableObject } from "cloudflare:workers";
import { Windows } from "./policy/limits";
export { default, HubLedger } from "./router";
export class RateLimitDO extends DurableObject {
  private windows = new Windows();
  async fetch(r: Request) {
    return Response.json(
      this.windows.take(await r.json<Parameters<Windows["take"]>[0]>()),
    );
  }
}
