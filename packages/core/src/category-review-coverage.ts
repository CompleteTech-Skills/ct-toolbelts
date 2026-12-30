import { CATEGORIES, type Category } from "./index-entry.ts";

/** One supplied listing in an offline category review sample. */
export type CategoryReviewListing = {
  listingId: string;
  sources: readonly string[];
};

/**
 * One supplied reviewer row for a listing.
 *
 * Omit `category` or pass `null`/`undefined` for a missing answer.
 * An explicit `"other"` is a valid category and stays distinct from missing.
 */
export type CategoryReviewRow = {
  listingId: string;
  reviewerId: string;
  category?: Category | null;
  reason?: string;
};

/** Review coverage state for a single listing identity. */
export type CategoryReviewStatus = "unreviewed" | "single-reviewer" | "paired";

/** Aggregate coverage and agreement counts for a sample or a single source. */
export type CategoryReviewCounts = {
  total: number;
  paired: number;
  singleReviewer: number;
  unreviewed: number;
  /** Deduplicated (listingId, reviewerId) rows with explicit `"other"`. */
  explicitOtherAnswers: number;
  /** Deduplicated (listingId, reviewerId) rows with a missing category. */
  missingAnswers: number;
  /** Unique listings that have at least one missing-category review row. */
  listingsWithMissingAnswer: number;
  /** Paired listings where every answered reviewer chose the same category. */
  pairedAgreed: number;
  /** Paired listings where answered reviewers chose different categories. */
  pairedDisagreed: number;
  /** `pairedAgreed / paired`, or `null` when no listing is paired. */
  agreementRate: number | null;
};

/** Coverage counts for listings represented on one source. */
export type CategoryReviewSourceCoverage = CategoryReviewCounts & {
  source: string;
};

/** Coverage counts for one reviewer across the supplied sample. */
export type CategoryReviewReviewerCoverage = {
  reviewerId: string;
  answeredListings: number;
  missingListings: number;
  explicitOtherListings: number;
};

/** Joined coverage summary for one unique listing identity. */
export type CategoryReviewListingCoverage = {
  listingId: string;
  sources: string[];
  status: CategoryReviewStatus;
  reviewers: string[];
  missingReviewers: string[];
  explicitOtherCount: number;
  categories: Category[];
  agreed: boolean | null;
};

/** Deterministic offline coverage report behind a category review agreement figure. */
export type CategoryReviewCoverageReport = {
  overall: CategoryReviewCounts;
  bySource: CategoryReviewSourceCoverage[];
  byReviewer: CategoryReviewReviewerCoverage[];
  listings: CategoryReviewListingCoverage[];
  categories: readonly Category[];
  exactDuplicateReviewsIgnored: number;
  multiSourceListingCount: number;
};

const categorySet: ReadonlySet<string> = new Set(CATEGORIES);
const listingKeys = ["listingId", "sources"] as const;
const reviewKeys = ["listingId", "reviewerId", "category", "reason"] as const;

type NormalizedReview = {
  listingId: string;
  reviewerId: string;
  category: Category | null;
  reason: string | null;
};

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function assertPlainObject(
  value: unknown,
  field: string,
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${field} must be a plain object`);
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    throw new TypeError(`${field} must be a plain object`);
  }
  if (Reflect.ownKeys(value).some((key) => typeof key !== "string")) {
    throw new TypeError(`${field} contains an invalid key`);
  }
  return value as Record<string, unknown>;
}

function assertExactKeys(
  record: Record<string, unknown>,
  allowed: readonly string[],
  field: string,
): void {
  for (const key of Object.getOwnPropertyNames(record)) {
    if (!allowed.includes(key)) {
      throw new TypeError(`${field} has unknown key ${key}`);
    }
  }
}

function assertDenseArray(value: unknown, field: string): unknown[] {
  if (!Array.isArray(value)) {
    throw new TypeError(`${field} must be an array`);
  }
  for (let index = 0; index < value.length; index++) {
    if (!Object.hasOwn(value, index)) {
      throw new TypeError(`${field}[${index}] is missing`);
    }
  }
  return value;
}

function parseNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`${field} must be a non-empty string`);
  }
  return value;
}

function parseListing(value: unknown, index: number): CategoryReviewListing {
  const field = `listings[${index}]`;
  const record = assertPlainObject(value, field);
  assertExactKeys(record, listingKeys, field);
  if (!Object.hasOwn(record, "listingId")) {
    throw new TypeError(`${field}.listingId is required`);
  }
  if (!Object.hasOwn(record, "sources")) {
    throw new TypeError(`${field}.sources is required`);
  }
  const listingId = parseNonEmptyString(record.listingId, `${field}.listingId`);
  const rawSources = assertDenseArray(record.sources, `${field}.sources`);
  if (rawSources.length === 0) {
    throw new TypeError(`${field}.sources must be non-empty`);
  }
  const sources = rawSources.map((source, sourceIndex) =>
    parseNonEmptyString(source, `${field}.sources[${sourceIndex}]`),
  );
  return { listingId, sources };
}

function parseReview(value: unknown, index: number): NormalizedReview {
  const field = `reviews[${index}]`;
  const record = assertPlainObject(value, field);
  assertExactKeys(record, reviewKeys, field);
  if (!Object.hasOwn(record, "listingId")) {
    throw new TypeError(`${field}.listingId is required`);
  }
  if (!Object.hasOwn(record, "reviewerId")) {
    throw new TypeError(`${field}.reviewerId is required`);
  }
  const listingId = parseNonEmptyString(record.listingId, `${field}.listingId`);
  const reviewerId = parseNonEmptyString(
    record.reviewerId,
    `${field}.reviewerId`,
  );

  let category: Category | null = null;
  if (
    Object.hasOwn(record, "category") &&
    record.category !== null &&
    record.category !== undefined
  ) {
    if (
      typeof record.category !== "string" ||
      !categorySet.has(record.category)
    ) {
      throw new TypeError(
        `${field}.category must be a fixed category or null/undefined`,
      );
    }
    category = record.category as Category;
  }

  let reason: string | null = null;
  if (Object.hasOwn(record, "reason") && record.reason !== undefined) {
    if (typeof record.reason !== "string") {
      throw new TypeError(`${field}.reason must be a string`);
    }
    reason = record.reason.trim().length === 0 ? null : record.reason;
  }

  return { listingId, reviewerId, category, reason };
}

function emptyCounts(): CategoryReviewCounts {
  return {
    total: 0,
    paired: 0,
    singleReviewer: 0,
    unreviewed: 0,
    explicitOtherAnswers: 0,
    missingAnswers: 0,
    listingsWithMissingAnswer: 0,
    pairedAgreed: 0,
    pairedDisagreed: 0,
    agreementRate: null,
  };
}

function applyListingToCounts(
  counts: CategoryReviewCounts,
  listing: CategoryReviewListingCoverage,
): void {
  counts.total += 1;
  if (listing.status === "paired") {
    counts.paired += 1;
    if (listing.agreed) counts.pairedAgreed += 1;
    else counts.pairedDisagreed += 1;
  } else if (listing.status === "single-reviewer") {
    counts.singleReviewer += 1;
  } else {
    counts.unreviewed += 1;
  }
  counts.explicitOtherAnswers += listing.explicitOtherCount;
  counts.missingAnswers += listing.missingReviewers.length;
  if (listing.missingReviewers.length > 0) {
    counts.listingsWithMissingAnswer += 1;
  }
}

function finalizeCounts(counts: CategoryReviewCounts): CategoryReviewCounts {
  counts.agreementRate =
    counts.paired === 0 ? null : counts.pairedAgreed / counts.paired;
  return counts;
}

function reviewKey(listingId: string, reviewerId: string): string {
  return JSON.stringify([listingId, reviewerId]);
}

/**
 * Join supplied review rows to listings by `listingId` and report coverage
 * overall, by source, by reviewer, and per listing.
 *
 * A listing represented on multiple sources is counted once in `overall` and
 * once in each source bucket. Explicit `"other"` answers remain distinct from
 * missing (`null`/`undefined`) answers. Conflicting duplicate reviews for the
 * same `(listingId, reviewerId)` are rejected instead of picking a winner.
 */
export function summarizeCategoryReviewCoverage(
  listings: readonly CategoryReviewListing[],
  reviews: readonly CategoryReviewRow[],
): CategoryReviewCoverageReport {
  const rawListings = assertDenseArray(listings, "listings");
  const rawReviews = assertDenseArray(reviews, "reviews");

  const sourcesByListing = new Map<string, Set<string>>();
  for (let index = 0; index < rawListings.length; index++) {
    const parsed = parseListing(rawListings[index], index);
    let sourceSet = sourcesByListing.get(parsed.listingId);
    if (sourceSet === undefined) {
      sourceSet = new Set<string>();
      sourcesByListing.set(parsed.listingId, sourceSet);
    }
    for (const source of parsed.sources) {
      sourceSet.add(source);
    }
  }

  const dedupedReviews = new Map<string, NormalizedReview>();
  let exactDuplicateReviewsIgnored = 0;
  for (let index = 0; index < rawReviews.length; index++) {
    const review = parseReview(rawReviews[index], index);
    if (!sourcesByListing.has(review.listingId)) {
      throw new Error(
        `reviews[${index}] references unknown listing ${JSON.stringify(review.listingId)}`,
      );
    }
    const key = reviewKey(review.listingId, review.reviewerId);
    const existing = dedupedReviews.get(key);
    if (existing === undefined) {
      dedupedReviews.set(key, review);
      continue;
    }
    if (existing.category !== review.category) {
      throw new Error(
        `conflicting duplicate review for listing ${JSON.stringify(review.listingId)} and reviewer ${JSON.stringify(review.reviewerId)}: ${String(existing.category)} vs ${String(review.category)}`,
      );
    }
    if (
      existing.reason !== null &&
      review.reason !== null &&
      existing.reason !== review.reason
    ) {
      throw new Error(
        `conflicting duplicate review reason for listing ${JSON.stringify(review.listingId)} and reviewer ${JSON.stringify(review.reviewerId)}`,
      );
    }
    if (existing.reason === null && review.reason !== null) {
      dedupedReviews.set(key, review);
    }
    exactDuplicateReviewsIgnored += 1;
  }

  const reviewsByListing = new Map<string, NormalizedReview[]>();
  const reviewerBuckets = new Map<string, CategoryReviewReviewerCoverage>();
  for (const review of dedupedReviews.values()) {
    let bucket = reviewsByListing.get(review.listingId);
    if (bucket === undefined) {
      bucket = [];
      reviewsByListing.set(review.listingId, bucket);
    }
    bucket.push(review);

    let reviewerStats = reviewerBuckets.get(review.reviewerId);
    if (reviewerStats === undefined) {
      reviewerStats = {
        reviewerId: review.reviewerId,
        answeredListings: 0,
        missingListings: 0,
        explicitOtherListings: 0,
      };
      reviewerBuckets.set(review.reviewerId, reviewerStats);
    }
    if (review.category === null) {
      reviewerStats.missingListings += 1;
    } else {
      reviewerStats.answeredListings += 1;
      if (review.category === "other") {
        reviewerStats.explicitOtherListings += 1;
      }
    }
  }

  const overall = emptyCounts();
  const bySourceMap = new Map<string, CategoryReviewSourceCoverage>();
  const listingSummaries: CategoryReviewListingCoverage[] = [];
  let multiSourceListingCount = 0;

  const sortedListingIds = [...sourcesByListing.keys()].sort(compareCodeUnits);
  for (const listingId of sortedListingIds) {
    const sources = [...sourcesByListing.get(listingId)!].sort(
      compareCodeUnits,
    );
    if (sources.length > 1) multiSourceListingCount += 1;

    const listingReviews = reviewsByListing.get(listingId) ?? [];
    const reviewers: string[] = [];
    const missingReviewers: string[] = [];
    const categorySetForListing = new Set<Category>();
    let explicitOtherCount = 0;

    for (const review of listingReviews) {
      if (review.category === null) {
        missingReviewers.push(review.reviewerId);
      } else {
        reviewers.push(review.reviewerId);
        categorySetForListing.add(review.category);
        if (review.category === "other") explicitOtherCount += 1;
      }
    }

    reviewers.sort(compareCodeUnits);
    missingReviewers.sort(compareCodeUnits);
    const categories = [...categorySetForListing].sort(compareCodeUnits);

    let status: CategoryReviewStatus;
    let agreed: boolean | null;
    if (reviewers.length === 0) {
      status = "unreviewed";
      agreed = null;
    } else if (reviewers.length === 1) {
      status = "single-reviewer";
      agreed = null;
    } else {
      status = "paired";
      agreed = categories.length === 1;
    }

    const summary: CategoryReviewListingCoverage = {
      listingId,
      sources,
      status,
      reviewers,
      missingReviewers,
      explicitOtherCount,
      categories,
      agreed,
    };
    listingSummaries.push(summary);
    applyListingToCounts(overall, summary);

    for (const source of sources) {
      let sourceCounts = bySourceMap.get(source);
      if (sourceCounts === undefined) {
        sourceCounts = { source, ...emptyCounts() };
        bySourceMap.set(source, sourceCounts);
      }
      applyListingToCounts(sourceCounts, summary);
    }
  }

  finalizeCounts(overall);
  const bySource = [...bySourceMap.values()]
    .sort((left, right) => compareCodeUnits(left.source, right.source))
    .map((entry) => finalizeCounts(entry) as CategoryReviewSourceCoverage);
  const byReviewer = [...reviewerBuckets.values()].sort((left, right) =>
    compareCodeUnits(left.reviewerId, right.reviewerId),
  );

  return {
    overall,
    bySource,
    byReviewer,
    listings: listingSummaries,
    categories: [...CATEGORIES],
    exactDuplicateReviewsIgnored,
    multiSourceListingCount,
  };
}
