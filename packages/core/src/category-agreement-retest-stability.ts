import type { Category } from "./index-entry.ts";
import {
  measureCategoryReviewRetest,
  type CategoryReviewRetestWorksheet,
  type RetestEvidenceField,
} from "./category-review-retest.ts";

export type AgreementRetestStatus =
  | "stable-agreement"
  | "agreement-on-different-category"
  | "new-disagreement"
  | "resolved-disagreement"
  | "persistent-disagreement"
  | "unanswered"
  | "changed-evidence"
  | "missing-listing";

export type AgreementRetestTransition = {
  id: string;
  status: AgreementRetestStatus;
  firstReviewerFirstCategory: "" | Category;
  firstReviewerSecondCategory: "" | Category;
  secondReviewerFirstCategory: "" | Category;
  secondReviewerSecondCategory: "" | Category;
  changedFields: RetestEvidenceField[];
};

export type CategoryAgreementRetestStabilityReport = {
  scope: "inter-reviewer-retest-stability";
  reviewers: [string, string];
  counts: {
    totalUniqueListings: number;
    comparableAnsweredPairs: number;
    stableAgreement: number;
    agreementOnDifferentCategory: number;
    newDisagreement: number;
    resolvedDisagreement: number;
    persistentDisagreement: number;
    unansweredRows: number;
    changedListings: number;
    missingListings: number;
  };
  agreement: {
    initiallyAgreedListings: number;
    stillAgreedListings: number;
    /** `stillAgreedListings / initiallyAgreedListings`, or null when none initially agreed. */
    rate: number | null;
  };
  transitions: AgreementRetestTransition[];
  unanswered: string[];
  changedListings: Array<{ id: string; changedFields: RetestEvidenceField[] }>;
  missingListings: string[];
};

type WorksheetRow = CategoryReviewRetestWorksheet["items"][number];

const compareCodeUnits = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

/**
 * Measures agreement stability across two reviewers' initial and repeat
 * worksheets. Each reviewer pair is validated by the existing single-reviewer
 * retest measure. Listings are matched by ID and count only when their name
 * and description are unchanged across all four worksheets and all answers
 * are present.
 */
export function measureCategoryAgreementRetestStability(
  firstReviewerFirst: CategoryReviewRetestWorksheet,
  firstReviewerSecond: CategoryReviewRetestWorksheet,
  secondReviewerFirst: CategoryReviewRetestWorksheet,
  secondReviewerSecond: CategoryReviewRetestWorksheet,
): CategoryAgreementRetestStabilityReport {
  measureCategoryReviewRetest(firstReviewerFirst, firstReviewerSecond);
  measureCategoryReviewRetest(secondReviewerFirst, secondReviewerSecond);

  const reviewerSheets = [
    { first: firstReviewerFirst, second: firstReviewerSecond },
    { first: secondReviewerFirst, second: secondReviewerSecond },
  ].sort((a, b) => compareCodeUnits(a.first.reviewer, b.first.reviewer));
  const [left, right] = reviewerSheets;
  if (left.first.reviewer === right.first.reviewer) {
    throw new TypeError(
      "paired worksheets must identify two distinct reviewers",
    );
  }

  const allSheets = [left.first, left.second, right.first, right.second];
  const bySheet = allSheets.map(
    (sheet) => new Map(sheet.items.map((row) => [row.id, row])),
  );
  const ids = [...new Set(bySheet.flatMap((rows) => [...rows.keys()]))].sort(
    compareCodeUnits,
  );
  const transitions: AgreementRetestTransition[] = [];
  const unanswered: string[] = [];
  const changedListings: Array<{
    id: string;
    changedFields: RetestEvidenceField[];
  }> = [];
  const missingListings: string[] = [];
  const counts = {
    totalUniqueListings: ids.length,
    comparableAnsweredPairs: 0,
    stableAgreement: 0,
    agreementOnDifferentCategory: 0,
    newDisagreement: 0,
    resolvedDisagreement: 0,
    persistentDisagreement: 0,
    unansweredRows: 0,
    changedListings: 0,
    missingListings: 0,
  };
  let initiallyAgreedListings = 0;
  let stillAgreedListings = 0;

  for (const id of ids) {
    const rows = bySheet.map((sheet) => sheet.get(id));
    const [a0, a1, b0, b1] = rows;
    const categories = rows.map((row) => row?.category ?? "");
    const [
      firstReviewerFirstCategory,
      firstReviewerSecondCategory,
      secondReviewerFirstCategory,
      secondReviewerSecondCategory,
    ] = categories;
    const changedFields: RetestEvidenceField[] = [];
    const present = rows.filter(
      (row): row is WorksheetRow => row !== undefined,
    );
    if (present.length !== 4) {
      counts.missingListings += 1;
      missingListings.push(id);
      transitions.push({
        id,
        status: "missing-listing",
        firstReviewerFirstCategory,
        firstReviewerSecondCategory,
        secondReviewerFirstCategory,
        secondReviewerSecondCategory,
        changedFields,
      });
      continue;
    }
    if (present.some((row) => row.name !== present[0].name))
      changedFields.push("name");
    if (present.some((row) => row.description !== present[0].description))
      changedFields.push("description");
    if (changedFields.length > 0) {
      counts.changedListings += 1;
      changedListings.push({ id, changedFields });
      transitions.push({
        id,
        status: "changed-evidence",
        firstReviewerFirstCategory,
        firstReviewerSecondCategory,
        secondReviewerFirstCategory,
        secondReviewerSecondCategory,
        changedFields,
      });
      continue;
    }
    if (categories.some((category) => category === "")) {
      counts.unansweredRows += 1;
      unanswered.push(id);
      transitions.push({
        id,
        status: "unanswered",
        firstReviewerFirstCategory,
        firstReviewerSecondCategory,
        secondReviewerFirstCategory,
        secondReviewerSecondCategory,
        changedFields,
      });
      continue;
    }

    counts.comparableAnsweredPairs += 1;
    const initiallyAgreed = a0!.category === b0!.category;
    const stillAgreed = a1!.category === b1!.category;
    let status: AgreementRetestStatus;
    if (initiallyAgreed) {
      initiallyAgreedListings += 1;
      if (stillAgreed) {
        stillAgreedListings += 1;
        if (a0!.category === a1!.category) {
          status = "stable-agreement";
          counts.stableAgreement += 1;
        } else {
          status = "agreement-on-different-category";
          counts.agreementOnDifferentCategory += 1;
        }
      } else {
        status = "new-disagreement";
        counts.newDisagreement += 1;
      }
    } else if (stillAgreed) {
      status = "resolved-disagreement";
      counts.resolvedDisagreement += 1;
    } else {
      status = "persistent-disagreement";
      counts.persistentDisagreement += 1;
    }
    transitions.push({
      id,
      status,
      firstReviewerFirstCategory,
      firstReviewerSecondCategory,
      secondReviewerFirstCategory,
      secondReviewerSecondCategory,
      changedFields,
    });
  }

  return {
    scope: "inter-reviewer-retest-stability",
    reviewers: [left.first.reviewer, right.first.reviewer],
    counts,
    agreement: {
      initiallyAgreedListings,
      stillAgreedListings,
      rate:
        initiallyAgreedListings === 0
          ? null
          : stillAgreedListings / initiallyAgreedListings,
    },
    transitions,
    unanswered,
    changedListings,
    missingListings,
  };
}
