import {
  checkIndexEntry,
  type Category,
  type IndexEntry,
} from "./index-entry.ts";
import {
  parseCategoryReviewAdjudication,
  type CategoryReviewAdjudication,
  type CategoryReviewStatus,
  type VisibleListing,
} from "./category-review-adjudication.ts";

export type CategoryReviewLabelExclusionReason =
  | "missing-review"
  | "unresolved-review"
  | "outdated-listing"
  | "unmatched-adjudication"
  | "unmatched-snapshot";

export type CategoryReviewLabelAccepted = {
  id: string;
  entry: IndexEntry;
  expectedCategory: Category;
  status: "agreed" | "resolved";
};

export type CategoryReviewLabelExcluded = {
  id: string;
  reason: CategoryReviewLabelExclusionReason;
  entry?: IndexEntry;
  reviewedListing?: VisibleListing;
};

export type CategoryReviewLabelHandoff = {
  accepted: CategoryReviewLabelAccepted[];
  excluded: CategoryReviewLabelExcluded[];
  counts: {
    accepted: number;
    excluded: number;
    total: number;
    acceptedByStatus: { agreed: number; resolved: number };
    excludedByReason: Record<CategoryReviewLabelExclusionReason, number>;
  };
};

const compareCodeUnits = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function sameVisibleListing(
  entry: IndexEntry,
  listing: VisibleListing,
): boolean {
  return (
    entry.name === listing.name &&
    Object.hasOwn(entry, "description") ===
      Object.hasOwn(listing, "description") &&
    entry.description === listing.description
  );
}

function parseSnapshot(value: unknown): Map<string, IndexEntry> {
  if (!Array.isArray(value)) {
    throw new TypeError("snapshot must be an array of index entries");
  }
  const entries = new Map<string, IndexEntry>();
  const duplicates = new Set<string>();
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.hasOwn(value, index)) {
      throw new TypeError(`snapshot[${index}] is missing`);
    }
    const entry = checkIndexEntry(value[index]);
    if (entries.has(entry.id)) duplicates.add(entry.id);
    else entries.set(entry.id, entry);
  }
  if (duplicates.size > 0) {
    throw new TypeError(
      `snapshot has duplicate IDs: ${[...duplicates].sort(compareCodeUnits).join(", ")}`,
    );
  }
  return entries;
}

function exclusionReason(
  status: CategoryReviewStatus,
): CategoryReviewLabelExclusionReason | undefined {
  if (status === "missing") return "missing-review";
  if (status === "unresolved") return "unresolved-review";
  return undefined;
}

/**
 * Carries validated category adjudication onto the matching index snapshot.
 * Accepted labels are kept separate from the original entry fields, and every
 * non-accepted row remains visible with an exclusion reason.
 */
export function handoffCategoryReviewLabels(
  adjudicationValue: CategoryReviewAdjudication,
  snapshotValue: readonly unknown[],
): CategoryReviewLabelHandoff {
  const adjudication = parseCategoryReviewAdjudication(adjudicationValue);
  const snapshot = parseSnapshot(snapshotValue);
  const reviewed = new Map(adjudication.items.map((item) => [item.id, item]));
  const accepted: CategoryReviewLabelAccepted[] = [];
  const excluded: CategoryReviewLabelExcluded[] = [];
  const acceptedByStatus = { agreed: 0, resolved: 0 };
  const excludedByReason: CategoryReviewLabelHandoff["counts"]["excludedByReason"] =
    {
      "missing-review": 0,
      "unresolved-review": 0,
      "outdated-listing": 0,
      "unmatched-adjudication": 0,
      "unmatched-snapshot": 0,
    };

  for (const id of [...new Set([...snapshot.keys(), ...reviewed.keys()])].sort(
    compareCodeUnits,
  )) {
    const entry = snapshot.get(id);
    const review = reviewed.get(id);
    if (entry === undefined) {
      excluded.push({
        id,
        reason: "unmatched-adjudication",
        reviewedListing: review!.listing,
      });
      excludedByReason["unmatched-adjudication"] += 1;
      continue;
    }
    if (review === undefined) {
      excluded.push({ id, reason: "unmatched-snapshot", entry });
      excludedByReason["unmatched-snapshot"] += 1;
      continue;
    }
    if (!sameVisibleListing(entry, review.listing)) {
      excluded.push({
        id,
        reason: "outdated-listing",
        entry,
        reviewedListing: review.listing,
      });
      excludedByReason["outdated-listing"] += 1;
      continue;
    }
    const reason = exclusionReason(review.status);
    if (reason !== undefined) {
      excluded.push({
        id,
        reason,
        entry,
        reviewedListing: review.listing,
      });
      excludedByReason[reason] += 1;
      continue;
    }
    let expectedCategory: Category;
    let acceptedStatus: "agreed" | "resolved";
    if (review.status === "resolved" && review.resolution !== undefined) {
      expectedCategory = review.resolution.category;
      acceptedStatus = "resolved";
    } else if (review.status === "agreed" && review.reviewer1.category !== "") {
      expectedCategory = review.reviewer1.category;
      acceptedStatus = "agreed";
    } else {
      throw new TypeError(`invalid accepted adjudication status for ${id}`);
    }
    accepted.push({
      id,
      entry,
      expectedCategory,
      status: acceptedStatus,
    });
    acceptedByStatus[acceptedStatus] += 1;
  }

  const total = accepted.length + excluded.length;
  return {
    accepted,
    excluded,
    counts: {
      accepted: accepted.length,
      excluded: excluded.length,
      total,
      acceptedByStatus,
      excludedByReason,
    },
  };
}
