/** Read-only summary of items omitted by a successful unattended smaller load. */

import type { WaitingLoadRetryResult } from "../../core/src/waiting-load-retry.ts";
import type { WaitingRequest } from "../../core/src/waiting-requests.ts";
import { el, type ViewNode } from "./picker-view.ts";

export type ReturningUserBelt = {
  id: string;
  version: string;
};

/**
 * Build a returning-user summary only while the exact score request remains
 * unanswered for the current belt version. Rendering does not touch the queue.
 */
export function returningUserOmissionsSection(
  result: WaitingLoadRetryResult,
  currentRequest: WaitingRequest | null,
  belt: ReturningUserBelt,
): ViewNode | null {
  const request = result.waitingRequest;
  if (
    result.plan.status !== "go-ahead" ||
    result.plan.leftOut.length === 0 ||
    request === null ||
    currentRequest === null ||
    request.id !== currentRequest.id ||
    request.kind !== "score" ||
    request.operation !== "load" ||
    request.status !== "waiting" ||
    request.answeredAt !== null ||
    currentRequest.kind !== "score" ||
    currentRequest.operation !== "load" ||
    currentRequest.status !== "waiting" ||
    currentRequest.answeredAt !== null ||
    request.itemId !== belt.id ||
    currentRequest.itemId !== belt.id ||
    request.version !== belt.version ||
    currentRequest.version !== belt.version
  ) {
    return null;
  }

  return el(
    "section",
    { "aria-label": "Items left out of the smaller load" },
    el("h2", {}, "Items left out of the smaller load"),
    el(
      "p",
      {},
      `Smaller load went ahead with score ${result.plan.score.display}.`,
    ),
    el(
      "ul",
      {},
      ...result.plan.leftOut.map((item) =>
        el("li", {}, `${item.name} (${item.tokens} tokens): ${item.reason}`),
      ),
    ),
    el(
      "p",
      {},
      "The original request is still waiting for your separate review.",
    ),
  );
}
