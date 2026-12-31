import type {
  ConnectorResult,
  SourceListing,
} from "../../connectors/src/connector-contract.ts";

export type ConnectorReplayCombinedTraceDifferenceField =
  | "request-count"
  | "outcome"
  | "failure-kind"
  | "listings"
  | "total"
  | "dropped"
  | "more";

export type ConnectorReplayCombinedTraceDifference = {
  request: number;
  fields: ConnectorReplayCombinedTraceDifferenceField[];
};

export type ConnectorReplayCombinedTraceComparison =
  | { equal: true }
  | { equal: false; difference: ConnectorReplayCombinedTraceDifference };

function listingCounts(
  listings: readonly SourceListing[],
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const listing of listings) {
    const identity = JSON.stringify([listing.source, listing.listingUrl]);
    counts.set(identity, (counts.get(identity) ?? 0) + 1);
  }
  return counts;
}

function sameListingCounts(
  left: readonly SourceListing[],
  right: readonly SourceListing[],
): boolean {
  const leftCounts = listingCounts(left);
  const rightCounts = listingCounts(right);
  if (leftCounts.size !== rightCounts.size) return false;
  for (const [identity, count] of leftCounts) {
    if (rightCounts.get(identity) !== count) return false;
  }
  return true;
}

function sameTotal(
  left: Extract<ConnectorResult, { ok: true }>["total"],
  right: Extract<ConnectorResult, { ok: true }>["total"],
): boolean {
  if (left === undefined || right === undefined) {
    return left === undefined && right === undefined;
  }
  return left.count === right.count && left.exact === right.exact;
}

function requestFields(
  left: ConnectorResult,
  right: ConnectorResult,
): ConnectorReplayCombinedTraceDifferenceField[] {
  if (left.ok !== right.ok) return ["outcome"];
  if (!left.ok && !right.ok) {
    return left.kind === right.kind ? [] : ["failure-kind"];
  }
  if (!left.ok || !right.ok) return ["outcome"];

  const fields: ConnectorReplayCombinedTraceDifferenceField[] = [];
  if (!sameListingCounts(left.results, right.results)) fields.push("listings");
  if (!sameTotal(left.total, right.total)) fields.push("total");
  if (left.dropped !== right.dropped) fields.push("dropped");
  if (left.more !== right.more) fields.push("more");
  return fields;
}

/** Compares two offline connector result traces in request order. */
export function compareConnectorReplayCombinedTrace(
  first: readonly ConnectorResult[],
  second: readonly ConnectorResult[],
): ConnectorReplayCombinedTraceComparison {
  const sharedRequests = Math.min(first.length, second.length);
  for (let index = 0; index < sharedRequests; index += 1) {
    const fields = requestFields(first[index], second[index]);
    if (fields.length > 0) {
      return {
        equal: false,
        difference: { request: index + 1, fields },
      };
    }
  }
  if (first.length !== second.length) {
    return {
      equal: false,
      difference: { request: sharedRequests + 1, fields: ["request-count"] },
    };
  }
  return { equal: true };
}
