import { CATEGORIES, type Category } from "./index-entry.ts";
import type {
  CategoryReviewItem,
  CategoryReviewWorksheetPair,
} from "./category-review-worksheet.ts";

type ReviewedChoice = { category: "" | Category; reason: string };

export type CategoryDisagreement = {
  id: string;
  name: string;
  description?: string;
  reviewer1: ReviewedChoice & { category: Category };
  reviewer2: ReviewedChoice & { category: Category };
};

export type IncompleteCategoryPair = {
  id: string;
  name: string;
  description?: string;
  reviewer1: ReviewedChoice;
  reviewer2: ReviewedChoice;
};

export type ChangedCategoryReviewInput = {
  id: string;
  fields: ("name" | "description")[];
  reviewer1: { name: string; description?: string };
  reviewer2: { name: string; description?: string };
};

export type UnpairedCategoryReviewItem = {
  id: string;
  reviewer: "reviewer-1" | "reviewer-2";
  name: string;
  description?: string;
  category: "" | Category;
  reason: string;
};

export type CategoryDisagreementReview = {
  categories: Category[];
  disagreements: CategoryDisagreement[];
  incomplete: IncompleteCategoryPair[];
  changedInputs: ChangedCategoryReviewInput[];
  unpaired: UnpairedCategoryReviewItem[];
};

const CATEGORY_SET: ReadonlySet<string> = new Set(CATEGORIES);
const compareText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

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

function keys(
  record: Record<string, unknown>,
  allowed: readonly string[],
  field: string,
): void {
  for (const key of Object.getOwnPropertyNames(record)) {
    if (!allowed.includes(key))
      throw new TypeError(`${field} has unknown key ${key}`);
  }
}

function categoryList(value: unknown, field: string): void {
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

function parseItem(value: unknown, field: string): CategoryReviewItem {
  const record = object(value, field);
  keys(record, ["id", "name", "description", "category", "reason"], field);
  for (const required of ["id", "name", "category", "reason"]) {
    if (!Object.hasOwn(record, required))
      throw new TypeError(`${field}.${required} is required`);
  }
  for (const key of ["id", "name"] as const) {
    if (typeof record[key] !== "string" || record[key].trim().length === 0) {
      throw new TypeError(`${field}.${key} must be a non-empty string`);
    }
  }
  if (
    typeof record.category !== "string" ||
    (record.category !== "" && !CATEGORY_SET.has(record.category))
  ) {
    throw new TypeError(`${field}.category must be empty or a valid category`);
  }
  if (typeof record.reason !== "string")
    throw new TypeError(`${field}.reason must be a string`);
  const item: CategoryReviewItem = {
    id: record.id as string,
    name: record.name as string,
    category: record.category as "" | Category,
    reason: record.reason,
  };
  if (Object.hasOwn(record, "description")) {
    if (typeof record.description !== "string") {
      throw new TypeError(`${field}.description must be a string`);
    }
    item.description = record.description;
  }
  return item;
}

function parseWorksheet(
  value: unknown,
  reviewer: "reviewer-1" | "reviewer-2",
  field: string,
): Map<string, CategoryReviewItem> {
  const record = object(value, field);
  keys(record, ["reviewer", "categories", "items"], field);
  if (record.reviewer !== reviewer)
    throw new TypeError(`${field}.reviewer must be ${reviewer}`);
  categoryList(record.categories, `${field}.categories`);
  if (!Array.isArray(record.items))
    throw new TypeError(`${field}.items must be an array`);
  const result = new Map<string, CategoryReviewItem>();
  const duplicates = new Set<string>();
  for (let index = 0; index < record.items.length; index += 1) {
    if (!Object.hasOwn(record.items, index))
      throw new TypeError(`${field}.items[${index}] is missing`);
    const item = parseItem(record.items[index], `${field}.items[${index}]`);
    if (result.has(item.id)) duplicates.add(item.id);
    else result.set(item.id, item);
  }
  if (duplicates.size) {
    throw new TypeError(
      `${field} has duplicate IDs: ${[...duplicates].sort(compareText).join(", ")}`,
    );
  }
  return result;
}

function visible(item: CategoryReviewItem): {
  name: string;
  description?: string;
} {
  const value: { name: string; description?: string } = { name: item.name };
  if (Object.hasOwn(item, "description")) value.description = item.description;
  return value;
}

function choice(item: CategoryReviewItem): ReviewedChoice {
  return { category: item.category, reason: item.reason };
}

/** Builds a deterministic queue of category disagreements from two completed worksheets. */
export function buildCategoryDisagreementReview(
  worksheets: CategoryReviewWorksheetPair,
): CategoryDisagreementReview {
  const pair = object(worksheets, "worksheets");
  keys(pair, ["categories", "reviewers"], "worksheets");
  categoryList(pair.categories, "worksheets.categories");
  const reviewers = object(pair.reviewers, "worksheets.reviewers");
  keys(reviewers, ["reviewer1", "reviewer2"], "worksheets.reviewers");
  const first = parseWorksheet(
    reviewers.reviewer1,
    "reviewer-1",
    "worksheets.reviewers.reviewer1",
  );
  const second = parseWorksheet(
    reviewers.reviewer2,
    "reviewer-2",
    "worksheets.reviewers.reviewer2",
  );
  const ids = [...new Set([...first.keys(), ...second.keys()])].sort(
    compareText,
  );
  const disagreements: CategoryDisagreement[] = [];
  const incomplete: IncompleteCategoryPair[] = [];
  const changedInputs: ChangedCategoryReviewInput[] = [];
  const unpaired: UnpairedCategoryReviewItem[] = [];

  for (const id of ids) {
    const r1 = first.get(id);
    const r2 = second.get(id);
    if (!r1 || !r2) {
      const item = r1 ?? r2!;
      const unpairedItem: UnpairedCategoryReviewItem = {
        id,
        reviewer: r1 ? "reviewer-1" : "reviewer-2",
        ...visible(item),
        category: item.category,
        reason: item.reason,
      };
      unpaired.push(unpairedItem);
      continue;
    }

    const fields: ("name" | "description")[] = [];
    if (r1.name !== r2.name) fields.push("name");
    if (
      Object.hasOwn(r1, "description") !== Object.hasOwn(r2, "description") ||
      r1.description !== r2.description
    )
      fields.push("description");
    if (fields.length) {
      changedInputs.push({
        id,
        fields,
        reviewer1: visible(r1),
        reviewer2: visible(r2),
      });
      continue;
    }

    const row = {
      id,
      ...visible(r1),
      reviewer1: choice(r1),
      reviewer2: choice(r2),
    };
    if (r1.category === "" || r2.category === "") incomplete.push(row);
    else if (r1.category !== r2.category)
      disagreements.push(row as CategoryDisagreement);
  }

  return {
    categories: [...CATEGORIES],
    disagreements,
    incomplete,
    changedInputs,
    unpaired,
  };
}
