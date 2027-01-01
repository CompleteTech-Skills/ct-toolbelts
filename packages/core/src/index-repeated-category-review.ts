import {
  CATEGORIES,
  entryFromListing,
  type ListingForIndex,
  type Category,
} from "./index-entry.ts";

export type RepeatedCategoryReviewReason =
  | "no-labels"
  | "single-recognized-label"
  | "repeated-identical-labels"
  | "several-recognized-categories"
  | "only-other"
  | "unfamiliar-labels"
  | "mixed-labels";

export type RepeatedCategoryLabel = {
  position: number;
  label: string;
  kind: "recognized-category" | "other" | "unfamiliar";
};

export type RepeatedCategoryReview = {
  id: string;
  labels: RepeatedCategoryLabel[];
  reason: RepeatedCategoryReviewReason;
  storedCategory: Category | null;
  storedCategoryOrigin: "stated" | "worked-out" | null;
};

const RECOGNIZED_CATEGORIES = new Set<string>(
  CATEGORIES.filter((category) => category !== "other"),
);

function labelKind(label: string): RepeatedCategoryLabel["kind"] {
  if (label === "other") return "other";
  return RECOGNIZED_CATEGORIES.has(label)
    ? "recognized-category"
    : "unfamiliar";
}

function reasonFor(
  labels: readonly RepeatedCategoryLabel[],
): RepeatedCategoryReviewReason {
  if (labels.length === 0) return "no-labels";
  if (
    labels.length > 1 &&
    labels.every((item) => item.label === labels[0]?.label)
  ) {
    return "repeated-identical-labels";
  }

  const kinds = new Set(labels.map((item) => item.kind));
  if (kinds.size > 1) return "mixed-labels";
  const kind = labels[0]?.kind;
  if (kind === "other") return "only-other";
  if (kind === "unfamiliar") return "unfamiliar-labels";

  const distinct = new Set(labels.map((item) => item.label));
  if (distinct.size > 1) return "several-recognized-categories";
  return "single-recognized-label";
}

/** Reviews source category labels without choosing or changing a stored category. */
export function reviewRepeatedCategoryLabels(
  listing: ListingForIndex,
  options: { mayBeSaved: boolean; private?: boolean },
): RepeatedCategoryReview {
  const entry = entryFromListing(listing, options);
  const labels = (listing.categories ?? []).map((label, position) => ({
    position,
    label,
    kind: labelKind(label),
  }));
  return {
    id: entry.id,
    labels,
    reason: reasonFor(labels),
    storedCategory: entry.category?.value ?? null,
    storedCategoryOrigin: entry.category?.origin ?? null,
  };
}
