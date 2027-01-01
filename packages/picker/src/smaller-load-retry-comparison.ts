/** Read-only comparison of a pending full load and its proposed smaller retry. */

import type { LoadPlan, RequestedItem } from "../../core/src/smaller-load.ts";
import type { WaitingLoadRetryResult } from "../../core/src/waiting-load-retry.ts";
import type { WaitingRequest } from "../../core/src/waiting-requests.ts";
import { el, type ViewNode } from "./picker-view.ts";

export type SmallerLoadRetryComparisonInput = {
  originalPlan: LoadPlan;
  originalWaitingRequest: WaitingRequest;
  retryResult: WaitingLoadRetryResult;
  belt: { id: string; version: string };
};

function sameItem(a: RequestedItem, b: RequestedItem): boolean {
  return (
    a.id === b.id &&
    a.name === b.name &&
    a.kind === b.kind &&
    a.tokens === b.tokens
  );
}

function requestMatches(
  request: WaitingRequest,
  retryRequest: WaitingRequest | null,
  belt: SmallerLoadRetryComparisonInput["belt"],
): boolean {
  return (
    retryRequest !== null &&
    request.id === retryRequest.id &&
    request.kind === "score" &&
    retryRequest.kind === "score" &&
    request.itemId === belt.id &&
    retryRequest.itemId === belt.id &&
    request.version === belt.version &&
    retryRequest.version === belt.version &&
    request.operation === "load" &&
    retryRequest.operation === "load" &&
    request.status === "waiting" &&
    retryRequest.status === "waiting" &&
    request.answeredAt === null &&
    retryRequest.answeredAt === null
  );
}

function proposalItems(plan: LoadPlan): RequestedItem[] | null {
  if (plan.status === "go-ahead") return plan.items;
  if (plan.status === "waiting") return plan.bySize;
  return null;
}

function hasValidLimit(limit: number): boolean {
  return Number.isFinite(limit) && limit > 0;
}

/** Return null unless both plans belong to the same unanswered belt request. */
export function smallerLoadRetryComparison(
  input: SmallerLoadRetryComparisonInput,
): ViewNode | null {
  const { originalPlan, originalWaitingRequest, retryResult, belt } = input;
  const retryPlan = retryResult.plan;
  if (
    originalPlan.status !== "waiting" ||
    retryPlan.status === "refused" ||
    !requestMatches(originalWaitingRequest, retryResult.waitingRequest, belt) ||
    !hasValidLimit(originalPlan.limit) ||
    (retryPlan.status === "waiting" && !hasValidLimit(retryPlan.limit)) ||
    originalPlan.score.contextCapacity !== retryPlan.score.contextCapacity
  ) {
    return null;
  }

  const originalById = new Map(
    originalPlan.bySize.map((item) => [item.id, item]),
  );
  if (originalById.size !== originalPlan.bySize.length) return null;

  const proposed = proposalItems(retryPlan);
  if (proposed === null) return null;
  const proposedById = new Map(proposed.map((item) => [item.id, item]));
  if (
    proposedById.size !== proposed.length ||
    proposedById.size === 0 ||
    [...proposedById].some(([id, item]) => {
      const original = originalById.get(id);
      return original === undefined || !sameItem(original, item);
    })
  ) {
    return null;
  }

  const omitted = originalPlan.bySize.filter(
    (item) => !proposedById.has(item.id),
  );
  if (retryPlan.status === "go-ahead") {
    const leftOutById = new Map(
      retryPlan.leftOut.map((item) => [item.id, item]),
    );
    if (
      leftOutById.size !== retryPlan.leftOut.length ||
      leftOutById.size !== omitted.length ||
      omitted.some((item) => {
        const leftOut = leftOutById.get(item.id);
        return (
          leftOut === undefined ||
          leftOut.name !== item.name ||
          leftOut.tokens !== item.tokens ||
          leftOut.reason.length === 0
        );
      })
    ) {
      return null;
    }
  }

  const rows = omitted.map((item) => {
    const reason =
      retryPlan.status === "go-ahead"
        ? retryPlan.leftOut.find((entry) => entry.id === item.id)?.reason
        : "Not included in the proposed retry; this subset still waits.";
    return el(
      "li",
      {},
      `${item.name} [${item.id}] — ${item.tokens} tokens: ${reason ?? "Reason unavailable."}`,
    );
  });

  const status =
    retryPlan.status === "waiting"
      ? retryPlan.limit !== originalPlan.limit
        ? `Proposed subset still waits at score ${retryPlan.score.display} (retry limit ${retryPlan.limit}, different from original limit ${originalPlan.limit}).`
        : `Proposed subset still waits at score ${retryPlan.score.display} (limit ${retryPlan.limit}).`
      : `Proposed subset score: ${retryPlan.score.display}. This is a proposal only; this view does not mean it loaded.`;

  return el(
    "section",
    { "aria-label": "Smaller load retry comparison" },
    el("h2", {}, "Smaller load retry comparison"),
    el(
      "p",
      {},
      `Original score: ${originalPlan.score.display} (limit ${originalPlan.limit}).`,
    ),
    el("p", {}, status),
    el("h3", {}, "Items omitted from the proposed subset"),
    omitted.length === 0
      ? el("p", {}, "No items were omitted from the proposed subset.")
      : el("ul", {}, ...rows),
    el(
      "p",
      {},
      "The original request is still waiting for your separate review.",
    ),
  );
}
