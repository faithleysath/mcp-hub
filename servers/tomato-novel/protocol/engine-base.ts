import { TomatoError } from "../errors";
import type { RuntimeDevice } from "./device";
import {
  executeLaneCall,
  executeUserLaneCall,
  makePublicLane,
  type LaneCallSpec,
  type LaneReply,
  type LaneRuntimePorts,
} from "./lanes";

export const H_SINF_B = "https://api5-normal-sinfonlineb.fqnovel.com";
export const H_SINF_A = "https://api5-normal-sinfonlinea.fqnovel.com";
export const H_SINF_C = "https://api5-normal-sinfonlinec.fqnovel.com";
export const H_SSDK = "https://reading.snssdk.com";

export class BaseEngine {
  constructor(
    protected ports: LaneRuntimePorts,
    protected signal: AbortSignal,
  ) {}

  async run(
    spec: Omit<LaneCallSpec, "lane"> & { lane: "public" | "user" },
    trace: string[],
  ): Promise<LaneReply> {
    const publicLane = makePublicLane(
      spec.sign === "j3" ? "j3" : "maicy",
      spec.cookieMode ??
        (spec.sign === "maicy" || spec.sign === undefined
          ? "install_id"
          : "none"),
    );
    try {
      const r =
        spec.lane === "user"
          ? await executeUserLaneCall(
              spec as LaneCallSpec,
              this.ports,
              this.signal,
            )
          : await executeLaneCall(
              spec as LaneCallSpec,
              this.ports,
              this.signal,
              publicLane,
            );
      trace.push(r.traceLabel);
      return r;
    } catch (e) {
      const code = e instanceof TomatoError ? e.code : "REQUEST_FAILED";
      trace.push(`${spec.apiId}:${code}`);
      throw e;
    }
  }

  isRateSignal(r: LaneReply): boolean {
    return (
      r.status === 429 ||
      r.status === 412 ||
      r.code === 110001 ||
      r.code === "110001"
    );
  }

  device(kind: "maicy" | "j3" = "maicy"): Promise<RuntimeDevice> {
    return this.ports.getDevice(kind, this.signal);
  }
}
