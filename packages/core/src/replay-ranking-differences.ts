import type {
  ConnectorResult,
  SourceListing,
} from "../../connectors/src/connector-contract.ts";

export type ReplayListingRef = {
  source: string;
  name: string;
  listingUrl: string;
};

export type ReplayRankingDifferenceKind = "reorder" | "membership";

export type ReplayRankingDifference = {
  kind: ReplayRankingDifferenceKind;
  page: number;
  position: number;
  first: ReplayListingRef | null;
  second: ReplayListingRef | null;
  firstPosition: number | null;
  secondPosition: number | null;
};

export type ReplayRankingComparison =
  | {
      equal: true;
      comparablePages: number;
      skippedPages: number;
    }
  | {
      equal: false;
      comparablePages: number;
      skippedPages: number;
      difference: ReplayRankingDifference;
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertTrace(
  value: unknown,
  label: "first" | "second",
): asserts value is readonly ConnectorResult[] {
  if (!Array.isArray(value)) {
    throw new TypeError(`${label} trace must be an array of ConnectorResult.`);
  }
  for (let pageIndex = 0; pageIndex < value.length; pageIndex += 1) {
    const entry = value[pageIndex];
    if (!isRecord(entry) || typeof entry.ok !== "boolean") {
      throw new TypeError(`${label}[${pageIndex}] must be a ConnectorResult.`);
    }
    if (!entry.ok) {
      if (typeof entry.kind !== "string") {
        throw new TypeError(
          `${label}[${pageIndex}] failure must include a failure kind.`,
        );
      }
      continue;
    }
    if (!Array.isArray(entry.results)) {
      throw new TypeError(
        `${label}[${pageIndex}] success must include a results array.`,
      );
    }
    for (let rowIndex = 0; rowIndex < entry.results.length; rowIndex += 1) {
      const row = entry.results[rowIndex];
      if (
        !isRecord(row) ||
        typeof row.source !== "string" ||
        typeof row.name !== "string" ||
        typeof row.listingUrl !== "string"
      ) {
        throw new TypeError(
          `${label}[${pageIndex}].results[${rowIndex}] must include source, name, and listingUrl.`,
        );
      }
    }
  }
}

function listingIdentity(listing: SourceListing): string {
  return JSON.stringify([listing.source, listing.listingUrl]);
}

function toListingRef(
  listing: SourceListing | undefined,
): ReplayListingRef | null {
  if (listing === undefined) return null;
  return {
    source: listing.source,
    name: listing.name,
    listingUrl: listing.listingUrl,
  };
}

function indexOccurrences(
  listings: readonly SourceListing[],
): Map<string, number[]> {
  const positions = new Map<string, number[]>();
  for (let index = 0; index < listings.length; index += 1) {
    const id = listingIdentity(listings[index]);
    const list = positions.get(id);
    if (list === undefined) {
      positions.set(id, [index + 1]);
    } else {
      list.push(index + 1);
    }
  }
  return positions;
}

function sameMultiplicities(
  left: Map<string, number[]>,
  right: Map<string, number[]>,
): boolean {
  if (left.size !== right.size) return false;
  for (const [id, leftPositions] of left) {
    const rightPositions = right.get(id);
    if (
      rightPositions === undefined ||
      rightPositions.length !== leftPositions.length
    ) {
      return false;
    }
  }
  return true;
}

function occurrencePosition(
  indexMap: Map<string, number[]>,
  id: string,
  occurrenceIndex: number,
): number | null {
  const positions = indexMap.get(id);
  if (positions === undefined || occurrenceIndex >= positions.length) {
    return null;
  }
  return positions[occurrenceIndex];
}

/**
 * Compares corresponding successful responses in two offline connector traces
 * and reports the first ranking difference without returning listing descriptions.
 * Repeated occurrences of the same `(source, listingUrl)` pair are preserved.
 */
export function compareReplayRankingDifferences(
  first: readonly ConnectorResult[],
  second: readonly ConnectorResult[],
): ReplayRankingComparison {
  assertTrace(first, "first");
  assertTrace(second, "second");

  const sharedPages = Math.min(first.length, second.length);
  let comparablePages = 0;
  let skippedPages = 0;

  for (let pageIndex = 0; pageIndex < sharedPages; pageIndex += 1) {
    const left = first[pageIndex];
    const right = second[pageIndex];
    if (!left.ok || !right.ok) {
      skippedPages += 1;
      continue;
    }

    comparablePages += 1;
    const leftResults = left.results;
    const rightResults = right.results;
    const leftIds = leftResults.map(listingIdentity);
    const rightIds = rightResults.map(listingIdentity);

    const sharedRows = Math.min(leftIds.length, rightIds.length);
    let diffIndex = -1;
    for (let rowIndex = 0; rowIndex < sharedRows; rowIndex += 1) {
      if (leftIds[rowIndex] !== rightIds[rowIndex]) {
        diffIndex = rowIndex;
        break;
      }
    }
    if (diffIndex === -1 && leftIds.length !== rightIds.length) {
      diffIndex = sharedRows;
    }
    if (diffIndex === -1) {
      continue;
    }

    const leftIndex = indexOccurrences(leftResults);
    const rightIndex = indexOccurrences(rightResults);
    const kind: ReplayRankingDifferenceKind = sameMultiplicities(
      leftIndex,
      rightIndex,
    )
      ? "reorder"
      : "membership";

    let firstPosition: number | null = null;
    let secondPosition: number | null = null;

    if (diffIndex < leftIds.length) {
      const id = leftIds[diffIndex];
      const occurrence = leftIndex.get(id)?.indexOf(diffIndex + 1) ?? -1;
      if (occurrence >= 0) {
        secondPosition = occurrencePosition(rightIndex, id, occurrence);
      }
    }
    if (diffIndex < rightIds.length) {
      const id = rightIds[diffIndex];
      const occurrence = rightIndex.get(id)?.indexOf(diffIndex + 1) ?? -1;
      if (occurrence >= 0) {
        firstPosition = occurrencePosition(leftIndex, id, occurrence);
      }
    }

    return {
      equal: false,
      comparablePages,
      skippedPages,
      difference: {
        kind,
        page: pageIndex + 1,
        position: diffIndex + 1,
        first: toListingRef(leftResults[diffIndex]),
        second: toListingRef(rightResults[diffIndex]),
        firstPosition,
        secondPosition,
      },
    };
  }

  if (first.length !== second.length) {
    const extraTrace = first.length > second.length ? first : second;
    const extraIndex = extraTrace
      .slice(sharedPages)
      .findIndex((page) => page.ok);
    if (extraIndex !== -1) {
      const extraPage = extraTrace[sharedPages + extraIndex];
      const extraIsFirst = first.length > second.length;
      const listing = extraPage.ok ? extraPage.results[0] : undefined;
      return {
        equal: false,
        comparablePages,
        skippedPages,
        difference: {
          kind: "membership",
          page: sharedPages + extraIndex + 1,
          position: 1,
          first: extraIsFirst ? toListingRef(listing) : null,
          second: extraIsFirst ? null : toListingRef(listing),
          firstPosition: null,
          secondPosition: null,
        },
      };
    }
  }

  return {
    equal: true,
    comparablePages,
    skippedPages,
  };
}
