import { CATEGORIES, checkIndexEntry, type Category } from "./index-entry.ts";
import type {
  CategoryReviewItem,
  CategoryReviewWorksheetPair,
} from "./category-review-worksheet.ts";

export type DescriptionReviewAnswer = {
  category: "" | Category;
  reason: string;
};

export type DescriptionReviewPair = {
  id: string;
  name: string;
  reviewer1: DescriptionReviewAnswer;
  reviewer2: DescriptionReviewAnswer;
};

export type DescriptionDependenceGroup = {
  rowCount: number;
  pairedCount: number;
  incompleteCount: number;
  agreedCount: number;
  disputedCount: number;
  agreementRate: number | null;
  agreements: DescriptionReviewPair[];
  disagreements: DescriptionReviewPair[];
  incompleteReviews: DescriptionReviewPair[];
};

export type CategoryReviewDescriptionDependenceReport = {
  missingOrBlankDescription: DescriptionDependenceGroup;
  substantiveDescription: DescriptionDependenceGroup;
};

type IndexedItem = { index: number; item: CategoryReviewItem };
type Listing = { id: string; name: string; hasSubstantiveDescription: boolean };

const CATEGORY_SET: ReadonlySet<string> = new Set(CATEGORIES);
const compareCodeUnits = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function plainObject(value: unknown, field: string): Record<string, unknown> {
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

function exactKeys(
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

function parseItems(
  value: unknown,
  reviewer: "reviewer-1" | "reviewer-2",
  field: string,
): Map<string, IndexedItem> {
  const record = plainObject(value, field);
  exactKeys(record, ["reviewer", "categories", "items"], field);
  if (record.reviewer !== reviewer) {
    throw new TypeError(`${field}.reviewer must be "${reviewer}"`);
  }
  const categories = record.categories;
  if (
    !Array.isArray(categories) ||
    categories.length !== CATEGORIES.length ||
    CATEGORIES.some((category, index) => categories[index] !== category)
  ) {
    throw new TypeError(
      `${field}.categories must match the fixed CATEGORIES list`,
    );
  }
  if (!Array.isArray(record.items)) {
    throw new TypeError(`${field}.items must be an array`);
  }

  const items = new Map<string, IndexedItem>();
  const duplicates = new Set<string>();
  for (let index = 0; index < record.items.length; index += 1) {
    if (!Object.hasOwn(record.items, index)) {
      throw new TypeError(`${field}.items[${index}] is missing`);
    }
    const item = plainObject(record.items[index], `${field}.items[${index}]`);
    exactKeys(
      item,
      ["id", "name", "description", "category", "reason"],
      `${field}.items[${index}]`,
    );
    const { id, name, category, reason } = item;
    if (typeof id !== "string" || id.trim().length === 0) {
      throw new TypeError(
        `${field}.items[${index}].id must be a non-empty string`,
      );
    }
    if (typeof name !== "string" || name.trim().length === 0) {
      throw new TypeError(
        `${field}.items[${index}].name must be a non-empty string`,
      );
    }
    if (
      typeof category !== "string" ||
      (category !== "" && !CATEGORY_SET.has(category))
    ) {
      throw new TypeError(
        `${field}.items[${index}].category must be "" or a valid fixed category`,
      );
    }
    if (typeof reason !== "string") {
      throw new TypeError(`${field}.items[${index}].reason must be a string`);
    }
    if (
      Object.hasOwn(item, "description") &&
      typeof item.description !== "string"
    ) {
      throw new TypeError(
        `${field}.items[${index}].description must be a string`,
      );
    }
    const parsed: CategoryReviewItem = {
      id,
      name,
      category: category as "" | Category,
      reason,
    };
    if (typeof item.description === "string")
      parsed.description = item.description;
    if (items.has(id)) {
      duplicates.add(id);
    } else {
      items.set(id, { index, item: parsed });
    }
  }
  if (duplicates.size > 0) {
    throw new TypeError(
      `${field}.items has duplicate IDs: ${[...duplicates].sort(compareCodeUnits).join(", ")}`,
    );
  }
  return items;
}

function newGroup(): DescriptionDependenceGroup {
  return {
    rowCount: 0,
    pairedCount: 0,
    incompleteCount: 0,
    agreedCount: 0,
    disputedCount: 0,
    agreementRate: null,
    agreements: [],
    disagreements: [],
    incompleteReviews: [],
  };
}

/**
 * Compares paired category judgments for checked listings with missing or
 * blank descriptions against those with substantive descriptions. Listings
 * and worksheet rows are joined by ID, while reviewer labels and reasons are
 * preserved in the result. This calculation makes no claim about real review
 * or listing coverage.
 */
export function reportCategoryReviewDescriptionDependence(
  worksheets: CategoryReviewWorksheetPair,
  entries: readonly unknown[],
): CategoryReviewDescriptionDependenceReport {
  const pair = plainObject(worksheets, "worksheets");
  exactKeys(pair, ["categories", "reviewers"], "worksheets");
  const categories = pair.categories;
  if (
    !Array.isArray(categories) ||
    categories.length !== CATEGORIES.length ||
    CATEGORIES.some((category, index) => categories[index] !== category)
  ) {
    throw new TypeError(
      "worksheets.categories must match the fixed CATEGORIES list",
    );
  }
  const reviewers = plainObject(pair.reviewers, "worksheets.reviewers");
  exactKeys(reviewers, ["reviewer1", "reviewer2"], "worksheets.reviewers");
  const reviewer1 = parseItems(
    reviewers.reviewer1,
    "reviewer-1",
    "worksheets.reviewers.reviewer1",
  );
  const reviewer2 = parseItems(
    reviewers.reviewer2,
    "reviewer-2",
    "worksheets.reviewers.reviewer2",
  );

  if (!Array.isArray(entries)) throw new TypeError("entries must be an array");
  const listings = new Map<string, Listing>();
  const duplicates = new Set<string>();
  for (let index = 0; index < entries.length; index += 1) {
    if (!Object.hasOwn(entries, index))
      throw new TypeError(`entries[${index}] is missing`);
    const rawEntry = plainObject(entries[index], `entries[${index}]`);
    const rawDescription = rawEntry.description;
    if (rawDescription !== undefined && typeof rawDescription !== "string") {
      throw new TypeError(`entries[${index}].description must be a string`);
    }
    const checkedInput =
      typeof rawDescription === "string" && rawDescription.trim().length === 0
        ? Object.fromEntries(
            Object.entries(rawEntry).filter(([key]) => key !== "description"),
          )
        : entries[index];
    const entry = checkIndexEntry(checkedInput);
    if (listings.has(entry.id)) {
      duplicates.add(entry.id);
    } else {
      listings.set(entry.id, {
        id: entry.id,
        name: entry.name,
        hasSubstantiveDescription:
          typeof rawDescription === "string" &&
          rawDescription.trim().length > 0,
      });
    }
  }
  if (duplicates.size > 0) {
    throw new TypeError(
      `duplicate entry IDs: ${[...duplicates].sort(compareCodeUnits).join(", ")}`,
    );
  }

  for (const [reviewer, items] of [
    ["reviewer-1", reviewer1],
    ["reviewer-2", reviewer2],
  ] as const) {
    const unknown = [...items.keys()]
      .filter((id) => !listings.has(id))
      .sort(compareCodeUnits);
    if (unknown.length > 0)
      throw new TypeError(`${reviewer} has unknown IDs: ${unknown.join(", ")}`);
    const missing = [...listings.keys()]
      .filter((id) => !items.has(id))
      .sort(compareCodeUnits);
    if (missing.length > 0)
      throw new TypeError(`${reviewer} is missing IDs: ${missing.join(", ")}`);
  }

  const missingOrBlankDescription = newGroup();
  const substantiveDescription = newGroup();
  for (const id of [...listings.keys()].sort(compareCodeUnits)) {
    const listing = listings.get(id)!;
    const left = reviewer1.get(id)!.item;
    const right = reviewer2.get(id)!.item;
    const group = listing.hasSubstantiveDescription
      ? substantiveDescription
      : missingOrBlankDescription;
    group.rowCount += 1;
    const result: DescriptionReviewPair = {
      id,
      name: listing.name,
      reviewer1: { category: left.category, reason: left.reason },
      reviewer2: { category: right.category, reason: right.reason },
    };
    if (left.category === "" || right.category === "") {
      group.incompleteCount += 1;
      group.incompleteReviews.push(result);
    } else {
      group.pairedCount += 1;
      if (left.category === right.category) {
        group.agreedCount += 1;
        group.agreements.push(result);
      } else {
        group.disputedCount += 1;
        group.disagreements.push(result);
      }
    }
  }
  for (const group of [missingOrBlankDescription, substantiveDescription]) {
    group.agreementRate =
      group.pairedCount === 0 ? null : group.agreedCount / group.pairedCount;
  }
  return { missingOrBlankDescription, substantiveDescription };
}
