/** Read-only explanation of timestamp and queue-order differences on return. */

import type { WaitingRequest } from "../../core/src/waiting-requests.ts";
import { composePendingRequestWaitReview } from "./pending-wait-across-clock-change.ts";

export type PendingAgeOrderEntry = {
  request: WaitingRequest;
  waitText: string;
  elapsedMs: number | null;
  timeStatus: "available" | "future" | "unavailable";
  earlierEntries: readonly {
    requestId: string;
    relation: "newer timestamp" | "same timestamp" | "timestamp unavailable";
    text: string;
  }[];
};

export type PendingAgeOrderReview = {
  referenceAt: string;
  queue: readonly PendingAgeOrderEntry[];
  detail: PendingAgeOrderEntry | null;
  announcement: string;
};

type EarlierEntry = PendingAgeOrderEntry["earlierEntries"][number];

function instant(value: string): number | null {
  if (typeof value !== "string" || value.trim() === "") return null;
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

/** Keep the supplied queue order and selected request identity while composing existing wait data. */
export function composePendingAgeOrderInversions(
  requests: readonly WaitingRequest[],
  referenceAt: string,
  selectedRequestId: string | null,
): PendingAgeOrderReview {
  const pending = requests.filter((request) => request.status === "waiting");
  const review = composePendingRequestWaitReview(
    pending,
    referenceAt,
    selectedRequestId,
  );
  const reference = instant(referenceAt);
  const reviewById = new Map(
    review.queue.map((entry) => [entry.request.id, entry]),
  );
  const queue = pending.map((request, index): PendingAgeOrderEntry => {
    const base = reviewById.get(request.id)!;
    const current = instant(request.askedAt);
    const elapsedMs =
      reference === null || current === null || current > reference
        ? null
        : reference - current;
    const timeStatus =
      reference === null || current === null
        ? "unavailable"
        : current > reference
          ? "future"
          : "available";
    const earlierEntries: EarlierEntry[] = pending
      .slice(0, index)
      .flatMap((earlier): EarlierEntry[] => {
        const earlierTime = instant(earlier.askedAt);
        if (current === null || earlierTime === null) {
          return [
            {
              requestId: earlier.id,
              relation: "timestamp unavailable" as const,
              text: `The timestamp for this request or earlier queue entry ${earlier.itemName} (${earlier.id}) is unavailable; age order cannot be compared.`,
            },
          ];
        }
        if (earlierTime < current) return [];
        const relation =
          earlierTime === current
            ? ("same timestamp" as const)
            : ("newer timestamp" as const);
        return [
          {
            requestId: earlier.id,
            relation,
            text:
              earlierTime === current
                ? `Earlier queue entry ${earlier.itemName} (${earlier.id}) has the same request time.`
                : `Earlier queue entry ${earlier.itemName} (${earlier.id}) has a later request time. The timestamps do not explain the queue order.`,
          },
        ];
      });
    return Object.freeze({
      request: base.request,
      waitText: base.waitText,
      elapsedMs,
      timeStatus,
      earlierEntries: Object.freeze(
        earlierEntries.map((entry) => Object.freeze(entry)),
      ),
    });
  });
  const detail =
    selectedRequestId === null
      ? null
      : (queue.find((entry) => entry.request.id === selectedRequestId) ?? null);
  return Object.freeze({
    referenceAt,
    queue: Object.freeze(queue),
    detail,
    announcement:
      detail === null && selectedRequestId !== null
        ? "The selected request is no longer waiting. The queue has been refreshed."
        : "Queue order is preserved. Request times may not explain that order.",
  });
}
