import type { Category } from "./index-entry.ts";
import {
  measureCategoryReviewRetest,
  type CategoryReviewRetestReport,
  type CategoryReviewRetestWorksheet,
} from "./category-review-retest.ts";
import {
  checkCategoryWorksheetRevision,
  type CategoryWorksheetRevisionReport,
} from "./category-worksheet-revision-check.ts";
import type {
  CategoryReviewItem,
  CategoryReviewWorksheet,
  CategoryReviewWorksheetPair,
} from "./category-review-worksheet.ts";

export type CategoryRetestWorksheetCounts = {
  rows: number;
  answered: number;
  unanswered: number;
  byCategory: Record<Category, number>;
};

export type CategoryRetestLabelReviewRow = {
  id: string;
  status: "comparable" | "needs-fresh-review";
  reasons: string[];
  original: {
    reviewer1: Category | "" | null;
    reviewer2: Category | "" | null;
  };
  revised: {
    reviewer1: Category | "" | null;
    reviewer2: Category | "" | null;
  };
};

export type CategoryRetestEditedListingsReport = {
  revision: CategoryWorksheetRevisionReport;
  retests: {
    reviewer1: CategoryReviewRetestReport;
    reviewer2: CategoryReviewRetestReport;
  };
  labelReview: CategoryRetestLabelReviewRow[];
  worksheetCounts: {
    originalReviewer1: CategoryRetestWorksheetCounts;
    originalReviewer2: CategoryRetestWorksheetCounts;
    revisedReviewer1: CategoryRetestWorksheetCounts;
    revisedReviewer2: CategoryRetestWorksheetCounts;
  };
};

function countWorksheet(
  sheet: CategoryReviewWorksheet,
): CategoryRetestWorksheetCounts {
  const byCategory = Object.fromEntries(
    sheet.categories.map((category) => [category, 0]),
  ) as Record<Category, number>;
  let answered = 0;
  for (const item of sheet.items) {
    if (item.category === "") continue;
    answered += 1;
    byCategory[item.category] += 1;
  }
  return {
    rows: sheet.items.length,
    answered,
    unanswered: sheet.items.length - answered,
    byCategory,
  };
}

function toRetestWorksheet(
  source: CategoryReviewWorksheet,
  ids: ReadonlySet<string>,
): CategoryReviewRetestWorksheet {
  return {
    reviewer: source.reviewer,
    categories: source.categories,
    items: source.items
      .filter((item) => ids.has(item.id))
      .map((item) => ({
        id: item.id,
        name: item.name,
        ...(item.description === undefined
          ? {}
          : { description: item.description }),
        category: item.category,
        reason: item.reason,
      })),
  };
}

function byId(
  items: readonly CategoryReviewItem[],
): Map<string, CategoryReviewItem> {
  return new Map(items.map((item) => [item.id, item]));
}

/** Screens worksheet revisions before measuring within-reviewer answer changes. */
export function checkCategoryRetestEditedListings(
  original: CategoryReviewWorksheetPair,
  revised: CategoryReviewWorksheetPair,
): CategoryRetestEditedListingsReport {
  const revision = checkCategoryWorksheetRevision(original, revised);
  const comparableIds = new Set(revision.unchangedPairs.map(({ id }) => id));
  const retest = (reviewer: "reviewer1" | "reviewer2") =>
    measureCategoryReviewRetest(
      toRetestWorksheet(original.reviewers[reviewer], comparableIds),
      toRetestWorksheet(revised.reviewers[reviewer], comparableIds),
    );

  const originalRows = [
    byId(original.reviewers.reviewer1.items),
    byId(original.reviewers.reviewer2.items),
  ];
  const revisedRows = [
    byId(revised.reviewers.reviewer1.items),
    byId(revised.reviewers.reviewer2.items),
  ];
  const reasonsById = new Map(
    revision.needsFreshReview.map(({ id, reasons }) => [id, reasons]),
  );
  const ids = [
    ...new Set([
      ...originalRows.flatMap((rows) => [...rows.keys()]),
      ...revisedRows.flatMap((rows) => [...rows.keys()]),
    ]),
  ].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  const labelReview = ids.map((id): CategoryRetestLabelReviewRow => {
    const reasons = reasonsById.get(id) ?? [];
    return {
      id,
      status: reasons.length === 0 ? "comparable" : "needs-fresh-review",
      reasons: [...reasons],
      original: {
        reviewer1: originalRows[0].get(id)?.category ?? null,
        reviewer2: originalRows[1].get(id)?.category ?? null,
      },
      revised: {
        reviewer1: revisedRows[0].get(id)?.category ?? null,
        reviewer2: revisedRows[1].get(id)?.category ?? null,
      },
    };
  });

  return {
    revision,
    retests: { reviewer1: retest("reviewer1"), reviewer2: retest("reviewer2") },
    labelReview,
    worksheetCounts: {
      originalReviewer1: countWorksheet(original.reviewers.reviewer1),
      originalReviewer2: countWorksheet(original.reviewers.reviewer2),
      revisedReviewer1: countWorksheet(revised.reviewers.reviewer1),
      revisedReviewer2: countWorksheet(revised.reviewers.reviewer2),
    },
  };
}
