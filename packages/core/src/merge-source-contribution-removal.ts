import {
  mergeListings,
  type MergeableListing,
  type MergedListing,
} from "./merge-listings.ts";
import { resolveMergedSkillOrigin } from "./merged-skill-origin.ts";

export type AttributionSummary =
  | {
      status: "resolved";
      repo: string;
      path: string;
    }
  | {
      status: "unresolved";
      reason:
        | "no-original-repository"
        | "multiple-repositories"
        | "no-explicit-folder"
        | "multiple-folders"
        | "unresolved-branch-path";
    };

export type RemovalChangeKind =
  | "unchanged"
  | "surviving-fewer-credits"
  | "vanished"
  | "split"
  | "merged"
  | "ambiguous"
  | "recovered";

export type UncertaintyReason =
  | "no-original-repository"
  | "multiple-repositories"
  | "no-explicit-folder"
  | "multiple-folders"
  | "unresolved-branch-path"
  | "split-after-source-removal"
  | "collapsed-after-source-removal";

export type SourceContributionRemovalInput<
  L extends MergeableListing = MergeableListing,
> = {
  /** Listings supplied before a source contribution is skipped. */
  before: readonly L[];
  /** Listings supplied after a source contribution is skipped or recovered. */
  after: readonly L[];
  /** The source whose contribution is being skipped or compared. */
  skippedSource: string;
};

export type AfterGroupSnapshot<L extends MergeableListing = MergeableListing> =
  {
    id: string;
    name: string;
    foundOn: string[];
    attribution: AttributionSummary;
    listings: L[];
  };

export type GroupComparisonEntry<
  L extends MergeableListing = MergeableListing,
> = {
  kind: RemovalChangeKind;
  beforeId: string;
  name: string;
  beforeFoundOn: string[];
  afterFoundOn: string[];
  retainedSources: string[];
  lostSources: string[];
  gainedSources: string[];
  beforeAttribution: AttributionSummary;
  afterAttribution: AttributionSummary | null;
  afterGroups: AfterGroupSnapshot<L>[];
  surviving: boolean;
  attributionLost: boolean;
  attributionGained: boolean;
  uncertain: boolean;
  uncertaintyReasons: UncertaintyReason[];
};

export type SourceContributionRemovalComparison<
  L extends MergeableListing = MergeableListing,
> = {
  skippedSource: string;
  before: MergedListing<L>[];
  after: MergedListing<L>[];
  entries: GroupComparisonEntry<L>[];
  appeared: AfterGroupSnapshot<L>[];
  summary: {
    beforeCount: number;
    afterCount: number;
    unchangedCount: number;
    survivingFewerCreditsCount: number;
    vanishedCount: number;
    splitCount: number;
    mergedCount: number;
    ambiguousCount: number;
    recoveredCount: number;
    appearedCount: number;
    uncertainCount: number;
  };
};

const compare = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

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

function summarizeAttribution<L extends MergeableListing>(
  group: MergedListing<L>,
): AttributionSummary {
  const resolved = resolveMergedSkillOrigin(group);
  if (resolved.status === "resolved") {
    return {
      status: "resolved",
      repo: resolved.repo,
      path: resolved.path,
    };
  }
  return {
    status: "unresolved",
    reason: resolved.reason,
  };
}

function sameAttribution(
  left: AttributionSummary,
  right: AttributionSummary,
): boolean {
  if (left.status !== right.status) return false;
  if (left.status === "resolved" && right.status === "resolved") {
    return left.repo === right.repo && left.path === right.path;
  }
  if (left.status === "unresolved" && right.status === "unresolved") {
    return left.reason === right.reason;
  }
  return false;
}

function resolvedOriginKey(attribution: AttributionSummary): string | null {
  if (attribution.status !== "resolved") return null;
  return JSON.stringify([attribution.repo, attribution.path]);
}

function toSnapshot<L extends MergeableListing>(
  group: MergedListing<L>,
  attribution: AttributionSummary = summarizeAttribution(group),
): AfterGroupSnapshot<L> {
  return {
    id: group.id,
    name: group.name,
    foundOn: [...group.foundOn].sort(compare),
    attribution,
    listings: [...group.listings],
  };
}

function sortedUnique(values: Iterable<string>): string[] {
  return [...new Set(values)].sort(compare);
}

/**
 * Compares merged search results before and after one contributing source is
 * skipped (or recovered). Reuses `mergeListings` on both supplied batches and
 * `resolveMergedSkillOrigin` to keep original repository and folder paired
 * together. Produces no installation action and never invents attribution.
 */
export function compareSourceContributionRemoval<
  L extends MergeableListing = MergeableListing,
>(
  input: SourceContributionRemovalInput<L>,
): SourceContributionRemovalComparison<L> {
  const beforeMerged = mergeListings(input.before);
  const afterMerged = mergeListings(input.after);

  // Map each listing identity key to its owning after-group indices (multiset-aware).
  const afterByListing = new Map<string, number[]>();
  for (let afterIndex = 0; afterIndex < afterMerged.length; afterIndex += 1) {
    for (const listing of afterMerged[afterIndex]!.listings) {
      const k = listingIdentityKey(listing);
      const list = afterByListing.get(k) ?? [];
      list.push(afterIndex);
      afterByListing.set(k, list);
    }
  }

  // Deterministic matching between before-groups and after-groups by shared listings.
  const beforeToAfter = new Map<number, Set<number>>();
  const afterToBefore = new Map<number, Set<number>>();
  const consumedAfter = new Map<string, number>();

  for (
    let beforeIndex = 0;
    beforeIndex < beforeMerged.length;
    beforeIndex += 1
  ) {
    const matchedAfter = new Set<number>();
    for (const listing of beforeMerged[beforeIndex]!.listings) {
      const k = listingIdentityKey(listing);
      const candidates = afterByListing.get(k);
      if (candidates === undefined || candidates.length === 0) continue;
      const used = consumedAfter.get(k) ?? 0;
      if (used < candidates.length) {
        const afterIndex = candidates[used]!;
        consumedAfter.set(k, used + 1);
        matchedAfter.add(afterIndex);
        const back = afterToBefore.get(afterIndex) ?? new Set<number>();
        back.add(beforeIndex);
        afterToBefore.set(afterIndex, back);
      }
    }
    beforeToAfter.set(beforeIndex, matchedAfter);
  }

  const beforeAttributions = beforeMerged.map((group) =>
    summarizeAttribution(group),
  );
  const afterAttributions = afterMerged.map((group) =>
    summarizeAttribution(group),
  );

  // Reconcile still unmatched groups only when both sides have the same unique
  // resolved repository and exact folder. Never infer continuity from names.
  const unmatchedBeforeByOrigin = new Map<string, number[]>();
  for (
    let beforeIndex = 0;
    beforeIndex < beforeMerged.length;
    beforeIndex += 1
  ) {
    if ((beforeToAfter.get(beforeIndex)?.size ?? 0) > 0) continue;
    const originKey = resolvedOriginKey(beforeAttributions[beforeIndex]!);
    if (originKey === null) continue;
    const list = unmatchedBeforeByOrigin.get(originKey) ?? [];
    list.push(beforeIndex);
    unmatchedBeforeByOrigin.set(originKey, list);
  }

  const unmatchedAfterByOrigin = new Map<string, number[]>();
  for (let afterIndex = 0; afterIndex < afterMerged.length; afterIndex += 1) {
    if ((afterToBefore.get(afterIndex)?.size ?? 0) > 0) continue;
    const originKey = resolvedOriginKey(afterAttributions[afterIndex]!);
    if (originKey === null) continue;
    const list = unmatchedAfterByOrigin.get(originKey) ?? [];
    list.push(afterIndex);
    unmatchedAfterByOrigin.set(originKey, list);
  }

  for (const [originKey, beforeIndices] of unmatchedBeforeByOrigin) {
    const afterIndices = unmatchedAfterByOrigin.get(originKey);
    if (
      beforeIndices.length !== 1 ||
      afterIndices === undefined ||
      afterIndices.length !== 1
    ) {
      continue;
    }
    const beforeIndex = beforeIndices[0]!;
    const afterIndex = afterIndices[0]!;
    beforeToAfter.get(beforeIndex)!.add(afterIndex);
    const back = afterToBefore.get(afterIndex) ?? new Set<number>();
    back.add(beforeIndex);
    afterToBefore.set(afterIndex, back);
  }

  const entries: GroupComparisonEntry<L>[] = [];

  for (
    let beforeIndex = 0;
    beforeIndex < beforeMerged.length;
    beforeIndex += 1
  ) {
    const beforeGroup = beforeMerged[beforeIndex]!;
    const beforeFoundOn = sortedUnique(beforeGroup.foundOn);
    const beforeAttribution = beforeAttributions[beforeIndex]!;
    const matchedAfterIndices = [
      ...(beforeToAfter.get(beforeIndex) ?? []),
    ].sort((left, right) => left - right);

    if (matchedAfterIndices.length === 0) {
      entries.push({
        kind: "vanished",
        beforeId: beforeGroup.id,
        name: beforeGroup.name,
        beforeFoundOn,
        afterFoundOn: [],
        retainedSources: [],
        lostSources: [...beforeFoundOn],
        gainedSources: [],
        beforeAttribution,
        afterAttribution: null,
        afterGroups: [],
        surviving: false,
        attributionLost: beforeAttribution.status === "resolved",
        attributionGained: false,
        uncertain: false,
        uncertaintyReasons: [],
      });
      continue;
    }

    const snapshots = matchedAfterIndices.map((index) =>
      toSnapshot(afterMerged[index]!, afterAttributions[index]!),
    );
    const afterFoundOn = sortedUnique(
      snapshots.flatMap((snapshot) => snapshot.foundOn),
    );
    const beforeSet = new Set(beforeFoundOn);
    const afterSet = new Set(afterFoundOn);
    const retainedSources = beforeFoundOn.filter((source) =>
      afterSet.has(source),
    );
    const lostSources = beforeFoundOn.filter((source) => !afterSet.has(source));
    const gainedSources = afterFoundOn.filter(
      (source) => !beforeSet.has(source),
    );

    if (matchedAfterIndices.length > 1) {
      const reasons = new Set<UncertaintyReason>([
        "split-after-source-removal",
      ]);
      for (const snapshot of snapshots) {
        if (snapshot.attribution.status === "unresolved") {
          reasons.add(snapshot.attribution.reason);
        }
      }
      entries.push({
        kind: "split",
        beforeId: beforeGroup.id,
        name: beforeGroup.name,
        beforeFoundOn,
        afterFoundOn,
        retainedSources,
        lostSources,
        gainedSources,
        beforeAttribution,
        afterAttribution: null,
        afterGroups: snapshots,
        surviving: true,
        attributionLost:
          beforeAttribution.status === "resolved" &&
          snapshots.some(
            (snapshot) => snapshot.attribution.status === "unresolved",
          ),
        attributionGained: false,
        uncertain: true,
        uncertaintyReasons: [...reasons].sort(compare),
      });
      continue;
    }

    const afterIndex = matchedAfterIndices[0]!;
    const snapshot = snapshots[0]!;
    const afterAttribution = snapshot.attribution;
    const attributionLost =
      beforeAttribution.status === "resolved" &&
      afterAttribution.status === "unresolved";
    const attributionGained =
      beforeAttribution.status === "unresolved" &&
      afterAttribution.status === "resolved";
    const attributionChanged = !sameAttribution(
      beforeAttribution,
      afterAttribution,
    );
    const collapsedFromMultiple =
      (afterToBefore.get(afterIndex)?.size ?? 0) > 1;

    const reasons = new Set<UncertaintyReason>();
    if (afterAttribution.status === "unresolved") {
      reasons.add(afterAttribution.reason);
    }
    if (collapsedFromMultiple) {
      reasons.add("collapsed-after-source-removal");
    }

    let kind: RemovalChangeKind;
    let uncertain: boolean;

    if (collapsedFromMultiple) {
      kind = "merged";
      uncertain = true;
    } else if (attributionLost) {
      kind = "ambiguous";
      uncertain = true;
    } else if (gainedSources.length > 0 && lostSources.length === 0) {
      kind = "recovered";
      uncertain = afterAttribution.status === "unresolved";
    } else if (lostSources.length > 0) {
      kind = "surviving-fewer-credits";
      uncertain = afterAttribution.status === "unresolved";
    } else if (attributionChanged) {
      kind = "ambiguous";
      uncertain = true;
    } else {
      kind = "unchanged";
      uncertain = afterAttribution.status === "unresolved";
    }

    entries.push({
      kind,
      beforeId: beforeGroup.id,
      name: beforeGroup.name,
      beforeFoundOn,
      afterFoundOn,
      retainedSources,
      lostSources,
      gainedSources,
      beforeAttribution,
      afterAttribution,
      afterGroups: snapshots,
      surviving: true,
      attributionLost,
      attributionGained,
      uncertain,
      uncertaintyReasons: [...reasons].sort(compare),
    });
  }

  const appeared: AfterGroupSnapshot<L>[] = [];
  for (let afterIndex = 0; afterIndex < afterMerged.length; afterIndex += 1) {
    if ((afterToBefore.get(afterIndex)?.size ?? 0) === 0) {
      appeared.push(
        toSnapshot(afterMerged[afterIndex]!, afterAttributions[afterIndex]!),
      );
    }
  }

  entries.sort(
    (left, right) =>
      compare(left.beforeId, right.beforeId) ||
      compare(left.kind, right.kind) ||
      compare(left.name, right.name),
  );
  appeared.sort(
    (left, right) =>
      compare(left.id, right.id) || compare(left.name, right.name),
  );

  const countKind = (kind: RemovalChangeKind): number =>
    entries.filter((entry) => entry.kind === kind).length;

  return {
    skippedSource: input.skippedSource,
    before: beforeMerged,
    after: afterMerged,
    entries,
    appeared,
    summary: {
      beforeCount: beforeMerged.length,
      afterCount: afterMerged.length,
      unchangedCount: countKind("unchanged"),
      survivingFewerCreditsCount: countKind("surviving-fewer-credits"),
      vanishedCount: countKind("vanished"),
      splitCount: countKind("split"),
      mergedCount: countKind("merged"),
      ambiguousCount: countKind("ambiguous"),
      recoveredCount: countKind("recovered"),
      appearedCount: appeared.length,
      uncertainCount: entries.filter((entry) => entry.uncertain).length,
    },
  };
}
