import { CATEGORIES, type Category } from "./index-entry.ts";
import type { CategoryReviewWorksheetPair } from "./category-review-worksheet.ts";
import { computeCategoryWorksheetId } from "./category-review-adjudication.ts";
import { reportCategoryReviewSourceAgreement } from "./category-review-source-agreement.ts";

export type CategoryReviewPairedOmission = {
  id: string;
  name: string;
  reviewer: "reviewer-1" | "reviewer-2";
  category: Category;
};

export type CategoryReviewPairedOmissionCategory = {
  category: Category;
  bothReviewersCount: number;
  oneReviewerCount: number;
  neitherReviewerCount: number;
  missingSecondJudgmentCount: number;
  listingsNeedingSecondJudgment: CategoryReviewPairedOmission[];
};

export type CategoryReviewPairedOmissionListing = {
  id: string;
  name: string;
  reviewer1Category: "" | Category;
  reviewer2Category: "" | Category;
  status: "both" | "one" | "neither";
};

export type CategoryReviewPairedOmissionReport = {
  categories: Category[];
  overall: {
    rowCount: number;
    pairedCount: number;
    agreedCount: number;
    disputedCount: number;
    reviewer1OnlyCount: number;
    reviewer2OnlyCount: number;
    unreviewedCount: number;
    missingJudgmentCount: number;
    agreementRate: number | null;
  };
  byCategory: CategoryReviewPairedOmissionCategory[];
  listings: CategoryReviewPairedOmissionListing[];
};

/**
 * Shows category-level label coverage and the entries where a category label
 * has no second judgment. Worksheet rows join by stable item ID; the existing
 * source-agreement report validates the pair, visible listing identity, and
 * entry coverage and supplies matching aggregate agreement totals.
 */
export function summarizeCategoryReviewPairedOmissions(
  worksheets: CategoryReviewWorksheetPair,
  entries: readonly unknown[],
): CategoryReviewPairedOmissionReport {
  computeCategoryWorksheetId(worksheets);
  const agreement = reportCategoryReviewSourceAgreement(worksheets, entries);
  const firstById = new Map(
    worksheets.reviewers.reviewer1.items.map((item) => [item.id, item]),
  );
  const secondById = new Map(
    worksheets.reviewers.reviewer2.items.map((item) => [item.id, item]),
  );
  const names = new Map(
    worksheets.reviewers.reviewer1.items.map((item) => [item.id, item.name]),
  );

  const byCategory = CATEGORIES.map((category) => {
    let bothReviewersCount = 0;
    let oneReviewerCount = 0;
    let neitherReviewerCount = 0;
    const listingsNeedingSecondJudgment: CategoryReviewPairedOmission[] = [];

    for (const id of [...firstById.keys()].sort(compareCodeUnits)) {
      const first = firstById.get(id)!.category;
      const second = secondById.get(id)!.category;
      const hasFirst = first === category;
      const hasSecond = second === category;
      if (hasFirst && hasSecond) {
        bothReviewersCount += 1;
      } else if (hasFirst || hasSecond) {
        oneReviewerCount += 1;
      } else {
        neitherReviewerCount += 1;
      }

      if (hasFirst && second === "") {
        listingsNeedingSecondJudgment.push({
          id,
          name: names.get(id)!,
          reviewer: "reviewer-1",
          category,
        });
      } else if (hasSecond && first === "") {
        listingsNeedingSecondJudgment.push({
          id,
          name: names.get(id)!,
          reviewer: "reviewer-2",
          category,
        });
      }
    }

    return {
      category,
      bothReviewersCount,
      oneReviewerCount,
      neitherReviewerCount,
      missingSecondJudgmentCount: listingsNeedingSecondJudgment.length,
      listingsNeedingSecondJudgment,
    };
  });

  const listings = [...firstById.keys()]
    .sort(compareCodeUnits)
    .map((id): CategoryReviewPairedOmissionListing => {
      const first = firstById.get(id)!;
      const second = secondById.get(id)!;
      const firstAnswered = first.category !== "";
      const secondAnswered = second.category !== "";
      return {
        id,
        name: first.name,
        reviewer1Category: first.category,
        reviewer2Category: second.category,
        status:
          firstAnswered && secondAnswered
            ? "both"
            : firstAnswered || secondAnswered
              ? "one"
              : "neither",
      };
    });

  return {
    categories: [...CATEGORIES],
    overall: {
      rowCount: agreement.overall.rowCount,
      pairedCount: agreement.overall.pairedCount,
      agreedCount: agreement.overall.agreedCount,
      disputedCount: agreement.overall.disputedCount,
      reviewer1OnlyCount: agreement.overall.reviewer1OnlyCount,
      reviewer2OnlyCount: agreement.overall.reviewer2OnlyCount,
      unreviewedCount: agreement.overall.unreviewedCount,
      missingJudgmentCount: agreement.overall.missingJudgmentCount,
      agreementRate: agreement.overall.agreementRate,
    },
    byCategory,
    listings,
  };
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
