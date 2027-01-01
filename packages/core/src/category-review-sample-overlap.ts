import { CATEGORIES, type Category } from "./index-entry.ts";
import type {
  CategoryReviewItem,
  CategoryReviewWorksheet,
} from "./category-review-worksheet.ts";

export type CategoryReviewOverlapReviewer = "reviewer-1" | "reviewer-2";

export type CategoryReviewChangedPromptField = "name" | "description";

export type CategoryReviewChangedPromptExclusion = {
  id: string;
  changedFields: CategoryReviewChangedPromptField[];
};

export type CategoryReviewMissingCounterpartExclusion = {
  id: string;
  missingReviewer: CategoryReviewOverlapReviewer;
};

export type CategoryReviewBlankExclusion = {
  id: string;
  reviewer1Category: "" | Category;
  reviewer2Category: "" | Category;
  reviewer1Reason: string;
  reviewer2Reason: string;
  abstainingReviewers: CategoryReviewOverlapReviewer[];
  explicitOtherReviewers: CategoryReviewOverlapReviewer[];
};

export type CategoryReviewDuplicateExclusion = {
  id: string;
  reviewer1Count: number;
  reviewer2Count: number;
};

export type CategoryReviewOverlapExclusions = {
  changedPrompt: CategoryReviewChangedPromptExclusion[];
  missingCounterpart: CategoryReviewMissingCounterpartExclusion[];
  blankOnEitherSide: CategoryReviewBlankExclusion[];
  ambiguousDuplicates: CategoryReviewDuplicateExclusion[];
};

export type CategoryReviewOverlapAgreement = {
  originalSampleCount: number;
  eligibleCount: number;
  excludedCount: number;
  agreedCount: number;
  disagreedCount: number;
  agreementRate: number | null;
  sampleCoverageRate: number | null;
};

export type CategoryReviewOverlapCategorySummary = {
  category: Category;
  chosenByEitherCount: number;
  agreedCount: number;
  disagreedCount: number;
  agreementRate: number | null;
  sampleFraction: number | null;
  reviewer1Count: number;
  reviewer2Count: number;
  listingIds: string[];
};

export type CategoryReviewOverlapDisagreement = {
  id: string;
  name: string;
  description?: string;
  reviewer1: { category: Category; reason: string };
  reviewer2: { category: Category; reason: string };
};

export type CategoryReviewOtherVsAbstention = {
  eligibleBothOtherCount: number;
  eligibleOneOtherCount: number;
  excludedBlankWithOtherCount: number;
  excludedBlankBothCount: number;
  excludedBlankWithSpecificCount: number;
};

export type CategoryReviewSampleOverlapReport = {
  agreement: CategoryReviewOverlapAgreement;
  exclusions: CategoryReviewOverlapExclusions;
  otherVsAbstention: CategoryReviewOtherVsAbstention;
  byCategory: CategoryReviewOverlapCategorySummary[];
  disagreements: CategoryReviewOverlapDisagreement[];
};

type ParsedWorksheet = {
  reviewer: CategoryReviewOverlapReviewer;
  byId: Map<string, CategoryReviewItem[]>;
};

const CATEGORY_SET: ReadonlySet<string> = new Set(CATEGORIES);
const WORKSHEET_KEYS = ["reviewer", "categories", "items"] as const;
const ITEM_KEYS = ["id", "name", "description", "category", "reason"] as const;

const compareCodeUnits = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function assertPlainObject(
  value: unknown,
  field: string,
): Record<string, unknown> {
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

function parseWorksheet(value: unknown, field: string): ParsedWorksheet {
  const worksheet = assertPlainObject(value, field);
  assertExactKeys(worksheet, WORKSHEET_KEYS, field);

  if (
    worksheet.reviewer !== "reviewer-1" &&
    worksheet.reviewer !== "reviewer-2"
  ) {
    throw new TypeError(`${field}.reviewer must be reviewer-1 or reviewer-2`);
  }
  const reviewer = worksheet.reviewer;

  const categories = worksheet.categories;
  if (
    !Array.isArray(categories) ||
    categories.length !== CATEGORIES.length ||
    CATEGORIES.some(
      (category, index) =>
        !Object.hasOwn(categories, index) || categories[index] !== category,
    )
  ) {
    throw new TypeError(`${field}.categories must match the fixed categories`);
  }

  if (!Array.isArray(worksheet.items)) {
    throw new TypeError(`${field}.items must be an array`);
  }

  const byId = new Map<string, CategoryReviewItem[]>();
  for (let index = 0; index < worksheet.items.length; index += 1) {
    const itemField = `${field}.items[${index}]`;
    if (!Object.hasOwn(worksheet.items, index)) {
      throw new TypeError(`${itemField} is missing`);
    }
    const raw = assertPlainObject(worksheet.items[index], itemField);
    assertExactKeys(raw, ITEM_KEYS, itemField);

    if (typeof raw.id !== "string" || raw.id.trim().length === 0) {
      throw new TypeError(`${itemField}.id must be a non-empty string`);
    }
    if (typeof raw.name !== "string" || raw.name.trim().length === 0) {
      throw new TypeError(`${itemField}.name must be a non-empty string`);
    }
    if (
      Object.hasOwn(raw, "description") &&
      typeof raw.description !== "string"
    ) {
      throw new TypeError(`${itemField}.description must be a string`);
    }
    if (
      typeof raw.category !== "string" ||
      (raw.category !== "" && !CATEGORY_SET.has(raw.category))
    ) {
      throw new TypeError(
        `${itemField}.category must be empty or a valid category`,
      );
    }
    if (typeof raw.reason !== "string") {
      throw new TypeError(`${itemField}.reason must be a string`);
    }

    const copied: CategoryReviewItem = {
      id: raw.id,
      name: raw.name,
      category: raw.category as "" | Category,
      reason: raw.reason,
    };
    if (Object.hasOwn(raw, "description")) {
      copied.description = raw.description as string;
    }

    let bucket = byId.get(copied.id);
    if (bucket === undefined) {
      bucket = [];
      byId.set(copied.id, bucket);
    }
    bucket.push(copied);
  }

  return { reviewer, byId };
}

function changedPromptFields(
  first: CategoryReviewItem,
  second: CategoryReviewItem,
): CategoryReviewChangedPromptField[] {
  const changed: CategoryReviewChangedPromptField[] = [];
  if (first.name !== second.name) {
    changed.push("name");
  }
  if (
    Object.hasOwn(first, "description") !==
      Object.hasOwn(second, "description") ||
    first.description !== second.description
  ) {
    changed.push("description");
  }
  return changed;
}

/**
 * Compares two returned category-review worksheets and reports how many
 * independently classifiable examples they actually share.
 *
 * Rows are matched by stable ID regardless of worksheet or row order, and
 * must carry the exact same displayed `name` and optional `description`.
 * Exclusions are partitioned into `ambiguousDuplicates`, `missingCounterpart`,
 * `changedPrompt`, and `blankOnEitherSide` so every ID in the union sample is
 * accounted for exactly once. Explicit `"other"` choices remain distinct from
 * blank abstentions, and disagreement reasons are preserved verbatim.
 */
export function summarizeCategoryReviewSampleOverlap(
  worksheetA: CategoryReviewWorksheet,
  worksheetB: CategoryReviewWorksheet,
): CategoryReviewSampleOverlapReport {
  const parsedA = parseWorksheet(worksheetA, "worksheetA");
  const parsedB = parseWorksheet(worksheetB, "worksheetB");

  if (parsedA.reviewer === parsedB.reviewer) {
    throw new TypeError("worksheets must come from two distinct reviewers");
  }

  const first = parsedA.reviewer === "reviewer-1" ? parsedA : parsedB;
  const second = parsedA.reviewer === "reviewer-1" ? parsedB : parsedA;

  const ids = [...new Set([...first.byId.keys(), ...second.byId.keys()])].sort(
    compareCodeUnits,
  );

  const changedPrompt: CategoryReviewChangedPromptExclusion[] = [];
  const missingCounterpart: CategoryReviewMissingCounterpartExclusion[] = [];
  const blankOnEitherSide: CategoryReviewBlankExclusion[] = [];
  const ambiguousDuplicates: CategoryReviewDuplicateExclusion[] = [];
  const disagreements: CategoryReviewOverlapDisagreement[] = [];

  const categoryBuckets = new Map<
    Category,
    CategoryReviewOverlapCategorySummary
  >();

  let eligibleCount = 0;
  let agreedCount = 0;
  let disagreedCount = 0;
  let eligibleBothOtherCount = 0;
  let eligibleOneOtherCount = 0;
  let excludedBlankWithOtherCount = 0;
  let excludedBlankBothCount = 0;
  let excludedBlankWithSpecificCount = 0;

  function ensureCategory(
    category: Category,
  ): CategoryReviewOverlapCategorySummary {
    let bucket = categoryBuckets.get(category);
    if (bucket === undefined) {
      bucket = {
        category,
        chosenByEitherCount: 0,
        agreedCount: 0,
        disagreedCount: 0,
        agreementRate: null,
        sampleFraction: null,
        reviewer1Count: 0,
        reviewer2Count: 0,
        listingIds: [],
      };
      categoryBuckets.set(category, bucket);
    }
    return bucket;
  }

  for (const id of ids) {
    const firstRows = first.byId.get(id) ?? [];
    const secondRows = second.byId.get(id) ?? [];

    if (firstRows.length > 1 || secondRows.length > 1) {
      ambiguousDuplicates.push({
        id,
        reviewer1Count: firstRows.length,
        reviewer2Count: secondRows.length,
      });
      continue;
    }

    if (firstRows.length === 0 || secondRows.length === 0) {
      missingCounterpart.push({
        id,
        missingReviewer: firstRows.length === 0 ? "reviewer-1" : "reviewer-2",
      });
      continue;
    }

    const row1 = firstRows[0]!;
    const row2 = secondRows[0]!;
    const changed = changedPromptFields(row1, row2);
    if (changed.length > 0) {
      changedPrompt.push({ id, changedFields: changed });
      continue;
    }

    if (row1.category === "" || row2.category === "") {
      const abstainingReviewers: CategoryReviewOverlapReviewer[] = [];
      const explicitOtherReviewers: CategoryReviewOverlapReviewer[] = [];
      if (row1.category === "") abstainingReviewers.push("reviewer-1");
      if (row2.category === "") abstainingReviewers.push("reviewer-2");
      if (row1.category === "other") explicitOtherReviewers.push("reviewer-1");
      if (row2.category === "other") explicitOtherReviewers.push("reviewer-2");

      if (abstainingReviewers.length === 2) {
        excludedBlankBothCount += 1;
      } else if (explicitOtherReviewers.length > 0) {
        excludedBlankWithOtherCount += 1;
      } else {
        excludedBlankWithSpecificCount += 1;
      }

      blankOnEitherSide.push({
        id,
        reviewer1Category: row1.category,
        reviewer2Category: row2.category,
        reviewer1Reason: row1.reason,
        reviewer2Reason: row2.reason,
        abstainingReviewers,
        explicitOtherReviewers,
      });
      continue;
    }

    eligibleCount += 1;
    const category1 = row1.category;
    const category2 = row2.category;

    if (category1 === "other" && category2 === "other") {
      eligibleBothOtherCount += 1;
    } else if (category1 === "other" || category2 === "other") {
      eligibleOneOtherCount += 1;
    }

    const bucket1 = ensureCategory(category1);
    bucket1.reviewer1Count += 1;

    if (category1 === category2) {
      agreedCount += 1;
      bucket1.chosenByEitherCount += 1;
      bucket1.agreedCount += 1;
      bucket1.reviewer2Count += 1;
      bucket1.listingIds.push(id);
    } else {
      disagreedCount += 1;
      bucket1.chosenByEitherCount += 1;
      bucket1.disagreedCount += 1;
      bucket1.listingIds.push(id);

      const bucket2 = ensureCategory(category2);
      bucket2.reviewer2Count += 1;
      bucket2.chosenByEitherCount += 1;
      bucket2.disagreedCount += 1;
      bucket2.listingIds.push(id);

      const disagreement: CategoryReviewOverlapDisagreement = {
        id,
        name: row1.name,
        reviewer1: { category: category1, reason: row1.reason },
        reviewer2: { category: category2, reason: row2.reason },
      };
      if (Object.hasOwn(row1, "description")) {
        disagreement.description = row1.description;
      }
      disagreements.push(disagreement);
    }
  }

  const originalSampleCount = ids.length;
  const byCategory: CategoryReviewOverlapCategorySummary[] = CATEGORIES.filter(
    (category) => categoryBuckets.has(category),
  ).map((category) => {
    const bucket = categoryBuckets.get(category)!;
    bucket.agreementRate =
      bucket.chosenByEitherCount === 0
        ? null
        : bucket.agreedCount / bucket.chosenByEitherCount;
    bucket.sampleFraction =
      originalSampleCount === 0
        ? null
        : bucket.chosenByEitherCount / originalSampleCount;
    return bucket;
  });

  return {
    agreement: {
      originalSampleCount,
      eligibleCount,
      excludedCount: originalSampleCount - eligibleCount,
      agreedCount,
      disagreedCount,
      agreementRate: eligibleCount === 0 ? null : agreedCount / eligibleCount,
      sampleCoverageRate:
        originalSampleCount === 0 ? null : eligibleCount / originalSampleCount,
    },
    exclusions: {
      changedPrompt,
      missingCounterpart,
      blankOnEitherSide,
      ambiguousDuplicates,
    },
    otherVsAbstention: {
      eligibleBothOtherCount,
      eligibleOneOtherCount,
      excludedBlankWithOtherCount,
      excludedBlankBothCount,
      excludedBlankWithSpecificCount,
    },
    byCategory,
    disagreements,
  };
}
