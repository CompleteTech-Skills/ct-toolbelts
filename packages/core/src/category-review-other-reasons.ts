import { CATEGORIES, type Category } from "./index-entry.ts";
import {
  buildCategoryDisagreementReview,
  type IncompleteCategoryPair,
} from "./category-disagreement-review.ts";
import type {
  CategoryReviewItem,
  CategoryReviewWorksheetPair,
} from "./category-review-worksheet.ts";

type Choice = { category: "" | Category; reason: string };

type OtherReasonEntry = {
  id: string;
  name: string;
  description?: string;
  outcome: "both-other" | "one-other";
  reviewer1: Choice;
  reviewer2: Choice;
  alternativeCategory?: Category;
};

type UnansweredOtherReasonEntry = {
  id: string;
  name: string;
  description?: string;
  reviewer1: Choice;
  reviewer2: Choice;
};

export type CategoryReviewOtherReasons = {
  categories: Category[];
  totals: {
    population: number;
    bothOther: number;
    oneOther: number;
    neitherOther: number;
    unanswered: number;
  };
  entries: OtherReasonEntry[];
  unanswered: UnansweredOtherReasonEntry[];
};

const compareText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function choice(item: CategoryReviewItem): Choice {
  return { category: item.category, reason: item.reason };
}

function identity(item: CategoryReviewItem): string {
  return JSON.stringify([
    item.name,
    Object.hasOwn(item, "description"),
    item.description,
  ]);
}

function copyVisible(
  item: CategoryReviewItem,
): Pick<OtherReasonEntry, "name" | "description"> {
  const visible: Pick<OtherReasonEntry, "name" | "description"> = {
    name: item.name,
  };
  if (Object.hasOwn(item, "description"))
    visible.description = item.description;
  return visible;
}

function assertConsistentIdentities(
  reviewer1: readonly CategoryReviewItem[],
  reviewer2: readonly CategoryReviewItem[],
): Map<
  string,
  { reviewer1: CategoryReviewItem; reviewer2: CategoryReviewItem }
> {
  const first = new Map(reviewer1.map((item) => [item.id, item]));
  const second = new Map(reviewer2.map((item) => [item.id, item]));
  const ids = [...new Set([...first.keys(), ...second.keys()])].sort(
    compareText,
  );
  if (
    first.size !== second.size ||
    ids.some((id) => !first.has(id) || !second.has(id))
  ) {
    throw new TypeError(
      "reviewer worksheets must contain the same listing IDs",
    );
  }
  const paired = new Map<
    string,
    { reviewer1: CategoryReviewItem; reviewer2: CategoryReviewItem }
  >();
  for (const id of ids) {
    const left = first.get(id)!;
    const right = second.get(id)!;
    if (identity(left) !== identity(right)) {
      throw new TypeError(
        `reviewer worksheets have inconsistent listing identity for ${id}`,
      );
    }
    paired.set(id, { reviewer1: left, reviewer2: right });
  }
  return paired;
}

/** Summarizes explicit other choices only after both blind worksheets are submitted. */
export function summarizeCategoryReviewOtherReasons(
  worksheets: CategoryReviewWorksheetPair,
): CategoryReviewOtherReasons {
  const review = buildCategoryDisagreementReview(worksheets);
  const rows = worksheets.reviewers;
  const paired = assertConsistentIdentities(
    rows.reviewer1.items,
    rows.reviewer2.items,
  );
  if (review.unpaired.length > 0 || review.changedInputs.length > 0) {
    throw new TypeError(
      "reviewer worksheets must have consistent listing identities",
    );
  }
  const incompleteById = new Map<string, IncompleteCategoryPair>(
    review.incomplete.map((entry) => [entry.id, entry]),
  );
  const entries: OtherReasonEntry[] = [];
  const unanswered: UnansweredOtherReasonEntry[] = [];
  let bothOther = 0;
  let oneOther = 0;
  let neitherOther = 0;

  for (const [id, { reviewer1, reviewer2 }] of paired) {
    const a = reviewer1.category;
    const b = reviewer2.category;
    if (a === "" || b === "") {
      const row = incompleteById.get(id)!;
      unanswered.push({
        id,
        ...copyVisible(reviewer1),
        reviewer1: row.reviewer1,
        reviewer2: row.reviewer2,
      });
      continue;
    }
    if (a === "other" && b === "other") {
      bothOther += 1;
      entries.push({
        id,
        ...copyVisible(reviewer1),
        outcome: "both-other",
        reviewer1: choice(reviewer1),
        reviewer2: choice(reviewer2),
      });
    } else if (a === "other" || b === "other") {
      oneOther += 1;
      entries.push({
        id,
        ...copyVisible(reviewer1),
        outcome: "one-other",
        reviewer1: choice(reviewer1),
        reviewer2: choice(reviewer2),
        alternativeCategory: a === "other" ? b : a,
      });
    } else {
      neitherOther += 1;
    }
  }

  return {
    categories: [...CATEGORIES],
    totals: {
      population: paired.size,
      bothOther,
      oneOther,
      neitherOther,
      unanswered: unanswered.length,
    },
    entries,
    unanswered,
  };
}
