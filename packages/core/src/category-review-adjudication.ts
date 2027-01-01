import { createHash } from "node:crypto";
import { CATEGORIES, type Category } from "./index-entry.ts";
import type {
  CategoryReviewItem,
  CategoryReviewWorksheetPair,
} from "./category-review-worksheet.ts";

export type CategoryReviewStatus =
  "agreed" | "unresolved" | "resolved" | "missing";

export type VisibleListing = {
  name: string;
  description?: string;
};

export type ReviewerCategoryAnswer = {
  category: "" | Category;
  reason: string;
};

export type CategoryReviewResolution = {
  id: string;
  category: Category;
  reason: string;
  worksheetId?: string;
};

export type AdjudicationResolution = {
  category: Category;
  reason: string;
};

export type CategoryReviewAdjudicationCounts = {
  total: number;
  agreed: number;
  unresolved: number;
  resolved: number;
  missing: number;
};

export type CategoryReviewAdjudicationItem = {
  id: string;
  listing: VisibleListing;
  status: CategoryReviewStatus;
  reviewer1: ReviewerCategoryAnswer;
  reviewer2: ReviewerCategoryAnswer;
  resolution?: AdjudicationResolution;
};

export type CategoryReviewAdjudication = {
  worksheetId: string;
  categories: Category[];
  items: CategoryReviewAdjudicationItem[];
  counts: CategoryReviewAdjudicationCounts;
};

export type CategoryReviewAdjudicationOptions = {
  worksheetId?: string;
};

const CATEGORY_SET: ReadonlySet<string> = new Set(CATEGORIES);
const STATUS_SET: ReadonlySet<string> = new Set([
  "agreed",
  "unresolved",
  "resolved",
  "missing",
]);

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

function requireDense(value: readonly unknown[], field: string): void {
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.hasOwn(value, index)) {
      throw new TypeError(`${field}[${index}] is missing`);
    }
  }
}

function nonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`${field} must be a non-empty string`);
  }
  return value;
}

function validateCategoryList(value: unknown, field: string): void {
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

function parseWorksheetItem(value: unknown, field: string): CategoryReviewItem {
  const record = plainObject(value, field);
  exactKeys(record, ["id", "name", "description", "category", "reason"], field);
  for (const required of ["id", "name", "category", "reason"]) {
    if (!Object.hasOwn(record, required)) {
      throw new TypeError(`${field}.${required} is required`);
    }
  }
  const id = nonEmptyString(record.id, `${field}.id`);
  const name = nonEmptyString(record.name, `${field}.name`);
  if (
    typeof record.category !== "string" ||
    (record.category !== "" && !CATEGORY_SET.has(record.category))
  ) {
    throw new TypeError(`${field}.category must be empty or a valid category`);
  }
  if (typeof record.reason !== "string") {
    throw new TypeError(`${field}.reason must be a string`);
  }

  const item: CategoryReviewItem = {
    id,
    name,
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
  const record = plainObject(value, field);
  exactKeys(record, ["reviewer", "categories", "items"], field);
  if (record.reviewer !== reviewer) {
    throw new TypeError(`${field}.reviewer must be ${reviewer}`);
  }
  validateCategoryList(record.categories, `${field}.categories`);
  if (!Array.isArray(record.items)) {
    throw new TypeError(`${field}.items must be an array`);
  }
  requireDense(record.items, `${field}.items`);

  const result = new Map<string, CategoryReviewItem>();
  const duplicates = new Set<string>();
  for (let index = 0; index < record.items.length; index += 1) {
    const item = parseWorksheetItem(
      record.items[index],
      `${field}.items[${index}]`,
    );
    if (result.has(item.id)) {
      duplicates.add(item.id);
    } else {
      result.set(item.id, item);
    }
  }
  if (duplicates.size > 0) {
    throw new TypeError(
      `${field} has duplicate IDs: ${[...duplicates].sort(compareCodeUnits).join(", ")}`,
    );
  }
  return result;
}

type CanonicalWorksheetItem = {
  id: string;
  name: string;
  description?: string;
};

function canonicalWorksheetItem(
  id: string,
  listing: VisibleListing,
): CanonicalWorksheetItem {
  const item: CanonicalWorksheetItem = { id, name: listing.name };
  if (Object.hasOwn(listing, "description")) {
    item.description = listing.description;
  }
  return item;
}

function worksheetIdentityFromItems(
  items: readonly CanonicalWorksheetItem[],
): string {
  const digest = createHash("sha256")
    .update(
      JSON.stringify({
        categories: [...CATEGORIES],
        items,
      }),
    )
    .digest("hex");
  return `worksheet:sha256:${digest}`;
}

function copyVisibleListing(item: {
  name: string;
  description?: string;
}): VisibleListing {
  const listing: VisibleListing = { name: item.name };
  if (Object.hasOwn(item, "description")) {
    listing.description = item.description;
  }
  return listing;
}

function copyAnswer(item: {
  category: "" | Category;
  reason: string;
}): ReviewerCategoryAnswer {
  return { category: item.category, reason: item.reason };
}

function parseJoinedWorksheets(worksheets: unknown): {
  ids: string[];
  first: Map<string, CategoryReviewItem>;
  second: Map<string, CategoryReviewItem>;
  worksheetId: string;
} {
  const pair = plainObject(worksheets, "worksheets");
  exactKeys(pair, ["categories", "reviewers"], "worksheets");
  validateCategoryList(pair.categories, "worksheets.categories");
  const reviewers = plainObject(pair.reviewers, "worksheets.reviewers");
  exactKeys(reviewers, ["reviewer1", "reviewer2"], "worksheets.reviewers");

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

  const missingInSecond = [...first.keys()]
    .filter((id) => !second.has(id))
    .sort(compareCodeUnits);
  const missingInFirst = [...second.keys()]
    .filter((id) => !first.has(id))
    .sort(compareCodeUnits);
  if (missingInSecond.length > 0 || missingInFirst.length > 0) {
    const parts: string[] = [];
    if (missingInSecond.length > 0) {
      parts.push(`missing in reviewer2: ${missingInSecond.join(", ")}`);
    }
    if (missingInFirst.length > 0) {
      parts.push(`missing in reviewer1: ${missingInFirst.join(", ")}`);
    }
    throw new TypeError(
      `worksheets must contain the same item IDs (${parts.join("; ")})`,
    );
  }

  const ids = [...first.keys()].sort(compareCodeUnits);
  const canonicalItems: CanonicalWorksheetItem[] = [];
  for (const id of ids) {
    const r1 = first.get(id)!;
    const r2 = second.get(id)!;
    const changed: string[] = [];
    if (r1.name !== r2.name) {
      changed.push("name");
    }
    if (
      Object.hasOwn(r1, "description") !== Object.hasOwn(r2, "description") ||
      r1.description !== r2.description
    ) {
      changed.push("description");
    }
    if (changed.length > 0) {
      throw new TypeError(
        `visible listing mismatch for ${id}: ${changed.join(", ")}`,
      );
    }
    canonicalItems.push(canonicalWorksheetItem(id, r1));
  }

  return {
    ids,
    first,
    second,
    worksheetId: worksheetIdentityFromItems(canonicalItems),
  };
}

function parseResolutions(
  value: unknown,
  knownIds: ReadonlySet<string>,
  worksheetId: string,
): Map<string, AdjudicationResolution> {
  if (!Array.isArray(value)) {
    throw new TypeError("resolutions must be an array");
  }
  requireDense(value, "resolutions");

  const parsed = new Map<string, AdjudicationResolution>();
  const duplicates = new Set<string>();

  for (let index = 0; index < value.length; index += 1) {
    const field = `resolutions[${index}]`;
    const record = plainObject(value[index], field);
    exactKeys(record, ["id", "category", "reason", "worksheetId"], field);
    for (const required of ["id", "category", "reason"]) {
      if (!Object.hasOwn(record, required)) {
        throw new TypeError(`${field}.${required} is required`);
      }
    }
    const id = nonEmptyString(record.id, `${field}.id`);
    if (
      typeof record.category !== "string" ||
      !CATEGORY_SET.has(record.category)
    ) {
      throw new TypeError(`${field}.category must be a valid category`);
    }
    const reason = nonEmptyString(record.reason, `${field}.reason`);
    if (Object.hasOwn(record, "worksheetId")) {
      const refId = nonEmptyString(record.worksheetId, `${field}.worksheetId`);
      if (refId !== worksheetId) {
        throw new TypeError(
          `resolution for ${id} refers to a different worksheet (${refId})`,
        );
      }
    }
    if (!knownIds.has(id)) {
      throw new TypeError(
        `resolution references unknown worksheet item: ${id}`,
      );
    }
    if (parsed.has(id)) {
      duplicates.add(id);
    } else {
      parsed.set(id, {
        category: record.category as Category,
        reason,
      });
    }
  }

  if (duplicates.size > 0) {
    throw new TypeError(
      `duplicate resolution IDs: ${[...duplicates].sort(compareCodeUnits).join(", ")}`,
    );
  }
  return parsed;
}

/**
 * Computes a deterministic identity hash for a paired category worksheet's
 * categories and visible listings (independent of item ordering or reviewer answers).
 */
export function computeCategoryWorksheetId(
  worksheets: CategoryReviewWorksheetPair,
): string {
  return parseJoinedWorksheets(worksheets).worksheetId;
}

/**
 * Joins two category-review worksheets by item identity for follow-up human
 * adjudication, attaching optional separately supplied resolutions to
 * disagreements while keeping missing, agreed, unresolved, and resolved items
 * distinct and leaving both reviewers' original answers untouched.
 */
export function buildCategoryReviewAdjudication(
  worksheets: CategoryReviewWorksheetPair,
  resolutions: readonly CategoryReviewResolution[] = [],
  options?: CategoryReviewAdjudicationOptions,
): CategoryReviewAdjudication {
  const { ids, first, second, worksheetId } = parseJoinedWorksheets(worksheets);

  if (options !== undefined) {
    const opts = plainObject(options, "options");
    exactKeys(opts, ["worksheetId"], "options");
    if (Object.hasOwn(opts, "worksheetId")) {
      const expected = nonEmptyString(opts.worksheetId, "options.worksheetId");
      if (expected !== worksheetId) {
        throw new TypeError(
          `resolutions refer to a different worksheet (${expected})`,
        );
      }
    }
  }

  const resolutionMap = parseResolutions(
    resolutions,
    new Set(ids),
    worksheetId,
  );

  const items: CategoryReviewAdjudicationItem[] = [];
  const counts: CategoryReviewAdjudicationCounts = {
    total: 0,
    agreed: 0,
    unresolved: 0,
    resolved: 0,
    missing: 0,
  };

  for (const id of ids) {
    const r1 = first.get(id)!;
    const r2 = second.get(id)!;
    const resolution = resolutionMap.get(id);

    const hasMissing = r1.category === "" || r2.category === "";
    const isAgreed = !hasMissing && r1.category === r2.category;

    let status: CategoryReviewStatus;
    if (hasMissing) {
      if (resolution !== undefined) {
        throw new TypeError(`cannot attach resolution to missing item: ${id}`);
      }
      status = "missing";
    } else if (isAgreed) {
      if (resolution !== undefined) {
        throw new TypeError(`cannot attach resolution to agreed item: ${id}`);
      }
      status = "agreed";
    } else if (resolution !== undefined) {
      status = "resolved";
    } else {
      status = "unresolved";
    }

    const row: CategoryReviewAdjudicationItem = {
      id,
      listing: copyVisibleListing(r1),
      status,
      reviewer1: copyAnswer(r1),
      reviewer2: copyAnswer(r2),
    };
    if (resolution !== undefined) {
      row.resolution = {
        category: resolution.category,
        reason: resolution.reason,
      };
    }

    items.push(row);
    counts.total += 1;
    counts[status] += 1;
  }

  const expectedWorksheetId = worksheetIdentityFromItems(
    items.map((item) => canonicalWorksheetItem(item.id, item.listing)),
  );
  if (worksheetId !== expectedWorksheetId) {
    throw new TypeError(
      `adjudication.worksheetId mismatch: expected ${expectedWorksheetId}, got ${worksheetId}`,
    );
  }

  return {
    worksheetId,
    categories: [...CATEGORIES],
    items,
    counts,
  };
}

function parseReviewerAnswer(
  value: unknown,
  field: string,
): ReviewerCategoryAnswer {
  const record = plainObject(value, field);
  exactKeys(record, ["category", "reason"], field);
  if (!Object.hasOwn(record, "category")) {
    throw new TypeError(`${field}.category is required`);
  }
  if (!Object.hasOwn(record, "reason")) {
    throw new TypeError(`${field}.reason is required`);
  }
  if (
    typeof record.category !== "string" ||
    (record.category !== "" && !CATEGORY_SET.has(record.category))
  ) {
    throw new TypeError(`${field}.category must be empty or a valid category`);
  }
  if (typeof record.reason !== "string") {
    throw new TypeError(`${field}.reason must be a string`);
  }
  return {
    category: record.category as "" | Category,
    reason: record.reason,
  };
}

function parseVisibleListing(value: unknown, field: string): VisibleListing {
  const record = plainObject(value, field);
  exactKeys(record, ["name", "description"], field);
  if (!Object.hasOwn(record, "name")) {
    throw new TypeError(`${field}.name is required`);
  }
  const listing: VisibleListing = {
    name: nonEmptyString(record.name, `${field}.name`),
  };
  if (Object.hasOwn(record, "description")) {
    if (typeof record.description !== "string") {
      throw new TypeError(`${field}.description must be a string`);
    }
    listing.description = record.description;
  }
  return listing;
}

function parseAdjudicationResolution(
  value: unknown,
  field: string,
): AdjudicationResolution {
  const record = plainObject(value, field);
  exactKeys(record, ["category", "reason"], field);
  if (!Object.hasOwn(record, "category")) {
    throw new TypeError(`${field}.category is required`);
  }
  if (!Object.hasOwn(record, "reason")) {
    throw new TypeError(`${field}.reason is required`);
  }
  if (
    typeof record.category !== "string" ||
    !CATEGORY_SET.has(record.category)
  ) {
    throw new TypeError(`${field}.category must be a valid category`);
  }
  return {
    category: record.category as Category,
    reason: nonEmptyString(record.reason, `${field}.reason`),
  };
}

/**
 * Validates and normalizes a serialized CategoryReviewAdjudication (for example,
 * after JSON round-tripping).
 */
export function parseCategoryReviewAdjudication(
  value: unknown,
): CategoryReviewAdjudication {
  const record = plainObject(value, "adjudication");
  exactKeys(
    record,
    ["worksheetId", "categories", "items", "counts"],
    "adjudication",
  );
  for (const required of ["worksheetId", "categories", "items", "counts"]) {
    if (!Object.hasOwn(record, required)) {
      throw new TypeError(`adjudication.${required} is required`);
    }
  }
  const worksheetId = nonEmptyString(
    record.worksheetId,
    "adjudication.worksheetId",
  );
  validateCategoryList(record.categories, "adjudication.categories");
  if (!Array.isArray(record.items)) {
    throw new TypeError("adjudication.items must be an array");
  }
  requireDense(record.items, "adjudication.items");

  const counts: CategoryReviewAdjudicationCounts = {
    total: 0,
    agreed: 0,
    unresolved: 0,
    resolved: 0,
    missing: 0,
  };
  const seen = new Set<string>();
  const items: CategoryReviewAdjudicationItem[] = [];
  let previousId: string | undefined;

  for (let index = 0; index < record.items.length; index += 1) {
    const field = `adjudication.items[${index}]`;
    const row = plainObject(record.items[index], field);
    exactKeys(
      row,
      ["id", "listing", "status", "reviewer1", "reviewer2", "resolution"],
      field,
    );
    for (const required of [
      "id",
      "listing",
      "status",
      "reviewer1",
      "reviewer2",
    ]) {
      if (!Object.hasOwn(row, required)) {
        throw new TypeError(`${field}.${required} is required`);
      }
    }
    const id = nonEmptyString(row.id, `${field}.id`);
    if (seen.has(id)) {
      throw new TypeError(`adjudication.items has duplicate ID: ${id}`);
    }
    if (previousId !== undefined && compareCodeUnits(previousId, id) >= 0) {
      throw new TypeError("adjudication.items must be sorted by ID");
    }
    seen.add(id);
    previousId = id;

    if (typeof row.status !== "string" || !STATUS_SET.has(row.status)) {
      throw new TypeError(`${field}.status is invalid`);
    }
    const status = row.status as CategoryReviewStatus;
    const listing = parseVisibleListing(row.listing, `${field}.listing`);
    const reviewer1 = parseReviewerAnswer(row.reviewer1, `${field}.reviewer1`);
    const reviewer2 = parseReviewerAnswer(row.reviewer2, `${field}.reviewer2`);
    const hasResolution = Object.hasOwn(row, "resolution");
    const resolution = hasResolution
      ? parseAdjudicationResolution(row.resolution, `${field}.resolution`)
      : undefined;

    const hasMissing = reviewer1.category === "" || reviewer2.category === "";
    const isAgreed = !hasMissing && reviewer1.category === reviewer2.category;
    const expectedStatus: CategoryReviewStatus = hasMissing
      ? "missing"
      : isAgreed
        ? "agreed"
        : hasResolution
          ? "resolved"
          : "unresolved";

    if (status !== expectedStatus) {
      throw new TypeError(
        `${field}.status mismatch: expected ${expectedStatus}, got ${status}`,
      );
    }
    if (hasResolution && expectedStatus !== "resolved") {
      throw new TypeError(
        `${field}.resolution is only allowed for resolved disagreements`,
      );
    }

    const parsedItem: CategoryReviewAdjudicationItem = {
      id,
      listing,
      status,
      reviewer1,
      reviewer2,
    };
    if (resolution !== undefined) {
      parsedItem.resolution = resolution;
    }
    items.push(parsedItem);
    counts.total += 1;
    counts[status] += 1;
  }

  const rawCounts = plainObject(record.counts, "adjudication.counts");
  exactKeys(
    rawCounts,
    ["total", "agreed", "unresolved", "resolved", "missing"],
    "adjudication.counts",
  );
  for (const key of [
    "total",
    "agreed",
    "unresolved",
    "resolved",
    "missing",
  ] as const) {
    if (!Object.hasOwn(rawCounts, key) || rawCounts[key] !== counts[key]) {
      throw new TypeError(
        `adjudication.counts.${key} mismatch: expected ${counts[key]}`,
      );
    }
  }

  const expectedWorksheetId = worksheetIdentityFromItems(
    items.map((item) => canonicalWorksheetItem(item.id, item.listing)),
  );
  if (worksheetId !== expectedWorksheetId) {
    throw new TypeError(
      `adjudication.worksheetId mismatch: expected ${expectedWorksheetId}, got ${worksheetId}`,
    );
  }

  return {
    worksheetId,
    categories: [...CATEGORIES],
    items,
    counts,
  };
}
