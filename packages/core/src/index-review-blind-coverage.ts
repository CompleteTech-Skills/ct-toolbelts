import { CATEGORIES, checkIndexEntry, type Category } from "./index-entry.ts";
import type { CategoryReviewWorksheetPair } from "./category-review-worksheet.ts";
import { reportCategoryReviewSourceAgreement } from "./category-review-source-agreement.ts";

export type IndexReviewBlindCounts = {
  rowCount: number;
  bothAnswered: number;
  reviewer1Only: number;
  reviewer2Only: number;
  neitherAnswered: number;
  observedAgreements: number;
  observedDisagreements: number;
  /** Agreements / both answered, or null when no pair has two answers. */
  observedAgreementFraction: number | null;
  /** Maximum possible agreements / all rows if every pending row agrees. */
  agreementFractionIfPendingAgree: number | null;
  /** Minimum possible agreements / all rows if every pending row disagrees. */
  agreementFractionIfPendingDisagree: number | null;
};

export type IndexReviewBlindCategoryCounts = {
  category: Category;
  bothAnswered: number;
  reviewer1Only: number;
  reviewer2Only: number;
  neitherAnswered: number;
};

export type IndexReviewBlindSourceCoverage = {
  source: string;
  counts: IndexReviewBlindCounts;
  byCategory: IndexReviewBlindCategoryCounts[];
};

export type IndexReviewBlindCoverageReport = {
  categories: Category[];
  overall: IndexReviewBlindCounts;
  byCategory: IndexReviewBlindCategoryCounts[];
  bySource: IndexReviewBlindSourceCoverage[];
};

type MutableCounts = {
  rowCount: number;
  bothAnswered: number;
  reviewer1Only: number;
  reviewer2Only: number;
  neitherAnswered: number;
  observedAgreements: number;
  observedDisagreements: number;
};

type MutableCategoryCounts = {
  bothAnswered: number;
  reviewer1Only: number;
  reviewer2Only: number;
  neitherAnswered: number;
};

const compareCodeUnits = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function emptyCounts(): MutableCounts {
  return {
    rowCount: 0,
    bothAnswered: 0,
    reviewer1Only: 0,
    reviewer2Only: 0,
    neitherAnswered: 0,
    observedAgreements: 0,
    observedDisagreements: 0,
  };
}

function emptyCategoryCounts(): Map<Category, MutableCategoryCounts> {
  return new Map(
    CATEGORIES.map((category) => [
      category,
      {
        bothAnswered: 0,
        reviewer1Only: 0,
        reviewer2Only: 0,
        neitherAnswered: 0,
      },
    ]),
  );
}

function addRow(
  counts: MutableCounts,
  categoryCounts: Map<Category, MutableCategoryCounts>,
  reviewer1: "" | Category,
  reviewer2: "" | Category,
): void {
  counts.rowCount += 1;
  if (reviewer1 !== "" && reviewer2 !== "") {
    if (reviewer1 === reviewer2) counts.observedAgreements += 1;
    else counts.observedDisagreements += 1;
  }

  const r1Answered = reviewer1 !== "";
  const r2Answered = reviewer2 !== "";
  if (r1Answered && r2Answered) counts.bothAnswered += 1;
  else if (r1Answered) counts.reviewer1Only += 1;
  else if (r2Answered) counts.reviewer2Only += 1;
  else counts.neitherAnswered += 1;

  for (const category of CATEGORIES) {
    const r1Matches = reviewer1 === category;
    const r2Matches = reviewer2 === category;
    const bucket = categoryCounts.get(category)!;
    if (r1Matches && r2Matches) bucket.bothAnswered += 1;
    else if (r1Matches) bucket.reviewer1Only += 1;
    else if (r2Matches) bucket.reviewer2Only += 1;
    else bucket.neitherAnswered += 1;
  }
}

function finalizeCounts(counts: MutableCounts): IndexReviewBlindCounts {
  const pending =
    counts.reviewer1Only + counts.reviewer2Only + counts.neitherAnswered;
  return {
    ...counts,
    observedAgreementFraction:
      counts.bothAnswered === 0
        ? null
        : counts.observedAgreements / counts.bothAnswered,
    agreementFractionIfPendingAgree:
      counts.rowCount === 0
        ? null
        : (counts.observedAgreements + pending) / counts.rowCount,
    agreementFractionIfPendingDisagree:
      counts.rowCount === 0
        ? null
        : counts.observedAgreements / counts.rowCount,
  };
}

function finalizeCategoryCounts(
  counts: Map<Category, MutableCategoryCounts>,
): IndexReviewBlindCategoryCounts[] {
  return CATEGORIES.map((category) => ({ category, ...counts.get(category)! }));
}

/**
 * Summarize what two supplied blind category worksheets can support, by source
 * and category. Overall listings count once even when attributed to many
 * sources. Pending rows are bounded as all agreeing or all disagreeing; the
 * observed agreement fraction only uses rows answered by both reviewers.
 */
export function summarizeIndexReviewBlindCoverage(
  worksheets: CategoryReviewWorksheetPair,
  entries: readonly unknown[],
): IndexReviewBlindCoverageReport {
  // Keep the same strict worksheet and entry validation as the agreement report.
  reportCategoryReviewSourceAgreement(worksheets, entries);

  const entryById = new Map<string, { sources: string[] }>();
  for (const rawEntry of entries) {
    const entry = checkIndexEntry(rawEntry);
    entryById.set(entry.id, { sources: [...new Set(entry.sources.value)] });
  }
  const first = new Map(
    worksheets.reviewers.reviewer1.items.map((item) => [
      item.id,
      item.category,
    ]),
  );
  const second = new Map(
    worksheets.reviewers.reviewer2.items.map((item) => [
      item.id,
      item.category,
    ]),
  );
  const overall = emptyCounts();
  const overallCategories = emptyCategoryCounts();
  const sourceBuckets = new Map<
    string,
    { counts: MutableCounts; categories: Map<Category, MutableCategoryCounts> }
  >();

  for (const [id, entry] of entryById) {
    const reviewer1 = first.get(id)!;
    const reviewer2 = second.get(id)!;
    addRow(overall, overallCategories, reviewer1, reviewer2);
    for (const source of entry.sources) {
      let bucket = sourceBuckets.get(source);
      if (bucket === undefined) {
        bucket = { counts: emptyCounts(), categories: emptyCategoryCounts() };
        sourceBuckets.set(source, bucket);
      }
      addRow(bucket.counts, bucket.categories, reviewer1, reviewer2);
    }
  }

  return {
    categories: [...CATEGORIES],
    overall: finalizeCounts(overall),
    byCategory: finalizeCategoryCounts(overallCategories),
    bySource: [...sourceBuckets.keys()].sort(compareCodeUnits).map((source) => {
      const bucket = sourceBuckets.get(source)!;
      return {
        source,
        counts: finalizeCounts(bucket.counts),
        byCategory: finalizeCategoryCounts(bucket.categories),
      };
    }),
  };
}
