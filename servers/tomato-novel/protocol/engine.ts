import { BaseEngine } from "./engine-base";
import { PublicRecipes } from "./engine-public";
import { UserRecipes } from "./engine-user";
import type { LaneRuntimePorts } from "./lanes";

export class TomatoProtocolEngine {
  readonly pub: PublicRecipes;
  readonly usr: UserRecipes;
  private base: BaseEngine;

  constructor(ports: LaneRuntimePorts, signal: AbortSignal) {
    this.base = new BaseEngine(ports, signal);
    this.pub = new PublicRecipes(ports, signal);
    this.usr = new UserRecipes(this.base);
  }
}

export type { NormalizedTocItem, DecodedChapter } from "./engine-public";
export { BaseEngine } from "./engine-base";
export type { LaneRuntimePorts, LaneCallSpec, LaneReply } from "./lanes";
