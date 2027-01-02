/** Read-only name lookup for jumping to an exact member in a belt review. */

import {
  deriveBeltReviewNameGroups,
  type BeltReviewNameOccurrence,
} from "./belt-review-name-directory.ts";
import type { ApprovalRequest } from "./belt-approval.ts";

export type ProviderMemberLookupResult = {
  readonly requestId: string;
  readonly query: string;
  readonly matches: readonly BeltReviewNameOccurrence[];
};

/** Find displayed names without excluding covered or paused review rows. */
export function findProviderMembersByName(
  request: ApprovalRequest,
  query: string,
): ProviderMemberLookupResult {
  const normalized = query.trim().toLowerCase();
  const matches = deriveBeltReviewNameGroups(request)
    .flatMap((group) => group.occurrences)
    .filter((occurrence) => occurrence.name.toLowerCase().includes(normalized));
  return Object.freeze({
    requestId: request.requestId,
    query,
    matches: Object.freeze(matches),
  });
}

/** Resolve an old lookup result only when request, item ID and version still match. */
export function resolveProviderMemberLookup(
  request: ApprovalRequest,
  requestId: string,
  itemId: string,
): BeltReviewNameOccurrence | null {
  if (request.requestId !== requestId) return null;
  return (
    deriveBeltReviewNameGroups(request)
      .flatMap((group) => group.occurrences)
      .find((occurrence) => occurrence.id === itemId) ?? null
  );
}
