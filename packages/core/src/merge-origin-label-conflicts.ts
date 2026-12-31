import type { MergeableListing, MergedListing } from "./merge-listings.ts";

export type LabelConflictListingRef = {
  readonly source: string;
  readonly listingUrl: string;
};

export type LabelConflictAlias = {
  readonly name: string;
  readonly sources: readonly string[];
  readonly siteCount: number;
  readonly listingCount: number;
  readonly repeatedWithinSite: boolean;
  readonly listingUrls: readonly string[];
  readonly listings: readonly LabelConflictListingRef[];
};

export type MergeOriginLabelConflicts = {
  readonly id: string;
  readonly primaryName: string;
  readonly origin: {
    readonly repo: string;
    readonly path?: string;
  } | null;
  readonly foundOn: readonly string[];
  readonly hasConflicts: boolean;
  readonly primarySources: readonly string[];
  readonly primaryRepeatedWithinSite: boolean;
  readonly aliases: readonly LabelConflictAlias[];
};

const compare = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function compareListingRefs(
  left: LabelConflictListingRef,
  right: LabelConflictListingRef,
): number {
  return (
    compare(left.source, right.source) ||
    compare(left.listingUrl, right.listingUrl)
  );
}

function freezeOrigin(
  origin: MergedListing<MergeableListing>["origin"],
): MergeOriginLabelConflicts["origin"] {
  if (origin === null) return null;
  return Object.freeze({
    repo: origin.repo,
    ...(origin.path !== undefined ? { path: origin.path } : {}),
  });
}

function uniqueSorted(values: Iterable<string>): readonly string[] {
  return Object.freeze([...new Set(values)].sort(compare));
}

/**
 * Build a read-only alias summary from one mergeListings result.
 * Preserves exact spellings, keeps the merger's primary name and origin,
 * and distinguishes repeated reports by one site from distinct sites.
 */
export function describeMergeOriginLabelConflicts<L extends MergeableListing>(
  merged: MergedListing<L>,
): MergeOriginLabelConflicts {
  const primarySourceCounts = new Map<string, number>();
  const aliasGroups = new Map<string, LabelConflictListingRef[]>();

  for (const listing of merged.listings) {
    if (listing.name === merged.name) {
      primarySourceCounts.set(
        listing.source,
        (primarySourceCounts.get(listing.source) ?? 0) + 1,
      );
      continue;
    }
    const refs = aliasGroups.get(listing.name) ?? [];
    refs.push({
      source: listing.source,
      listingUrl: listing.listingUrl,
    });
    aliasGroups.set(listing.name, refs);
  }

  const aliases: LabelConflictAlias[] = [...aliasGroups.entries()]
    .sort(([left], [right]) => compare(left, right))
    .map(([name, rawRefs]) => {
      const listings = Object.freeze(
        rawRefs.map((ref) => Object.freeze(ref)).sort(compareListingRefs),
      );
      const sourceCounts = new Map<string, number>();
      for (const ref of listings) {
        sourceCounts.set(ref.source, (sourceCounts.get(ref.source) ?? 0) + 1);
      }
      const sources = uniqueSorted(sourceCounts.keys());
      const repeatedWithinSite = [...sourceCounts.values()].some(
        (count) => count > 1,
      );
      const listingUrls = uniqueSorted(listings.map((ref) => ref.listingUrl));

      return Object.freeze({
        name,
        sources,
        siteCount: sources.length,
        listingCount: listings.length,
        repeatedWithinSite,
        listingUrls,
        listings,
      });
    });

  return Object.freeze({
    id: merged.id,
    primaryName: merged.name,
    origin: freezeOrigin(merged.origin),
    foundOn: uniqueSorted(merged.foundOn),
    hasConflicts: aliases.length > 0,
    primarySources: uniqueSorted(primarySourceCounts.keys()),
    primaryRepeatedWithinSite: [...primarySourceCounts.values()].some(
      (count) => count > 1,
    ),
    aliases: Object.freeze(aliases),
  });
}

/**
 * Build read-only alias summaries for every mergeListings result without
 * re-merging groups, altering order, or changing selected primary names.
 */
export function explainMergeOriginLabelConflicts<L extends MergeableListing>(
  mergedListings: readonly MergedListing<L>[],
): readonly MergeOriginLabelConflicts[] {
  return Object.freeze(
    mergedListings.map((merged) => describeMergeOriginLabelConflicts(merged)),
  );
}
