/** Read-only queue and detail wording for pending requests after a clock change. */

import type { WaitingRequest } from "../../core/src/waiting-requests.ts";

export type PendingWaitReviewEntry = {
  request: WaitingRequest;
  waitText: string;
};

export type PendingWaitReview = {
  referenceAt: string;
  queue: readonly PendingWaitReviewEntry[];
  detail: PendingWaitReviewEntry | null;
};

function timestamp(value: string): number | null {
  if (typeof value !== "string") return null;
  // Only compare ISO date-times that identify an instant independent of TZ.
  const match =
    /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/.exec(
      value,
    );
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (month < 1 || month > 12 || day < 1 || day > days[month - 1]) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function elapsedText(elapsedMs: number): string {
  const seconds = Math.floor(elapsedMs / 1_000);
  if (seconds < 60) return "Waiting less than a minute";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `Waiting ${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Waiting ${hours} ${hours === 1 ? "hour" : "hours"}`;
  const days = Math.floor(hours / 24);
  return `Waiting ${days} ${days === 1 ? "day" : "days"}`;
}

function cloneRequest(request: WaitingRequest): WaitingRequest {
  return Object.freeze({
    kind: request.kind,
    itemId: request.itemId,
    itemName: request.itemName,
    version: request.version,
    operation: request.operation,
    reason: request.reason,
    id: request.id,
    askedAt: request.askedAt,
    status: request.status,
    answeredAt: request.answeredAt,
  });
}

/** Compose queue and selected detail from one instant and stable request identity. */
export function composePendingRequestWaitReview(
  requests: readonly WaitingRequest[],
  referenceAt: string,
  selectedRequestId: string | null,
): PendingWaitReview {
  const referenceMs = timestamp(referenceAt);
  const pending = requests
    .filter((request) => request.status === "waiting")
    .map((request) => {
      const askedMs = timestamp(request.askedAt);
      const waitText =
        referenceMs !== null && askedMs !== null && askedMs <= referenceMs
          ? elapsedText(referenceMs - askedMs)
          : `Requested at ${request.askedAt}`;
      return { request: cloneRequest(request), waitText, askedMs };
    });

  pending.sort((left, right) => {
    if (left.askedMs === null)
      return right.askedMs === null
        ? compareCodeUnits(left.request.id, right.request.id)
        : 1;
    if (right.askedMs === null) return -1;
    return (
      left.askedMs - right.askedMs ||
      compareCodeUnits(left.request.id, right.request.id)
    );
  });

  const queue = Object.freeze(
    pending.map(({ request, waitText }) =>
      Object.freeze({ request, waitText }),
    ),
  );
  const detail =
    selectedRequestId === null
      ? null
      : (queue.find((entry) => entry.request.id === selectedRequestId) ?? null);

  return Object.freeze({ referenceAt, queue, detail });
}
