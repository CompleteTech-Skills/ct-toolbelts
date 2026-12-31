import { CATEGORIES, checkIndexEntry, type Category } from "./index-entry.ts";
import type {
  CategoryReviewItem,
  CategoryReviewWorksheetPair,
} from "./category-review-worksheet.ts";

export type WorksheetItemReference = {
  reviewer: "reviewer-1" | "reviewer-2";
  index: number;
  id: string;
  category: Category;
  reason: string;
};

export type SourceAgreementDisagreement = {
  id: string;
  name: string;
  sources: string[];
  multiSource: boolean;
  reviewer1: WorksheetItemReference;
  reviewer2: WorksheetItemReference;
};

export type AgreementCounts = {
  rowCount: number;
  singleSourceRowCount: number;
  multiSourceRowCount: number;
  pairedCount: number;
  agreedCount: number;
  disputedCount: number;
  agreementRate: number | null;
  incompleteCount: number;
  partialCount: number;
  unreviewedCount: number;
  reviewer1OnlyCount: number;
  reviewer2OnlyCount: number;
  explicitOtherCount: number;
  missingJudgmentCount: number;
};

export type SourceAgreementBreakdown = AgreementCounts & {
  source: string;
  disagreements: SourceAgreementDisagreement[];
};

export type MultiSourceListingContribution = {
  id: string;
  name: string;
  sources: string[];
  status: "agreed" | "disputed" | "partial" | "unreviewed";
  reviewer1Category: "" | Category;
  reviewer2Category: "" | Category;
  contributesToSourceCount: number;
};

export type CategoryReviewSourceAgreementReport = {
  categories: Category[];
  overall: AgreementCounts;
  bySource: SourceAgreementBreakdown[];
  disagreements: SourceAgreementDisagreement[];
  multiSourceListings: MultiSourceListingContribution[];
};

const CATEGORY_SET: ReadonlySet<string> = new Set(CATEGORIES);

const WORKSHEET_ITEM_KEYS = [
  "id",
  "name",
  "description",
  "category",
  "reason",
] as const;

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

type IndexedWorksheetItem = {
  index: number;
  item: CategoryReviewItem;
};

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

type MutableCounts = {
  rowCount: number;
  singleSourceRowCount: number;
  multiSourceRowCount: number;
  pairedCount: number;
  agreedCount: number;
  disputedCount: number;
  incompleteCount: number;
  partialCount: number;
  unreviewedCount: number;
  reviewer1OnlyCount: number;
  reviewer2OnlyCount: number;
  explicitOtherCount: number;
  missingJudgmentCount: number;
};

function createMutableCounts(): MutableCounts {
  return {
    rowCount: 0,
    singleSourceRowCount: 0,
    multiSourceRowCount: 0,
    pairedCount: 0,
    agreedCount: 0,
    disputedCount: 0,
    incompleteCount: 0,
    partialCount: 0,
    unreviewedCount: 0,
    reviewer1OnlyCount: 0,
    reviewer2OnlyCount: 0,
    explicitOtherCount: 0,
    missingJudgmentCount: 0,
  };
}

function finalizeCounts(counts: MutableCounts): AgreementCounts {
  return {
    ...counts,
    agreementRate:
      counts.pairedCount === 0 ? null : counts.agreedCount / counts.pairedCount,
  };
}

function recordRow(
  counts: MutableCounts,
  multiSource: boolean,
  status: "agreed" | "disputed" | "partial" | "unreviewed",
  r1Category: "" | Category,
  r2Category: "" | Category,
): void {
  counts.rowCount += 1;
  if (multiSource) {
    counts.multiSourceRowCount += 1;
  } else {
    counts.singleSourceRowCount += 1;
  }

  if (r1Category === "other" || r2Category === "other") {
    counts.explicitOtherCount += 1;
  }
  if (r1Category === "" || r2Category === "") {
    counts.missingJudgmentCount += 1;
  }

  if (status === "agreed") {
    counts.pairedCount += 1;
    counts.agreedCount += 1;
  } else if (status === "disputed") {
    counts.pairedCount += 1;
    counts.disputedCount += 1;
  } else if (status === "partial") {
    counts.incompleteCount += 1;
    counts.partialCount += 1;
    if (r1Category !== "") {
      counts.reviewer1OnlyCount += 1;
    } else {
      counts.reviewer2OnlyCount += 1;
    }
  } else {
    counts.incompleteCount += 1;
    counts.unreviewedCount += 1;
  }
}

/**
 * Joins completed blind category review worksheets to original index entries
 * strictly by `id` after review, breaking exact agreement down by source.
 *
 * Counts every listing once in `overall` and once in each source it is
 * attributed to, reporting multi-source contributions explicitly. Preserves
 * the distinction between an explicit `other` judgment and a missing `""`
 * judgment. Never mutates inputs or the fixed `CATEGORIES` list.
 */
export function reportCategoryReviewSourceAgreement(
  worksheets: CategoryReviewWorksheetPair,
  entries: readonly unknown[],
): CategoryReviewSourceAgreementReport {
  const { reviewer1, reviewer2 } = parseWorksheetPair(worksheets);

  if (!Array.isArray(entries)) {
    throw new TypeError("entries must be an array");
  }

  type EntryRecord = {
    id: string;
    name: string;
    sources: string[];
  };

  const entryById = new Map<string, EntryRecord>();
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
    const uniqueSources = [...new Set(entry.sources.value)].sort(
      compareCodeUnits,
    );
    entryById.set(entry.id, {
      id: entry.id,
      name: entry.name,
      sources: uniqueSources,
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

  const overallCounts = createMutableCounts();
  const sourceBuckets = new Map<
    string,
    { counts: MutableCounts; disagreements: SourceAgreementDisagreement[] }
  >();
  const disagreements: SourceAgreementDisagreement[] = [];
  const multiSourceListings: MultiSourceListingContribution[] = [];

  const sortedIds = [...entryById.keys()].sort(compareCodeUnits);

  for (const id of sortedIds) {
    const entry = entryById.get(id)!;
    const r1 = reviewer1.get(id)!;
    const r2 = reviewer2.get(id)!;
    const r1Category = r1.item.category;
    const r2Category = r2.item.category;
    const multiSource = entry.sources.length > 1;

    let status: "agreed" | "disputed" | "partial" | "unreviewed";
    if (r1Category !== "" && r2Category !== "") {
      status = r1Category === r2Category ? "agreed" : "disputed";
    } else if (r1Category !== "" || r2Category !== "") {
      status = "partial";
    } else {
      status = "unreviewed";
    }

    recordRow(overallCounts, multiSource, status, r1Category, r2Category);

    let disagreement: SourceAgreementDisagreement | undefined;
    if (status === "disputed") {
      disagreement = {
        id: entry.id,
        name: entry.name,
        sources: [...entry.sources],
        multiSource,
        reviewer1: {
          reviewer: "reviewer-1",
          index: r1.index,
          id: r1.item.id,
          category: r1Category as Category,
          reason: r1.item.reason,
        },
        reviewer2: {
          reviewer: "reviewer-2",
          index: r2.index,
          id: r2.item.id,
          category: r2Category as Category,
          reason: r2.item.reason,
        },
      };
      disagreements.push(disagreement);
    }

    if (multiSource) {
      multiSourceListings.push({
        id: entry.id,
        name: entry.name,
        sources: [...entry.sources],
        status,
        reviewer1Category: r1Category,
        reviewer2Category: r2Category,
        contributesToSourceCount: entry.sources.length,
      });
    }

    for (const source of entry.sources) {
      let bucket = sourceBuckets.get(source);
      if (bucket === undefined) {
        bucket = { counts: createMutableCounts(), disagreements: [] };
        sourceBuckets.set(source, bucket);
      }
      recordRow(bucket.counts, multiSource, status, r1Category, r2Category);
      if (disagreement !== undefined) {
        bucket.disagreements.push({
          ...disagreement,
          sources: [...disagreement.sources],
          reviewer1: { ...disagreement.reviewer1 },
          reviewer2: { ...disagreement.reviewer2 },
        });
      }
    }
  }

  const bySource: SourceAgreementBreakdown[] = [...sourceBuckets.keys()]
    .sort(compareCodeUnits)
    .map((source) => {
      const bucket = sourceBuckets.get(source)!;
      return {
        source,
        ...finalizeCounts(bucket.counts),
        disagreements: bucket.disagreements,
      };
    });

  return {
    categories: [...CATEGORIES],
    overall: finalizeCounts(overallCounts),
    bySource,
    disagreements,
    multiSourceListings,
  };
}
