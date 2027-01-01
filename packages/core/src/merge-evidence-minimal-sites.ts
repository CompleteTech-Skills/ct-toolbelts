import {
  mergeListings,
  type MergeableListing,
  type MergedListing,
} from "./merge-listings.ts";
import { resolveMergedSkillOrigin } from "./merged-skill-origin.ts";
import {
  FIRST_RELEASE_SOURCES,
  type FirstReleaseSource,
} from "./merge-source-subset-coverage.ts";

export { FIRST_RELEASE_SOURCES, type FirstReleaseSource };

export type ExactOrigin = {
  repo: string;
  path: string;
};

export type OriginResolutionReason =
  | "no-original-repository"
  | "multiple-repositories"
  | "no-explicit-folder"
  | "multiple-folders"
  | "unresolved-branch-path";

export type SubsetReplayOutcome =
  | {
      status: "retained";
      sources: FirstReleaseSource[];
      origin: ExactOrigin;
    }
  | {
      status: "lost-origin";
      sources: FirstReleaseSource[];
      reason: OriginResolutionReason;
    }
  | {
      status: "moved-origin";
      sources: FirstReleaseSource[];
      origin: ExactOrigin;
    }
  | {
      status: "resolved-in-subset";
      sources: FirstReleaseSource[];
      origin: ExactOrigin;
    }
  | {
      status: "unresolved";
      sources: FirstReleaseSource[];
      reason: OriginResolutionReason;
    };

export type HiddenListingMinimalSites<L extends MergeableListing> = {
  occurrenceIndex: number;
  source: FirstReleaseSource;
  name: string;
  listingUrl: string;
  contentHash: string | null;
  listing: L;
  baselineOrigin: ExactOrigin | null;
  baselineStatus: "resolved" | "unresolved";
  baselineReason?: OriginResolutionReason;
  minimalSupportingSets: FirstReleaseSource[][];
  requiresMultipleSites: boolean;
  lostOriginSubsets: Extract<SubsetReplayOutcome, { status: "lost-origin" }>[];
  movedOriginSubsets: Extract<
    SubsetReplayOutcome,
    { status: "moved-origin" }
  >[];
  resolvedInSubsetSubsets: Extract<
    SubsetReplayOutcome,
    { status: "resolved-in-subset" }
  >[];
  subsets: SubsetReplayOutcome[];
};

export type ResultMinimalSiteEvidence<L extends MergeableListing> = {
  resultId: string;
  name: string;
  foundOn: FirstReleaseSource[];
  origin: ExactOrigin | null;
  status: "resolved" | "unresolved";
  reason?: OriginResolutionReason;
  hiddenListingCount: number;
  requiresMultipleSites: boolean;
  hiddenListings: HiddenListingMinimalSites<L>[];
};

export type MinimalSiteEvidenceReport<L extends MergeableListing> = {
  sources: FirstReleaseSource[];
  presentSources: FirstReleaseSource[];
  excludedSources: string[];
  excludedRowCount: number;
  replayedSubsetCount: number;
  results: ResultMinimalSiteEvidence<L>[];
};

type OriginSnapshot =
  | { status: "resolved"; origin: ExactOrigin }
  | { status: "unresolved"; reason: OriginResolutionReason };

type TrackedListing<L extends MergeableListing> = {
  occurrenceIndex: number;
  source: FirstReleaseSource;
  listing: L;
  sortKey: string;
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

function originKey(origin: ExactOrigin): string {
  return JSON.stringify([origin.repo.toLowerCase(), origin.path]);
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

function listingSortKey(item: MergeableListing): string {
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

function makeTrackingKey(listings: readonly MergeableListing[]): string {
  const usedKeys = new Set<string>();
  for (const listing of listings) {
    for (const key of Object.keys(listing)) usedKeys.add(key);
  }
  let candidate = "__minimalSitesOccurrenceIndex";
  while (usedKeys.has(candidate)) candidate = `_${candidate}`;
  return candidate;
}

function readOriginSnapshot<L extends MergeableListing>(
  group: MergedListing<L>,
): OriginSnapshot {
  const resolution = resolveMergedSkillOrigin(group);
  if (resolution.status === "resolved") {
    return {
      status: "resolved",
      origin: { repo: resolution.repo, path: resolution.path },
    };
  }
  return { status: "unresolved", reason: resolution.reason };
}

function unwrapGroup<L extends MergeableListing>(
  group: MergedListing<L>,
  trackingKey: string,
  byOccurrence: ReadonlyMap<number, TrackedListing<L>>,
): {
  merged: MergedListing<L>;
  occurrenceIndices: number[];
} {
  const occurrenceIndices: number[] = [];
  const unwrappedListings: L[] = [];
  for (const wrapped of group.listings) {
    const record = wrapped as Record<string, unknown>;
    const occurrenceIndex = record[trackingKey];
    if (typeof occurrenceIndex !== "number") {
      throw new Error("Missing internal occurrence index during replay");
    }
    const tracked = byOccurrence.get(occurrenceIndex);
    if (tracked === undefined) {
      throw new Error("Unknown internal occurrence index during replay");
    }
    occurrenceIndices.push(occurrenceIndex);
    unwrappedListings.push(tracked.listing);
  }
  return {
    merged: {
      id: group.id,
      name: group.name,
      origin: group.origin,
      foundOn: group.foundOn,
      listings: unwrappedListings,
    },
    occurrenceIndices,
  };
}

function listSubsetsContaining(
  sources: readonly FirstReleaseSource[],
  required: FirstReleaseSource,
): FirstReleaseSource[][] {
  const others = sources.filter((source) => source !== required);
  const subsets: FirstReleaseSource[][] = [];
  const total = 1 << others.length;
  for (let mask = 0; mask < total; mask += 1) {
    const subset: FirstReleaseSource[] = [required];
    for (let bit = 0; bit < others.length; bit += 1) {
      if ((mask & (1 << bit)) !== 0) subset.push(others[bit]!);
    }
    subset.sort(compare);
    subsets.push(subset);
  }
  subsets.sort(compareSourceTuples);
  return subsets;
}

/**
 * Classify how a replayed subset's origin compares against the baseline origin.
 * Distinguishes loss of origin from movement to a different unambiguous origin.
 */
export function classifySubsetOriginOutcome(
  baseline: OriginSnapshot,
  replayed: OriginSnapshot,
  sources: readonly FirstReleaseSource[],
): SubsetReplayOutcome {
  const sortedSources = [...sources].sort(compare);
  if (baseline.status === "resolved") {
    if (replayed.status === "unresolved") {
      return {
        status: "lost-origin",
        sources: sortedSources,
        reason: replayed.reason,
      };
    }
    if (originKey(replayed.origin) === originKey(baseline.origin)) {
      return {
        status: "retained",
        sources: sortedSources,
        origin: replayed.origin,
      };
    }
    return {
      status: "moved-origin",
      sources: sortedSources,
      origin: replayed.origin,
    };
  }
  if (replayed.status === "resolved") {
    return {
      status: "resolved-in-subset",
      sources: sortedSources,
      origin: replayed.origin,
    };
  }
  return {
    status: "unresolved",
    sources: sortedSources,
    reason: replayed.reason,
  };
}

/**
 * Explain which minimal combinations of the four launch sources support the
 * unambiguous origin of each hidden-origin listing (`repo === undefined`).
 *
 * Replays are strictly bounded to the four first-release sources and track
 * actual listing occurrences so repeated URLs never collapse distinct evidence.
 */
export function explainMinimalSiteEvidence<L extends MergeableListing>(
  listings: readonly L[],
): MinimalSiteEvidenceReport<L> {
  const launchRaw: L[] = [];
  const excludedSourceSet = new Set<string>();
  let excludedRowCount = 0;

  for (const listing of listings) {
    if (isFirstReleaseSource(listing.source)) {
      launchRaw.push(listing);
    } else {
      excludedSourceSet.add(listing.source);
      excludedRowCount += 1;
    }
  }

  const excludedSources = [...excludedSourceSet].sort(compare);
  if (launchRaw.length === 0) {
    return {
      sources: [...FIRST_RELEASE_SOURCES],
      presentSources: [],
      excludedSources,
      excludedRowCount,
      replayedSubsetCount: 0,
      results: [],
    };
  }

  // Run the ordinary full merge of the launch listings so report IDs and
  // group membership match it exactly (including duplicate-ID suffixes).
  const fullMerge = mergeListings(launchRaw);
  const fullOrderPoolsByRef = new Map<L, number[]>();
  let nextFullOrder = 0;
  for (const group of fullMerge) {
    for (const item of group.listings) {
      const pool = fullOrderPoolsByRef.get(item) ?? [];
      pool.push(nextFullOrder);
      fullOrderPoolsByRef.set(item, pool);
      nextFullOrder += 1;
    }
  }

  const trackingKey = makeTrackingKey(launchRaw);

  // Assign deterministic occurrence indices invariant to input permutations,
  // breaking ties with the full merge's canonical ordering.
  const sortable = launchRaw
    .map((listing) => {
      const pool = fullOrderPoolsByRef.get(listing);
      const fullOrder = pool?.shift();
      if (fullOrder === undefined) {
        throw new Error("Missing listing in full merge ordering");
      }
      return {
        listing,
        sortKey: listingSortKey(listing),
        fullOrder,
      };
    })
    .sort(
      (left, right) =>
        compare(left.sortKey, right.sortKey) ||
        left.fullOrder - right.fullOrder,
    );

  const trackedListings: TrackedListing<L>[] = sortable.map((entry, index) => ({
    occurrenceIndex: index,
    source: entry.listing.source as FirstReleaseSource,
    listing: entry.listing,
    sortKey: entry.sortKey,
  }));

  const byOccurrence = new Map<number, TrackedListing<L>>();
  const occurrencePoolsByRef = new Map<L, number[]>();
  const wrappedListings: L[] = [];
  const presentSourceSet = new Set<FirstReleaseSource>();

  for (const tracked of trackedListings) {
    byOccurrence.set(tracked.occurrenceIndex, tracked);
    const pool = occurrencePoolsByRef.get(tracked.listing) ?? [];
    pool.push(tracked.occurrenceIndex);
    occurrencePoolsByRef.set(tracked.listing, pool);
    presentSourceSet.add(tracked.source);
    wrappedListings.push({
      ...tracked.listing,
      [trackingKey]: tracked.occurrenceIndex,
    } as L);
  }

  const presentSources = SORTED_FIRST_RELEASE_SOURCES.filter((source) =>
    presentSourceSet.has(source),
  );

  // Cache replay outcomes by subset key (at most 2^4 - 1 = 15 subsets).
  const replayCache = new Map<string, Map<number, OriginSnapshot>>();
  const replaySubset = (
    subset: readonly FirstReleaseSource[],
  ): Map<number, OriginSnapshot> => {
    const cacheKey = subset.join("\0");
    const cached = replayCache.get(cacheKey);
    if (cached !== undefined) return cached;

    const allowed = new Set<string>(subset);
    const subsetInput = wrappedListings.filter((item) =>
      allowed.has(item.source),
    );
    const merged = mergeListings(subsetInput);
    const originByOccurrence = new Map<number, OriginSnapshot>();

    for (const group of merged) {
      const { merged: unwrapped, occurrenceIndices } = unwrapGroup(
        group,
        trackingKey,
        byOccurrence,
      );
      const snapshot = readOriginSnapshot(unwrapped);
      for (const occurrenceIndex of occurrenceIndices) {
        originByOccurrence.set(occurrenceIndex, snapshot);
      }
    }

    replayCache.set(cacheKey, originByOccurrence);
    return originByOccurrence;
  };

  // Associate each full-merge group with its listing occurrence indices.
  const results: ResultMinimalSiteEvidence<L>[] = [];

  for (const fullGroup of fullMerge) {
    const occurrenceIndices = fullGroup.listings.map((item) => {
      const pool = occurrencePoolsByRef.get(item);
      const occurrenceIndex = pool?.shift();
      if (occurrenceIndex === undefined) {
        throw new Error("Missing occurrence index for full merge group");
      }
      return occurrenceIndex;
    });
    const hiddenIndices = occurrenceIndices
      .filter(
        (occurrenceIndex) =>
          byOccurrence.get(occurrenceIndex)!.listing.repo === undefined,
      )
      .sort((left, right) => left - right);

    if (hiddenIndices.length === 0) continue;

    const baselineSnapshot = readOriginSnapshot(fullGroup);
    const hiddenListings: HiddenListingMinimalSites<L>[] = [];

    for (const occurrenceIndex of hiddenIndices) {
      const tracked = byOccurrence.get(occurrenceIndex)!;
      const candidateSubsets = listSubsetsContaining(
        presentSources,
        tracked.source,
      );
      const subsets: SubsetReplayOutcome[] = [];

      for (const subset of candidateSubsets) {
        const subsetOrigins = replaySubset(subset);
        const replayedSnapshot = subsetOrigins.get(occurrenceIndex);
        if (replayedSnapshot === undefined) {
          throw new Error(
            "Hidden listing occurrence missing from subset replay",
          );
        }
        subsets.push(
          classifySubsetOriginOutcome(
            baselineSnapshot,
            replayedSnapshot,
            subset,
          ),
        );
      }

      const retained = subsets.filter(
        (
          outcome,
        ): outcome is Extract<SubsetReplayOutcome, { status: "retained" }> =>
          outcome.status === "retained",
      );
      const minSize =
        retained.length === 0
          ? 0
          : Math.min(...retained.map((outcome) => outcome.sources.length));
      const minimalSupportingSets =
        retained.length === 0
          ? []
          : retained
              .filter((outcome) => outcome.sources.length === minSize)
              .map((outcome) => outcome.sources)
              .sort(compareSourceTuples);

      const lostOriginSubsets = subsets.filter(
        (
          outcome,
        ): outcome is Extract<SubsetReplayOutcome, { status: "lost-origin" }> =>
          outcome.status === "lost-origin",
      );
      const movedOriginSubsets = subsets.filter(
        (
          outcome,
        ): outcome is Extract<
          SubsetReplayOutcome,
          { status: "moved-origin" }
        > => outcome.status === "moved-origin",
      );
      const resolvedInSubsetSubsets = subsets.filter(
        (
          outcome,
        ): outcome is Extract<
          SubsetReplayOutcome,
          { status: "resolved-in-subset" }
        > => outcome.status === "resolved-in-subset",
      );

      hiddenListings.push({
        occurrenceIndex,
        source: tracked.source,
        name: tracked.listing.name,
        listingUrl: tracked.listing.listingUrl,
        contentHash: tracked.listing.contentHash ?? null,
        listing: tracked.listing,
        baselineOrigin:
          baselineSnapshot.status === "resolved"
            ? baselineSnapshot.origin
            : null,
        baselineStatus: baselineSnapshot.status,
        ...(baselineSnapshot.status === "unresolved"
          ? { baselineReason: baselineSnapshot.reason }
          : {}),
        minimalSupportingSets,
        requiresMultipleSites:
          minimalSupportingSets.length > 0 &&
          minimalSupportingSets[0]!.length > 1,
        lostOriginSubsets,
        movedOriginSubsets,
        resolvedInSubsetSubsets,
        subsets,
      });
    }

    results.push({
      resultId: fullGroup.id,
      name: fullGroup.name,
      foundOn: [...fullGroup.foundOn] as FirstReleaseSource[],
      origin:
        baselineSnapshot.status === "resolved" ? baselineSnapshot.origin : null,
      status: baselineSnapshot.status,
      ...(baselineSnapshot.status === "unresolved"
        ? { reason: baselineSnapshot.reason }
        : {}),
      hiddenListingCount: hiddenListings.length,
      requiresMultipleSites: hiddenListings.some(
        (entry) => entry.requiresMultipleSites,
      ),
      hiddenListings,
    });
  }

  // Keep output ordering independent of input ordering.
  results.sort((left, right) => {
    const leftFirst = left.hiddenListings[0]!.occurrenceIndex;
    const rightFirst = right.hiddenListings[0]!.occurrenceIndex;
    return leftFirst - rightFirst || compare(left.resultId, right.resultId);
  });

  return {
    sources: [...FIRST_RELEASE_SOURCES],
    presentSources,
    excludedSources,
    excludedRowCount,
    replayedSubsetCount: replayCache.size,
    results,
  };
}
