import { CATEGORIES, checkIndexEntry, type Category } from "./index-entry.ts";
import type {
  CategoryReviewItem,
  CategoryReviewWorksheetPair,
} from "./category-review-worksheet.ts";

export type SourcePairReviewerReference = {
  reviewer: "reviewer-1" | "reviewer-2";
  index: number;
  id: string;
  category: Category;
  reason: string;
};

export type SourcePairListingReference = {
  id: string;
  name: string;
  sources: string[];
  reviewer1: SourcePairReviewerReference;
  reviewer2: SourcePairReviewerReference;
};

export type SourcePairDisputedCategoryPair = {
  pairKey: string;
  categories: [Category, Category];
  count: number;
  listings: SourcePairListingReference[];
};

export type SourcePairCounts = {
  rowCount: number;
  pairedCount: number;
  agreedCount: number;
  disputedCount: number;
  agreementRate: number | null;
  disagreementRate: number | null;
  incompleteCount: number;
  partialCount: number;
  unreviewedCount: number;
  reviewer1OnlyCount: number;
  reviewer2OnlyCount: number;
  explicitOtherCount: number;
  missingAnswerCount: number;
};

export type SourceCombinationBreakdown = SourcePairCounts & {
  combinationKey: string;
  sources: string[];
  sourceCount: number;
  multiSource: boolean;
  disputedCategoryPairs: SourcePairDisputedCategoryPair[];
};

export type SourceMultiplicityComparison = {
  singleSourceDisagreementRate: number | null;
  multiSourceDisagreementRate: number | null;
  disagreementRateDelta: number | null;
  multiSourceHigherDisagreement: boolean | null;
};

export type CategoryReviewSourcePairsReport = {
  categories: Category[];
  overall: SourcePairCounts;
  singleSource: SourcePairCounts;
  multiSource: SourcePairCounts;
  comparison: SourceMultiplicityComparison;
  bySourceCombination: SourceCombinationBreakdown[];
  disputedCategoryPairs: SourcePairDisputedCategoryPair[];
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
  pairedCount: number;
  agreedCount: number;
  disputedCount: number;
  incompleteCount: number;
  partialCount: number;
  unreviewedCount: number;
  reviewer1OnlyCount: number;
  reviewer2OnlyCount: number;
  explicitOtherCount: number;
  missingAnswerCount: number;
};

function createMutableCounts(): MutableCounts {
  return {
    rowCount: 0,
    pairedCount: 0,
    agreedCount: 0,
    disputedCount: 0,
    incompleteCount: 0,
    partialCount: 0,
    unreviewedCount: 0,
    reviewer1OnlyCount: 0,
    reviewer2OnlyCount: 0,
    explicitOtherCount: 0,
    missingAnswerCount: 0,
  };
}

function finalizeCounts(counts: MutableCounts): SourcePairCounts {
  return {
    ...counts,
    agreementRate:
      counts.pairedCount === 0 ? null : counts.agreedCount / counts.pairedCount,
    disagreementRate:
      counts.pairedCount === 0
        ? null
        : counts.disputedCount / counts.pairedCount,
  };
}

function recordRow(
  counts: MutableCounts,
  status: "agreed" | "disputed" | "partial" | "unreviewed",
  r1Category: "" | Category,
  r2Category: "" | Category,
): void {
  counts.rowCount += 1;

  if (r1Category === "other" || r2Category === "other") {
    counts.explicitOtherCount += 1;
  }
  if (r1Category === "" || r2Category === "") {
    counts.missingAnswerCount += 1;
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

function canonicalPair(left: Category, right: Category): [Category, Category] {
  return compareCodeUnits(left, right) <= 0 ? [left, right] : [right, left];
}

function cloneListingReference(
  ref: SourcePairListingReference,
): SourcePairListingReference {
  return {
    id: ref.id,
    name: ref.name,
    sources: [...ref.sources],
    reviewer1: { ...ref.reviewer1 },
    reviewer2: { ...ref.reviewer2 },
  };
}

type MutablePairBucket = {
  pairKey: string;
  categories: [Category, Category];
  listings: SourcePairListingReference[];
};

function addDisputedPair(
  map: Map<string, MutablePairBucket>,
  categories: [Category, Category],
  pairKey: string,
  ref: SourcePairListingReference,
): void {
  let bucket = map.get(pairKey);
  if (bucket === undefined) {
    bucket = {
      pairKey,
      categories: [...categories] as [Category, Category],
      listings: [],
    };
    map.set(pairKey, bucket);
  }
  bucket.listings.push(cloneListingReference(ref));
}

function finalizeDisputedPairs(
  map: Map<string, MutablePairBucket>,
): SourcePairDisputedCategoryPair[] {
  return [...map.values()]
    .map((bucket) => ({
      pairKey: bucket.pairKey,
      categories: [...bucket.categories] as [Category, Category],
      count: bucket.listings.length,
      listings: [...bucket.listings].sort((left, right) =>
        compareCodeUnits(left.id, right.id),
      ),
    }))
    .sort(
      (left, right) =>
        right.count - left.count ||
        compareCodeUnits(left.pairKey, right.pairKey),
    );
}

/**
 * Compares category-review disagreement between listings found on a single
 * site and listings found on multiple sites.
 *
 * - Consumes existing category review worksheets and validated index entries,
 *   joining strictly by `id`.
 * - Deduplicates and sorts each entry's source labels so each reviewed
 *   identity is counted once in its distinct source combination regardless of
 *   source order or repeated labels.
 * - Merges opposite disagreement directions into a single canonical unordered
 *   category pair while preserving each reviewer's original vote and reason.
 * - Keeps an explicit `other` vote distinct from a missing `""` answer.
 * - Never infers reviewer votes, mutates inputs or `CATEGORIES`, or claims
 *   that the real sample requirement has been met.
 */
export function reportCategoryReviewSourcePairs(
  worksheets: CategoryReviewWorksheetPair,
  entries: readonly unknown[],
): CategoryReviewSourcePairsReport {
  const { reviewer1, reviewer2 } = parseWorksheetPair(worksheets);

  if (!Array.isArray(entries)) {
    throw new TypeError("entries must be an array");
  }

  type EntryRecord = {
    id: string;
    name: string;
    sources: string[];
    combinationKey: string;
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
    const sources = [...new Set(entry.sources.value)].sort(compareCodeUnits);
    entryById.set(entry.id, {
      id: entry.id,
      name: entry.name,
      sources,
      combinationKey: JSON.stringify(sources),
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
  const singleSourceCounts = createMutableCounts();
  const multiSourceCounts = createMutableCounts();
  const overallDisputedPairs = new Map<string, MutablePairBucket>();
  const combinationBuckets = new Map<
    string,
    {
      combinationKey: string;
      sources: string[];
      counts: MutableCounts;
      disputedPairs: Map<string, MutablePairBucket>;
    }
  >();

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

    recordRow(overallCounts, status, r1Category, r2Category);
    recordRow(
      multiSource ? multiSourceCounts : singleSourceCounts,
      status,
      r1Category,
      r2Category,
    );

    let bucket = combinationBuckets.get(entry.combinationKey);
    if (bucket === undefined) {
      bucket = {
        combinationKey: entry.combinationKey,
        sources: [...entry.sources],
        counts: createMutableCounts(),
        disputedPairs: new Map(),
      };
      combinationBuckets.set(entry.combinationKey, bucket);
    }
    recordRow(bucket.counts, status, r1Category, r2Category);

    if (status === "disputed") {
      const c1 = r1Category as Category;
      const c2 = r2Category as Category;
      const categories = canonicalPair(c1, c2);
      const pairKey = JSON.stringify(categories);
      const listingRef: SourcePairListingReference = {
        id: entry.id,
        name: entry.name,
        sources: [...entry.sources],
        reviewer1: {
          reviewer: "reviewer-1",
          index: r1.index,
          id: r1.item.id,
          category: c1,
          reason: r1.item.reason,
        },
        reviewer2: {
          reviewer: "reviewer-2",
          index: r2.index,
          id: r2.item.id,
          category: c2,
          reason: r2.item.reason,
        },
      };
      addDisputedPair(overallDisputedPairs, categories, pairKey, listingRef);
      addDisputedPair(bucket.disputedPairs, categories, pairKey, listingRef);
    }
  }

  const overall = finalizeCounts(overallCounts);
  const singleSource = finalizeCounts(singleSourceCounts);
  const multiSource = finalizeCounts(multiSourceCounts);

  const singleRate = singleSource.disagreementRate;
  const multiRate = multiSource.disagreementRate;
  const comparison: SourceMultiplicityComparison =
    singleRate === null || multiRate === null
      ? {
          singleSourceDisagreementRate: singleRate,
          multiSourceDisagreementRate: multiRate,
          disagreementRateDelta: null,
          multiSourceHigherDisagreement: null,
        }
      : {
          singleSourceDisagreementRate: singleRate,
          multiSourceDisagreementRate: multiRate,
          disagreementRateDelta: multiRate - singleRate,
          multiSourceHigherDisagreement: multiRate > singleRate,
        };

  const bySourceCombination: SourceCombinationBreakdown[] = [
    ...combinationBuckets.values(),
  ]
    .sort(
      (left, right) =>
        left.sources.length - right.sources.length ||
        compareCodeUnits(left.combinationKey, right.combinationKey),
    )
    .map((bucket) => ({
      combinationKey: bucket.combinationKey,
      sources: [...bucket.sources],
      sourceCount: bucket.sources.length,
      multiSource: bucket.sources.length > 1,
      ...finalizeCounts(bucket.counts),
      disputedCategoryPairs: finalizeDisputedPairs(bucket.disputedPairs),
    }));

  return {
    categories: [...CATEGORIES],
    overall,
    singleSource,
    multiSource,
    comparison,
    bySourceCombination,
    disputedCategoryPairs: finalizeDisputedPairs(overallDisputedPairs),
  };
}
