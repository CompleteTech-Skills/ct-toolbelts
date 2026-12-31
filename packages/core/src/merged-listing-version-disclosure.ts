import type { MergeableListing, MergedListing } from "./merge-listings.ts";

export type MergedListingVersionGroup = {
  readonly sourceVersion: string;
  readonly sources: readonly string[];
  readonly siteCount: number;
  readonly listingCount: number;
};

export type MergedListingVersionDisclosure = {
  readonly id: string;
  readonly name: string;
  readonly origin: Readonly<{ repo: string; path?: string }> | null;
  readonly versions: readonly MergedListingVersionGroup[];
  readonly omittedSources: readonly string[];
};

type VersionedListing = MergeableListing & { sourceVersion?: string };

const compare = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

/** Describe the exact source versions reported by one merged listing. */
export function describeMergedListingVersions<L extends VersionedListing>(
  merged: MergedListing<L>,
): MergedListingVersionDisclosure {
  const versions = new Map<
    string,
    { sources: Set<string>; listingCount: number }
  >();
  const omittedSources = new Set<string>();

  for (const listing of merged.listings) {
    if (listing.sourceVersion === undefined) {
      omittedSources.add(listing.source);
      continue;
    }
    const group = versions.get(listing.sourceVersion) ?? {
      sources: new Set<string>(),
      listingCount: 0,
    };
    group.sources.add(listing.source);
    group.listingCount += 1;
    versions.set(listing.sourceVersion, group);
  }

  const groups = [...versions.entries()]
    .sort(([left], [right]) => compare(left, right))
    .map(([sourceVersion, group]) => {
      const sources = Object.freeze([...group.sources].sort(compare));
      return Object.freeze({
        sourceVersion,
        sources,
        siteCount: sources.length,
        listingCount: group.listingCount,
      });
    });
  const origin =
    merged.origin === null
      ? null
      : Object.freeze({
          repo: merged.origin.repo,
          ...(merged.origin.path !== undefined
            ? { path: merged.origin.path }
            : {}),
        });

  return Object.freeze({
    id: merged.id,
    name: merged.name,
    origin,
    versions: Object.freeze(groups),
    omittedSources: Object.freeze([...omittedSources].sort(compare)),
  });
}
