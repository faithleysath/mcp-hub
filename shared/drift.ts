export const observedEndpoints = [
  "API-089",
  "API-157",
  "API-092",
  "API-123",
  "API-130",
  "playlist",
  "privatePlaylist",
  "tracks",
  "intelligence",
] as const;
export const driftLimit = 12;
const outcomes = [
  "transport",
  "decode",
  "rejected",
  "empty",
  "shape",
  "semantic",
] as const;
export type Drift = {
  endpoint: (typeof observedEndpoints)[number];
  outcome: (typeof outcomes)[number];
};
export type Observer = (event: Drift) => void;
export function observe(
  sink: Observer | undefined,
  endpoint: string,
  outcome: Drift["outcome"],
) {
  try {
    if (
      sink &&
      observedEndpoints.some((id) => id === endpoint) &&
      outcomes.includes(outcome)
    )
      sink({ endpoint: endpoint as Drift["endpoint"], outcome });
  } catch {
    /* Diagnostics cannot affect a read or its fallback. */
  }
}
export function collectDrift(target: { drift?: Drift[] }): Observer {
  return ({ endpoint, outcome }) => {
    if (!observedEndpoints.includes(endpoint) || !outcomes.includes(outcome))
      return;
    const events = (target.drift ??= []);
    if (
      events.length < driftLimit &&
      !events.some((e) => e.endpoint === endpoint && e.outcome === outcome)
    )
      events.push({ endpoint, outcome });
  };
}

// Only recheck the structural contract on failure to distinguish semantic rejection.
export function interpret<T>(
  sink: Observer | undefined,
  endpoint: Drift["endpoint"],
  wire: { safeParse(value: unknown): { success: boolean } },
  raw: unknown,
  decode: () => T,
  empty: (result: T) => boolean,
): T {
  if (!sink) return decode();
  let value: T;
  try {
    value = decode();
  } catch (error) {
    try {
      observe(
        sink,
        endpoint,
        wire.safeParse(raw).success ? "semantic" : "shape",
      );
    } catch {
      /* Preserve the original failure. */
    }
    throw error;
  }
  try {
    if (empty(value)) observe(sink, endpoint, "empty");
  } catch {
    /* Preserve the result. */
  }
  return value;
}
