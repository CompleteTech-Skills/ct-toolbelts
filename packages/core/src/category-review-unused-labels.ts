import { CATEGORIES, type Category } from "./index-entry.ts";

export type UnusedLabelCoverageStatus =
  | "both-same-listing"
  | "both-separately"
  | "reviewer-1-only"
  | "reviewer-2-only"
  | "unused";

export type CategoryLabelCoverage = {
  category: Category;
  status: UnusedLabelCoverageStatus;
  /** Complete pairs where both reviewers chose this category on the same listing. */
  pairedAgreedIds: string[];
  /** Complete pairs where reviewer 1 chose this category and reviewer 2 chose another. */
  pairedReviewer1DisagreementIds: string[];
  /** Complete pairs where reviewer 2 chose this category and reviewer 1 chose another. */
  pairedReviewer2DisagreementIds: string[];
  /** All complete-pair listing IDs where reviewers disagreed involving this category. */
  disagreementIds: string[];
  /** Incomplete rows kept separate from paired status and disagreement counts. */
  incomplete: {
    reviewer1OnlyIds: string[];
    reviewer2OnlyIds: string[];
  };
  counts: {
    pairedAgreed: number;
    pairedReviewer1Disagreed: number;
    pairedReviewer2Disagreed: number;
    reviewer1PairedTotal: number;
    reviewer2PairedTotal: number;
    incompleteReviewer1Only: number;
    incompleteReviewer2Only: number;
  };
};

export type CategoryDisagreementRecord = {
  id: string;
  reviewer1Category: Category;
  reviewer2Category: Category;
};

export type CategoryReviewUnusedLabelsReport = {
  categories: readonly Category[];
  listingCount: number;
  completePairCount: number;
  incomplete: {
    reviewer1OnlyIds: string[];
    reviewer2OnlyIds: string[];
    neitherIds: string[];
    totalCount: number;
  };
  explicitOther: {
    reviewer1Ids: string[];
    reviewer2Ids: string[];
    bothIds: string[];
  };
  unanswered: {
    reviewer1Ids: string[];
    reviewer2Ids: string[];
  };
  byStatus: {
    bothSameListing: Category[];
    bothSeparately: Category[];
    reviewer1Only: Category[];
    reviewer2Only: Category[];
    unused: Category[];
  };
  byCategory: CategoryLabelCoverage[];
  disagreements: CategoryDisagreementRecord[];
};

const categorySet: ReadonlySet<string> = new Set(CATEGORIES);

const compareCodeUnits = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function parseWorksheetItems(
  value: unknown,
  reviewer: "reviewer-1" | "reviewer-2",
  field: string,
): Map<string, Category | ""> {
  if (!isPlainObject(value)) {
    throw new TypeError(`${field} must be a plain object`);
  }
  if (value.reviewer !== reviewer || !Array.isArray(value.items)) {
    throw new TypeError(`${field} is not a valid ${reviewer} worksheet`);
  }
  const items = new Map<string, Category | "">();
  for (let index = 0; index < value.items.length; index += 1) {
    if (!Object.hasOwn(value.items, index)) {
      throw new TypeError(`${field}.items[${index}] is missing`);
    }
    const item = value.items[index];
    if (!isPlainObject(item)) {
      throw new TypeError(`${field}.items[${index}] must be a plain object`);
    }
    if (typeof item.id !== "string" || item.id.trim() === "") {
      throw new TypeError(
        `${field}.items[${index}].id must be a non-empty string`,
      );
    }
    if (
      typeof item.category !== "string" ||
      (item.category !== "" && !categorySet.has(item.category))
    ) {
      throw new TypeError(
        `${field}.items[${index}].category must be empty or a valid category`,
      );
    }
    if (items.has(item.id)) {
      throw new TypeError(`${field} has duplicate listing ID ${item.id}`);
    }
    items.set(item.id, item.category as Category | "");
  }
  return items;
}

type CategoryAccumulator = {
  pairedAgreedIds: string[];
  pairedReviewer1DisagreementIds: string[];
  pairedReviewer2DisagreementIds: string[];
  incompleteReviewer1OnlyIds: string[];
  incompleteReviewer2OnlyIds: string[];
};

function createAccumulator(): CategoryAccumulator {
  return {
    pairedAgreedIds: [],
    pairedReviewer1DisagreementIds: [],
    pairedReviewer2DisagreementIds: [],
    incompleteReviewer1OnlyIds: [],
    incompleteReviewer2OnlyIds: [],
  };
}

/**
 * Reports coverage across the fixed CATEGORIES list for a pair of
 * independent category-review worksheets, keeping absent categories visible,
 * incomplete pairs separate, explicit "other" distinct from unanswered rows,
 * and listing IDs attached to every disagreement.
 */
export function analyzeCategoryReviewUnusedLabels(
  worksheets: unknown,
): CategoryReviewUnusedLabelsReport {
  if (!isPlainObject(worksheets)) {
    throw new TypeError("worksheets must be a plain object");
  }
  if (!isPlainObject(worksheets.reviewers)) {
    throw new TypeError("worksheets.reviewers must be a plain object");
  }

  const first = parseWorksheetItems(
    worksheets.reviewers.reviewer1,
    "reviewer-1",
    "reviewers.reviewer1",
  );
  const second = parseWorksheetItems(
    worksheets.reviewers.reviewer2,
    "reviewer-2",
    "reviewers.reviewer2",
  );

  const ids = [...new Set([...first.keys(), ...second.keys()])].sort(
    compareCodeUnits,
  );
  const accumulators = new Map<Category, CategoryAccumulator>(
    CATEGORIES.map((category) => [category, createAccumulator()]),
  );

  const reviewer1OnlyIds: string[] = [];
  const reviewer2OnlyIds: string[] = [];
  const neitherIds: string[] = [];
  const explicitOtherReviewer1Ids: string[] = [];
  const explicitOtherReviewer2Ids: string[] = [];
  const explicitOtherBothIds: string[] = [];
  const unansweredReviewer1Ids: string[] = [];
  const unansweredReviewer2Ids: string[] = [];
  const disagreements: CategoryDisagreementRecord[] = [];
  let completePairCount = 0;

  for (const id of ids) {
    const a = first.get(id) ?? "";
    const b = second.get(id) ?? "";

    if (a === "") unansweredReviewer1Ids.push(id);
    if (b === "") unansweredReviewer2Ids.push(id);
    if (a === "other") explicitOtherReviewer1Ids.push(id);
    if (b === "other") explicitOtherReviewer2Ids.push(id);
    if (a === "other" && b === "other") explicitOtherBothIds.push(id);

    if (a === "" && b === "") {
      neitherIds.push(id);
      continue;
    }
    if (b === "") {
      reviewer1OnlyIds.push(id);
      accumulators.get(a as Category)!.incompleteReviewer1OnlyIds.push(id);
      continue;
    }
    if (a === "") {
      reviewer2OnlyIds.push(id);
      accumulators.get(b)!.incompleteReviewer2OnlyIds.push(id);
      continue;
    }

    completePairCount += 1;
    if (a === b) {
      accumulators.get(a)!.pairedAgreedIds.push(id);
      continue;
    }

    accumulators.get(a)!.pairedReviewer1DisagreementIds.push(id);
    accumulators.get(b)!.pairedReviewer2DisagreementIds.push(id);
    disagreements.push({
      id,
      reviewer1Category: a,
      reviewer2Category: b,
    });
  }

  const byStatus: CategoryReviewUnusedLabelsReport["byStatus"] = {
    bothSameListing: [],
    bothSeparately: [],
    reviewer1Only: [],
    reviewer2Only: [],
    unused: [],
  };

  const byCategory: CategoryLabelCoverage[] = CATEGORIES.map((category) => {
    const acc = accumulators.get(category)!;
    const pairedAgreed = acc.pairedAgreedIds.length;
    const pairedReviewer1Disagreed = acc.pairedReviewer1DisagreementIds.length;
    const pairedReviewer2Disagreed = acc.pairedReviewer2DisagreementIds.length;
    const reviewer1PairedTotal = pairedAgreed + pairedReviewer1Disagreed;
    const reviewer2PairedTotal = pairedAgreed + pairedReviewer2Disagreed;

    let status: UnusedLabelCoverageStatus;
    if (pairedAgreed > 0) {
      status = "both-same-listing";
      byStatus.bothSameListing.push(category);
    } else if (reviewer1PairedTotal > 0 && reviewer2PairedTotal > 0) {
      status = "both-separately";
      byStatus.bothSeparately.push(category);
    } else if (reviewer1PairedTotal > 0) {
      status = "reviewer-1-only";
      byStatus.reviewer1Only.push(category);
    } else if (reviewer2PairedTotal > 0) {
      status = "reviewer-2-only";
      byStatus.reviewer2Only.push(category);
    } else {
      status = "unused";
      byStatus.unused.push(category);
    }

    const disagreementIds = [
      ...new Set([
        ...acc.pairedReviewer1DisagreementIds,
        ...acc.pairedReviewer2DisagreementIds,
      ]),
    ].sort(compareCodeUnits);

    return {
      category,
      status,
      pairedAgreedIds: acc.pairedAgreedIds,
      pairedReviewer1DisagreementIds: acc.pairedReviewer1DisagreementIds,
      pairedReviewer2DisagreementIds: acc.pairedReviewer2DisagreementIds,
      disagreementIds,
      incomplete: {
        reviewer1OnlyIds: acc.incompleteReviewer1OnlyIds,
        reviewer2OnlyIds: acc.incompleteReviewer2OnlyIds,
      },
      counts: {
        pairedAgreed,
        pairedReviewer1Disagreed,
        pairedReviewer2Disagreed,
        reviewer1PairedTotal,
        reviewer2PairedTotal,
        incompleteReviewer1Only: acc.incompleteReviewer1OnlyIds.length,
        incompleteReviewer2Only: acc.incompleteReviewer2OnlyIds.length,
      },
    };
  });

  return {
    categories: [...CATEGORIES],
    listingCount: ids.length,
    completePairCount,
    incomplete: {
      reviewer1OnlyIds,
      reviewer2OnlyIds,
      neitherIds,
      totalCount:
        reviewer1OnlyIds.length + reviewer2OnlyIds.length + neitherIds.length,
    },
    explicitOther: {
      reviewer1Ids: explicitOtherReviewer1Ids,
      reviewer2Ids: explicitOtherReviewer2Ids,
      bothIds: explicitOtherBothIds,
    },
    unanswered: {
      reviewer1Ids: unansweredReviewer1Ids,
      reviewer2Ids: unansweredReviewer2Ids,
    },
    byStatus,
    byCategory,
    disagreements,
  };
}
