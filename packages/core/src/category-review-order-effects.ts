import { CATEGORIES, type Category } from "./index-entry.ts";
import {
  createCategoryReviewWorksheet,
  type CategoryReviewItem,
  type CategoryReviewWorksheet,
} from "./category-review-worksheet.ts";

export type OrderEffectDirection = "forward" | "reverse";

export type OrderedCategoryReviewWorksheet = CategoryReviewWorksheet & {
  order: OrderEffectDirection;
};

export type CategoryReviewOrderEffectPlan = {
  scope: "order-effects-diagnostic";
  categories: Category[];
  totalItems: number;
  baselineOrder: string[];
  reviewers: {
    reviewer1: OrderedCategoryReviewWorksheet;
    reviewer2: OrderedCategoryReviewWorksheet;
  };
};

export type ReviewerSubmissionState = "answered" | "blank" | "missing";

export type OrderEffectPairStatus = "agree" | "disagree" | "unfinished";

export type OrderEffectItemSummary = {
  id: string;
  originalPosition: number;
  band: string;
  bandIndex: number;
  reviewer1AssignedPosition: number;
  reviewer2AssignedPosition: number;
  reviewer1SubmittedPosition: number | null;
  reviewer2SubmittedPosition: number | null;
  reviewer1State: ReviewerSubmissionState;
  reviewer2State: ReviewerSubmissionState;
  reviewer1Category: "" | Category;
  reviewer2Category: "" | Category;
  reviewer1Reason: string;
  reviewer2Reason: string;
  status: OrderEffectPairStatus;
};

export type OrderEffectCounts = {
  pairs: number;
  agreed: number;
  disagreed: number;
  unfinished: number;
  reviewer1Answered: number;
  reviewer2Answered: number;
  reviewer1Blank: number;
  reviewer2Blank: number;
  reviewer1Missing: number;
  reviewer2Missing: number;
  bothBlank: number;
  bothMissing: number;
};

export type OrderEffectBandSummary = OrderEffectCounts & {
  band: string;
  bandIndex: number;
  startPosition: number;
  endPosition: number;
};

export type OrderEffectTotals = OrderEffectCounts & {
  reviewer1Reordered: number;
  reviewer2Reordered: number;
};

export type CategoryReviewOrderEffectOptions = {
  bandCount?: number;
};

export type CategoryReviewOrderEffectSubmissions = {
  reviewer1: CategoryReviewWorksheet | OrderedCategoryReviewWorksheet;
  reviewer2: CategoryReviewWorksheet | OrderedCategoryReviewWorksheet;
};

export type CategoryReviewOrderEffectReport = {
  scope: "order-effects-diagnostic";
  reportType: "descriptive-counts-only";
  humanReviewValidated: false;
  note: string;
  categories: Category[];
  bandCount: number;
  totals: OrderEffectTotals;
  bands: OrderEffectBandSummary[];
  items: OrderEffectItemSummary[];
};

type ReviewerKey = "reviewer1" | "reviewer2";

type VisibleText = {
  field: string;
  name: string;
  description?: string;
};

type ParsedSubmissionRow = {
  id: string;
  category: "" | Category;
  reason: string;
  submittedPosition: number;
};

const SCOPE = "order-effects-diagnostic" as const;
const DEFAULT_BAND_COUNT = 2;
const CATEGORY_SET: ReadonlySet<string> = new Set(CATEGORIES);
const PLAN_KEYS = [
  "scope",
  "categories",
  "totalItems",
  "baselineOrder",
  "reviewers",
] as const;
const REVIEWERS_KEYS = ["reviewer1", "reviewer2"] as const;
const PLAN_WORKSHEET_KEYS = [
  "reviewer",
  "order",
  "categories",
  "items",
] as const;
const SUBMISSION_WORKSHEET_KEYS = [
  "reviewer",
  "order",
  "categories",
  "items",
] as const;
const ITEM_KEYS = ["id", "name", "description", "category", "reason"] as const;
const OPTION_KEYS = ["bandCount"] as const;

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

function assertAllowedKeys(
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

function assertFixedCategories(value: unknown, field: string): void {
  const categories = assertDenseArray(value, field);
  if (
    categories.length !== CATEGORIES.length ||
    categories.some((category, index) => category !== CATEGORIES[index])
  ) {
    throw new TypeError(`${field} must match the fixed category list`);
  }
}

function assertNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`${field} must be a non-empty string`);
  }
  return value;
}

function parseVisibleText(
  item: Record<string, unknown>,
  field: string,
): VisibleText {
  const name = assertNonEmptyString(item.name, `${field}.name`);
  const description = Object.hasOwn(item, "description")
    ? item.description
    : undefined;
  return {
    field,
    name,
    description:
      description === undefined
        ? undefined
        : assertNonEmptyString(description, `${field}.description`),
  };
}

function assertMatchingText(actual: VisibleText, expected: VisibleText): void {
  for (const key of ["name", "description"] as const) {
    if (actual[key] !== expected[key]) {
      throw new TypeError(
        `${actual.field}.${key} does not match ${expected.field}.${key}`,
      );
    }
  }
}

function cloneItem(item: CategoryReviewItem): CategoryReviewItem {
  const copy: CategoryReviewItem = {
    id: item.id,
    name: item.name,
    category: item.category,
    reason: item.reason,
  };
  if (Object.hasOwn(item, "description") && item.description !== undefined) {
    copy.description = item.description;
  }
  return copy;
}

function emptyCounts(): OrderEffectCounts {
  return {
    pairs: 0,
    agreed: 0,
    disagreed: 0,
    unfinished: 0,
    reviewer1Answered: 0,
    reviewer2Answered: 0,
    reviewer1Blank: 0,
    reviewer2Blank: 0,
    reviewer1Missing: 0,
    reviewer2Missing: 0,
    bothBlank: 0,
    bothMissing: 0,
  };
}

function addToCounts(
  counts: OrderEffectCounts,
  item: OrderEffectItemSummary,
): void {
  counts.pairs += 1;
  if (item.status === "agree") {
    counts.agreed += 1;
  } else if (item.status === "disagree") {
    counts.disagreed += 1;
  } else {
    counts.unfinished += 1;
  }

  if (item.reviewer1State === "answered") {
    counts.reviewer1Answered += 1;
  } else if (item.reviewer1State === "blank") {
    counts.reviewer1Blank += 1;
  } else {
    counts.reviewer1Missing += 1;
  }

  if (item.reviewer2State === "answered") {
    counts.reviewer2Answered += 1;
  } else if (item.reviewer2State === "blank") {
    counts.reviewer2Blank += 1;
  } else {
    counts.reviewer2Missing += 1;
  }

  if (item.reviewer1State === "blank" && item.reviewer2State === "blank") {
    counts.bothBlank += 1;
  }
  if (item.reviewer1State === "missing" && item.reviewer2State === "missing") {
    counts.bothMissing += 1;
  }
}

function parseBandCount(options: unknown): number {
  if (options === undefined) {
    return DEFAULT_BAND_COUNT;
  }
  const record = assertPlainObject(options, "options");
  assertAllowedKeys(record, OPTION_KEYS, "options");
  if (!Object.hasOwn(record, "bandCount") || record.bandCount === undefined) {
    return DEFAULT_BAND_COUNT;
  }
  if (
    typeof record.bandCount !== "number" ||
    !Number.isInteger(record.bandCount) ||
    record.bandCount < 1
  ) {
    throw new TypeError("options.bandCount must be a positive integer");
  }
  return record.bandCount;
}

function parsePlanWorksheet(
  value: unknown,
  key: ReviewerKey,
  expectedBaseline: readonly string[],
): ReadonlyMap<string, VisibleText> {
  const field = `plan.reviewers.${key}`;
  const sheet = assertPlainObject(value, field);
  assertAllowedKeys(sheet, PLAN_WORKSHEET_KEYS, field);

  const expectedReviewer = key === "reviewer1" ? "reviewer-1" : "reviewer-2";
  const expectedOrder: OrderEffectDirection =
    key === "reviewer1" ? "forward" : "reverse";

  if (sheet.reviewer !== expectedReviewer) {
    throw new TypeError(`${field}.reviewer must be ${expectedReviewer}`);
  }
  if (sheet.order !== expectedOrder) {
    throw new TypeError(`${field}.order must be ${expectedOrder}`);
  }
  assertFixedCategories(sheet.categories, `${field}.categories`);

  const items = assertDenseArray(sheet.items, `${field}.items`);
  if (items.length !== expectedBaseline.length) {
    throw new TypeError(`${field}.items length must match plan.baselineOrder`);
  }

  const expectedIds =
    expectedOrder === "forward"
      ? expectedBaseline
      : [...expectedBaseline].reverse();

  const byId = new Map<string, VisibleText>();
  for (let index = 0; index < items.length; index++) {
    const itemField = `${field}.items[${index}]`;
    const item = assertPlainObject(items[index], itemField);
    assertAllowedKeys(item, ITEM_KEYS, itemField);

    const id = assertNonEmptyString(item.id, `${itemField}.id`);
    const text = parseVisibleText(item, itemField);
    if (
      item.category !== "" &&
      (typeof item.category !== "string" || !CATEGORY_SET.has(item.category))
    ) {
      throw new TypeError(`${itemField}.category is invalid`);
    }
    if (typeof item.reason !== "string") {
      throw new TypeError(`${itemField}.reason must be a string`);
    }
    if (byId.has(id)) {
      throw new TypeError(`duplicate listing ID in ${field}: ${id}`);
    }
    if (id !== expectedIds[index]) {
      throw new TypeError(
        `${field}.items[${index}].id does not match ${expectedOrder} order`,
      );
    }
    byId.set(id, text);
  }
  return byId;
}

function parsePlan(value: unknown): {
  baselineOrder: string[];
  assignments: Record<ReviewerKey, ReadonlyMap<string, VisibleText>>;
} {
  const plan = assertPlainObject(value, "plan");
  assertAllowedKeys(plan, PLAN_KEYS, "plan");

  if (plan.scope !== SCOPE) {
    throw new TypeError(`plan.scope must be ${SCOPE}`);
  }
  assertFixedCategories(plan.categories, "plan.categories");

  const baselineRaw = assertDenseArray(
    plan.baselineOrder,
    "plan.baselineOrder",
  );
  if (
    typeof plan.totalItems !== "number" ||
    !Number.isInteger(plan.totalItems) ||
    plan.totalItems !== baselineRaw.length
  ) {
    throw new TypeError("plan.totalItems must match plan.baselineOrder.length");
  }

  const seen = new Set<string>();
  const baselineOrder: string[] = [];
  for (let index = 0; index < baselineRaw.length; index++) {
    const id = assertNonEmptyString(
      baselineRaw[index],
      `plan.baselineOrder[${index}]`,
    );
    if (seen.has(id)) {
      throw new TypeError(`duplicate listing ID in plan.baselineOrder: ${id}`);
    }
    seen.add(id);
    baselineOrder.push(id);
  }

  const reviewers = assertPlainObject(plan.reviewers, "plan.reviewers");
  assertAllowedKeys(reviewers, REVIEWERS_KEYS, "plan.reviewers");
  const reviewer1 = parsePlanWorksheet(
    reviewers.reviewer1,
    "reviewer1",
    baselineOrder,
  );
  const reviewer2 = parsePlanWorksheet(
    reviewers.reviewer2,
    "reviewer2",
    baselineOrder,
  );

  // Both worksheets contain exactly the baseline IDs, in opposite orders.
  for (const [id, text] of reviewer2) {
    assertMatchingText(text, reviewer1.get(id)!);
  }

  return { baselineOrder, assignments: { reviewer1, reviewer2 } };
}

function parseSubmissionWorksheet(
  value: unknown,
  key: ReviewerKey,
  assignments: ReadonlyMap<string, VisibleText>,
): Map<string, ParsedSubmissionRow> {
  const field = `submissions.${key}`;
  const sheet = assertPlainObject(value, field);
  assertAllowedKeys(sheet, SUBMISSION_WORKSHEET_KEYS, field);

  const expectedReviewer = key === "reviewer1" ? "reviewer-1" : "reviewer-2";
  const expectedOrder: OrderEffectDirection =
    key === "reviewer1" ? "forward" : "reverse";

  if (sheet.reviewer !== expectedReviewer) {
    throw new TypeError(`${field}.reviewer must be ${expectedReviewer}`);
  }
  if (
    Object.hasOwn(sheet, "order") &&
    sheet.order !== undefined &&
    sheet.order !== expectedOrder
  ) {
    throw new TypeError(`${field}.order must be ${expectedOrder}`);
  }
  assertFixedCategories(sheet.categories, `${field}.categories`);

  const items = assertDenseArray(sheet.items, `${field}.items`);
  const parsed = new Map<string, ParsedSubmissionRow>();

  for (let index = 0; index < items.length; index++) {
    const itemField = `${field}.items[${index}]`;
    const item = assertPlainObject(items[index], itemField);
    assertAllowedKeys(item, ITEM_KEYS, itemField);

    const id = assertNonEmptyString(item.id, `${itemField}.id`);
    if (parsed.has(id)) {
      throw new TypeError(`duplicate listing ID in ${field}: ${id}`);
    }
    const assigned = assignments.get(id);
    if (assigned === undefined) {
      throw new TypeError(`unknown listing ID in ${field}: ${id}`);
    }

    assertMatchingText(parseVisibleText(item, itemField), assigned);
    if (
      item.category !== "" &&
      (typeof item.category !== "string" || !CATEGORY_SET.has(item.category))
    ) {
      throw new TypeError(`${itemField}.category is invalid`);
    }
    if (typeof item.reason !== "string") {
      throw new TypeError(`${itemField}.reason must be a string`);
    }

    parsed.set(id, {
      id,
      category: item.category as "" | Category,
      reason: item.reason,
      submittedPosition: index + 1,
    });
  }

  return parsed;
}

/**
 * Builds paired blind category-review worksheets in opposite orders from
 * `createCategoryReviewWorksheet`. Stable IDs and fixed categories are
 * preserved while source hints and existing labels are omitted.
 */
export function createCategoryReviewOrderEffectPlan(
  listings: readonly unknown[],
): CategoryReviewOrderEffectPlan {
  const base = createCategoryReviewWorksheet(listings);
  const forwardItems = base.reviewers.reviewer1.items.map(cloneItem);
  const reverseItems = [...base.reviewers.reviewer2.items]
    .reverse()
    .map(cloneItem);

  return {
    scope: SCOPE,
    categories: [...CATEGORIES],
    totalItems: forwardItems.length,
    baselineOrder: forwardItems.map((item) => item.id),
    reviewers: {
      reviewer1: {
        reviewer: "reviewer-1",
        order: "forward",
        categories: [...CATEGORIES],
        items: forwardItems,
      },
      reviewer2: {
        reviewer: "reviewer-2",
        order: "reverse",
        categories: [...CATEGORIES],
        items: reverseItems,
      },
    },
  };
}

/**
 * Reconciles returned reviewer worksheets by stable ID against the opposite-order
 * plan. Both assignments and any returned rows must show the same name and
 * optional description for each ID. Counts use original position bands. Blanks and
 * missing rows are never counted as agreement, and each reviewer's assigned and
 * submitted positions are retained.
 */
export function reconcileCategoryReviewOrderEffects(
  planInput: CategoryReviewOrderEffectPlan,
  submissionsInput: CategoryReviewOrderEffectSubmissions,
  options?: CategoryReviewOrderEffectOptions,
): CategoryReviewOrderEffectReport {
  const requestedBandCount = parseBandCount(options);
  const { baselineOrder, assignments } = parsePlan(planInput);

  const submissions = assertPlainObject(submissionsInput, "submissions");
  assertAllowedKeys(submissions, REVIEWERS_KEYS, "submissions");
  const reviewer1Rows = parseSubmissionWorksheet(
    submissions.reviewer1,
    "reviewer1",
    assignments.reviewer1,
  );
  const reviewer2Rows = parseSubmissionWorksheet(
    submissions.reviewer2,
    "reviewer2",
    assignments.reviewer2,
  );

  const totalItems = baselineOrder.length;
  const effectiveBandCount =
    totalItems === 0 ? 0 : Math.min(requestedBandCount, totalItems);

  const bands: OrderEffectBandSummary[] = [];
  for (let bandIdx = 0; bandIdx < effectiveBandCount; bandIdx++) {
    bands.push({
      band: "",
      bandIndex: bandIdx + 1,
      startPosition: 0,
      endPosition: 0,
      ...emptyCounts(),
    });
  }

  const totals: OrderEffectTotals = {
    ...emptyCounts(),
    reviewer1Reordered: 0,
    reviewer2Reordered: 0,
  };

  const items: OrderEffectItemSummary[] = [];

  for (let index = 0; index < totalItems; index++) {
    const id = baselineOrder[index];
    const originalPosition = index + 1;
    const reviewer1AssignedPosition = originalPosition;
    const reviewer2AssignedPosition = totalItems - index;

    const bandIdx = Math.floor((index * effectiveBandCount) / totalItems);
    const bandSummary = bands[bandIdx];
    if (bandSummary.startPosition === 0) {
      bandSummary.startPosition = originalPosition;
    }
    bandSummary.endPosition = originalPosition;

    const row1 = reviewer1Rows.get(id);
    const row2 = reviewer2Rows.get(id);

    const reviewer1State: ReviewerSubmissionState =
      row1 === undefined
        ? "missing"
        : row1.category === ""
          ? "blank"
          : "answered";
    const reviewer2State: ReviewerSubmissionState =
      row2 === undefined
        ? "missing"
        : row2.category === ""
          ? "blank"
          : "answered";

    const reviewer1Category: "" | Category =
      row1 === undefined ? "" : row1.category;
    const reviewer2Category: "" | Category =
      row2 === undefined ? "" : row2.category;

    const status: OrderEffectPairStatus =
      reviewer1State === "answered" && reviewer2State === "answered"
        ? reviewer1Category === reviewer2Category
          ? "agree"
          : "disagree"
        : "unfinished";

    if (
      row1 !== undefined &&
      row1.submittedPosition !== reviewer1AssignedPosition
    ) {
      totals.reviewer1Reordered += 1;
    }
    if (
      row2 !== undefined &&
      row2.submittedPosition !== reviewer2AssignedPosition
    ) {
      totals.reviewer2Reordered += 1;
    }

    const summary: OrderEffectItemSummary = {
      id,
      originalPosition,
      band: "",
      bandIndex: bandIdx + 1,
      reviewer1AssignedPosition,
      reviewer2AssignedPosition,
      reviewer1SubmittedPosition: row1?.submittedPosition ?? null,
      reviewer2SubmittedPosition: row2?.submittedPosition ?? null,
      reviewer1State,
      reviewer2State,
      reviewer1Category,
      reviewer2Category,
      reviewer1Reason: row1?.reason ?? "",
      reviewer2Reason: row2?.reason ?? "",
      status,
    };

    items.push(summary);
    addToCounts(bandSummary, summary);
    addToCounts(totals, summary);
  }

  for (const bandSummary of bands) {
    bandSummary.band = `${bandSummary.startPosition}-${bandSummary.endPosition}`;
  }
  for (const item of items) {
    item.band = bands[item.bandIndex - 1].band;
  }

  return {
    scope: SCOPE,
    reportType: "descriptive-counts-only",
    humanReviewValidated: false,
    note: "Descriptive counts only. This output does not claim real human review results or establish statistical significance.",
    categories: [...CATEGORIES],
    bandCount: effectiveBandCount,
    totals,
    bands,
    items,
  };
}
