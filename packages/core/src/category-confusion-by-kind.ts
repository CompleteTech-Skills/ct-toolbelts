import { CATEGORIES, checkIndexEntry, type Category } from "./index-entry.ts";

export const ENTRY_KINDS = ["skill", "tool", "belt"] as const;

export type EntryKind = (typeof ENTRY_KINDS)[number];

export type ConfusionSampleRef = {
  id: string;
  name: string;
  kind: EntryKind;
  reviewer1Category: Category;
  reviewer2Category: Category;
  reviewer1Reason: string;
  reviewer2Reason: string;
};

export type KindConfusionPair = {
  pairKey: string;
  categories: [Category, Category];
  count: number;
  samples: ConfusionSampleRef[];
};

export type KindConfusionSummary = {
  kind: EntryKind;
  entryCount: number;
  pairedCount: number;
  agreedCount: number;
  disagreedCount: number;
  partialCount: number;
  unreviewedCount: number;
  agreementRate: number | null;
  disagreementPairs: KindConfusionPair[];
};

export type CategoryConfusionPair = {
  pairKey: string;
  categories: [Category, Category];
  totalCount: number;
  byKind: Record<EntryKind, number>;
  kinds: EntryKind[];
  recurringAcrossKinds: boolean;
  samples: ConfusionSampleRef[];
};

export type CategoryConfusionTotals = {
  entryCount: number;
  pairedCount: number;
  agreedCount: number;
  disagreedCount: number;
  partialCount: number;
  unreviewedCount: number;
  agreementRate: number | null;
};

export type CategoryConfusionByKindReport = {
  totals: CategoryConfusionTotals;
  byKind: Record<EntryKind, KindConfusionSummary>;
  pairs: CategoryConfusionPair[];
  recurringPairs: CategoryConfusionPair[];
  singleKindPairs: CategoryConfusionPair[];
};

const CATEGORY_SET: ReadonlySet<string> = new Set(CATEGORIES);
const WORKSHEET_PAIR_KEYS = ["categories", "reviewers"] as const;
const REVIEWERS_KEYS = ["reviewer1", "reviewer2"] as const;
const WORKSHEET_KEYS = ["reviewer", "categories", "items"] as const;
const ITEM_KEYS = ["id", "name", "description", "category", "reason"] as const;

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

function rejectUnknownKeys(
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

function requireCategories(value: unknown, field: string): void {
  if (!Array.isArray(value) || value.length !== CATEGORIES.length) {
    throw new TypeError(`${field} must match CATEGORIES`);
  }
  const seen = new Set<string>();
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.hasOwn(value, index)) {
      throw new TypeError(`${field}[${index}] is missing`);
    }
    const item = value[index];
    if (typeof item !== "string" || !CATEGORY_SET.has(item) || seen.has(item)) {
      throw new TypeError(`${field} must match CATEGORIES`);
    }
    seen.add(item);
  }
}

type ParsedEntry = {
  id: string;
  name: string;
  kind: EntryKind;
};

type ParsedAnswer = {
  category: "" | Category;
  reason: string;
};

function parseEntries(entries: readonly unknown[]): Map<string, ParsedEntry> {
  if (!Array.isArray(entries)) {
    throw new TypeError("entries must be an array");
  }

  const byId = new Map<string, ParsedEntry>();
  const duplicates = new Set<string>();

  for (let index = 0; index < entries.length; index += 1) {
    if (!Object.hasOwn(entries, index)) {
      throw new TypeError(`entries[${index}] is missing`);
    }
    const entry = checkIndexEntry(entries[index]);
    if (byId.has(entry.id)) {
      duplicates.add(entry.id);
      continue;
    }
    byId.set(entry.id, {
      id: entry.id,
      name: entry.name,
      kind: entry.kind.value,
    });
  }

  if (duplicates.size > 0) {
    const ids = [...duplicates].sort(compareCodeUnits).join(", ");
    throw new TypeError(`duplicate listing IDs: ${ids}`);
  }

  return byId;
}

function parseWorksheet(
  value: unknown,
  expectedReviewer: "reviewer-1" | "reviewer-2",
  field: string,
  entriesById: ReadonlyMap<string, ParsedEntry>,
): Map<string, ParsedAnswer> {
  const record = requirePlainObject(value, field);
  rejectUnknownKeys(record, WORKSHEET_KEYS, field);

  if (record.reviewer !== expectedReviewer) {
    throw new TypeError(`${field}.reviewer must be ${expectedReviewer}`);
  }
  requireCategories(record.categories, `${field}.categories`);

  if (!Array.isArray(record.items)) {
    throw new TypeError(`${field}.items must be an array`);
  }

  const answers = new Map<string, ParsedAnswer>();
  const duplicates = new Set<string>();

  for (let index = 0; index < record.items.length; index += 1) {
    const itemField = `${field}.items[${index}]`;
    if (!Object.hasOwn(record.items, index)) {
      throw new TypeError(`${itemField} is missing`);
    }
    const item = requirePlainObject(record.items[index], itemField);
    rejectUnknownKeys(item, ITEM_KEYS, itemField);

    for (const required of ["id", "name", "category", "reason"] as const) {
      if (!Object.hasOwn(item, required)) {
        throw new TypeError(`${itemField}.${required} is required`);
      }
    }

    if (typeof item.id !== "string" || item.id.trim().length === 0) {
      throw new TypeError(`${itemField}.id must be a non-empty string`);
    }
    if (typeof item.name !== "string" || item.name.trim().length === 0) {
      throw new TypeError(`${itemField}.name must be a non-empty string`);
    }
    if (
      Object.hasOwn(item, "description") &&
      item.description !== undefined &&
      typeof item.description !== "string"
    ) {
      throw new TypeError(`${itemField}.description must be a string`);
    }
    if (typeof item.reason !== "string") {
      throw new TypeError(`${itemField}.reason must be a string`);
    }
    if (
      typeof item.category !== "string" ||
      (item.category !== "" && !CATEGORY_SET.has(item.category))
    ) {
      throw new TypeError(
        `${itemField}.category must be empty or a valid category`,
      );
    }

    const entry = entriesById.get(item.id);
    if (entry === undefined) {
      throw new TypeError(
        `${itemField}.id is an unknown listing ID: ${item.id}`,
      );
    }
    if (item.name !== entry.name) {
      throw new TypeError(
        `${itemField}.name mismatch for listing ID ${item.id}`,
      );
    }
    if (answers.has(item.id)) {
      duplicates.add(item.id);
      continue;
    }
    answers.set(item.id, {
      category: item.category as "" | Category,
      reason: item.reason,
    });
  }

  if (duplicates.size > 0) {
    const ids = [...duplicates].sort(compareCodeUnits).join(", ");
    throw new TypeError(`${field}.items has duplicate listing IDs: ${ids}`);
  }

  return answers;
}

function canonicalPair(left: Category, right: Category): [Category, Category] {
  return compareCodeUnits(left, right) <= 0 ? [left, right] : [right, left];
}

function compareSamples(
  left: ConfusionSampleRef,
  right: ConfusionSampleRef,
): number {
  return compareCodeUnits(left.id, right.id);
}

/**
 * Joins a pair of category-review worksheets back to their exact sampled index
 * entries by stable ID and breaks down reviewer disagreements by entry kind
 * (`skill`, `tool`, `belt`).
 *
 * - Missing reviews (blank `""` or omitted items) stay outside agreement
 *   denominators; `other` is treated as a real category choice.
 * - Unordered category pairs are normalized so swapped reviewer order maps to
 *   the same pair while preserving each reviewer's original choice and reason.
 * - Uses supplied data only and makes no claim that real listings or human
 *   reviewers have been run.
 */
export function analyzeCategoryConfusionByKind(
  entries: readonly unknown[],
  worksheets: unknown,
): CategoryConfusionByKindReport {
  const entriesById = parseEntries(entries);

  const pairRecord = requirePlainObject(worksheets, "worksheets");
  rejectUnknownKeys(pairRecord, WORKSHEET_PAIR_KEYS, "worksheets");
  requireCategories(pairRecord.categories, "worksheets.categories");

  const reviewersRecord = requirePlainObject(
    pairRecord.reviewers,
    "worksheets.reviewers",
  );
  rejectUnknownKeys(reviewersRecord, REVIEWERS_KEYS, "worksheets.reviewers");

  const reviewer1Answers = parseWorksheet(
    reviewersRecord.reviewer1,
    "reviewer-1",
    "worksheets.reviewers.reviewer1",
    entriesById,
  );
  const reviewer2Answers = parseWorksheet(
    reviewersRecord.reviewer2,
    "reviewer-2",
    "worksheets.reviewers.reviewer2",
    entriesById,
  );

  type KindBucket = {
    entryCount: number;
    pairedCount: number;
    agreedCount: number;
    disagreedCount: number;
    partialCount: number;
    unreviewedCount: number;
    pairs: Map<
      string,
      {
        pairKey: string;
        categories: [Category, Category];
        samples: ConfusionSampleRef[];
      }
    >;
  };

  const kindBuckets = new Map<EntryKind, KindBucket>(
    ENTRY_KINDS.map((kind) => [
      kind,
      {
        entryCount: 0,
        pairedCount: 0,
        agreedCount: 0,
        disagreedCount: 0,
        partialCount: 0,
        unreviewedCount: 0,
        pairs: new Map(),
      },
    ]),
  );

  const overallPairs = new Map<
    string,
    {
      pairKey: string;
      categories: [Category, Category];
      byKind: Record<EntryKind, number>;
      samples: ConfusionSampleRef[];
    }
  >();

  let totalPaired = 0;
  let totalAgreed = 0;
  let totalDisagreed = 0;
  let totalPartial = 0;
  let totalUnreviewed = 0;

  const sortedEntries = [...entriesById.values()].sort((left, right) =>
    compareCodeUnits(left.id, right.id),
  );

  for (const entry of sortedEntries) {
    const bucket = kindBuckets.get(entry.kind)!;
    bucket.entryCount += 1;

    const r1 = reviewer1Answers.get(entry.id);
    const r2 = reviewer2Answers.get(entry.id);
    const c1 = r1 !== undefined && r1.category !== "" ? r1.category : undefined;
    const c2 = r2 !== undefined && r2.category !== "" ? r2.category : undefined;

    if (c1 !== undefined && c2 !== undefined) {
      bucket.pairedCount += 1;
      totalPaired += 1;
      if (c1 === c2) {
        bucket.agreedCount += 1;
        totalAgreed += 1;
      } else {
        bucket.disagreedCount += 1;
        totalDisagreed += 1;

        const categories = canonicalPair(c1, c2);
        const pairKey = JSON.stringify(categories);
        const sample: ConfusionSampleRef = {
          id: entry.id,
          name: entry.name,
          kind: entry.kind,
          reviewer1Category: c1,
          reviewer2Category: c2,
          reviewer1Reason: r1!.reason,
          reviewer2Reason: r2!.reason,
        };

        let kindPair = bucket.pairs.get(pairKey);
        if (kindPair === undefined) {
          kindPair = { pairKey, categories, samples: [] };
          bucket.pairs.set(pairKey, kindPair);
        }
        kindPair.samples.push(sample);

        let overall = overallPairs.get(pairKey);
        if (overall === undefined) {
          overall = {
            pairKey,
            categories,
            byKind: { skill: 0, tool: 0, belt: 0 },
            samples: [],
          };
          overallPairs.set(pairKey, overall);
        }
        overall.byKind[entry.kind] += 1;
        overall.samples.push({ ...sample });
      }
    } else if (c1 !== undefined || c2 !== undefined) {
      bucket.partialCount += 1;
      totalPartial += 1;
    } else {
      bucket.unreviewedCount += 1;
      totalUnreviewed += 1;
    }
  }

  const makeKindSummary = (kind: EntryKind): KindConfusionSummary => {
    const bucket = kindBuckets.get(kind)!;
    const disagreementPairs: KindConfusionPair[] = [...bucket.pairs.values()]
      .map((pair) => ({
        pairKey: pair.pairKey,
        categories: [...pair.categories] as [Category, Category],
        count: pair.samples.length,
        samples: [...pair.samples].sort(compareSamples),
      }))
      .sort(
        (left, right) =>
          right.count - left.count ||
          compareCodeUnits(left.pairKey, right.pairKey),
      );

    return {
      kind,
      entryCount: bucket.entryCount,
      pairedCount: bucket.pairedCount,
      agreedCount: bucket.agreedCount,
      disagreedCount: bucket.disagreedCount,
      partialCount: bucket.partialCount,
      unreviewedCount: bucket.unreviewedCount,
      agreementRate:
        bucket.pairedCount > 0 ? bucket.agreedCount / bucket.pairedCount : null,
      disagreementPairs,
    };
  };

  const byKind: Record<EntryKind, KindConfusionSummary> = {
    skill: makeKindSummary("skill"),
    tool: makeKindSummary("tool"),
    belt: makeKindSummary("belt"),
  };

  const pairs: CategoryConfusionPair[] = [...overallPairs.values()]
    .map((pair) => {
      const kinds = ENTRY_KINDS.filter((kind) => pair.byKind[kind] > 0);
      return {
        pairKey: pair.pairKey,
        categories: [...pair.categories] as [Category, Category],
        totalCount: pair.samples.length,
        byKind: { ...pair.byKind },
        kinds,
        recurringAcrossKinds: kinds.length > 1,
        samples: [...pair.samples].sort(compareSamples),
      };
    })
    .sort(
      (left, right) =>
        right.totalCount - left.totalCount ||
        compareCodeUnits(left.pairKey, right.pairKey),
    );

  const recurringPairs = pairs.filter((pair) => pair.recurringAcrossKinds);
  const singleKindPairs = pairs.filter((pair) => !pair.recurringAcrossKinds);

  return {
    totals: {
      entryCount: entriesById.size,
      pairedCount: totalPaired,
      agreedCount: totalAgreed,
      disagreedCount: totalDisagreed,
      partialCount: totalPartial,
      unreviewedCount: totalUnreviewed,
      agreementRate: totalPaired > 0 ? totalAgreed / totalPaired : null,
    },
    byKind,
    pairs,
    recurringPairs,
    singleKindPairs,
  };
}
