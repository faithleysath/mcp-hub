export type QrFlowState =
  | { kind: "idle"; epoch: number }
  | { kind: "starting"; epoch: number }
  | {
      kind: "waiting";
      epoch: number;
      attemptId: string;
      expiresAt: number;
      pollMs: number;
      matrix: boolean[][];
    }
  | {
      kind: "scanned";
      epoch: number;
      attemptId: string;
      expiresAt: number;
      pollMs: number;
    }
  | { kind: "expired"; epoch: number }
  | { kind: "failed"; epoch: number; message?: string }
  | { kind: "connected"; epoch: number }
  | { kind: "cancelled"; epoch: number };

export type QrEvent =
  | { type: "start"; epoch: number }
  | {
      type: "started";
      epoch: number;
      attemptId: string;
      expiresAt: number;
      pollMs: number;
      matrix: boolean[][];
    }
  | {
      type: "poll_waiting";
      epoch: number;
      attemptId: string;
      expiresAt?: number;
    }
  | {
      type: "poll_scanned";
      epoch: number;
      attemptId: string;
      expiresAt?: number;
    }
  | { type: "poll_connected"; epoch: number; attemptId: string }
  | { type: "poll_expired"; epoch: number; attemptId: string }
  | { type: "poll_failed"; epoch: number; attemptId: string; message?: string }
  | { type: "cancel"; epoch: number }
  | { type: "close"; epoch: number }
  | { type: "disconnect"; epoch: number };

const isCurrent = (state: QrFlowState, event: QrEvent): boolean => {
  if (event.type === "start") return true;
  if (event.epoch !== state.epoch) return false;
  return !(
    "attemptId" in event &&
    "attemptId" in state &&
    event.attemptId !== state.attemptId
  );
};

export function initialQrState(): QrFlowState {
  return { kind: "idle", epoch: 0 };
}

export function reduceQr(state: QrFlowState, event: QrEvent): QrFlowState {
  if (!isCurrent(state, event)) return state;
  switch (event.type) {
    case "start":
      return { kind: "starting", epoch: event.epoch };
    case "started":
      return {
        kind: "waiting",
        epoch: event.epoch,
        attemptId: event.attemptId,
        expiresAt: event.expiresAt,
        pollMs: event.pollMs,
        matrix: event.matrix,
      };
    case "poll_waiting":
      if (state.kind !== "waiting" && state.kind !== "scanned") return state;
      return event.expiresAt === undefined
        ? state
        : { ...state, expiresAt: event.expiresAt };
    case "poll_scanned":
      if (state.kind !== "waiting" && state.kind !== "scanned") return state;
      return {
        kind: "scanned",
        epoch: state.epoch,
        attemptId: state.attemptId,
        expiresAt: event.expiresAt ?? state.expiresAt,
        pollMs: state.pollMs,
      };
    case "poll_connected":
      if (state.kind !== "waiting" && state.kind !== "scanned") return state;
      return { kind: "connected", epoch: state.epoch };
    case "poll_expired":
      if (state.kind !== "waiting" && state.kind !== "scanned") return state;
      return { kind: "expired", epoch: state.epoch };
    case "poll_failed":
      if (state.kind !== "waiting" && state.kind !== "scanned") return state;
      return {
        kind: "failed",
        epoch: state.epoch,
        ...(event.message ? { message: event.message } : {}),
      };
    case "cancel":
    case "close":
    case "disconnect":
      return {
        kind: event.type === "cancel" ? "cancelled" : "idle",
        epoch: state.epoch + 1,
      };
  }
}
