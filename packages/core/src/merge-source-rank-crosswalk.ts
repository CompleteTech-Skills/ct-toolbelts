import type { MergeableListing, MergedListing } from "./merge-listings.ts";
import { resolveMergedSkillOrigin } from "./merged-skill-origin.ts";

export type CrosswalkAttributionStatus = "resolved" | "ambiguous" | "absent";

export type CrosswalkAttributionReason =
  | "no-original-repository"
  | "multiple-repositories"
  | "no-explicit-folder"
  | "multiple-folders"
  | "unresolved-branch-path";

export type CrosswalkAttribution =
  | {
      status: "resolved";
      repo: string;
      path: string;
    }
  | {
      status: "ambiguous" | "absent";
      reason: CrosswalkAttributionReason;
    };

export type CrosswalkOccurrenceEvidence =
  | "explicit-origin"
  | "explicit-repository"
  | "content-hash-only"
  | "ambiguous-content-hash"
  | "other-repository"
  | "other-folder"
  | "unresolved-origin";

export type CrosswalkOccurrence = {
  source: string;
  /** One-based position of this listing within its site's ordered input. */
  position: number;
  /** Zero-based index of this listing within the flat ordered input array. */
  inputIndex: number;
  listingUrl: string;
  name: string;
  evidence: CrosswalkOccurrenceEvidence;
};

export type CrosswalkSiteRanks = {
  source: string;
  /** All contributing one-based positions on this site, sorted ascending. */
  positions: number[];
  /** Earliest (smallest) one-based position on this site. */
  earliestPosition: number;
  occurrenceCount: number;
  hasRepeatedOccurrences: boolean;
  occurrences: CrosswalkOccurrence[];
};

export type CrosswalkEntry = {
  id: string;
  name: string;
  /** Raw origin preserved from the existing merge output. */
  origin: { repo: string; path?: string } | null;
  /** Origin resolution status derived from merger evidence. */
  attribution: CrosswalkAttribution;
  /** Deduplicated discovery labels from the existing merge output. */
  foundOn: string[];
  /** Total attributable input positions contributing to this merged result. */
  totalOccurrences: number;
  /** Contributing one-based positions grouped by site (sorted by site name). */
  sites: CrosswalkSiteRanks[];
};

export type AmbiguousInputPosition = {
  source: string;
  position: number;
  inputIndex: number;
  listingUrl: string;
  name: string;
  reason: "multiple-merged-groups";
  candidateGroupIds: string[];
};

export type UnmatchedInputPosition = {
  source: string;
  position: number;
  inputIndex: number;
  listingUrl: string;
  name: string;
  reason: "not-in-merged-output";
};

export type MergeSourceRankCrosswalkSummary = {
  mergedResultCount: number;
  totalInputPositions: number;
  attributedPositionCount: number;
  ambiguousPositionCount: number;
  unmatchedPositionCount: number;
  /** True when every input position is accounted for at most once (and all accounted for). */
  allPositionsAccountedOnce: boolean;
};

export type MergeSourceRankCrosswalk = {
  entries: CrosswalkEntry[];
  ambiguousPositions: AmbiguousInputPosition[];
  unmatchedPositions: UnmatchedInputPosition[];
  summary: MergeSourceRankCrosswalkSummary;
};

type IndexedInput<L extends MergeableListing> = {
  listing: L;
  source: string;
  position: number;
  inputIndex: number;
  fieldKey: string;
};

const compare = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function listingFieldKey(item: MergeableListing): string {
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

function deriveAttribution<L extends MergeableListing>(
  group: MergedListing<L>,
): CrosswalkAttribution {
  const resolution = resolveMergedSkillOrigin(group);
  if (resolution.status === "resolved") {
    return {
      status: "resolved",
      repo: resolution.repo,
      path: resolution.path,
    };
  }
  const status: "ambiguous" | "absent" =
    resolution.reason === "multiple-repositories" ||
    resolution.reason === "multiple-folders" ||
    resolution.reason === "unresolved-branch-path"
      ? "ambiguous"
      : "absent";
  return {
    status,
    reason: resolution.reason,
  };
}

function classifyOccurrenceEvidence(
  listing: MergeableListing,
  attribution: CrosswalkAttribution,
  groupsByHash: ReadonlyMap<string, ReadonlySet<number>>,
): CrosswalkOccurrenceEvidence {
  if (
    listing.repo === undefined &&
    listing.contentHash !== undefined &&
    listing.contentHash !== ""
  ) {
    const groups = groupsByHash.get(listing.contentHash);
    if (groups !== undefined && groups.size > 1) {
      return "ambiguous-content-hash";
    }
    return "content-hash-only";
  }

  if (attribution.status !== "resolved") {
    return "unresolved-origin";
  }

  if (listing.repo === undefined) {
    return "unresolved-origin";
  }

  if (listing.repo.toLowerCase() !== attribution.repo.toLowerCase()) {
    return "other-repository";
  }

  if (listing.path === attribution.path) {
    return "explicit-origin";
  }

  if (listing.path === undefined) {
    return "explicit-repository";
  }

  return "other-folder";
}

/**
 * Build a read-only crosswalk mapping each merged result back to all one-based
 * positions where its contributing listings appeared in each site's ordered
 * input. Preserves the order of `mergedListings` without re-ranking or changing
 * matching policy, and accounts for each input position once.
 */
export function buildMergeSourceRankCrosswalk<L extends MergeableListing>(
  mergedListings: readonly MergedListing<L>[],
  orderedListings: readonly L[],
): MergeSourceRankCrosswalk {
  const siteCounts = new Map<string, number>();
  const inputs: IndexedInput<L>[] = orderedListings.map(
    (listing, inputIndex) => {
      const nextPosition = (siteCounts.get(listing.source) ?? 0) + 1;
      siteCounts.set(listing.source, nextPosition);
      return {
        listing,
        source: listing.source,
        position: nextPosition,
        inputIndex,
        fieldKey: listingFieldKey(listing),
      };
    },
  );

  // Map exact object references to the merged group indices containing them.
  const groupsByObject = new Map<L, Set<number>>();
  // Track canonical field keys present in merged output for cloned-input fallback.
  const groupsByFieldKey = new Map<string, Set<number>>();
  // Keep bounded counts by group instead of one slot per occurrence. Exact
  // reference matches and cloned fallbacks can then consume slots in O(1).
  const remainingFieldSlots = new Map<string, Map<number, number>>();

  for (
    let groupIndex = 0;
    groupIndex < mergedListings.length;
    groupIndex += 1
  ) {
    const group = mergedListings[groupIndex]!;
    for (const listing of group.listings) {
      const objGroups = groupsByObject.get(listing) ?? new Set<number>();
      objGroups.add(groupIndex);
      groupsByObject.set(listing, objGroups);

      const fk = listingFieldKey(listing);
      const fkGroups = groupsByFieldKey.get(fk) ?? new Set<number>();
      fkGroups.add(groupIndex);
      groupsByFieldKey.set(fk, fkGroups);

      const slots = remainingFieldSlots.get(fk) ?? new Map<number, number>();
      slots.set(groupIndex, (slots.get(groupIndex) ?? 0) + 1);
      remainingFieldSlots.set(fk, slots);
    }
  }

  // Track every repo-backed merged group carrying a hash, even when its
  // repository origin cannot be resolved to a folder.
  const groupsByHash = new Map<string, Set<number>>();
  const attributions = mergedListings.map((group) => deriveAttribution(group));
  for (
    let groupIndex = 0;
    groupIndex < mergedListings.length;
    groupIndex += 1
  ) {
    for (const listing of mergedListings[groupIndex]!.listings) {
      if (
        listing.repo === undefined ||
        listing.contentHash === undefined ||
        listing.contentHash === ""
      ) {
        continue;
      }
      const groups = groupsByHash.get(listing.contentHash) ?? new Set<number>();
      groups.add(groupIndex);
      groupsByHash.set(listing.contentHash, groups);
    }
  }

  // Pass 1: attribute inputs that match by exact object identity (===).
  const assignedGroup = new Array<number | undefined>(inputs.length);
  const ambiguousPositions: AmbiguousInputPosition[] = [];
  const unmatchedPositions: UnmatchedInputPosition[] = [];
  const pendingFallbackIndices: number[] = [];

  for (let i = 0; i < inputs.length; i += 1) {
    const item = inputs[i]!;
    const refGroups = groupsByObject.get(item.listing);
    if (refGroups !== undefined) {
      if (refGroups.size === 1) {
        const groupIndex = refGroups.values().next().value as number;
        const slots = remainingFieldSlots.get(item.fieldKey);
        const count = slots?.get(groupIndex) ?? 0;
        if (slots !== undefined && count > 0) {
          assignedGroup[i] = groupIndex;
          // Consume one field-key slot so repeated references cannot overcount.
          if (count === 1) slots.delete(groupIndex);
          else slots.set(groupIndex, count - 1);
        } else {
          unmatchedPositions.push({
            source: item.source,
            position: item.position,
            inputIndex: item.inputIndex,
            listingUrl: item.listing.listingUrl,
            name: item.listing.name,
            reason: "not-in-merged-output",
          });
        }
      } else {
        ambiguousPositions.push({
          source: item.source,
          position: item.position,
          inputIndex: item.inputIndex,
          listingUrl: item.listing.listingUrl,
          name: item.listing.name,
          reason: "multiple-merged-groups",
          candidateGroupIds: [...refGroups]
            .sort((left, right) => left - right)
            .map((idx) => mergedListings[idx]!.id),
        });
      }
      continue;
    }
    pendingFallbackIndices.push(i);
  }

  // Pass 2: fallback for cloned inputs using exact canonical fields.
  // Ambiguous when remaining slots for the same field key span multiple groups.
  for (const i of pendingFallbackIndices) {
    const item = inputs[i]!;
    const slots = remainingFieldSlots.get(item.fieldKey);
    if (slots === undefined || slots.size === 0) {
      unmatchedPositions.push({
        source: item.source,
        position: item.position,
        inputIndex: item.inputIndex,
        listingUrl: item.listing.listingUrl,
        name: item.listing.name,
        reason: "not-in-merged-output",
      });
      continue;
    }

    if (slots.size > 1) {
      ambiguousPositions.push({
        source: item.source,
        position: item.position,
        inputIndex: item.inputIndex,
        listingUrl: item.listing.listingUrl,
        name: item.listing.name,
        reason: "multiple-merged-groups",
        candidateGroupIds: [...slots.keys()]
          .sort((left, right) => left - right)
          .map((idx) => mergedListings[idx]!.id),
      });
      continue;
    }

    const [groupIndex, count] = slots.entries().next().value as [
      number,
      number,
    ];
    if (count === 1) slots.delete(groupIndex);
    else slots.set(groupIndex, count - 1);
    assignedGroup[i] = groupIndex;
  }

  // Group attributed occurrences by merged result index and site.
  const siteMapsByGroup: Map<string, CrosswalkOccurrence[]>[] =
    mergedListings.map(() => new Map());

  let attributedPositionCount = 0;
  for (let i = 0; i < inputs.length; i += 1) {
    const groupIndex = assignedGroup[i];
    if (groupIndex === undefined) continue;
    const item = inputs[i]!;
    const siteMap = siteMapsByGroup[groupIndex]!;
    const occurrences = siteMap.get(item.source) ?? [];
    occurrences.push({
      source: item.source,
      position: item.position,
      inputIndex: item.inputIndex,
      listingUrl: item.listing.listingUrl,
      name: item.listing.name,
      evidence: classifyOccurrenceEvidence(
        item.listing,
        attributions[groupIndex]!,
        groupsByHash,
      ),
    });
    siteMap.set(item.source, occurrences);
    attributedPositionCount += 1;
  }

  const entries: CrosswalkEntry[] = mergedListings.map((group, groupIndex) => {
    const siteMap = siteMapsByGroup[groupIndex]!;
    const sites: CrosswalkSiteRanks[] = [...siteMap.entries()]
      .sort(([left], [right]) => compare(left, right))
      .map(([source, rawOccurrences]) => {
        const occurrences = [...rawOccurrences].sort(
          (left, right) => left.position - right.position,
        );
        const positions = occurrences.map((occ) => occ.position);
        return {
          source,
          positions,
          earliestPosition: positions[0]!,
          occurrenceCount: positions.length,
          hasRepeatedOccurrences: positions.length > 1,
          occurrences,
        };
      });
    const totalOccurrences = sites.reduce(
      (sum, site) => sum + site.occurrenceCount,
      0,
    );
    return {
      id: group.id,
      name: group.name,
      origin: group.origin === null ? null : { ...group.origin },
      attribution: attributions[groupIndex]!,
      foundOn: [...group.foundOn],
      totalOccurrences,
      sites,
    };
  });

  const totalInputPositions = inputs.length;
  const accounted =
    attributedPositionCount +
    ambiguousPositions.length +
    unmatchedPositions.length;

  return {
    entries,
    ambiguousPositions,
    unmatchedPositions,
    summary: {
      mergedResultCount: mergedListings.length,
      totalInputPositions,
      attributedPositionCount,
      ambiguousPositionCount: ambiguousPositions.length,
      unmatchedPositionCount: unmatchedPositions.length,
      allPositionsAccountedOnce: accounted === totalInputPositions,
    },
  };
}
