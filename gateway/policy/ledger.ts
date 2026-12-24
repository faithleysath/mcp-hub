import { Budget } from "./budget";
import { Inference } from "./inference";
import { UsageSnapshot } from "../features/usage";
import type { Feedback } from "../../shared/tools";
export type Submission = {
  channel: "web" | "mcp";
  service: string;
  ip: string;
  fingerprint: string;
  feedback: Feedback;
};
export class HubLedger {
  private budget: Budget;
  private ai: Inference;
  private usage: UsageSnapshot;
  constructor(ctx: DurableObjectState) {
    this.budget = new Budget(ctx.storage);
    this.ai = new Inference(ctx.storage);
    this.usage = new UsageSnapshot(ctx.storage.sql);
  }
  async fetch(r: Request) {
    const path = new URL(r.url).pathname;
    const data = r.method === "POST" ? await r.json<any>() : null;
    switch (path) {
      case "/neurons":
        return Response.json(this.ai.usage());
      case "/lookup":
        return Response.json(this.ai.lookup(data.keys, data.asr));
      case "/asr":
        return Response.json(this.ai.startAsr(data.blocks, data.paid));
      case "/start":
        return Response.json(this.ai.start(data));
      case "/finish":
        return Response.json(this.ai.finish(data));
      case "/usage":
        return Response.json(this.usage.get(data));
      case "/quota":
        return Response.json(this.budget.remaining(), {
          headers: { "Cache-Control": "public, max-age=30" },
        });
      case "/feedback":
        return Response.json(
          this.budget.reserve(data.action, data.s, data.issue),
        );
      default:
        return new Response(null, { status: 404 });
    }
  }
}
