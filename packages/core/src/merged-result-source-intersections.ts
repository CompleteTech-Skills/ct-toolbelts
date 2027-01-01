import type { MergedListing, MergeableListing } from "./merge-listings.ts";

export type MergedResultSourceCount = {
  source: string;
  /** Number of distinct merged results containing this source. */
  distinctResultCount: number;
  /** Number of those results containing no other source. */
  exclusiveResultCount: number;
};

export type MergedResultSourcePairCount = {
  leftSource: string;
  rightSource: string;
  /** Number of merged results containing both sources. */
  sharedResultCount: number;
};

export type MergedResultSourceIntersections = {
  sources: MergedResultSourceCount[];
  pairs: MergedResultSourcePairCount[];
};

const compare = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

/** Summarizes source membership using only the identities produced by mergeListings. */
export function summarizeMergedResultSourceIntersections<
  L extends MergeableListing,
>(results: readonly MergedListing<L>[]): MergedResultSourceIntersections {
  const sourceCounts = new Map<
    string,
    { distinctResultCount: number; exclusiveResultCount: number }
  >();
  const pairCounts = new Map<string, MergedResultSourcePairCount>();

  for (const result of results) {
    const sources = [
      ...new Set(result.listings.map((listing) => listing.source)),
    ].sort(compare);
    for (const source of sources) {
      const counts = sourceCounts.get(source) ?? {
        distinctResultCount: 0,
        exclusiveResultCount: 0,
      };
      counts.distinctResultCount += 1;
      if (sources.length === 1) counts.exclusiveResultCount += 1;
      sourceCounts.set(source, counts);
    }

    for (let left = 0; left < sources.length; left += 1) {
      for (let right = left + 1; right < sources.length; right += 1) {
        const leftSource = sources[left]!;
        const rightSource = sources[right]!;
        const key = JSON.stringify([leftSource, rightSource]);
        const pair = pairCounts.get(key) ?? {
          leftSource,
          rightSource,
          sharedResultCount: 0,
        };
        pair.sharedResultCount += 1;
        pairCounts.set(key, pair);
      }
    }
  }

  const sourceNames = [...sourceCounts.keys()].sort(compare);
  const pairs: MergedResultSourcePairCount[] = [];
  for (let left = 0; left < sourceNames.length; left += 1) {
    for (let right = left + 1; right < sourceNames.length; right += 1) {
      const leftSource = sourceNames[left]!;
      const rightSource = sourceNames[right]!;
      pairs.push(
        pairCounts.get(JSON.stringify([leftSource, rightSource])) ?? {
          leftSource,
          rightSource,
          sharedResultCount: 0,
        },
      );
    }
  }

  return {
    sources: sourceNames.map((source) => ({
      source,
      ...sourceCounts.get(source)!,
    })),
    pairs,
  };
}
