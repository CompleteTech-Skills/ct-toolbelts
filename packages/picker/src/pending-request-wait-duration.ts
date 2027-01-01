/** Read-only elapsed-time summary for requests that are still waiting. */

import type { WaitingRequest } from "../../core/src/waiting-requests.ts";

export type PendingRequestWaitEntry = {
  id: string;
  operation: WaitingRequest["operation"];
  version: string;
  askedAt: string;
  elapsedMs: number | null;
  timeStatus: "available" | "future" | "unavailable";
};

export type OldestPendingRequestWait = {
  requestId: string;
  askedAt: string;
  elapsedMs: number;
};

export type PendingRequestWaitDurationSummary = {
  referenceAt: string;
  requests: readonly PendingRequestWaitEntry[];
  oldestByOperation: Readonly<{
    download: OldestPendingRequestWait | null;
    load: OldestPendingRequestWait | null;
  }>;
};

function timestamp(value: string): number | null {
  if (typeof value !== "string" || value.trim().length === 0) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Summarize elapsed waits at a supplied instant; this never changes request state. */
export function summarizePendingRequestWaits(
  requests: readonly WaitingRequest[],
  referenceAt: string,
): PendingRequestWaitDurationSummary {
  const referenceMs = timestamp(referenceAt);
  const oldest: Record<
    WaitingRequest["operation"],
    OldestPendingRequestWait | null
  > = {
    download: null,
    load: null,
  };
  const entries: PendingRequestWaitEntry[] = [];

  for (const request of requests) {
    if (request.status !== "waiting") continue;

    const askedMs = timestamp(request.askedAt);
    let timeStatus: PendingRequestWaitEntry["timeStatus"] = "unavailable";
    let elapsedMs: number | null = null;
    if (referenceMs !== null && askedMs !== null) {
      if (askedMs > referenceMs) {
        timeStatus = "future";
      } else {
        timeStatus = "available";
        elapsedMs = referenceMs - askedMs;
        const prior = oldest[request.operation];
        if (
          prior === null ||
          askedMs < Date.parse(prior.askedAt) ||
          (askedMs === Date.parse(prior.askedAt) &&
            compareCodeUnits(request.id, prior.requestId) < 0)
        ) {
          oldest[request.operation] = {
            requestId: request.id,
            askedAt: request.askedAt,
            elapsedMs,
          };
        }
      }
    }

    entries.push({
      id: request.id,
      operation: request.operation,
      version: request.version,
      askedAt: request.askedAt,
      elapsedMs,
      timeStatus,
    });
  }

  return Object.freeze({
    referenceAt,
    requests: Object.freeze(entries.map((entry) => Object.freeze(entry))),
    oldestByOperation: Object.freeze(oldest),
  });
}
