import { CATEGORIES, type Category } from "./index-entry.ts";

/** One worksheet row compatible with `createCategoryReviewWorksheet`. */
export type CategoryReviewRetestItem = {
  id: string;
  name: string;
  description?: string;
  category: "" | Category;
  reason?: string;
};

/** One reviewer worksheet containing completed or partial answers. */
export type CategoryReviewRetestWorksheet = {
  reviewer: string;
  categories: readonly Category[];
  items: readonly CategoryReviewRetestItem[];
};

export type UnchangedRetestAnswer = {
  id: string;
  category: Category;
};

export type ChangedRetestAnswer = {
  id: string;
  fromCategory: Category;
  toCategory: Category;
};

export type UnansweredRetestStatus =
  "first-unanswered" | "second-unanswered" | "both-unanswered";

export type UnansweredRetestRow = {
  id: string;
  status: UnansweredRetestStatus;
  firstCategory: "" | Category;
  secondCategory: "" | Category;
};

export type RetestEvidenceField = "name" | "description";

export type ChangedRetestListing = {
  id: string;
  changedFields: RetestEvidenceField[];
  firstName: string;
  secondName: string;
  firstDescription?: string;
  secondDescription?: string;
  firstCategory: "" | Category;
  secondCategory: "" | Category;
};

export type MissingRetestListing = {
  id: string;
  presentIn: "first-only" | "second-only";
  category: "" | Category;
};

export type RetestCounts = {
  totalUniqueListings: number;
  comparableAnsweredPairs: number;
  unchangedAnswers: number;
  changedAnswers: number;
  unansweredRows: number;
  firstUnanswered: number;
  secondUnanswered: number;
  bothUnanswered: number;
  changedListings: number;
  missingListings: number;
  firstOnlyListings: number;
  secondOnlyListings: number;
  firstExplicitOther: number;
  secondExplicitOther: number;
  explicitOtherPairs: number;
};

export type RetestAgreement = {
  comparableAnsweredPairs: number;
  unchangedAnswers: number;
  changedAnswers: number;
  /** `unchangedAnswers / comparableAnsweredPairs`, or `null` when zero pairs are comparable. */
  rate: number | null;
};

export type CategoryReviewRetestReport = {
  scope: "intra-reviewer-retest";
  reviewer: string;
  categories: Category[];
  counts: RetestCounts;
  agreement: RetestAgreement;
  unchanged: UnchangedRetestAnswer[];
  changedAnswers: ChangedRetestAnswer[];
  unanswered: UnansweredRetestRow[];
  changedListings: ChangedRetestListing[];
  missingListings: MissingRetestListing[];
};

type NormalizedItem = {
  id: string;
  name: string;
  description: string | undefined;
  category: "" | Category;
  reason: string;
};

type NormalizedWorksheet = {
  reviewer: string;
  items: Map<string, NormalizedItem>;
};

const WORKSHEET_KEYS = ["reviewer", "categories", "items"] as const;
const ITEM_KEYS = ["id", "name", "description", "category", "reason"] as const;
const CATEGORY_SET: ReadonlySet<string> = new Set(CATEGORIES);

const compareCodeUnits = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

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

function parseWorksheetCategories(value: unknown, field: string): void {
  const entries = assertDenseArray(value, field);
  const seen = new Set<string>();
  for (let index = 0; index < entries.length; index++) {
    const category = entries[index];
    if (typeof category !== "string" || !CATEGORY_SET.has(category)) {
      throw new TypeError(`${field}[${index}] is an unknown category`);
    }
    if (seen.has(category)) {
      throw new TypeError(`${field} has duplicate category ${category}`);
    }
    seen.add(category);
  }
}

function parseWorksheet(
  value: unknown,
  field: "first" | "second",
): NormalizedWorksheet {
  const record = assertPlainObject(value, field);
  assertExactKeys(record, WORKSHEET_KEYS, field);

  if (!Object.hasOwn(record, "reviewer")) {
    throw new TypeError(`${field}.reviewer is required`);
  }
  if (!Object.hasOwn(record, "categories")) {
    throw new TypeError(`${field}.categories is required`);
  }
  if (!Object.hasOwn(record, "items")) {
    throw new TypeError(`${field}.items is required`);
  }

  const reviewer = parseNonEmptyString(record.reviewer, `${field}.reviewer`);
  parseWorksheetCategories(record.categories, `${field}.categories`);

  const rawItems = assertDenseArray(record.items, `${field}.items`);
  const items = new Map<string, NormalizedItem>();
  const duplicates = new Set<string>();

  for (let index = 0; index < rawItems.length; index++) {
    const itemField = `${field}.items[${index}]`;
    const item = assertPlainObject(rawItems[index], itemField);
    assertExactKeys(item, ITEM_KEYS, itemField);

    if (!Object.hasOwn(item, "id")) {
      throw new TypeError(`${itemField}.id is required`);
    }
    if (!Object.hasOwn(item, "name")) {
      throw new TypeError(`${itemField}.name is required`);
    }
    if (!Object.hasOwn(item, "category")) {
      throw new TypeError(`${itemField}.category is required`);
    }

    const id = parseNonEmptyString(item.id, `${itemField}.id`);
    const name = parseNonEmptyString(item.name, `${itemField}.name`);

    let description: string | undefined = undefined;
    if (Object.hasOwn(item, "description") && item.description !== undefined) {
      if (typeof item.description !== "string") {
        throw new TypeError(`${itemField}.description must be a string`);
      }
      description = item.description;
    }

    const category = item.category;
    if (
      typeof category !== "string" ||
      (category !== "" && !CATEGORY_SET.has(category))
    ) {
      throw new TypeError(
        `${itemField}.category must be a fixed category or empty string`,
      );
    }

    let reason = "";
    if (Object.hasOwn(item, "reason") && item.reason !== undefined) {
      if (typeof item.reason !== "string") {
        throw new TypeError(`${itemField}.reason must be a string`);
      }
      reason = item.reason;
    }

    if (items.has(id)) {
      duplicates.add(id);
      continue;
    }

    items.set(id, {
      id,
      name,
      description,
      category: category as "" | Category,
      reason,
    });
  }

  if (duplicates.size > 0) {
    const ids = [...duplicates].sort(compareCodeUnits).join(", ");
    throw new TypeError(`${field} has duplicate listing IDs: ${ids}`);
  }

  return { reviewer, items };
}

/**
 * Measures intra-reviewer consistency across two completed or partial
 * category-review worksheets from the same reviewer.
 *
 * Rows are matched strictly by stable listing `id`. Listings whose presented
 * evidence (`name` or `description`) changed between rounds, listings present
 * in only one round, and unanswered rows are kept separate from comparable
 * answered pairs. Agreement is calculated only over comparable answered pairs.
 */
export function measureCategoryReviewRetest(
  first: CategoryReviewRetestWorksheet,
  second: CategoryReviewRetestWorksheet,
): CategoryReviewRetestReport {
  const firstSheet = parseWorksheet(first, "first");
  const secondSheet = parseWorksheet(second, "second");

  if (firstSheet.reviewer !== secondSheet.reviewer) {
    throw new TypeError(
      `retest worksheets must be from the same reviewer (got ${JSON.stringify(firstSheet.reviewer)} and ${JSON.stringify(secondSheet.reviewer)})`,
    );
  }

  const allIds = new Set<string>([
    ...firstSheet.items.keys(),
    ...secondSheet.items.keys(),
  ]);
  const sortedIds = [...allIds].sort(compareCodeUnits);

  const unchanged: UnchangedRetestAnswer[] = [];
  const changedAnswers: ChangedRetestAnswer[] = [];
  const unanswered: UnansweredRetestRow[] = [];
  const changedListings: ChangedRetestListing[] = [];
  const missingListings: MissingRetestListing[] = [];

  let firstUnanswered = 0;
  let secondUnanswered = 0;
  let bothUnanswered = 0;
  let firstOnlyListings = 0;
  let secondOnlyListings = 0;
  let firstExplicitOther = 0;
  let secondExplicitOther = 0;
  let explicitOtherPairs = 0;

  for (const id of sortedIds) {
    const firstItem = firstSheet.items.get(id);
    const secondItem = secondSheet.items.get(id);

    if (firstItem !== undefined && firstItem.category === "other") {
      firstExplicitOther += 1;
    }
    if (secondItem !== undefined && secondItem.category === "other") {
      secondExplicitOther += 1;
    }

    if (firstItem === undefined && secondItem !== undefined) {
      secondOnlyListings += 1;
      missingListings.push({
        id,
        presentIn: "second-only",
        category: secondItem.category,
      });
      continue;
    }

    if (firstItem !== undefined && secondItem === undefined) {
      firstOnlyListings += 1;
      missingListings.push({
        id,
        presentIn: "first-only",
        category: firstItem.category,
      });
      continue;
    }

    const left = firstItem!;
    const right = secondItem!;

    const changedFields: RetestEvidenceField[] = [];
    if (left.name !== right.name) changedFields.push("name");
    if (left.description !== right.description) {
      changedFields.push("description");
    }

    if (changedFields.length > 0) {
      const entry: ChangedRetestListing = {
        id,
        changedFields,
        firstName: left.name,
        secondName: right.name,
        firstCategory: left.category,
        secondCategory: right.category,
      };
      if (left.description !== undefined) {
        entry.firstDescription = left.description;
      }
      if (right.description !== undefined) {
        entry.secondDescription = right.description;
      }
      changedListings.push(entry);
      continue;
    }

    if (left.category === "" && right.category === "") {
      bothUnanswered += 1;
      unanswered.push({
        id,
        status: "both-unanswered",
        firstCategory: "",
        secondCategory: "",
      });
      continue;
    }

    if (left.category === "") {
      firstUnanswered += 1;
      unanswered.push({
        id,
        status: "first-unanswered",
        firstCategory: "",
        secondCategory: right.category,
      });
      continue;
    }

    if (right.category === "") {
      secondUnanswered += 1;
      unanswered.push({
        id,
        status: "second-unanswered",
        firstCategory: left.category,
        secondCategory: "",
      });
      continue;
    }

    if (left.category === "other" && right.category === "other") {
      explicitOtherPairs += 1;
    }

    if (left.category === right.category) {
      unchanged.push({
        id,
        category: left.category,
      });
    } else {
      changedAnswers.push({
        id,
        fromCategory: left.category,
        toCategory: right.category,
      });
    }
  }

  const unchangedAnswers = unchanged.length;
  const changedAnswerCount = changedAnswers.length;
  const comparableAnsweredPairs = unchangedAnswers + changedAnswerCount;
  const rate =
    comparableAnsweredPairs === 0
      ? null
      : unchangedAnswers / comparableAnsweredPairs;

  return {
    scope: "intra-reviewer-retest",
    reviewer: firstSheet.reviewer,
    categories: [...CATEGORIES],
    counts: {
      totalUniqueListings: sortedIds.length,
      comparableAnsweredPairs,
      unchangedAnswers,
      changedAnswers: changedAnswerCount,
      unansweredRows: unanswered.length,
      firstUnanswered,
      secondUnanswered,
      bothUnanswered,
      changedListings: changedListings.length,
      missingListings: missingListings.length,
      firstOnlyListings,
      secondOnlyListings,
      firstExplicitOther,
      secondExplicitOther,
      explicitOtherPairs,
    },
    agreement: {
      comparableAnsweredPairs,
      unchangedAnswers,
      changedAnswers: changedAnswerCount,
      rate,
    },
    unchanged,
    changedAnswers,
    unanswered,
    changedListings,
    missingListings,
  };
}
