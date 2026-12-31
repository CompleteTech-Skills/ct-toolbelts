/** Read-only summary of what a smaller load left out of a pending request. */

import type { LoadPlan, RequestedItem } from "../../core/src/smaller-load.ts";
import type { WaitingRequest } from "../../core/src/waiting-requests.ts";

export type WaitingOmissionsBySizeInput = {
  request: WaitingRequest;
  currentSnapshot: { format: 1; requests: readonly WaitingRequest[] };
  originalPlan: LoadPlan;
  requested: readonly RequestedItem[];
  smallerPlan: LoadPlan;
};

function sameItem(a: RequestedItem, b: RequestedItem): boolean {
  return (
    a.id === b.id &&
    a.name === b.name &&
    a.kind === b.kind &&
    a.tokens === b.tokens
  );
}

function scoreContextMatches(a: LoadPlan, b: LoadPlan): boolean {
  return (
    a.status === "waiting" &&
    b.status === "go-ahead" &&
    a.score.contextCapacity === b.score.contextCapacity &&
    a.score.itemCount >= b.score.itemCount &&
    a.score.tokensUsed >= b.score.tokensUsed
  );
}

function requestStillPending(
  request: WaitingRequest,
  snapshot: WaitingOmissionsBySizeInput["currentSnapshot"],
): boolean {
  return (
    snapshot.format === 1 &&
    request.status === "waiting" &&
    snapshot.requests.some(
      (entry) =>
        entry.id === request.id &&
        entry.kind === "score" &&
        entry.itemId === request.itemId &&
        entry.version === request.version &&
        entry.operation === "load" &&
        entry.status === "waiting",
    )
  );
}

/** Return null unless the pending request and both plans form one coherent revision. */
export function waitingOmissionsBySize(
  input: WaitingOmissionsBySizeInput,
): string | null {
  const { request, currentSnapshot, originalPlan, requested, smallerPlan } =
    input;
  if (
    !requestStillPending(request, currentSnapshot) ||
    originalPlan.status !== "waiting" ||
    smallerPlan.status !== "go-ahead" ||
    originalPlan.limit !== 75 ||
    !scoreContextMatches(originalPlan, smallerPlan)
  ) {
    return null;
  }

  const originalById = new Map(
    originalPlan.bySize.map((item) => [item.id, item]),
  );
  const requestedById = new Map(requested.map((item) => [item.id, item]));
  if (
    originalById.size !== requested.length ||
    originalById.size !== requestedById.size ||
    [...originalById].some(([id, item]) => {
      const matching = requestedById.get(id);
      return matching === undefined || !sameItem(item, matching);
    })
  ) {
    return null;
  }

  const chosenById = new Map(smallerPlan.items.map((item) => [item.id, item]));
  const omittedById = new Map(
    smallerPlan.leftOut.map((item) => [item.id, item]),
  );
  if (
    chosenById.size + omittedById.size !== originalById.size ||
    [...chosenById].some(([id, item]) => {
      const matching = originalById.get(id);
      return matching === undefined || !sameItem(item, matching);
    }) ||
    [...omittedById].some(([id, item]) => {
      const matching = originalById.get(id);
      return (
        matching === undefined ||
        item.name !== matching.name ||
        item.tokens !== matching.tokens
      );
    }) ||
    [...chosenById.keys()].some((id) => omittedById.has(id))
  ) {
    return null;
  }

  const omitted = [...omittedById.values()].sort(
    (a, b) => b.tokens - a.tokens || a.id.localeCompare(b.id),
  );
  if (omitted.length === 0) return null;

  const omittedTokens = omitted.reduce((total, item) => total + item.tokens, 0);
  const freedTokens =
    originalPlan.score.tokensUsed - smallerPlan.score.tokensUsed;
  if (freedTokens > omittedTokens) return null;

  return [
    `Your request is still waiting for you (original score ${originalPlan.score.display}, limit ${originalPlan.limit}).`,
    `The smaller load went ahead with score ${smallerPlan.score.display}.`,
    "Left out by estimated size (largest first):",
    ...omitted.map(
      (item) => `- ${item.name} [${item.id}] — ${item.tokens} tokens`,
    ),
    `Estimated omitted size: ${omittedTokens} tokens.`,
    `Context freed: ${freedTokens} tokens; omitted text that remained resident still uses context.`,
    "The complete request still needs your answer.",
  ].join("\n");
}
