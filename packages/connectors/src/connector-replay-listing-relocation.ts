import type { ConnectorResult, SourceListing } from "./connector-contract.ts";

export type ListingIdentity = {
  source: string;
  listingUrl: string;
};

export type RelocatedListingComparison = ListingIdentity & {
  previousPosition: number;
  nextPosition: number;
  moved: boolean;
  changedFields: string[];
  lostFields: string[];
  addedFields: string[];
};

export type ListingArrival = ListingIdentity & {
  nextPosition: number;
};

export type ListingDeparture = ListingIdentity & {
  previousPosition: number;
};

export type AmbiguousListingIdentity = ListingIdentity & {
  previousPositions: number[];
  nextPositions: number[];
};

export type UnavailableListingRelocationReport = {
  comparable: false;
  reason: "failed-result";
  previousOk: boolean;
  nextOk: boolean;
};

export type ListingRelocationReport = {
  comparable: true;
  exactOrder: boolean;
  reordered: boolean;
  matched: RelocatedListingComparison[];
  arrivals: ListingArrival[];
  departures: ListingDeparture[];
  ambiguous: AmbiguousListingIdentity[];
  pageMetadataChanged: string[];
};

export type ConnectorReplayListingRelocationResult =
  UnavailableListingRelocationReport | ListingRelocationReport;

type IndexedEntry = {
  source: string;
  listingUrl: string;
  positions: number[];
  listings: SourceListing[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function valuesEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right)) return false;
    if (left.length !== right.length) return false;
    for (let index = 0; index < left.length; index += 1) {
      if (!valuesEqual(left[index], right[index])) return false;
    }
    return true;
  }
  if (isRecord(left) || isRecord(right)) {
    if (!isRecord(left) || !isRecord(right)) return false;
    const keys = [...new Set([...Object.keys(left), ...Object.keys(right)])];
    for (const key of keys) {
      if (!Object.hasOwn(left, key) || !Object.hasOwn(right, key)) {
        return false;
      }
      if (!valuesEqual(left[key], right[key])) return false;
    }
    return true;
  }
  return false;
}

function identityKey(source: string, listingUrl: string): string {
  return JSON.stringify([source, listingUrl]);
}

function indexByIdentity(
  results: readonly SourceListing[],
): Map<string, IndexedEntry> {
  const index = new Map<string, IndexedEntry>();
  for (let i = 0; i < results.length; i += 1) {
    const listing = results[i];
    const key = identityKey(listing.source, listing.listingUrl);
    const existing = index.get(key);
    if (existing !== undefined) {
      existing.positions.push(i + 1);
      existing.listings.push(listing);
    } else {
      index.set(key, {
        source: listing.source,
        listingUrl: listing.listingUrl,
        positions: [i + 1],
        listings: [listing],
      });
    }
  }
  return index;
}

function compareListingFields(
  previous: SourceListing,
  next: SourceListing,
): { changedFields: string[]; lostFields: string[]; addedFields: string[] } {
  const left = previous as Record<string, unknown>;
  const right = next as Record<string, unknown>;
  const keys = [
    ...new Set([...Object.keys(left), ...Object.keys(right)]),
  ].sort();

  const changedFields: string[] = [];
  const lostFields: string[] = [];
  const addedFields: string[] = [];

  for (const key of keys) {
    const inLeft = Object.hasOwn(left, key);
    const inRight = Object.hasOwn(right, key);
    if (inLeft && !inRight) {
      changedFields.push(key);
      lostFields.push(key);
    } else if (!inLeft && inRight) {
      changedFields.push(key);
      addedFields.push(key);
    } else if (!valuesEqual(left[key], right[key])) {
      changedFields.push(key);
    }
  }

  return { changedFields, lostFields, addedFields };
}

function comparePageMetadata(
  previous: Extract<ConnectorResult, { ok: true }>,
  next: Extract<ConnectorResult, { ok: true }>,
): string[] {
  const changed: string[] = [];
  if (!valuesEqual(previous.dropped, next.dropped)) changed.push("dropped");
  if (!valuesEqual(previous.more, next.more)) changed.push("more");
  if (!valuesEqual(previous.total, next.total)) changed.push("total");
  return changed;
}

/**
 * Compare two successful connector result pages by `(source, listingUrl)`.
 *
 * Rows whose `(source, listingUrl)` pair appears once on both pages are paired
 * to report old/new 1-based positions separately from changed field names.
 * Repeated identities on either page are reported as ambiguous rather than
 * paired by display name or discarded. If either page failed, comparison is
 * unavailable.
 */
export function compareConnectorReplayListingRelocation(
  previous: ConnectorResult,
  next: ConnectorResult,
): ConnectorReplayListingRelocationResult {
  if (!previous.ok || !next.ok) {
    return {
      comparable: false,
      reason: "failed-result",
      previousOk: previous.ok,
      nextOk: next.ok,
    };
  }

  const previousIndex = indexByIdentity(previous.results);
  const nextIndex = indexByIdentity(next.results);
  const keys = [...new Set([...previousIndex.keys(), ...nextIndex.keys()])];

  const matched: RelocatedListingComparison[] = [];
  const arrivals: ListingArrival[] = [];
  const departures: ListingDeparture[] = [];
  const ambiguous: AmbiguousListingIdentity[] = [];

  for (const key of keys) {
    const left = previousIndex.get(key);
    const right = nextIndex.get(key);
    const source = left?.source ?? right?.source ?? "";
    const listingUrl = left?.listingUrl ?? right?.listingUrl ?? "";
    const previousPositions = left?.positions ?? [];
    const nextPositions = right?.positions ?? [];

    if (previousPositions.length > 1 || nextPositions.length > 1) {
      ambiguous.push({
        source,
        listingUrl,
        previousPositions,
        nextPositions,
      });
      continue;
    }

    if (left !== undefined && right !== undefined) {
      const previousPosition = previousPositions[0];
      const nextPosition = nextPositions[0];
      const { changedFields, lostFields, addedFields } = compareListingFields(
        left.listings[0],
        right.listings[0],
      );
      matched.push({
        source,
        listingUrl,
        previousPosition,
        nextPosition,
        moved: previousPosition !== nextPosition,
        changedFields,
        lostFields,
        addedFields,
      });
    } else if (left !== undefined) {
      departures.push({
        source,
        listingUrl,
        previousPosition: previousPositions[0],
      });
    } else if (right !== undefined) {
      arrivals.push({
        source,
        listingUrl,
        nextPosition: nextPositions[0],
      });
    }
  }

  matched.sort((a, b) => a.previousPosition - b.previousPosition);
  arrivals.sort((a, b) => a.nextPosition - b.nextPosition);
  departures.sort((a, b) => a.previousPosition - b.previousPosition);
  ambiguous.sort(
    (a, b) =>
      a.source.localeCompare(b.source) ||
      a.listingUrl.localeCompare(b.listingUrl),
  );

  const reordered = matched.some((entry) => entry.moved);
  const exactOrder =
    arrivals.length === 0 &&
    departures.length === 0 &&
    ambiguous.length === 0 &&
    !reordered;

  return {
    comparable: true,
    exactOrder,
    reordered,
    matched,
    arrivals,
    departures,
    ambiguous,
    pageMetadataChanged: comparePageMetadata(previous, next),
  };
}
