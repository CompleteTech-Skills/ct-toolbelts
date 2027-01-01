import type { MergeableListing, MergedListing } from "./merge-listings.ts";

/** One distinct original skill name observed inside a merged result. */
export type AlternateNameEntry = {
  readonly name: string;
  readonly isCanonical: boolean;
  readonly sources: readonly string[];
  readonly listingCount: number;
  readonly listingUrls: readonly string[];
};

/** Read-only provenance of every distinct original name for one merged listing. */
export type MergeAlternateNameProvenance = {
  readonly id: string;
  readonly name: string;
  readonly origin: {
    readonly repo: string;
    readonly path?: string;
  } | null;
  readonly foundOn: readonly string[];
  readonly names: readonly AlternateNameEntry[];
};

const compare = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function uniqueSorted(values: Iterable<string>): readonly string[] {
  return Object.freeze([...new Set(values)].sort(compare));
}

function freezeOrigin(
  origin: MergedListing<MergeableListing>["origin"],
): MergeAlternateNameProvenance["origin"] {
  if (origin === null) return null;
  return Object.freeze({
    repo: origin.repo,
    ...(origin.path !== undefined ? { path: origin.path } : {}),
  });
}

/**
 * Build a read-only, deterministic list of distinct original names and the
 * sources using each name from one mergeListings result. Exact spelling is
 * preserved and canonical selection, origin, and preserved listings are left
 * untouched.
 */
export function describeAlternateNameProvenance<L extends MergeableListing>(
  merged: MergedListing<L>,
): MergeAlternateNameProvenance {
  const byName = new Map<
    string,
    { sources: Set<string>; listingUrls: Set<string>; listingCount: number }
  >();

  for (const listing of merged.listings) {
    let group = byName.get(listing.name);
    if (group === undefined) {
      group = {
        sources: new Set<string>(),
        listingUrls: new Set<string>(),
        listingCount: 0,
      };
      byName.set(listing.name, group);
    }
    group.sources.add(listing.source);
    group.listingUrls.add(listing.listingUrl);
    group.listingCount += 1;
  }

  const names: AlternateNameEntry[] = [...byName.entries()]
    .sort(([left], [right]) => compare(left, right))
    .map(([name, group]) =>
      Object.freeze({
        name,
        isCanonical: name === merged.name,
        sources: uniqueSorted(group.sources),
        listingCount: group.listingCount,
        listingUrls: uniqueSorted(group.listingUrls),
      }),
    );

  return Object.freeze({
    id: merged.id,
    name: merged.name,
    origin: freezeOrigin(merged.origin),
    foundOn: uniqueSorted(merged.foundOn),
    names: Object.freeze(names),
  });
}

/**
 * Build read-only alternate-name provenance for every mergeListings result,
 * preserving result order and keeping unrelated folders separate.
 */
export function collectAlternateNameProvenance<L extends MergeableListing>(
  mergedResults: readonly MergedListing<L>[],
): readonly MergeAlternateNameProvenance[] {
  return Object.freeze(
    mergedResults.map((merged) => describeAlternateNameProvenance(merged)),
  );
}
