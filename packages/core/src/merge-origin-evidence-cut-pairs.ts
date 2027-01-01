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

export type OriginSnapshot =
  | { status: "resolved"; origin: ExactOrigin }
  | { status: "unresolved"; reason: OriginResolutionReason };

export type CutPairOutcome =
  | {
      outcome: "retained";
      removedSites: FirstReleaseSource[];
      survivingSources: FirstReleaseSource[];
      origin: ExactOrigin;
    }
  | {
      outcome: "disappeared";
      removedSites: FirstReleaseSource[];
      survivingSources: FirstReleaseSource[];
      reason: OriginResolutionReason;
    }
  | {
      outcome: "reassigned";
      removedSites: FirstReleaseSource[];
      survivingSources: FirstReleaseSource[];
      previousOrigin: ExactOrigin;
      origin: ExactOrigin;
    };

export type SingleSiteLoss =
  | {
      removedSite: FirstReleaseSource;
      survivingSources: FirstReleaseSource[];
      outcome: "disappeared";
      reason: OriginResolutionReason;
    }
  | {
      removedSite: FirstReleaseSource;
      survivingSources: FirstReleaseSource[];
      outcome: "reassigned";
      previousOrigin: ExactOrigin;
      origin: ExactOrigin;
    };

export type MinimalCutPairLoss = Exclude<
  CutPairOutcome,
  { outcome: "retained" }
>;

export type ListingCutPairReport<L extends MergeableListing> = {
  inputPosition: number;
  source: FirstReleaseSource;
  name: string;
  listingUrl: string;
  listing: L;
  baselineResultId: string;
  baselineOrigin: ExactOrigin;
  singleSiteLosses: SingleSiteLoss[];
  minimalCutPairs: MinimalCutPairLoss[];
  disappearedCutPairs: Extract<
    MinimalCutPairLoss,
    { outcome: "disappeared" }
  >[];
  reassignedCutPairs: Extract<MinimalCutPairLoss, { outcome: "reassigned" }>[];
  requiresTwoSiteCut: boolean;
};

export type OriginEvidenceCutPairReport<L extends MergeableListing> = {
  sources: FirstReleaseSource[];
  presentSources: FirstReleaseSource[];
  excludedSources: string[];
  excludedRowCount: number;
  replayedSubsetCount: number;
  listings: ListingCutPairReport<L>[];
  cutPairListings: ListingCutPairReport<L>[];
};

type TrackedEntry<L extends MergeableListing> = {
  inputPosition: number;
  source: FirstReleaseSource;
  listing: L;
};

type ReplayedOccurrence = {
  snapshot: OriginSnapshot;
  survivingSources: FirstReleaseSource[];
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

function makeTrackingKey(listings: readonly MergeableListing[]): string {
  const used = new Set<string>();
  for (const listing of listings) {
    for (const key of Object.keys(listing)) used.add(key);
  }
  let candidate = "__cutPairsInputPosition";
  while (used.has(candidate)) candidate = `_${candidate}`;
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
  byPosition: ReadonlyMap<number, TrackedEntry<L>>,
): {
  merged: MergedListing<L>;
  positions: number[];
} {
  const positions: number[] = [];
  const unwrappedListings: L[] = [];
  for (const wrapped of group.listings) {
    const record = wrapped as Record<string, unknown>;
    const inputPosition = record[trackingKey];
    if (typeof inputPosition !== "number") {
      throw new Error("Missing internal input position during replay");
    }
    const entry = byPosition.get(inputPosition);
    if (entry === undefined) {
      throw new Error("Unknown internal input position during replay");
    }
    positions.push(inputPosition);
    unwrappedListings.push(entry.listing);
  }
  return {
    merged: {
      id: group.id,
      name: group.name,
      origin: group.origin,
      foundOn: group.foundOn,
      listings: unwrappedListings,
    },
    positions,
  };
}

/**
 * Compare a surviving listing's replayed origin against its resolved baseline
 * origin, separating disappearance of origin evidence from reassignment to a
 * different origin. Returns null when the baseline origin was not resolved.
 */
export function classifyCutPairOriginOutcome(
  baseline: OriginSnapshot,
  replayed: OriginSnapshot,
  removedSites: readonly FirstReleaseSource[],
  survivingSources: readonly FirstReleaseSource[],
): CutPairOutcome | null {
  if (baseline.status !== "resolved") return null;
  const sortedRemoved = [...removedSites].sort(compare);
  const sortedSurviving = [...survivingSources].sort(compare);
  if (replayed.status === "unresolved") {
    return {
      outcome: "disappeared",
      removedSites: sortedRemoved,
      survivingSources: sortedSurviving,
      reason: replayed.reason,
    };
  }
  if (originKey(replayed.origin) === originKey(baseline.origin)) {
    return {
      outcome: "retained",
      removedSites: sortedRemoved,
      survivingSources: sortedSurviving,
      origin: replayed.origin,
    };
  }
  return {
    outcome: "reassigned",
    removedSites: sortedRemoved,
    survivingSources: sortedSurviving,
    previousOrigin: baseline.origin,
    origin: replayed.origin,
  };
}

/**
 * Identify minimal two-site removals where no single site removal breaks a
 * surviving listing's resolved original folder, yet losing two sites together
 * makes that origin disappear or reassigns it to a different origin.
 *
 * Reuses `mergeListings` on subsets bounded to the four first-release sources
 * and tracks surviving occurrences by their original input position.
 */
export function explainOriginEvidenceCutPairs<L extends MergeableListing>(
  listings: readonly L[],
): OriginEvidenceCutPairReport<L> {
  const excludedSourceSet = new Set<string>();
  let excludedRowCount = 0;
  const trackedEntries: TrackedEntry<L>[] = [];

  for (
    let inputPosition = 0;
    inputPosition < listings.length;
    inputPosition += 1
  ) {
    const listing = listings[inputPosition]!;
    if (isFirstReleaseSource(listing.source)) {
      trackedEntries.push({
        inputPosition,
        source: listing.source,
        listing,
      });
    } else {
      excludedSourceSet.add(listing.source);
      excludedRowCount += 1;
    }
  }

  const excludedSources = [...excludedSourceSet].sort(compare);
  const presentSourceSet = new Set<FirstReleaseSource>(
    trackedEntries.map((entry) => entry.source),
  );
  const presentSources = SORTED_FIRST_RELEASE_SOURCES.filter((source) =>
    presentSourceSet.has(source),
  );

  if (presentSources.length === 0) {
    return {
      sources: [...FIRST_RELEASE_SOURCES],
      presentSources: [],
      excludedSources,
      excludedRowCount,
      replayedSubsetCount: 0,
      listings: [],
      cutPairListings: [],
    };
  }

  const trackingKey = makeTrackingKey(
    trackedEntries.map((entry) => entry.listing),
  );
  const byPosition = new Map<number, TrackedEntry<L>>();
  const wrappedListings: L[] = [];
  for (const entry of trackedEntries) {
    byPosition.set(entry.inputPosition, entry);
    wrappedListings.push({
      ...entry.listing,
      [trackingKey]: entry.inputPosition,
    } as L);
  }

  const replayCache = new Map<string, Map<number, ReplayedOccurrence>>();
  const replayWithout = (
    removed: readonly FirstReleaseSource[],
  ): Map<number, ReplayedOccurrence> => {
    const removedSet = new Set<string>(removed);
    const remaining = presentSources.filter(
      (source) => !removedSet.has(source),
    );
    const cacheKey = remaining.join("\0");
    const cached = replayCache.get(cacheKey);
    if (cached !== undefined) return cached;

    const remainingSet = new Set<string>(remaining);
    const subsetInput = wrappedListings.filter((item) =>
      remainingSet.has(item.source),
    );
    const merged = mergeListings(subsetInput);
    const outcomes = new Map<number, ReplayedOccurrence>();

    for (const group of merged) {
      const { merged: unwrapped, positions } = unwrapGroup(
        group,
        trackingKey,
        byPosition,
      );
      const snapshot = readOriginSnapshot(unwrapped);
      const survivingSources = unwrapped.foundOn
        .filter(isFirstReleaseSource)
        .sort(compare);
      for (const position of positions) {
        outcomes.set(position, { snapshot, survivingSources });
      }
    }

    replayCache.set(cacheKey, outcomes);
    return outcomes;
  };

  const baselineMerged = mergeListings(wrappedListings);
  const reportListings: ListingCutPairReport<L>[] = [];

  for (const rawGroup of baselineMerged) {
    const { merged: baselineGroup, positions } = unwrapGroup(
      rawGroup,
      trackingKey,
      byPosition,
    );
    const baselineSnapshot = readOriginSnapshot(baselineGroup);
    if (baselineSnapshot.status !== "resolved") continue;

    // Recompute a stable result ID from the unwrapped group listings.
    const unwrappedResult = mergeListings(baselineGroup.listings)[0]!;

    for (const inputPosition of [...positions].sort((a, b) => a - b)) {
      const entry = byPosition.get(inputPosition)!;
      const otherSites = presentSources.filter(
        (source) => source !== entry.source,
      );

      const singleSiteLosses: SingleSiteLoss[] = [];
      const singleSiteLossSet = new Set<FirstReleaseSource>();

      for (const removedSite of otherSites) {
        const replayed = replayWithout([removedSite]).get(inputPosition);
        if (replayed === undefined) {
          throw new Error(
            "Surviving listing missing from single-site removal replay",
          );
        }
        const classified = classifyCutPairOriginOutcome(
          baselineSnapshot,
          replayed.snapshot,
          [removedSite],
          replayed.survivingSources,
        );
        if (classified === null || classified.outcome === "retained") continue;
        singleSiteLossSet.add(removedSite);
        if (classified.outcome === "disappeared") {
          singleSiteLosses.push({
            removedSite,
            survivingSources: classified.survivingSources,
            outcome: "disappeared",
            reason: classified.reason,
          });
        } else {
          singleSiteLosses.push({
            removedSite,
            survivingSources: classified.survivingSources,
            outcome: "reassigned",
            previousOrigin: classified.previousOrigin,
            origin: classified.origin,
          });
        }
      }

      const minimalCutPairs: MinimalCutPairLoss[] = [];
      for (let first = 0; first < otherSites.length; first += 1) {
        const leftSite = otherSites[first]!;
        if (singleSiteLossSet.has(leftSite)) continue;
        for (let second = first + 1; second < otherSites.length; second += 1) {
          const rightSite = otherSites[second]!;
          if (singleSiteLossSet.has(rightSite)) continue;
          const replayed = replayWithout([leftSite, rightSite]).get(
            inputPosition,
          );
          if (replayed === undefined) {
            throw new Error(
              "Surviving listing missing from two-site removal replay",
            );
          }
          const classified = classifyCutPairOriginOutcome(
            baselineSnapshot,
            replayed.snapshot,
            [leftSite, rightSite],
            replayed.survivingSources,
          );
          if (classified === null || classified.outcome === "retained") {
            continue;
          }
          minimalCutPairs.push(classified);
        }
      }

      const disappearedCutPairs = minimalCutPairs.filter(
        (
          entryLoss,
        ): entryLoss is Extract<
          MinimalCutPairLoss,
          { outcome: "disappeared" }
        > => entryLoss.outcome === "disappeared",
      );
      const reassignedCutPairs = minimalCutPairs.filter(
        (
          entryLoss,
        ): entryLoss is Extract<
          MinimalCutPairLoss,
          { outcome: "reassigned" }
        > => entryLoss.outcome === "reassigned",
      );

      reportListings.push({
        inputPosition,
        source: entry.source,
        name: entry.listing.name,
        listingUrl: entry.listing.listingUrl,
        listing: entry.listing,
        baselineResultId: unwrappedResult.id,
        baselineOrigin: baselineSnapshot.origin,
        singleSiteLosses,
        minimalCutPairs,
        disappearedCutPairs,
        reassignedCutPairs,
        requiresTwoSiteCut:
          minimalCutPairs.length > 0 && singleSiteLosses.length === 0,
      });
    }
  }

  reportListings.sort(
    (left, right) => left.inputPosition - right.inputPosition,
  );
  const cutPairListings = reportListings.filter(
    (entry) => entry.minimalCutPairs.length > 0,
  );

  return {
    sources: [...FIRST_RELEASE_SOURCES],
    presentSources,
    excludedSources,
    excludedRowCount,
    replayedSubsetCount: replayCache.size,
    listings: reportListings,
    cutPairListings,
  };
}
