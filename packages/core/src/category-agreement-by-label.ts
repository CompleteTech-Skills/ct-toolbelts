import { CATEGORIES, type Category } from "./index-entry.ts";

export type CategoryClassificationPair = {
  listingId: string;
  reviewer1Category?: Category;
  reviewer2Category?: Category;
};

export type CategoryAgreementByLabel = {
  category: Category;
  reviewer1UsedCount: number;
  reviewer2UsedCount: number;
  bothUsedCount: number;
  onlyReviewer1ListingIds: string[];
  onlyReviewer2ListingIds: string[];
};

export type CategoryAgreementOverall = {
  listingCount: number;
  pairedListingCount: number;
  agreedListingCount: number;
  disagreedListingCount: number;
  partialListingCount: number;
  unreviewedListingCount: number;
  missingReviewer1RatingCount: number;
  missingReviewer2RatingCount: number;
};

export type CategoryAgreementByLabelReport = {
  overall: CategoryAgreementOverall;
  byCategory: CategoryAgreementByLabel[];
};

const CATEGORY_SET: ReadonlySet<string> = new Set(CATEGORIES);
const compareCodeUnits = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function parseRows(input: readonly unknown[]): CategoryClassificationPair[] {
  if (!Array.isArray(input)) {
    throw new TypeError("classifications must be an array");
  }

  const rows: CategoryClassificationPair[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < input.length; index += 1) {
    if (!Object.hasOwn(input, index)) {
      throw new TypeError(`classifications[${index}] is missing`);
    }
    const value: unknown = input[index];
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      throw new TypeError(`classifications[${index}] must be a plain object`);
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError(`classifications[${index}] must be a plain object`);
    }
    if (Reflect.ownKeys(value).some((key) => typeof key !== "string")) {
      throw new TypeError(`classifications[${index}] has an unknown key`);
    }
    const record = value as Record<string, unknown>;
    for (const key of Object.getOwnPropertyNames(record)) {
      if (
        !["listingId", "reviewer1Category", "reviewer2Category"].includes(key)
      ) {
        throw new TypeError(`classifications[${index}] has unknown key ${key}`);
      }
    }
    const listingId = record.listingId;
    if (typeof listingId !== "string" || listingId.trim().length === 0) {
      throw new TypeError(
        `classifications[${index}].listingId must be a non-empty string`,
      );
    }
    if (seen.has(listingId)) {
      throw new TypeError(`duplicate listing IDs: ${listingId}`);
    }
    seen.add(listingId);

    const row: CategoryClassificationPair = { listingId };
    for (const key of ["reviewer1Category", "reviewer2Category"] as const) {
      const category = record[key];
      if (category === undefined) continue;
      if (typeof category !== "string" || !CATEGORY_SET.has(category)) {
        throw new TypeError(
          `classifications[${index}].${key} is not a valid category`,
        );
      }
      row[key] = category as Category;
    }
    rows.push(row);
  }
  return rows;
}

/** Summarizes paired category labels without treating a missing rating as `other`. */
export function reportCategoryAgreementByLabel(
  classifications: readonly unknown[],
): CategoryAgreementByLabelReport {
  const rows = parseRows(classifications);
  let pairedListingCount = 0;
  let agreedListingCount = 0;
  let disagreedListingCount = 0;
  let partialListingCount = 0;
  let unreviewedListingCount = 0;
  let missingReviewer1RatingCount = 0;
  let missingReviewer2RatingCount = 0;

  const byCategory: CategoryAgreementByLabel[] = CATEGORIES.map((category) => ({
    category,
    reviewer1UsedCount: 0,
    reviewer2UsedCount: 0,
    bothUsedCount: 0,
    onlyReviewer1ListingIds: [],
    onlyReviewer2ListingIds: [],
  }));
  const buckets = new Map(
    byCategory.map((bucket) => [bucket.category, bucket]),
  );

  for (const row of rows) {
    const reviewer1Category = row.reviewer1Category;
    const reviewer2Category = row.reviewer2Category;
    if (reviewer1Category === undefined) missingReviewer1RatingCount += 1;
    else buckets.get(reviewer1Category)!.reviewer1UsedCount += 1;
    if (reviewer2Category === undefined) missingReviewer2RatingCount += 1;
    else buckets.get(reviewer2Category)!.reviewer2UsedCount += 1;

    if (reviewer1Category !== undefined && reviewer2Category !== undefined) {
      pairedListingCount += 1;
      if (reviewer1Category === reviewer2Category) {
        agreedListingCount += 1;
        buckets.get(reviewer1Category)!.bothUsedCount += 1;
      } else {
        disagreedListingCount += 1;
        buckets
          .get(reviewer1Category)!
          .onlyReviewer1ListingIds.push(row.listingId);
        buckets
          .get(reviewer2Category)!
          .onlyReviewer2ListingIds.push(row.listingId);
      }
    } else if (
      reviewer1Category !== undefined ||
      reviewer2Category !== undefined
    ) {
      partialListingCount += 1;
      if (reviewer1Category !== undefined) {
        buckets
          .get(reviewer1Category)!
          .onlyReviewer1ListingIds.push(row.listingId);
      }
      if (reviewer2Category !== undefined) {
        buckets
          .get(reviewer2Category)!
          .onlyReviewer2ListingIds.push(row.listingId);
      }
    } else {
      unreviewedListingCount += 1;
    }
  }

  for (const bucket of byCategory) {
    bucket.onlyReviewer1ListingIds.sort(compareCodeUnits);
    bucket.onlyReviewer2ListingIds.sort(compareCodeUnits);
  }

  return {
    overall: {
      listingCount: rows.length,
      pairedListingCount,
      agreedListingCount,
      disagreedListingCount,
      partialListingCount,
      unreviewedListingCount,
      missingReviewer1RatingCount,
      missingReviewer2RatingCount,
    },
    byCategory,
  };
}
