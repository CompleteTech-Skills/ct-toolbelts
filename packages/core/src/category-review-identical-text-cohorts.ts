import { CATEGORIES, type Category } from "./index-entry.ts";
import type {
  CategoryReviewItem,
  CategoryReviewWorksheetPair,
} from "./category-review-worksheet.ts";

export type CohortReviewerAnswer = {
  category: "" | Category;
  reason: string;
};

export type CohortRowStatus = "agreed" | "disputed" | "partial" | "unreviewed";

export type CohortRowEntry = {
  id: string;
  status: CohortRowStatus;
  reviewer1: CohortReviewerAnswer;
  reviewer2: CohortReviewerAnswer;
};

export type CohortChoiceCount = {
  category: Category;
  count: number;
  ids: string[];
};

export type CohortReviewerConsistency = {
  distinctChoices: Category[];
  unfilledIds: string[];
  hasConflict: boolean;
  choiceCounts: CohortChoiceCount[];
};

export type CohortOutcome = "no-paired" | "agreed" | "disputed" | "tied";

export type CohortCounts = {
  rowCount: number;
  pairedCount: number;
  agreedCount: number;
  disputedCount: number;
  agreementRate: number | null;
  incompleteCount: number;
  partialCount: number;
  unreviewedCount: number;
  reviewer1OnlyCount: number;
  reviewer2OnlyCount: number;
  bothOtherCount: number;
  explicitOtherCount: number;
  missingJudgmentCount: number;
};

export type IdenticalTextCohort = CohortCounts & {
  cohortId: string;
  name: string;
  hasDescription: boolean;
  description?: string;
  repeated: boolean;
  outcome: CohortOutcome;
  shareOfPairedRows: number | null;
  ids: string[];
  rows: CohortRowEntry[];
  inconsistency: {
    reviewer1: CohortReviewerConsistency;
    reviewer2: CohortReviewerConsistency;
    hasSameReviewerConflict: boolean;
  };
};

export type IdenticalTextOverallCounts = CohortCounts & {
  cohortCount: number;
  repeatedCohortCount: number;
  repeatedRowCount: number;
};

export type CohortLevelSummary = {
  evaluatedCohortCount: number;
  agreedCohortCount: number;
  disputedCohortCount: number;
  tiedCohortCount: number;
  unanimousAgreedCohortCount: number;
  unanimousDisputedCohortCount: number;
  mixedCohortCount: number;
  macroAgreementRate: number | null;
  agreementRateDelta: number | null;
};

export type SameReviewerConflictSummary = {
  cohortId: string;
  name: string;
  hasDescription: boolean;
  description?: string;
  rowCount: number;
  reviewer1: CohortReviewerConsistency;
  reviewer2: CohortReviewerConsistency;
};

export type CohortReconciliation = {
  cohortRowCountSum: number;
  cohortPairedCountSum: number;
  cohortAgreedCountSum: number;
  cohortDisputedCountSum: number;
  cohortIncompleteCountSum: number;
  cohortPartialCountSum: number;
  cohortUnreviewedCountSum: number;
  allReconciled: boolean;
};

export type CategoryReviewIdenticalTextCohortsReport = {
  categories: Category[];
  overall: IdenticalTextOverallCounts;
  singleRowCohorts: CohortCounts;
  repeatedCohorts: CohortCounts;
  cohortLevel: CohortLevelSummary;
  cohorts: IdenticalTextCohort[];
  sameReviewerConflicts: SameReviewerConflictSummary[];
  reconciliation: CohortReconciliation;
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
): Map<string, CategoryReviewItem> {
  const record = requirePlainObject(value, field);
  exactKeys(record, ["reviewer", "categories", "items"], field);

  if (record.reviewer !== expectedReviewer) {
    throw new TypeError(`${field}.reviewer must be "${expectedReviewer}"`);
  }

  requireCategoriesList(record.categories, `${field}.categories`);

  if (!Array.isArray(record.items)) {
    throw new TypeError(`${field}.items must be an array`);
  }

  const byId = new Map<string, CategoryReviewItem>();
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
    byId.set(item.id, item);
  }

  if (duplicates.size > 0) {
    const ids = [...duplicates].sort(compareCodeUnits).join(", ");
    throw new TypeError(`${field}.items has duplicate IDs: ${ids}`);
  }

  return byId;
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
  bothOtherCount: number;
  explicitOtherCount: number;
  missingJudgmentCount: number;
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
    bothOtherCount: 0,
    explicitOtherCount: 0,
    missingJudgmentCount: 0,
  };
}

function finalizeCounts(counts: MutableCounts): CohortCounts {
  return {
    ...counts,
    agreementRate:
      counts.pairedCount === 0 ? null : counts.agreedCount / counts.pairedCount,
  };
}

function recordRow(
  counts: MutableCounts,
  status: CohortRowStatus,
  r1Category: "" | Category,
  r2Category: "" | Category,
): void {
  counts.rowCount += 1;

  if (r1Category === "other" && r2Category === "other") {
    counts.bothOtherCount += 1;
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

function buildReviewerConsistency(
  rows: readonly CohortRowEntry[],
  pick: (row: CohortRowEntry) => CohortReviewerAnswer,
): CohortReviewerConsistency {
  const byCategory = new Map<Category, string[]>();
  const unfilledIds: string[] = [];

  for (const row of rows) {
    const category = pick(row).category;
    if (category === "") {
      unfilledIds.push(row.id);
      continue;
    }
    let ids = byCategory.get(category);
    if (ids === undefined) {
      ids = [];
      byCategory.set(category, ids);
    }
    ids.push(row.id);
  }

  const distinctChoices = [...byCategory.keys()].sort(compareCodeUnits);
  const choiceCounts: CohortChoiceCount[] = distinctChoices.map((category) => {
    const ids = byCategory.get(category)!;
    return {
      category,
      count: ids.length,
      ids,
    };
  });

  return {
    distinctChoices,
    unfilledIds,
    hasConflict: distinctChoices.length > 1,
    choiceCounts,
  };
}

function cohortOutcome(counts: CohortCounts): CohortOutcome {
  if (counts.pairedCount === 0) return "no-paired";
  if (counts.agreedCount > counts.disputedCount) return "agreed";
  if (counts.disputedCount > counts.agreedCount) return "disputed";
  return "tied";
}

type CohortAccumulator = {
  name: string;
  hasDescription: boolean;
  description?: string;
  counts: MutableCounts;
  rows: CohortRowEntry[];
};

/**
 * Checks whether repeated identical listing text skews a two-reviewer
 * category agreement result. Groups worksheet rows strictly by exact visible
 * `name` and presence/value of `description` (never trimming or collapsing
 * missing descriptions with empty strings), preserves listing IDs, flags where
 * the same reviewer made different choices inside a cohort, keeps unfilled
 * `""` judgments separate from explicit `"other"`, and reconciles cohort row
 * counts with overall row-level agreement counts.
 *
 * Pure and offline: makes no claim about real reviewer behavior.
 */
export function reportCategoryReviewIdenticalTextCohorts(
  worksheets: CategoryReviewWorksheetPair,
): CategoryReviewIdenticalTextCohortsReport {
  const pair = requirePlainObject(worksheets, "worksheets");
  exactKeys(pair, ["categories", "reviewers"], "worksheets");
  requireCategoriesList(pair.categories, "worksheets.categories");

  const reviewers = requirePlainObject(pair.reviewers, "worksheets.reviewers");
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

  const missingInR2 = [...reviewer1.keys()]
    .filter((id) => !reviewer2.has(id))
    .sort(compareCodeUnits);
  if (missingInR2.length > 0) {
    throw new TypeError(
      `worksheets.reviewers.reviewer2 is missing IDs: ${missingInR2.join(", ")}`,
    );
  }

  const missingInR1 = [...reviewer2.keys()]
    .filter((id) => !reviewer1.has(id))
    .sort(compareCodeUnits);
  if (missingInR1.length > 0) {
    throw new TypeError(
      `worksheets.reviewers.reviewer1 is missing IDs: ${missingInR1.join(", ")}`,
    );
  }

  const sortedIds = [...reviewer1.keys()].sort(compareCodeUnits);
  const overallMutable = createMutableCounts();
  const groupMap = new Map<string, CohortAccumulator>();

  for (const id of sortedIds) {
    const left = reviewer1.get(id)!;
    const right = reviewer2.get(id)!;

    const leftHasDescription = Object.hasOwn(left, "description");
    const rightHasDescription = Object.hasOwn(right, "description");
    if (
      left.name !== right.name ||
      leftHasDescription !== rightHasDescription ||
      left.description !== right.description
    ) {
      throw new TypeError(
        `visible text mismatch between reviewers for listing ID ${id}`,
      );
    }

    const r1Category = left.category;
    const r2Category = right.category;
    let status: CohortRowStatus;
    if (r1Category !== "" && r2Category !== "") {
      status = r1Category === r2Category ? "agreed" : "disputed";
    } else if (r1Category !== "" || r2Category !== "") {
      status = "partial";
    } else {
      status = "unreviewed";
    }

    recordRow(overallMutable, status, r1Category, r2Category);

    const groupKey = JSON.stringify([
      left.name,
      leftHasDescription,
      leftHasDescription ? left.description! : null,
    ]);
    let accumulator = groupMap.get(groupKey);
    if (accumulator === undefined) {
      accumulator = {
        name: left.name,
        hasDescription: leftHasDescription,
        counts: createMutableCounts(),
        rows: [],
      };
      if (leftHasDescription) {
        accumulator.description = left.description!;
      }
      groupMap.set(groupKey, accumulator);
    }

    recordRow(accumulator.counts, status, r1Category, r2Category);
    accumulator.rows.push({
      id,
      status,
      reviewer1: { category: r1Category, reason: left.reason },
      reviewer2: { category: r2Category, reason: right.reason },
    });
  }

  const sortedAccumulators = [...groupMap.values()].sort((left, right) => {
    const nameDiff = compareCodeUnits(left.name, right.name);
    if (nameDiff !== 0) return nameDiff;
    if (left.hasDescription !== right.hasDescription) {
      return left.hasDescription ? 1 : -1;
    }
    return compareCodeUnits(left.description ?? "", right.description ?? "");
  });

  const overallCounts = finalizeCounts(overallMutable);
  const singleMutable = createMutableCounts();
  const repeatedMutable = createMutableCounts();
  const cohorts: IdenticalTextCohort[] = [];
  const sameReviewerConflicts: SameReviewerConflictSummary[] = [];

  let repeatedCohortCount = 0;
  let repeatedRowCount = 0;
  let evaluatedCohortCount = 0;
  let agreedCohortCount = 0;
  let disputedCohortCount = 0;
  let tiedCohortCount = 0;
  let unanimousAgreedCohortCount = 0;
  let unanimousDisputedCohortCount = 0;
  let mixedCohortCount = 0;
  let macroRateSum = 0;

  let cohortRowCountSum = 0;
  let cohortPairedCountSum = 0;
  let cohortAgreedCountSum = 0;
  let cohortDisputedCountSum = 0;
  let cohortIncompleteCountSum = 0;
  let cohortPartialCountSum = 0;
  let cohortUnreviewedCountSum = 0;

  for (let index = 0; index < sortedAccumulators.length; index += 1) {
    const acc = sortedAccumulators[index]!;
    const cohortId = `cohort-${index + 1}`;
    const counts = finalizeCounts(acc.counts);
    const repeated = counts.rowCount > 1;
    const outcome = cohortOutcome(counts);

    const targetMutable = repeated ? repeatedMutable : singleMutable;
    for (const row of acc.rows) {
      recordRow(
        targetMutable,
        row.status,
        row.reviewer1.category,
        row.reviewer2.category,
      );
    }

    if (repeated) {
      repeatedCohortCount += 1;
      repeatedRowCount += counts.rowCount;
    }

    if (counts.pairedCount > 0) {
      evaluatedCohortCount += 1;
      macroRateSum += counts.agreementRate!;
      if (outcome === "agreed") agreedCohortCount += 1;
      else if (outcome === "disputed") disputedCohortCount += 1;
      else if (outcome === "tied") tiedCohortCount += 1;

      if (counts.agreedCount === counts.pairedCount) {
        unanimousAgreedCohortCount += 1;
      } else if (counts.disputedCount === counts.pairedCount) {
        unanimousDisputedCohortCount += 1;
      } else {
        mixedCohortCount += 1;
      }
    }

    cohortRowCountSum += counts.rowCount;
    cohortPairedCountSum += counts.pairedCount;
    cohortAgreedCountSum += counts.agreedCount;
    cohortDisputedCountSum += counts.disputedCount;
    cohortIncompleteCountSum += counts.incompleteCount;
    cohortPartialCountSum += counts.partialCount;
    cohortUnreviewedCountSum += counts.unreviewedCount;

    const r1Consistency = buildReviewerConsistency(
      acc.rows,
      (row) => row.reviewer1,
    );
    const r2Consistency = buildReviewerConsistency(
      acc.rows,
      (row) => row.reviewer2,
    );
    const hasSameReviewerConflict =
      r1Consistency.hasConflict || r2Consistency.hasConflict;

    const cohort: IdenticalTextCohort = {
      cohortId,
      name: acc.name,
      hasDescription: acc.hasDescription,
      repeated,
      outcome,
      ...counts,
      shareOfPairedRows:
        overallCounts.pairedCount === 0
          ? null
          : counts.pairedCount / overallCounts.pairedCount,
      ids: acc.rows.map((row) => row.id),
      rows: acc.rows,
      inconsistency: {
        reviewer1: r1Consistency,
        reviewer2: r2Consistency,
        hasSameReviewerConflict,
      },
    };
    if (acc.hasDescription) {
      cohort.description = acc.description!;
    }
    cohorts.push(cohort);

    if (hasSameReviewerConflict) {
      const conflictSummary: SameReviewerConflictSummary = {
        cohortId,
        name: acc.name,
        hasDescription: acc.hasDescription,
        rowCount: counts.rowCount,
        reviewer1: r1Consistency,
        reviewer2: r2Consistency,
      };
      if (acc.hasDescription) {
        conflictSummary.description = acc.description!;
      }
      sameReviewerConflicts.push(conflictSummary);
    }
  }

  const macroAgreementRate =
    evaluatedCohortCount === 0 ? null : macroRateSum / evaluatedCohortCount;
  const agreementRateDelta =
    overallCounts.agreementRate === null || macroAgreementRate === null
      ? null
      : overallCounts.agreementRate - macroAgreementRate;

  const reconciliation: CohortReconciliation = {
    cohortRowCountSum,
    cohortPairedCountSum,
    cohortAgreedCountSum,
    cohortDisputedCountSum,
    cohortIncompleteCountSum,
    cohortPartialCountSum,
    cohortUnreviewedCountSum,
    allReconciled:
      cohortRowCountSum === overallCounts.rowCount &&
      cohortPairedCountSum === overallCounts.pairedCount &&
      cohortAgreedCountSum === overallCounts.agreedCount &&
      cohortDisputedCountSum === overallCounts.disputedCount &&
      cohortIncompleteCountSum === overallCounts.incompleteCount &&
      cohortPartialCountSum === overallCounts.partialCount &&
      cohortUnreviewedCountSum === overallCounts.unreviewedCount,
  };

  return {
    categories: [...CATEGORIES],
    overall: {
      ...overallCounts,
      cohortCount: cohorts.length,
      repeatedCohortCount,
      repeatedRowCount,
    },
    singleRowCohorts: finalizeCounts(singleMutable),
    repeatedCohorts: finalizeCounts(repeatedMutable),
    cohortLevel: {
      evaluatedCohortCount,
      agreedCohortCount,
      disputedCohortCount,
      tiedCohortCount,
      unanimousAgreedCohortCount,
      unanimousDisputedCohortCount,
      mixedCohortCount,
      macroAgreementRate,
      agreementRateDelta,
    },
    cohorts,
    sameReviewerConflicts,
    reconciliation,
  };
}
