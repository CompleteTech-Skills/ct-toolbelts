import type { MergeableListing, MergedListing } from "./merge-listings.ts";

export type SourcePathSnapshot = {
  readonly paths: readonly {
    readonly path: string;
    readonly sources: readonly string[];
  }[];
  readonly sourcesWithoutPath: readonly string[];
  readonly sourcesWithMultipleFolders: readonly string[];
  readonly disagreeingSources: readonly string[];
  readonly disagrees: boolean;
};

export type SourcePathDisagreementComparison = {
  readonly repo: string;
  readonly name: string;
  readonly previous: SourcePathSnapshot;
  readonly refreshed: SourcePathSnapshot;
  /** Sources with no explicit folder before the refresh and one or more after. */
  readonly suppliedPreviouslyMissingFolder: readonly string[];
};

export type SourcePathDisagreementExplanation = {
  readonly comparisons: readonly SourcePathDisagreementComparison[];
};

type SourceEvidence = {
  paths: Set<string>;
  hasPathlessListing: boolean;
};

type Bucket = {
  repo: string;
  name: string;
  sources: Map<string, SourceEvidence>;
};

const compare = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function collect<L extends MergeableListing>(
  mergedResults: readonly MergedListing<L>[],
): Map<string, Bucket> {
  const buckets = new Map<string, Bucket>();
  for (const merged of mergedResults) {
    for (const listing of merged.listings) {
      const repo = (listing.repo ?? merged.origin?.repo)?.toLowerCase();
      if (repo === undefined) continue;
      const bucketKey = JSON.stringify([repo, listing.name]);
      let bucket = buckets.get(bucketKey);
      if (bucket === undefined) {
        bucket = { repo, name: listing.name, sources: new Map() };
        buckets.set(bucketKey, bucket);
      }
      let evidence = bucket.sources.get(listing.source);
      if (evidence === undefined) {
        evidence = { paths: new Set(), hasPathlessListing: false };
        bucket.sources.set(listing.source, evidence);
      }
      if (listing.path === undefined) evidence.hasPathlessListing = true;
      else evidence.paths.add(listing.path);
    }
  }
  return buckets;
}

function snapshot(bucket: Bucket | undefined): SourcePathSnapshot {
  const pathsBySource = new Map<string, Set<string>>();
  const pathlessSources = new Set<string>();
  const multipleFolderSources = new Set<string>();
  for (const [source, evidence] of bucket?.sources ?? []) {
    if (evidence.hasPathlessListing) pathlessSources.add(source);
    if (evidence.paths.size > 1) multipleFolderSources.add(source);
    for (const path of evidence.paths) {
      const sources = pathsBySource.get(path) ?? new Set<string>();
      sources.add(source);
      pathsBySource.set(path, sources);
    }
  }
  const paths = [...pathsBySource]
    .sort(([left], [right]) => compare(left, right))
    .map(([path, sources]) =>
      Object.freeze({
        path,
        sources: Object.freeze([...sources].sort(compare)),
      }),
    );
  const disagreeingSources =
    paths.length > 1
      ? [...new Set(paths.flatMap((entry) => entry.sources))].sort(compare)
      : [];
  return Object.freeze({
    paths: Object.freeze(paths),
    sourcesWithoutPath: Object.freeze([...pathlessSources].sort(compare)),
    sourcesWithMultipleFolders: Object.freeze(
      [...multipleFolderSources].sort(compare),
    ),
    disagreeingSources: Object.freeze(disagreeingSources),
    disagrees: paths.length > 1,
  });
}

/** Compare explicit per-source folder reports from two outputs of mergeListings. */
export function compareSourcePathsAcrossSnapshots<L extends MergeableListing>(
  previousResults: readonly MergedListing<L>[],
  refreshedResults: readonly MergedListing<L>[],
): SourcePathDisagreementExplanation {
  const previous = collect(previousResults);
  const refreshed = collect(refreshedResults);
  const keys = [...new Set([...previous.keys(), ...refreshed.keys()])].sort(
    compare,
  );
  const comparisons = keys.map((key) => {
    const oldBucket = previous.get(key);
    const newBucket = refreshed.get(key);
    const exemplar = newBucket ?? oldBucket!;
    const oldSnapshot = snapshot(oldBucket);
    const newSnapshot = snapshot(newBucket);
    const suppliedPreviouslyMissingFolder = [...(oldBucket?.sources ?? [])]
      .filter(
        ([source, evidence]) =>
          evidence.hasPathlessListing &&
          (oldBucket?.sources.get(source)?.paths.size ?? 0) === 0 &&
          (newBucket?.sources.get(source)?.paths.size ?? 0) > 0,
      )
      .map(([source]) => source)
      .sort(compare);
    return Object.freeze({
      repo: exemplar.repo,
      name: exemplar.name,
      previous: oldSnapshot,
      refreshed: newSnapshot,
      suppliedPreviouslyMissingFolder: Object.freeze(
        suppliedPreviouslyMissingFolder,
      ),
    });
  });
  return Object.freeze({ comparisons: Object.freeze(comparisons) });
}
