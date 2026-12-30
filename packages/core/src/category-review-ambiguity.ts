import type { CategoryReviewWorksheetPair } from "./category-review-worksheet.ts";

export type CategoryReviewAmbiguousRowReference = {
  index: number;
  id: string;
};

export type CategoryReviewAmbiguousIdentityGroup = {
  reviewer: "reviewer-1" | "reviewer-2";
  name: string;
  description?: string;
  rows: CategoryReviewAmbiguousRowReference[];
};

export type CategoryReviewAmbiguousIdentitiesReport = {
  groups: CategoryReviewAmbiguousIdentityGroup[];
};

/**
 * Finds exact name/description repeats in each blind worksheet independently.
 * Each group contains references to distinct listing IDs, so category
 * disagreement can be reviewed separately from insufficient row information.
 */
export function findCategoryReviewAmbiguousIdentities(
  worksheets: CategoryReviewWorksheetPair,
): CategoryReviewAmbiguousIdentitiesReport {
  const groups: CategoryReviewAmbiguousIdentityGroup[] = [];

  for (const key of ["reviewer1", "reviewer2"] as const) {
    const worksheet = worksheets.reviewers[key];
    const reviewer = worksheet.reviewer;
    const buckets = new Map<
      string,
      {
        name: string;
        description: string | undefined;
        rows: CategoryReviewAmbiguousRowReference[];
      }
    >();

    for (let index = 0; index < worksheet.items.length; index += 1) {
      const item = worksheet.items[index]!;
      const description = item.description;
      const key = JSON.stringify([item.name, description]);
      let bucket = buckets.get(key);
      if (bucket === undefined) {
        bucket = { name: item.name, description, rows: [] };
        buckets.set(key, bucket);
      }
      bucket.rows.push({ index, id: item.id });
    }

    for (const bucket of buckets.values()) {
      if (bucket.rows.length < 2) continue;
      const group: CategoryReviewAmbiguousIdentityGroup = {
        reviewer,
        name: bucket.name,
        rows: bucket.rows,
      };
      if (bucket.description !== undefined) {
        group.description = bucket.description;
      }
      groups.push(group);
    }
  }

  return { groups };
}
