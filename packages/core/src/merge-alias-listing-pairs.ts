import {
  describeAlternateNameProvenance,
  type AlternateNameEntry,
} from "./merge-alternate-name-provenance.ts";
import type { MergeableListing, MergedListing } from "./merge-listings.ts";

/** One distinct source and listing URL pair observed for a skill spelling. */
export type AliasListingPair = {
  readonly source: string;
  readonly listingUrl: string;
  readonly count: number;
};

/** Alternate-name provenance entry paired with its exact source-to-URL counts. */
export type AliasListingPairsEntry = AlternateNameEntry & {
  readonly listingPairs: readonly AliasListingPair[];
};

/** Read-only companion breakdown preserving source/URL pairing per spelling. */
export type MergeAliasListingPairs = {
  readonly id: string;
  readonly name: string;
  readonly origin: {
    readonly repo: string;
    readonly path?: string;
  } | null;
  readonly foundOn: readonly string[];
  readonly names: readonly AliasListingPairsEntry[];
};

const compare = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function pairKey(source: string, listingUrl: string): string {
  return JSON.stringify([source, listingUrl]);
}

/**
 * Build a read-only companion breakdown of actual (source, listingUrl) pairs
 * and occurrence counts for every exact skill spelling in one mergeListings
 * result. Preserves describeAlternateNameProvenance arrays, canonical choice,
 * and origin resolution without inventing cross-product combinations.
 */
export function describeAliasListingPairs<L extends MergeableListing>(
  merged: MergedListing<L>,
): MergeAliasListingPairs {
  const provenance = describeAlternateNameProvenance(merged);
  const pairsByName = new Map<
    string,
    Map<string, { source: string; listingUrl: string; count: number }>
  >();

  for (const listing of merged.listings) {
    let byPair = pairsByName.get(listing.name);
    if (byPair === undefined) {
      byPair = new Map();
      pairsByName.set(listing.name, byPair);
    }
    const key = pairKey(listing.source, listing.listingUrl);
    const existing = byPair.get(key);
    if (existing === undefined) {
      byPair.set(key, {
        source: listing.source,
        listingUrl: listing.listingUrl,
        count: 1,
      });
    } else {
      existing.count += 1;
    }
  }

  const names: AliasListingPairsEntry[] = provenance.names.map((entry) => {
    const byPair = pairsByName.get(entry.name);
    const listingPairs: AliasListingPair[] = byPair
      ? [...byPair.values()]
          .sort(
            (left, right) =>
              compare(left.source, right.source) ||
              compare(left.listingUrl, right.listingUrl),
          )
          .map((pair) =>
            Object.freeze({
              source: pair.source,
              listingUrl: pair.listingUrl,
              count: pair.count,
            }),
          )
      : [];

    return Object.freeze({
      name: entry.name,
      isCanonical: entry.isCanonical,
      sources: entry.sources,
      listingCount: entry.listingCount,
      listingUrls: entry.listingUrls,
      listingPairs: Object.freeze(listingPairs),
    });
  });

  return Object.freeze({
    id: provenance.id,
    name: provenance.name,
    origin: provenance.origin,
    foundOn: provenance.foundOn,
    names: Object.freeze(names),
  });
}

/**
 * Build read-only alias listing-pair breakdowns for every mergeListings result,
 * preserving result order and keeping unrelated folders separate.
 */
export function collectAliasListingPairs<L extends MergeableListing>(
  mergedResults: readonly MergedListing<L>[],
): readonly MergeAliasListingPairs[] {
  return Object.freeze(
    mergedResults.map((merged) => describeAliasListingPairs(merged)),
  );
}
