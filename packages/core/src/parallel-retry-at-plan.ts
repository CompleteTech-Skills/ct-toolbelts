import type { SearchAllResult, SkippedSource } from "./parallel-search.ts";

export type WaitingRetryEntry = {
  readonly source: string;
  readonly reason: SkippedSource["reason"];
  readonly message: string;
  readonly retryAt: number;
  readonly status: "waiting";
  readonly waitMs: number;
  readonly delayKnown: true;
  readonly deadlineElapsed: false;
  readonly permissionToSend: false;
};

export type ElapsedRetryEntry = {
  readonly source: string;
  readonly reason: SkippedSource["reason"];
  readonly message: string;
  readonly retryAt: number;
  readonly status: "elapsed";
  readonly overdueMs: number;
  readonly delayKnown: true;
  readonly deadlineElapsed: true;
  readonly permissionToSend: false;
};

export type NoRetryTimeEntry = {
  readonly source: string;
  readonly reason: SkippedSource["reason"];
  readonly message: string;
  readonly status: "no-retry-time";
  readonly delayKnown: false;
  readonly deadlineElapsed: false;
  readonly permissionToSend: false;
};

export type ParallelRetryAtPlan = {
  readonly nowMs: number;
  readonly waiting: readonly WaitingRetryEntry[];
  readonly elapsed: readonly ElapsedRetryEntry[];
  readonly noRetryTime: readonly NoRetryTimeEntry[];
  readonly nextRetryAt: number | null;
  readonly grantsPermission: false;
  readonly schedulesTimers: false;
  readonly sendsRequests: false;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * Turn a completed parallel search result into a read-only retry preview
 * relative to the caller's current time.
 *
 * This helper does not schedule timers, send requests, change policy, or
 * authorize automatic retries. Missing `retryAt` values mean the delay is
 * unknown, never that sending another request is permitted.
 */
export function planParallelRetryAt<R>(
  result: SearchAllResult<R>,
  nowMs: number,
): ParallelRetryAtPlan {
  if (!isRecord(result)) {
    throw new TypeError("Search result must be an object.");
  }
  if (!Array.isArray(result.found) || !Array.isArray(result.skipped)) {
    throw new TypeError("Search result found and skipped must be arrays.");
  }
  if (typeof nowMs !== "number" || !Number.isFinite(nowMs)) {
    throw new RangeError("nowMs must be a finite number.");
  }

  const waitingWithOrder: { entry: WaitingRetryEntry; order: number }[] = [];
  const elapsed: ElapsedRetryEntry[] = [];
  const noRetryTime: NoRetryTimeEntry[] = [];

  for (let index = 0; index < result.skipped.length; index += 1) {
    const skipped = result.skipped[index];
    if (!isRecord(skipped)) {
      throw new TypeError("Skipped source entries must be objects.");
    }
    const { source, reason, message, retryAt } = skipped;
    if (
      typeof source !== "string" ||
      typeof reason !== "string" ||
      typeof message !== "string"
    ) {
      throw new TypeError(
        "Skipped source entries must include string source, reason, and message.",
      );
    }

    if (retryAt === undefined) {
      noRetryTime.push(
        Object.freeze({
          source,
          reason: reason as SkippedSource["reason"],
          message,
          status: "no-retry-time" as const,
          delayKnown: false as const,
          deadlineElapsed: false as const,
          permissionToSend: false as const,
        }),
      );
      continue;
    }

    if (typeof retryAt !== "number" || !Number.isFinite(retryAt)) {
      throw new RangeError("Skipped source retryAt must be a finite number.");
    }

    if (retryAt > nowMs) {
      waitingWithOrder.push({
        order: index,
        entry: Object.freeze({
          source,
          reason: reason as SkippedSource["reason"],
          message,
          retryAt,
          status: "waiting" as const,
          waitMs: retryAt - nowMs,
          delayKnown: true as const,
          deadlineElapsed: false as const,
          permissionToSend: false as const,
        }),
      });
    } else {
      elapsed.push(
        Object.freeze({
          source,
          reason: reason as SkippedSource["reason"],
          message,
          retryAt,
          status: "elapsed" as const,
          overdueMs: nowMs - retryAt,
          delayKnown: true as const,
          deadlineElapsed: true as const,
          permissionToSend: false as const,
        }),
      );
    }
  }

  waitingWithOrder.sort(
    (left, right) =>
      left.entry.retryAt - right.entry.retryAt || left.order - right.order,
  );
  const waiting = waitingWithOrder.map((item) => item.entry);
  const nextRetryAt = waiting.length > 0 ? waiting[0]!.retryAt : null;

  return Object.freeze({
    nowMs,
    waiting: Object.freeze(waiting),
    elapsed: Object.freeze(elapsed),
    noRetryTime: Object.freeze(noRetryTime),
    nextRetryAt,
    grantsPermission: false as const,
    schedulesTimers: false as const,
    sendsRequests: false as const,
  });
}
