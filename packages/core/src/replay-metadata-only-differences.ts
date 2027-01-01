import type {
  ConnectorResult,
  SourceListing,
} from "../../connectors/src/connector-contract.ts";
import {
  compareConnectorReplayCombinedTrace,
  type ConnectorReplayCombinedTraceDifference,
} from "./connector-replay-combined-trace.ts";

export type ConnectorReplayMetadataOnlyField =
  "provider" | "sourceVersion" | "description";

export type ConnectorReplayMetadataOnlyDifference = {
  request: number;
  position: number;
  field: ConnectorReplayMetadataOnlyField;
};

export type ConnectorReplayMetadataOnlyDifferences =
  | { equal: true }
  | { equal: false; difference: ConnectorReplayMetadataOnlyDifference }
  | { equal: false; structural: ConnectorReplayCombinedTraceDifference };

const METADATA_FIELDS = [
  "provider",
  "sourceVersion",
  "description",
] as const satisfies readonly ConnectorReplayMetadataOnlyField[];

function listingIdentity(listing: SourceListing): string {
  return JSON.stringify([listing.source, listing.listingUrl]);
}

function metadataKey(listing: SourceListing): string {
  return JSON.stringify(METADATA_FIELDS.map((field) => listing[field]));
}

function metadataDifferenceForIdentity(
  left: readonly SourceListing[],
  right: readonly SourceListing[],
  identity: string,
): { position: number; field: ConnectorReplayMetadataOnlyField } | undefined {
  const rightPositions = new Map<string, number[]>();
  for (let index = 0; index < right.length; index += 1) {
    const listing = right[index];
    if (listingIdentity(listing) !== identity) continue;
    const key = metadataKey(listing);
    const positions = rightPositions.get(key) ?? [];
    positions.push(index);
    rightPositions.set(key, positions);
  }

  const unmatchedLeft: number[] = [];
  for (let index = 0; index < left.length; index += 1) {
    const listing = left[index];
    if (listingIdentity(listing) !== identity) continue;
    const matches = rightPositions.get(metadataKey(listing));
    if (matches?.length) matches.shift();
    else unmatchedLeft.push(index);
  }
  if (unmatchedLeft.length === 0) return undefined;

  const unmatchedRight = [...rightPositions.values()]
    .flat()
    .sort((a, b) => a - b);
  const leftListing = left[unmatchedLeft[0]];
  const rightListing = right[unmatchedRight[0]];
  const field = METADATA_FIELDS.find(
    (candidate) => leftListing[candidate] !== rightListing[candidate],
  );
  if (field === undefined) return undefined;
  return { position: unmatchedLeft[0] + 1, field };
}

function metadataDifference(
  left: readonly SourceListing[],
  right: readonly SourceListing[],
): { position: number; field: ConnectorReplayMetadataOnlyField } | undefined {
  const identities = new Set(left.map(listingIdentity));
  for (const listing of right) identities.add(listingIdentity(listing));

  for (const identity of identities) {
    const leftCount = left.filter(
      (item) => listingIdentity(item) === identity,
    ).length;
    const rightCount = right.filter(
      (item) => listingIdentity(item) === identity,
    ).length;
    if (leftCount !== rightCount) continue;
    const difference = metadataDifferenceForIdentity(left, right, identity);
    if (difference !== undefined) return difference;
  }
  return undefined;
}

export function compareConnectorReplayMetadataOnlyDifferences(
  first: readonly ConnectorResult[],
  second: readonly ConnectorResult[],
): ConnectorReplayMetadataOnlyDifferences {
  const sharedRequests = Math.min(first.length, second.length);
  for (let index = 0; index < sharedRequests; index += 1) {
    const structural = compareConnectorReplayCombinedTrace(
      [first[index]],
      [second[index]],
    );
    if (!structural.equal) {
      return {
        equal: false,
        structural: { ...structural.difference, request: index + 1 },
      };
    }
    const left = first[index];
    const right = second[index];
    if (!left.ok || !right.ok) continue;
    const difference = metadataDifference(left.results, right.results);
    if (difference !== undefined) {
      return {
        equal: false,
        difference: { request: index + 1, ...difference },
      };
    }
  }
  if (first.length !== second.length) {
    return {
      equal: false,
      structural: {
        request: sharedRequests + 1,
        fields: ["request-count"],
      },
    };
  }
  return { equal: true };
}
