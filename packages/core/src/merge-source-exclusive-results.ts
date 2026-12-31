import {
  mergeListings,
  type MergeableListing,
  type MergedListing,
} from "./merge-listings.ts";
import {
  resolveMergedSkillOrigin,
  type MergedSkillOrigin,
} from "./merged-skill-origin.ts";

export type SourceExclusiveMatchKind =
  "origin-repo-path" | "listing-url" | "content-hash" | "ref-and-path";

export type SourceExclusiveOriginStatus =
  "preserved" | "lost" | "gained" | "unresolved-in-both";

export type SourceExclusiveCoverageKind =
  | "unchanged"
  | "skipped-source-only"
  | "partial-skipped-source"
  | "missing-from-present-source";

export type SourceExclusiveBaselineEntry<L extends MergeableListing> = {
  baselineId: string;
  name: string;
  baselineOrigin: MergedSkillOrigin<L>;
  baselineFoundOn: string[];
  baselineListings: L[];
  currentId: string | null;
  currentOrigin: MergedSkillOrigin<L> | null;
  currentFoundOn: string[];
  currentListings: L[];
  lostSites: string[];
  remainingSites: string[];
  gainedSites: string[];
  matchKind: SourceExclusiveMatchKind | "unmatched";
  originStatus: SourceExclusiveOriginStatus | "disappeared";
  coverageKind: SourceExclusiveCoverageKind;
  upstreamRemovalEvidence: false;
};

export type SourceExclusiveOptions = {
  /**
   * Sources known to have been skipped when capturing the current snapshot.
   * When omitted, sources present in baseline but absent from current are
   * treated as absent coverage rather than upstream removal.
   */
  skippedSources?: readonly string[];
};

export type SourceExclusiveSummary = {
  baselineResultCount: number;
  currentResultCount: number;
  disappearedCount: number;
  stillRepresentedCount: number;
  originLostCount: number;
  unchangedCount: number;
  coverageAffectedCount: number;
  unmatchedCurrentCount: number;
  upstreamRemovalProven: false;
};

export type SourceExclusiveResultsReport<L extends MergeableListing> = {
  baselineSources: string[];
  currentSources: string[];
  skippedSources: string[];
  addedSources: string[];
  disappeared: SourceExclusiveBaselineEntry<L>[];
  stillRepresented: SourceExclusiveBaselineEntry<L>[];
  originLost: SourceExclusiveBaselineEntry<L>[];
  unmatchedCurrent: MergedListing<L>[];
  summary: SourceExclusiveSummary;
};

const compare = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function uniqueSorted(values: Iterable<string>): string[] {
  return [...new Set(values)].sort(compare);
}

function originKey(origin: MergedSkillOrigin<MergeableListing>): string | null {
  if (origin.status !== "resolved") return null;
  return JSON.stringify([origin.repo.toLowerCase(), origin.path]);
}

function listingUrlKeys<L extends MergeableListing>(
  group: MergedListing<L>,
): string[] {
  return uniqueSorted(
    group.listings.map((item) =>
      JSON.stringify([item.source, item.listingUrl]),
    ),
  );
}

function contentHashKeys<L extends MergeableListing>(
  group: MergedListing<L>,
): string[] {
  return uniqueSorted(
    group.listings.flatMap((item) =>
      item.contentHash !== undefined && item.contentHash !== ""
        ? [item.contentHash]
        : [],
    ),
  );
}

function refAndPathKeys<L extends MergeableListing>(
  group: MergedListing<L>,
): string[] {
  return uniqueSorted(
    group.listings.flatMap((item) =>
      item.repo !== undefined && item.refAndPath !== undefined
        ? [JSON.stringify([item.repo.toLowerCase(), item.refAndPath])]
        : [],
    ),
  );
}

function buildUniqueIndex<L extends MergeableListing>(
  groups: readonly MergedListing<L>[],
  getKeys: (group: MergedListing<L>) => readonly string[],
): Map<string, number> {
  const counts = new Map<string, number[]>();
  for (let index = 0; index < groups.length; index += 1) {
    for (const key of getKeys(groups[index]!)) {
      const indices = counts.get(key) ?? [];
      indices.push(index);
      counts.set(key, indices);
    }
  }
  const unique = new Map<string, number>();
  for (const [key, indices] of counts) {
    if (indices.length === 1) unique.set(key, indices[0]!);
  }
  return unique;
}

function matchByUniqueEvidence<L extends MergeableListing>(
  baselineGroups: readonly MergedListing<L>[],
  currentGroups: readonly MergedListing<L>[],
  baselineMatched: Set<number>,
  currentMatched: Set<number>,
  matches: Map<
    number,
    { currentIndex: number; kind: SourceExclusiveMatchKind }
  >,
  getKeys: (group: MergedListing<L>) => readonly string[],
  kind: SourceExclusiveMatchKind,
): void {
  const baselineIndex = buildUniqueIndex(baselineGroups, getKeys);
  const currentIndex = buildUniqueIndex(currentGroups, getKeys);

  // Collect candidate pairs first so a single baseline group matching multiple
  // distinct current groups (or vice versa) is treated as ambiguous and skipped.
  const baselineCandidates = new Map<number, Set<number>>();
  const currentCandidates = new Map<number, Set<number>>();

  for (const [key, bIdx] of baselineIndex) {
    const cIdx = currentIndex.get(key);
    if (cIdx === undefined) continue;
    if (baselineMatched.has(bIdx) || currentMatched.has(cIdx)) continue;

    const bSet = baselineCandidates.get(bIdx) ?? new Set<number>();
    bSet.add(cIdx);
    baselineCandidates.set(bIdx, bSet);

    const cSet = currentCandidates.get(cIdx) ?? new Set<number>();
    cSet.add(bIdx);
    currentCandidates.set(cIdx, cSet);
  }

  const resolvedPairs: Array<[number, number]> = [];
  for (const [bIdx, cSet] of baselineCandidates) {
    if (cSet.size !== 1) continue;
    const cIdx = cSet.values().next().value as number;
    if (currentCandidates.get(cIdx)?.size !== 1) continue;
    resolvedPairs.push([bIdx, cIdx]);
  }
  resolvedPairs.sort(([a], [b]) => a - b);

  for (const [bIdx, cIdx] of resolvedPairs) {
    baselineMatched.add(bIdx);
    currentMatched.add(cIdx);
    matches.set(bIdx, { currentIndex: cIdx, kind });
  }
}

function classifyOriginStatus<L extends MergeableListing>(
  baselineOrigin: MergedSkillOrigin<L>,
  currentOrigin: MergedSkillOrigin<L>,
): SourceExclusiveOriginStatus {
  const hadOrigin = baselineOrigin.status === "resolved";
  const hasOrigin = currentOrigin.status === "resolved";
  if (hadOrigin && hasOrigin) {
    return baselineOrigin.repo === currentOrigin.repo &&
      baselineOrigin.path === currentOrigin.path
      ? "preserved"
      : "lost";
  }
  if (hadOrigin && !hasOrigin) return "lost";
  if (!hadOrigin && hasOrigin) return "gained";
  return "unresolved-in-both";
}

function classifyCoverage(
  lostSites: readonly string[],
  skippedSet: ReadonlySet<string>,
): SourceExclusiveCoverageKind {
  if (lostSites.length === 0) return "unchanged";
  const skippedLostCount = lostSites.filter((site) =>
    skippedSet.has(site),
  ).length;
  if (skippedLostCount === lostSites.length) return "skipped-source-only";
  if (skippedLostCount > 0) return "partial-skipped-source";
  return "missing-from-present-source";
}

/**
 * Compare two complete search snapshots to explain what a skipped or absent
 * source could have affected. Uses mergeListings on each snapshot without
 * modifying merge rules, matches by original repo+path or unambiguous shared
 * listing evidence (never by name alone), and separates coverage changes from
 * evidence of upstream removal.
 */
export function analyzeSourceExclusiveResults<L extends MergeableListing>(
  baselineListings: readonly L[],
  currentListings: readonly L[],
  options: SourceExclusiveOptions = {},
): SourceExclusiveResultsReport<L> {
  const baselineGroups = mergeListings(baselineListings);
  const currentGroups = mergeListings(currentListings);

  const baselineOrigins = baselineGroups.map((group) =>
    resolveMergedSkillOrigin(group),
  );
  const currentOrigins = currentGroups.map((group) =>
    resolveMergedSkillOrigin(group),
  );

  const baselineSources = uniqueSorted(
    baselineListings.map((item) => item.source),
  );
  const currentSources = uniqueSorted(
    currentListings.map((item) => item.source),
  );
  const currentSourceSet = new Set(currentSources);
  const baselineSourceSet = new Set(baselineSources);

  const skippedSources =
    options.skippedSources !== undefined
      ? uniqueSorted(options.skippedSources)
      : baselineSources.filter((source) => !currentSourceSet.has(source));
  const skippedSet = new Set(skippedSources);
  const addedSources = currentSources.filter(
    (source) => !baselineSourceSet.has(source),
  );

  const baselineMatched = new Set<number>();
  const currentMatched = new Set<number>();
  const matches = new Map<
    number,
    { currentIndex: number; kind: SourceExclusiveMatchKind }
  >();

  // 1. Original repository and folder (resolved origin).
  matchByUniqueEvidence(
    baselineGroups,
    currentGroups,
    baselineMatched,
    currentMatched,
    matches,
    (group) => {
      const key = originKey(resolveMergedSkillOrigin(group));
      return key === null ? [] : [key];
    },
    "origin-repo-path",
  );

  // 2. Unambiguous shared content hash (catches hidden origins losing their witness).
  matchByUniqueEvidence(
    baselineGroups,
    currentGroups,
    baselineMatched,
    currentMatched,
    matches,
    contentHashKeys,
    "content-hash",
  );

  // 3. Unambiguous exact (source, listingUrl) identity.
  matchByUniqueEvidence(
    baselineGroups,
    currentGroups,
    baselineMatched,
    currentMatched,
    matches,
    listingUrlKeys,
    "listing-url",
  );

  // 4. Unambiguous (repo, refAndPath) evidence.
  matchByUniqueEvidence(
    baselineGroups,
    currentGroups,
    baselineMatched,
    currentMatched,
    matches,
    refAndPathKeys,
    "ref-and-path",
  );

  const disappeared: SourceExclusiveBaselineEntry<L>[] = [];
  const stillRepresented: SourceExclusiveBaselineEntry<L>[] = [];
  const originLost: SourceExclusiveBaselineEntry<L>[] = [];
  let unchangedCount = 0;

  for (let bIdx = 0; bIdx < baselineGroups.length; bIdx += 1) {
    const baselineGroup = baselineGroups[bIdx]!;
    const baselineOrigin = baselineOrigins[bIdx]!;
    const match = matches.get(bIdx);

    if (match === undefined) {
      const lostSites = [...baselineGroup.foundOn];
      const entry: SourceExclusiveBaselineEntry<L> = {
        baselineId: baselineGroup.id,
        name: baselineGroup.name,
        baselineOrigin,
        baselineFoundOn: [...baselineGroup.foundOn],
        baselineListings: [...baselineGroup.listings],
        currentId: null,
        currentOrigin: null,
        currentFoundOn: [],
        currentListings: [],
        lostSites,
        remainingSites: [],
        gainedSites: [],
        matchKind: "unmatched",
        originStatus: "disappeared",
        coverageKind: classifyCoverage(lostSites, skippedSet),
        upstreamRemovalEvidence: false,
      };
      disappeared.push(entry);
      continue;
    }

    const currentGroup = currentGroups[match.currentIndex]!;
    const currentOrigin = currentOrigins[match.currentIndex]!;
    const baselineSiteSet = new Set(baselineGroup.foundOn);
    const currentSiteSet = new Set(currentGroup.foundOn);

    const lostSites = baselineGroup.foundOn.filter(
      (site) => !currentSiteSet.has(site),
    );
    const remainingSites = baselineGroup.foundOn.filter((site) =>
      currentSiteSet.has(site),
    );
    const gainedSites = currentGroup.foundOn.filter(
      (site) => !baselineSiteSet.has(site),
    );
    const originStatus = classifyOriginStatus(baselineOrigin, currentOrigin);
    const coverageKind = classifyCoverage(lostSites, skippedSet);

    const entry: SourceExclusiveBaselineEntry<L> = {
      baselineId: baselineGroup.id,
      name: baselineGroup.name,
      baselineOrigin,
      baselineFoundOn: [...baselineGroup.foundOn],
      baselineListings: [...baselineGroup.listings],
      currentId: currentGroup.id,
      currentOrigin,
      currentFoundOn: [...currentGroup.foundOn],
      currentListings: [...currentGroup.listings],
      lostSites,
      remainingSites,
      gainedSites,
      matchKind: match.kind,
      originStatus,
      coverageKind,
      upstreamRemovalEvidence: false,
    };

    stillRepresented.push(entry);
    if (originStatus === "lost") originLost.push(entry);
    if (
      coverageKind === "unchanged" &&
      gainedSites.length === 0 &&
      originStatus !== "lost"
    ) {
      unchangedCount += 1;
    }
  }

  const unmatchedCurrent = currentGroups.filter(
    (_, index) => !currentMatched.has(index),
  );
  const coverageAffectedCount = [...disappeared, ...stillRepresented].filter(
    (entry) => entry.coverageKind !== "unchanged",
  ).length;

  return {
    baselineSources,
    currentSources,
    skippedSources,
    addedSources,
    disappeared,
    stillRepresented,
    originLost,
    unmatchedCurrent,
    summary: {
      baselineResultCount: baselineGroups.length,
      currentResultCount: currentGroups.length,
      disappearedCount: disappeared.length,
      stillRepresentedCount: stillRepresented.length,
      originLostCount: originLost.length,
      unchangedCount,
      coverageAffectedCount,
      unmatchedCurrentCount: unmatchedCurrent.length,
      upstreamRemovalProven: false,
    },
  };
}
