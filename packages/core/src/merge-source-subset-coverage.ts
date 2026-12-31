import {
  mergeListings,
  type MergeableListing,
  type MergedListing,
} from "./merge-listings.ts";
import { resolveMergedSkillOrigin } from "./merged-skill-origin.ts";

/**
 * The four first-release search sources (see docs/decisions.md).
 * LobeHub is excluded until enabled in a later release.
 */
export const FIRST_RELEASE_SOURCES = [
  "skillsmp",
  "skills.sh",
  "skills-directory",
  "agentskill.sh",
] as const;

export type FirstReleaseSource = (typeof FIRST_RELEASE_SOURCES)[number];

export type ExactOrigin = {
  repo: string;
  path: string;
};

export type AmbiguousOriginReason =
  "multiple-repositories" | "multiple-folders" | "unresolved-branch-path";

export type UnknownOriginReason =
  "no-original-repository" | "no-explicit-folder";

export type UnresolvedOriginTransition<R extends string = string> = {
  repo: string;
  path: string;
  reason: R;
  survivingSources: FirstReleaseSource[];
};

export type SubsetBaselineSummary = {
  sources: FirstReleaseSource[];
  rawRowCount: number;
  distinctResultCount: number;
  resolvedOriginCount: number;
  ambiguousResultCount: number;
  unknownOriginResultCount: number;
  resolvedOrigins: ExactOrigin[];
  sourceRowCounts: Record<FirstReleaseSource, number>;
  emptySources: FirstReleaseSource[];
};

export type SourceSubsetCoverageEntry = {
  sources: FirstReleaseSource[];
  missingSources: FirstReleaseSource[];
  rawRowCount: number;
  rawRowDelta: number;
  distinctResultCount: number;
  distinctResultDelta: number;
  resolvedOriginCount: number;
  ambiguousResultCount: number;
  unknownOriginResultCount: number;
  retainedOrigins: ExactOrigin[];
  lostOrigins: ExactOrigin[];
  vanishedOrigins: ExactOrigin[];
  newlyAmbiguousOrigins: UnresolvedOriginTransition<AmbiguousOriginReason>[];
  newlyUnknownOrigins: UnresolvedOriginTransition<UnknownOriginReason>[];
  sourceRowCounts: Record<FirstReleaseSource, number>;
  emptySourcesInSubset: FirstReleaseSource[];
  reclassifiedHiddenRowCount: number;
};

export type SourceSubsetCoverageReport = {
  sources: FirstReleaseSource[];
  baseline: SubsetBaselineSummary;
  subsets: SourceSubsetCoverageEntry[];
  excludedSources: string[];
  excludedRowCount: number;
};

type GroupOriginClassification =
  | {
      kind: "resolved";
      repo: string;
      path: string;
      key: string;
    }
  | {
      kind: "ambiguous";
      reason: AmbiguousOriginReason;
    }
  | {
      kind: "unknown";
      reason: UnknownOriginReason;
    };

const compare = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

const FIRST_RELEASE_SOURCE_SET: ReadonlySet<string> = new Set(
  FIRST_RELEASE_SOURCES,
);

const SORTED_FIRST_RELEASE_SOURCES: readonly FirstReleaseSource[] = [
  ...FIRST_RELEASE_SOURCES,
].sort(compare);

function isFirstReleaseSource(source: string): source is FirstReleaseSource {
  return FIRST_RELEASE_SOURCE_SET.has(source);
}

function originKey(repo: string, path: string): string {
  return JSON.stringify([repo.toLowerCase(), path]);
}

function compareOrigins(left: ExactOrigin, right: ExactOrigin): number {
  return compare(left.repo, right.repo) || compare(left.path, right.path);
}

function compareSourceTuples(
  left: readonly FirstReleaseSource[],
  right: readonly FirstReleaseSource[],
): number {
  if (left.length !== right.length) return left.length - right.length;
  for (let index = 0; index < left.length; index += 1) {
    const order = compare(left[index]!, right[index]!);
    if (order !== 0) return order;
  }
  return 0;
}

function listingIdentityKey(item: MergeableListing): string {
  return JSON.stringify([
    item.source,
    item.name,
    item.listingUrl,
    item.repo ?? null,
    item.path ?? null,
    item.refAndPath ?? null,
    item.contentHash ?? null,
  ]);
}

function classifyGroupOrigin<L extends MergeableListing>(
  group: MergedListing<L>,
): GroupOriginClassification {
  const resolved = resolveMergedSkillOrigin(group);
  if (resolved.status === "resolved") {
    return {
      kind: "resolved",
      repo: resolved.repo,
      path: resolved.path,
      key: originKey(resolved.repo, resolved.path),
    };
  }
  if (
    resolved.reason === "multiple-repositories" ||
    resolved.reason === "multiple-folders" ||
    resolved.reason === "unresolved-branch-path"
  ) {
    return { kind: "ambiguous", reason: resolved.reason };
  }
  return { kind: "unknown", reason: resolved.reason };
}

function zeroSourceCounts(): Record<FirstReleaseSource, number> {
  return {
    skillsmp: 0,
    "skills.sh": 0,
    "skills-directory": 0,
    "agentskill.sh": 0,
  };
}

function countRowsBySource(
  listings: readonly MergeableListing[],
): Record<FirstReleaseSource, number> {
  const counts = zeroSourceCounts();
  for (const item of listings) {
    if (isFirstReleaseSource(item.source)) {
      counts[item.source] += 1;
    }
  }
  return counts;
}

function allSubsets(
  sources: readonly FirstReleaseSource[],
): FirstReleaseSource[][] {
  const subsets: FirstReleaseSource[][] = [];
  const total = 1 << sources.length;
  for (let mask = 0; mask < total; mask += 1) {
    const subset: FirstReleaseSource[] = [];
    for (let bit = 0; bit < sources.length; bit += 1) {
      if ((mask & (1 << bit)) !== 0) subset.push(sources[bit]!);
    }
    subset.sort(compare);
    subsets.push(subset);
  }
  subsets.sort(compareSourceTuples);
  return subsets;
}

function isHiddenListing(item: MergeableListing): boolean {
  return item.repo === undefined || item.path === undefined;
}

/**
 * Explains how many distinct merged results and verified exact repository +
 * folder origins remain discoverable from every subset of the four
 * first-release sources in a supplied result batch.
 *
 * Reuses `mergeListings` on the full batch and on each subset so changes in
 * how hidden or pathless listings resolve are captured faithfully. Keeps raw
 * row counts, unknown origins, and ambiguous origins separate from verified
 * exact coverage.
 */
export function analyzeSourceSubsetCoverage<
  L extends MergeableListing = MergeableListing,
>(listings: readonly L[]): SourceSubsetCoverageReport {
  const included: L[] = [];
  const excludedSourceSet = new Set<string>();
  let excludedRowCount = 0;

  for (const item of listings) {
    if (isFirstReleaseSource(item.source)) {
      included.push(item);
    } else {
      excludedSourceSet.add(item.source);
      excludedRowCount += 1;
    }
  }

  const baselineGroups = mergeListings(included);
  const baselineClassifications = baselineGroups.map(classifyGroupOrigin);
  const baselineSourceCounts = countRowsBySource(included);
  const baselineEmptySources = SORTED_FIRST_RELEASE_SOURCES.filter(
    (source) => baselineSourceCounts[source] === 0,
  );

  const baselineResolvedOrigins: ExactOrigin[] = [];
  const baselineResolvedOriginKeys = new Set<string>();
  let baselineAmbiguousCount = 0;
  let baselineUnknownCount = 0;

  for (const classification of baselineClassifications) {
    if (classification.kind === "resolved") {
      baselineResolvedOrigins.push({
        repo: classification.repo,
        path: classification.path,
      });
      baselineResolvedOriginKeys.add(classification.key);
    } else if (classification.kind === "ambiguous") {
      baselineAmbiguousCount += 1;
    } else {
      baselineUnknownCount += 1;
    }
  }
  baselineResolvedOrigins.sort(compareOrigins);

  // Track baseline classification for each individual listing (multiset-aware).
  const baselineKindByListing = new Map<
    string,
    GroupOriginClassification["kind"][]
  >();
  for (
    let groupIndex = 0;
    groupIndex < baselineGroups.length;
    groupIndex += 1
  ) {
    const kind = baselineClassifications[groupIndex]!.kind;
    for (const item of baselineGroups[groupIndex]!.listings) {
      const k = listingIdentityKey(item);
      const list = baselineKindByListing.get(k) ?? [];
      list.push(kind);
      baselineKindByListing.set(k, list);
    }
  }

  const baseline: SubsetBaselineSummary = {
    sources: [...SORTED_FIRST_RELEASE_SOURCES],
    rawRowCount: included.length,
    distinctResultCount: baselineGroups.length,
    resolvedOriginCount: baselineResolvedOrigins.length,
    ambiguousResultCount: baselineAmbiguousCount,
    unknownOriginResultCount: baselineUnknownCount,
    resolvedOrigins: baselineResolvedOrigins,
    sourceRowCounts: baselineSourceCounts,
    emptySources: baselineEmptySources,
  };

  const subsetReports: SourceSubsetCoverageEntry[] = [];

  for (const subsetSources of allSubsets(SORTED_FIRST_RELEASE_SOURCES)) {
    const subsetSet = new Set<string>(subsetSources);
    const missingSources = SORTED_FIRST_RELEASE_SOURCES.filter(
      (source) => !subsetSet.has(source),
    );
    const subsetListings = included.filter((item) =>
      subsetSet.has(item.source),
    );
    const subsetSourceCounts = countRowsBySource(subsetListings);
    const emptySourcesInSubset = subsetSources.filter(
      (source) => subsetSourceCounts[source] === 0,
    );

    const subsetGroups = mergeListings(subsetListings);
    const subsetClassifications = subsetGroups.map(classifyGroupOrigin);

    let resolvedOriginCount = 0;
    let ambiguousResultCount = 0;
    let unknownOriginResultCount = 0;
    const subsetResolvedOriginKeys = new Set<string>();

    // Map listing identity keys to their subset group indices (multiset-aware).
    const subsetGroupIndicesByListing = new Map<string, number[]>();
    const consumedBaselineKind = new Map<string, number>();
    let reclassifiedHiddenRowCount = 0;

    for (
      let groupIndex = 0;
      groupIndex < subsetGroups.length;
      groupIndex += 1
    ) {
      const classification = subsetClassifications[groupIndex]!;
      if (classification.kind === "resolved") {
        resolvedOriginCount += 1;
        subsetResolvedOriginKeys.add(classification.key);
      } else if (classification.kind === "ambiguous") {
        ambiguousResultCount += 1;
      } else {
        unknownOriginResultCount += 1;
      }

      for (const item of subsetGroups[groupIndex]!.listings) {
        const k = listingIdentityKey(item);
        const list = subsetGroupIndicesByListing.get(k) ?? [];
        list.push(groupIndex);
        subsetGroupIndicesByListing.set(k, list);

        if (isHiddenListing(item)) {
          const baselineKinds = baselineKindByListing.get(k);
          if (baselineKinds !== undefined) {
            const used = consumedBaselineKind.get(k) ?? 0;
            if (used < baselineKinds.length) {
              if (baselineKinds[used] !== classification.kind) {
                reclassifiedHiddenRowCount += 1;
              }
              consumedBaselineKind.set(k, used + 1);
            }
          }
        }
      }
    }

    const retainedOrigins: ExactOrigin[] = [];
    const lostOrigins: ExactOrigin[] = [];
    const vanishedOrigins: ExactOrigin[] = [];
    const newlyAmbiguousOrigins: UnresolvedOriginTransition<AmbiguousOriginReason>[] =
      [];
    const newlyUnknownOrigins: UnresolvedOriginTransition<UnknownOriginReason>[] =
      [];

    const consumedSubsetIndex = new Map<string, number>();

    for (
      let groupIndex = 0;
      groupIndex < baselineGroups.length;
      groupIndex += 1
    ) {
      const classification = baselineClassifications[groupIndex]!;
      if (classification.kind !== "resolved") continue;

      const exact: ExactOrigin = {
        repo: classification.repo,
        path: classification.path,
      };
      if (subsetResolvedOriginKeys.has(classification.key)) {
        retainedOrigins.push(exact);
        continue;
      }

      lostOrigins.push(exact);

      // Find which subset groups still contain listings from this baseline group.
      const survivingGroupIndices = new Set<number>();
      for (const item of baselineGroups[groupIndex]!.listings) {
        const k = listingIdentityKey(item);
        const candidates = subsetGroupIndicesByListing.get(k);
        if (candidates === undefined) continue;
        const used = consumedSubsetIndex.get(k) ?? 0;
        if (used < candidates.length) {
          survivingGroupIndices.add(candidates[used]!);
          consumedSubsetIndex.set(k, used + 1);
        }
      }

      if (survivingGroupIndices.size === 0) {
        vanishedOrigins.push(exact);
        continue;
      }

      const sortedIndices = [...survivingGroupIndices].sort((a, b) => a - b);
      const survivingSources = [
        ...new Set(
          sortedIndices.flatMap((idx) =>
            subsetGroups[idx]!.foundOn.filter(isFirstReleaseSource),
          ),
        ),
      ].sort(compare);

      const ambiguousMatch = sortedIndices
        .map((idx) => subsetClassifications[idx]!)
        .find((c) => c.kind === "ambiguous");

      if (ambiguousMatch !== undefined) {
        newlyAmbiguousOrigins.push({
          repo: exact.repo,
          path: exact.path,
          reason: ambiguousMatch.reason,
          survivingSources,
        });
      } else {
        const unknownMatch = sortedIndices
          .map((idx) => subsetClassifications[idx]!)
          .find((c) => c.kind === "unknown");
        newlyUnknownOrigins.push({
          repo: exact.repo,
          path: exact.path,
          reason:
            unknownMatch !== undefined
              ? unknownMatch.reason
              : "no-original-repository",
          survivingSources,
        });
      }
    }

    retainedOrigins.sort(compareOrigins);
    lostOrigins.sort(compareOrigins);
    vanishedOrigins.sort(compareOrigins);
    newlyAmbiguousOrigins.sort(compareOrigins);
    newlyUnknownOrigins.sort(compareOrigins);

    subsetReports.push({
      sources: subsetSources,
      missingSources,
      rawRowCount: subsetListings.length,
      rawRowDelta: subsetListings.length - included.length,
      distinctResultCount: subsetGroups.length,
      distinctResultDelta: subsetGroups.length - baselineGroups.length,
      resolvedOriginCount,
      ambiguousResultCount,
      unknownOriginResultCount,
      retainedOrigins,
      lostOrigins,
      vanishedOrigins,
      newlyAmbiguousOrigins,
      newlyUnknownOrigins,
      sourceRowCounts: subsetSourceCounts,
      emptySourcesInSubset,
      reclassifiedHiddenRowCount,
    });
  }

  return {
    sources: [...SORTED_FIRST_RELEASE_SOURCES],
    baseline,
    subsets: subsetReports,
    excludedSources: [...excludedSourceSet].sort(compare),
    excludedRowCount,
  };
}
