import { CATEGORIES, type Category } from "./index-entry.ts";
import type {
  CategoryReviewItem,
  CategoryReviewWorksheetPair,
} from "./category-review-worksheet.ts";

export type CategoryReviewReasonDisagreement = {
  id: string;
  reviewer1: {
    index: number;
    name: string;
    category: Category;
    reason: string;
  };
  reviewer2: {
    index: number;
    name: string;
    category: Category;
    reason: string;
  };
  reasonCount: 0 | 1 | 2;
};

type ChangedListing = {
  id: string;
  reviewer1Index: number;
  reviewer2Index: number;
};

export type CategoryReviewReasonCoverageReport = {
  agreement: {
    pairedCount: number;
    agreedCount: number;
    disputedCount: number;
    incompleteCount: number;
    partiallyAssignedCount: number;
    unassignedCount: number;
    agreementRate: number | null;
  };
  disagreements: CategoryReviewReasonDisagreement[];
  /** Unique IDs with different visible text, with zero-based positions in the returned sheets. */
  needsFreshReview: ChangedListing[];
  reasonCoverage: {
    withTwoReasons: number;
    withOneReason: number;
    withNoReasons: number;
  };
  identities: {
    missingFromReviewer1: string[];
    missingFromReviewer2: string[];
    repeatedByReviewer1: string[];
    repeatedByReviewer2: string[];
  };
};

type IndexedItem = { index: number; item: CategoryReviewItem };
const categorySet: ReadonlySet<string> = new Set(CATEGORIES);
const compareCodeUnits = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function exactKeys(
  record: Record<string, unknown>,
  allowed: readonly string[],
  field: string,
): void {
  for (const key of Object.getOwnPropertyNames(record)) {
    if (!allowed.includes(key))
      throw new TypeError(`${field} has unknown key ${key}`);
  }
}

function checkCategories(value: unknown, field: string): void {
  if (
    !Array.isArray(value) ||
    value.length !== CATEGORIES.length ||
    CATEGORIES.some(
      (category, index) =>
        !Object.hasOwn(value, index) || value[index] !== category,
    )
  ) {
    throw new TypeError(`${field} must match the fixed CATEGORIES list`);
  }
}

function object(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${field} must be a plain object`);
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError(`${field} must be a plain object`);
  }
  if (Reflect.ownKeys(value).some((key) => typeof key !== "string")) {
    throw new TypeError(`${field} has an unknown key`);
  }
  return value as Record<string, unknown>;
}

function worksheetItems(
  value: unknown,
  expectedReviewer: string,
  field: string,
) {
  const worksheet = object(value, field);
  exactKeys(worksheet, ["reviewer", "categories", "items"], field);
  if (worksheet.reviewer !== expectedReviewer) {
    throw new TypeError(`${field}.reviewer must be "${expectedReviewer}"`);
  }
  checkCategories(worksheet.categories, `${field}.categories`);
  if (!Array.isArray(worksheet.items))
    throw new TypeError(`${field}.items must be an array`);

  const byId = new Map<string, IndexedItem>();
  const counts = new Map<string, number>();
  const duplicates = new Set<string>();
  for (let index = 0; index < worksheet.items.length; index += 1) {
    if (!Object.hasOwn(worksheet.items, index))
      throw new TypeError(`${field}.items[${index}] is missing`);
    const item = object(worksheet.items[index], `${field}.items[${index}]`);
    for (const key of Object.getOwnPropertyNames(item)) {
      if (!["id", "name", "description", "category", "reason"].includes(key)) {
        throw new TypeError(`${field}.items[${index}] has unknown key ${key}`);
      }
    }
    if (typeof item.id !== "string" || item.id.trim().length === 0)
      throw new TypeError(
        `${field}.items[${index}].id must be a non-empty string`,
      );
    if (typeof item.name !== "string" || item.name.trim().length === 0)
      throw new TypeError(
        `${field}.items[${index}].name must be a non-empty string`,
      );
    if (
      item.category !== "" &&
      (typeof item.category !== "string" || !categorySet.has(item.category))
    ) {
      throw new TypeError(
        `${field}.items[${index}].category must be "" or a valid fixed category`,
      );
    }
    if (typeof item.reason !== "string")
      throw new TypeError(`${field}.items[${index}].reason must be a string`);
    if (
      Object.hasOwn(item, "description") &&
      typeof item.description !== "string"
    ) {
      throw new TypeError(
        `${field}.items[${index}].description must be a string`,
      );
    }
    const id = item.id;
    counts.set(id, (counts.get(id) ?? 0) + 1);
    if (counts.get(id)! > 1) duplicates.add(id);
    else byId.set(id, { index, item: item as unknown as CategoryReviewItem });
  }
  return { byId, duplicates };
}

function sameVisibleListing(
  first: CategoryReviewItem,
  second: CategoryReviewItem,
): boolean {
  return (
    first.name === second.name &&
    Object.hasOwn(first, "description") ===
      Object.hasOwn(second, "description") &&
    first.description === second.description
  );
}

/** Scores only unique ID pairs for which both reviewers saw the same listing text. */
export function reportCategoryReviewReasonCoverage(
  worksheets: CategoryReviewWorksheetPair,
): CategoryReviewReasonCoverageReport {
  const pair = object(worksheets, "worksheets");
  exactKeys(pair, ["categories", "reviewers"], "worksheets");
  checkCategories(pair.categories, "worksheets.categories");
  const reviewers = object(pair.reviewers, "worksheets.reviewers");
  exactKeys(reviewers, ["reviewer1", "reviewer2"], "worksheets.reviewers");
  const reviewer1 = worksheetItems(
    reviewers.reviewer1,
    "reviewer-1",
    "worksheets.reviewers.reviewer1",
  );
  const reviewer2 = worksheetItems(
    reviewers.reviewer2,
    "reviewer-2",
    "worksheets.reviewers.reviewer2",
  );

  const ids1 = new Set(reviewer1.byId.keys());
  const ids2 = new Set(reviewer2.byId.keys());
  const allIds = [...new Set([...ids1, ...ids2])].sort(compareCodeUnits);
  const repeatedByReviewer1 = [...reviewer1.duplicates].sort(compareCodeUnits);
  const repeatedByReviewer2 = [...reviewer2.duplicates].sort(compareCodeUnits);
  const ambiguous = new Set([...reviewer1.duplicates, ...reviewer2.duplicates]);
  const disagreements: CategoryReviewReasonDisagreement[] = [];
  const needsFreshReview: ChangedListing[] = [];
  let pairedCount = 0;
  let agreedCount = 0;
  let disputedCount = 0;
  let incompleteCount = 0;
  let partiallyAssignedCount = 0;
  let unassignedCount = 0;
  let withTwoReasons = 0;
  let withOneReason = 0;
  let withNoReasons = 0;

  for (const id of allIds) {
    const first = reviewer1.byId.get(id);
    const second = reviewer2.byId.get(id);
    if (first === undefined || second === undefined || ambiguous.has(id))
      continue;
    if (!sameVisibleListing(first.item, second.item)) {
      needsFreshReview.push({
        id,
        reviewer1Index: first.index,
        reviewer2Index: second.index,
      });
      continue;
    }
    const category1 = first.item.category;
    const category2 = second.item.category;
    if (category1 === "" || category2 === "") {
      incompleteCount += 1;
      if (category1 === "" && category2 === "") unassignedCount += 1;
      else partiallyAssignedCount += 1;
      continue;
    }
    pairedCount += 1;
    if (category1 === category2) {
      agreedCount += 1;
      continue;
    }
    disputedCount += 1;
    const hasReason1 = first.item.reason.trim().length > 0;
    const hasReason2 = second.item.reason.trim().length > 0;
    const reasonCount = Number(hasReason1) + Number(hasReason2);
    if (reasonCount === 2) withTwoReasons += 1;
    else if (reasonCount === 1) withOneReason += 1;
    else withNoReasons += 1;
    disagreements.push({
      id,
      reviewer1: {
        index: first.index,
        name: first.item.name,
        category: category1,
        reason: first.item.reason,
      },
      reviewer2: {
        index: second.index,
        name: second.item.name,
        category: category2,
        reason: second.item.reason,
      },
      reasonCount: reasonCount as 0 | 1 | 2,
    });
  }

  return {
    agreement: {
      pairedCount,
      agreedCount,
      disputedCount,
      incompleteCount,
      partiallyAssignedCount,
      unassignedCount,
      agreementRate: pairedCount === 0 ? null : agreedCount / pairedCount,
    },
    disagreements,
    needsFreshReview,
    reasonCoverage: { withTwoReasons, withOneReason, withNoReasons },
    identities: {
      missingFromReviewer1: allIds.filter(
        (id) => ids2.has(id) && !ids1.has(id),
      ),
      missingFromReviewer2: allIds.filter(
        (id) => ids1.has(id) && !ids2.has(id),
      ),
      repeatedByReviewer1,
      repeatedByReviewer2,
    },
  };
}
