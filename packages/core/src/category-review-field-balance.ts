import {
  CATEGORIES,
  checkIndexEntry,
  type Category,
  type FieldOrigin,
} from "./index-entry.ts";
import type {
  CategoryReviewItem,
  CategoryReviewWorksheetPair,
} from "./category-review-worksheet.ts";

/** Provenance state of an optional descriptive field on a validated index entry. */
export type FieldPresenceOrigin = FieldOrigin | "missing";

/** Rating status for one listing across the two blind category worksheets. */
export type FieldBalanceRatingStatus =
  "double-rated" | "single-rated" | "unrated";

/** Key for the 2x2 breakdown by presence of a stated category and stated tasks. */
export type StatedPresenceGroupKey =
  "bothStated" | "statedCategoryOnly" | "statedTasksOnly" | "neitherStated";

/** Counts of eligibility, rating coverage, agreement, and field provenance for one group. */
export type FieldBalanceCounts = {
  eligibleCount: number;
  doubleRatedCount: number;
  singleRatedCount: number;
  reviewer1OnlyCount: number;
  reviewer2OnlyCount: number;
  unratedCount: number;
  doubleRatedRate: number | null;
  agreedCount: number;
  disagreedCount: number;
  agreementRate: number | null;
  statedCategoryCount: number;
  statedOtherCategoryCount: number;
  workedOutCategoryCount: number;
  missingCategoryCount: number;
  statedTasksCount: number;
  workedOutTasksCount: number;
  missingTasksCount: number;
  explicitOtherAnswerCount: number;
  listingIds: string[];
};

/** Joined provenance and review status for one validated index entry. */
export type FieldBalanceListingRow = {
  id: string;
  name: string;
  categoryOrigin: FieldPresenceOrigin;
  statedCategoryIsOther: boolean;
  tasksOrigin: FieldPresenceOrigin;
  status: FieldBalanceRatingStatus;
  agreed: boolean | null;
  reviewer1Category: "" | Category;
  reviewer2Category: "" | Category;
};

/** Deterministic offline report comparing review completion across field provenance groups. */
export type CategoryReviewFieldBalanceReport = {
  categories: Category[];
  overall: FieldBalanceCounts;
  byStatedCategory: {
    stated: FieldBalanceCounts;
    workedOut: FieldBalanceCounts;
    missing: FieldBalanceCounts;
  };
  byStatedTasks: {
    stated: FieldBalanceCounts;
    workedOut: FieldBalanceCounts;
    missing: FieldBalanceCounts;
  };
  byPresence: Record<StatedPresenceGroupKey, FieldBalanceCounts>;
  unreviewedPresenceGroups: StatedPresenceGroupKey[];
  listings: FieldBalanceListingRow[];
};

const CATEGORY_SET: ReadonlySet<string> = new Set(CATEGORIES);
const WORKSHEET_ITEM_KEYS = [
  "id",
  "name",
  "description",
  "category",
  "reason",
] as const;

const PRESENCE_KEYS: readonly StatedPresenceGroupKey[] = [
  "bothStated",
  "statedCategoryOnly",
  "statedTasksOnly",
  "neitherStated",
] as const;

type IndexedWorksheetItem = {
  index: number;
  item: CategoryReviewItem;
};

type ValidatedListingMetadata = {
  id: string;
  name: string;
  categoryOrigin: FieldPresenceOrigin;
  statedCategoryIsOther: boolean;
  tasksOrigin: FieldPresenceOrigin;
};

const compareCodeUnits = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function requirePlainObject(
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

function requireCategoriesList(value: unknown, field: string): void {
  if (!Array.isArray(value) || value.length !== CATEGORIES.length) {
    throw new TypeError(`${field} must match the fixed CATEGORIES list`);
  }
  for (let index = 0; index < CATEGORIES.length; index += 1) {
    if (!Object.hasOwn(value, index) || value[index] !== CATEGORIES[index]) {
      throw new TypeError(`${field} must match the fixed CATEGORIES list`);
    }
  }
}

function parseWorksheetItem(value: unknown, field: string): CategoryReviewItem {
  const record = requirePlainObject(value, field);
  exactKeys(record, WORKSHEET_ITEM_KEYS, field);

  for (const key of ["id", "name", "category", "reason"] as const) {
    if (!Object.hasOwn(record, key)) {
      throw new TypeError(`${field}.${key} is required`);
    }
  }

  const id = record.id;
  if (typeof id !== "string" || id.trim().length === 0) {
    throw new TypeError(`${field}.id must be a non-empty string`);
  }

  const name = record.name;
  if (typeof name !== "string" || name.trim().length === 0) {
    throw new TypeError(`${field}.name must be a non-empty string`);
  }

  const category = record.category;
  if (
    typeof category !== "string" ||
    (category !== "" && !CATEGORY_SET.has(category))
  ) {
    throw new TypeError(
      `${field}.category must be "" or a valid fixed category`,
    );
  }

  const reason = record.reason;
  if (typeof reason !== "string") {
    throw new TypeError(`${field}.reason must be a string`);
  }

  const item: CategoryReviewItem = {
    id,
    name,
    category: category as "" | Category,
    reason,
  };

  if (Object.hasOwn(record, "description")) {
    const description = record.description;
    if (typeof description !== "string") {
      throw new TypeError(`${field}.description must be a string`);
    }
    item.description = description;
  }

  return item;
}

function parseWorksheet(
  value: unknown,
  expectedReviewer: "reviewer-1" | "reviewer-2",
  field: string,
): Map<string, IndexedWorksheetItem> {
  const record = requirePlainObject(value, field);
  exactKeys(record, ["reviewer", "categories", "items"], field);

  if (record.reviewer !== expectedReviewer) {
    throw new TypeError(`${field}.reviewer must be "${expectedReviewer}"`);
  }

  requireCategoriesList(record.categories, `${field}.categories`);

  if (!Array.isArray(record.items)) {
    throw new TypeError(`${field}.items must be an array`);
  }

  const byId = new Map<string, IndexedWorksheetItem>();
  const duplicates = new Set<string>();

  for (let index = 0; index < record.items.length; index += 1) {
    if (!Object.hasOwn(record.items, index)) {
      throw new TypeError(`${field}.items[${index}] is missing`);
    }
    const item = parseWorksheetItem(
      record.items[index],
      `${field}.items[${index}]`,
    );
    if (byId.has(item.id)) {
      duplicates.add(item.id);
      continue;
    }
    byId.set(item.id, { index, item });
  }

  if (duplicates.size > 0) {
    const ids = [...duplicates].sort(compareCodeUnits).join(", ");
    throw new TypeError(`${field}.items has duplicate IDs: ${ids}`);
  }

  return byId;
}

function parseWorksheetPair(value: unknown): {
  reviewer1: Map<string, IndexedWorksheetItem>;
  reviewer2: Map<string, IndexedWorksheetItem>;
} {
  const record = requirePlainObject(value, "worksheets");
  exactKeys(record, ["categories", "reviewers"], "worksheets");

  requireCategoriesList(record.categories, "worksheets.categories");

  const reviewers = requirePlainObject(
    record.reviewers,
    "worksheets.reviewers",
  );
  exactKeys(reviewers, ["reviewer1", "reviewer2"], "worksheets.reviewers");

  const reviewer1 = parseWorksheet(
    reviewers.reviewer1,
    "reviewer-1",
    "worksheets.reviewers.reviewer1",
  );
  const reviewer2 = parseWorksheet(
    reviewers.reviewer2,
    "reviewer-2",
    "worksheets.reviewers.reviewer2",
  );

  return { reviewer1, reviewer2 };
}

function emptyCounts(): FieldBalanceCounts {
  return {
    eligibleCount: 0,
    doubleRatedCount: 0,
    singleRatedCount: 0,
    reviewer1OnlyCount: 0,
    reviewer2OnlyCount: 0,
    unratedCount: 0,
    doubleRatedRate: null,
    agreedCount: 0,
    disagreedCount: 0,
    agreementRate: null,
    statedCategoryCount: 0,
    statedOtherCategoryCount: 0,
    workedOutCategoryCount: 0,
    missingCategoryCount: 0,
    statedTasksCount: 0,
    workedOutTasksCount: 0,
    missingTasksCount: 0,
    explicitOtherAnswerCount: 0,
    listingIds: [],
  };
}

function addRow(counts: FieldBalanceCounts, row: FieldBalanceListingRow): void {
  counts.eligibleCount += 1;
  counts.listingIds.push(row.id);

  if (row.status === "double-rated") {
    counts.doubleRatedCount += 1;
    if (row.agreed) {
      counts.agreedCount += 1;
    } else {
      counts.disagreedCount += 1;
    }
  } else if (row.status === "single-rated") {
    counts.singleRatedCount += 1;
    if (row.reviewer1Category !== "") {
      counts.reviewer1OnlyCount += 1;
    } else {
      counts.reviewer2OnlyCount += 1;
    }
  } else {
    counts.unratedCount += 1;
  }

  if (row.categoryOrigin === "stated") {
    counts.statedCategoryCount += 1;
    if (row.statedCategoryIsOther) {
      counts.statedOtherCategoryCount += 1;
    }
  } else if (row.categoryOrigin === "worked-out") {
    counts.workedOutCategoryCount += 1;
  } else {
    counts.missingCategoryCount += 1;
  }

  if (row.tasksOrigin === "stated") {
    counts.statedTasksCount += 1;
  } else if (row.tasksOrigin === "worked-out") {
    counts.workedOutTasksCount += 1;
  } else {
    counts.missingTasksCount += 1;
  }

  if (row.reviewer1Category === "other" || row.reviewer2Category === "other") {
    counts.explicitOtherAnswerCount += 1;
  }
}

function finalizeCounts(counts: FieldBalanceCounts): FieldBalanceCounts {
  counts.doubleRatedRate =
    counts.eligibleCount === 0
      ? null
      : counts.doubleRatedCount / counts.eligibleCount;
  counts.agreementRate =
    counts.doubleRatedCount === 0
      ? null
      : counts.agreedCount / counts.doubleRatedCount;
  return counts;
}

function presenceGroupKey(
  categoryOrigin: FieldPresenceOrigin,
  tasksOrigin: FieldPresenceOrigin,
): StatedPresenceGroupKey {
  const hasStatedCategory = categoryOrigin === "stated";
  const hasStatedTasks = tasksOrigin === "stated";
  if (hasStatedCategory && hasStatedTasks) return "bothStated";
  if (hasStatedCategory) return "statedCategoryOnly";
  if (hasStatedTasks) return "statedTasksOnly";
  return "neitherStated";
}

/**
 * Joins two blind category review worksheets to validated index entries by `id`
 * and checks whether double-rated rows represent the sample's stated `category`
 * and `tasks` metadata.
 *
 * Keeps `worked-out` values distinct from `stated` values and from missing
 * fields. Flags duplicate, unknown, or missing IDs before comparing so no
 * ambiguous or partial join is silently reported. Never mutates inputs.
 */
export function reportCategoryReviewFieldBalance(
  worksheets: CategoryReviewWorksheetPair,
  entries: readonly unknown[],
): CategoryReviewFieldBalanceReport {
  const { reviewer1, reviewer2 } = parseWorksheetPair(worksheets);

  if (!Array.isArray(entries)) {
    throw new TypeError("entries must be an array");
  }

  const entryById = new Map<string, ValidatedListingMetadata>();
  const duplicateEntryIds = new Set<string>();

  for (let index = 0; index < entries.length; index += 1) {
    if (!Object.hasOwn(entries, index)) {
      throw new TypeError(`entries[${index}] is missing`);
    }
    const entry = checkIndexEntry(entries[index]);
    if (entryById.has(entry.id)) {
      duplicateEntryIds.add(entry.id);
      continue;
    }
    entryById.set(entry.id, {
      id: entry.id,
      name: entry.name,
      categoryOrigin: entry.category ? entry.category.origin : "missing",
      statedCategoryIsOther:
        entry.category?.origin === "stated" && entry.category.value === "other",
      tasksOrigin: entry.tasks ? entry.tasks.origin : "missing",
    });
  }

  if (duplicateEntryIds.size > 0) {
    const ids = [...duplicateEntryIds].sort(compareCodeUnits).join(", ");
    throw new TypeError(`duplicate entry IDs: ${ids}`);
  }

  const unknownR1 = [...reviewer1.keys()]
    .filter((id) => !entryById.has(id))
    .sort(compareCodeUnits);
  if (unknownR1.length > 0) {
    throw new TypeError(
      `worksheets.reviewers.reviewer1 has unknown IDs: ${unknownR1.join(", ")}`,
    );
  }

  const unknownR2 = [...reviewer2.keys()]
    .filter((id) => !entryById.has(id))
    .sort(compareCodeUnits);
  if (unknownR2.length > 0) {
    throw new TypeError(
      `worksheets.reviewers.reviewer2 has unknown IDs: ${unknownR2.join(", ")}`,
    );
  }

  const missingR1 = [...entryById.keys()]
    .filter((id) => !reviewer1.has(id))
    .sort(compareCodeUnits);
  if (missingR1.length > 0) {
    throw new TypeError(
      `worksheets.reviewers.reviewer1 is missing IDs: ${missingR1.join(", ")}`,
    );
  }

  const missingR2 = [...entryById.keys()]
    .filter((id) => !reviewer2.has(id))
    .sort(compareCodeUnits);
  if (missingR2.length > 0) {
    throw new TypeError(
      `worksheets.reviewers.reviewer2 is missing IDs: ${missingR2.join(", ")}`,
    );
  }

  const overall = emptyCounts();
  const byStatedCategory = {
    stated: emptyCounts(),
    workedOut: emptyCounts(),
    missing: emptyCounts(),
  };
  const byStatedTasks = {
    stated: emptyCounts(),
    workedOut: emptyCounts(),
    missing: emptyCounts(),
  };
  const byPresence: Record<StatedPresenceGroupKey, FieldBalanceCounts> = {
    bothStated: emptyCounts(),
    statedCategoryOnly: emptyCounts(),
    statedTasksOnly: emptyCounts(),
    neitherStated: emptyCounts(),
  };
  const listings: FieldBalanceListingRow[] = [];

  const sortedIds = [...entryById.keys()].sort(compareCodeUnits);
  for (const id of sortedIds) {
    const entry = entryById.get(id)!;
    const r1Category = reviewer1.get(id)!.item.category;
    const r2Category = reviewer2.get(id)!.item.category;

    let status: FieldBalanceRatingStatus;
    let agreed: boolean | null;
    if (r1Category !== "" && r2Category !== "") {
      status = "double-rated";
      agreed = r1Category === r2Category;
    } else if (r1Category !== "" || r2Category !== "") {
      status = "single-rated";
      agreed = null;
    } else {
      status = "unrated";
      agreed = null;
    }

    const row: FieldBalanceListingRow = {
      id: entry.id,
      name: entry.name,
      categoryOrigin: entry.categoryOrigin,
      statedCategoryIsOther: entry.statedCategoryIsOther,
      tasksOrigin: entry.tasksOrigin,
      status,
      agreed,
      reviewer1Category: r1Category,
      reviewer2Category: r2Category,
    };
    listings.push(row);
    addRow(overall, row);

    if (entry.categoryOrigin === "stated") {
      addRow(byStatedCategory.stated, row);
    } else if (entry.categoryOrigin === "worked-out") {
      addRow(byStatedCategory.workedOut, row);
    } else {
      addRow(byStatedCategory.missing, row);
    }

    if (entry.tasksOrigin === "stated") {
      addRow(byStatedTasks.stated, row);
    } else if (entry.tasksOrigin === "worked-out") {
      addRow(byStatedTasks.workedOut, row);
    } else {
      addRow(byStatedTasks.missing, row);
    }

    addRow(
      byPresence[presenceGroupKey(entry.categoryOrigin, entry.tasksOrigin)],
      row,
    );
  }

  finalizeCounts(overall);
  finalizeCounts(byStatedCategory.stated);
  finalizeCounts(byStatedCategory.workedOut);
  finalizeCounts(byStatedCategory.missing);
  finalizeCounts(byStatedTasks.stated);
  finalizeCounts(byStatedTasks.workedOut);
  finalizeCounts(byStatedTasks.missing);
  for (const key of PRESENCE_KEYS) {
    finalizeCounts(byPresence[key]);
  }

  const unreviewedPresenceGroups = PRESENCE_KEYS.filter(
    (key) =>
      byPresence[key].eligibleCount > 0 &&
      byPresence[key].doubleRatedCount === 0,
  );

  return {
    categories: [...CATEGORIES],
    overall,
    byStatedCategory,
    byStatedTasks,
    byPresence,
    unreviewedPresenceGroups,
    listings,
  };
}
