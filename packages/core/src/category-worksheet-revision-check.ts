import { CATEGORIES, type Category } from "./index-entry.ts";
import type {
  CategoryReviewItem,
  CategoryReviewWorksheet,
  CategoryReviewWorksheetPair,
} from "./category-review-worksheet.ts";

export type CategoryWorksheetRevisionReason =
  | "added-listing"
  | "missing-listing"
  | "edited-name"
  | "edited-description"
  | "duplicate-answer"
  | "incomplete-answer";

export type CategoryWorksheetRevisionRow = {
  id: string;
  reasons: CategoryWorksheetRevisionReason[];
  reviewer1: { category: Category | ""; reason: string } | null;
  reviewer2: { category: Category | ""; reason: string } | null;
};

export type CategoryWorksheetDisagreement = {
  id: string;
  reviewer1: { category: Category; reason: string };
  reviewer2: { category: Category; reason: string };
};

export type CategoryWorksheetRevisionReport = {
  unchangedPairs: CategoryWorksheetRevisionRow[];
  needsFreshReview: CategoryWorksheetRevisionRow[];
  disagreements: CategoryWorksheetDisagreement[];
  agreement: { eligible: number; agreed: number; rate: number | null };
};

const categorySet: ReadonlySet<string> = new Set(CATEGORIES);
const compareIds = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function validateWorksheet(
  value: CategoryReviewWorksheet,
  field: string,
): void {
  if (!value || !Array.isArray(value.items)) {
    throw new TypeError(`${field} must be a worksheet`);
  }
  for (let index = 0; index < value.items.length; index++) {
    if (!Object.hasOwn(value.items, index)) {
      throw new TypeError(`${field}.items[${index}] is missing`);
    }
    const item = value.items[index] as CategoryReviewItem;
    if (
      !item ||
      typeof item.id !== "string" ||
      typeof item.name !== "string" ||
      (item.description !== undefined && typeof item.description !== "string")
    ) {
      throw new TypeError(
        `${field}.items[${index}] has invalid listing details`,
      );
    }
    if (
      item.category !== "" &&
      (typeof item.category !== "string" || !categorySet.has(item.category))
    ) {
      throw new TypeError(`${field}.items[${index}].category is invalid`);
    }
    if (typeof item.reason !== "string") {
      throw new TypeError(`${field}.items[${index}].reason must be a string`);
    }
  }
}

function indexItems(
  items: readonly CategoryReviewItem[],
): Map<string, CategoryReviewItem[]> {
  const indexed = new Map<string, CategoryReviewItem[]>();
  for (const item of items) {
    const matches = indexed.get(item.id) ?? [];
    matches.push(item);
    indexed.set(item.id, matches);
  }
  return indexed;
}

function answer(item: CategoryReviewItem | undefined) {
  return item ? { category: item.category, reason: item.reason } : null;
}

/**
 * Checks returned sorting sheets against the original generated worksheet.
 * Agreement includes only unchanged listings with exactly one complete answer
 * from each reviewer. Any listing needing fresh review is excluded.
 */
export function checkCategoryWorksheetRevision(
  original: CategoryReviewWorksheetPair,
  returned: CategoryReviewWorksheetPair,
): CategoryWorksheetRevisionReport {
  validateWorksheet(original?.reviewers?.reviewer1, "original.reviewer1");
  validateWorksheet(original?.reviewers?.reviewer2, "original.reviewer2");
  validateWorksheet(returned?.reviewers?.reviewer1, "returned.reviewer1");
  validateWorksheet(returned?.reviewers?.reviewer2, "returned.reviewer2");

  const baseline = indexItems(original.reviewers.reviewer1.items);
  const first = indexItems(returned.reviewers.reviewer1.items);
  const second = indexItems(returned.reviewers.reviewer2.items);
  const ids = new Set([...baseline.keys(), ...first.keys(), ...second.keys()]);
  const unchangedPairs: CategoryWorksheetRevisionRow[] = [];
  const needsFreshReview: CategoryWorksheetRevisionRow[] = [];
  const disagreements: CategoryWorksheetDisagreement[] = [];
  let eligible = 0;
  let agreed = 0;

  for (const id of [...ids].sort(compareIds)) {
    const sourceRows = baseline.get(id) ?? [];
    const oneRows = first.get(id) ?? [];
    const twoRows = second.get(id) ?? [];
    const source = sourceRows[0];
    const one = oneRows[0];
    const two = twoRows[0];
    const reasons: CategoryWorksheetRevisionReason[] = [];

    if (!source) reasons.push("added-listing");
    if (source && oneRows.length === 0 && twoRows.length === 0) {
      reasons.push("missing-listing");
    }
    for (const row of [one, two]) {
      if (!source || !row) continue;
      if (row.name !== source.name && !reasons.includes("edited-name")) {
        reasons.push("edited-name");
      }
      if (
        row.description !== source.description &&
        !reasons.includes("edited-description")
      ) {
        reasons.push("edited-description");
      }
    }
    if (oneRows.length > 1 || twoRows.length > 1) {
      reasons.push("duplicate-answer");
    }
    if (
      oneRows.length === 0 ||
      twoRows.length === 0 ||
      one?.category === "" ||
      two?.category === ""
    ) {
      if (!reasons.includes("missing-listing"))
        reasons.push("incomplete-answer");
    }

    const row: CategoryWorksheetRevisionRow = {
      id,
      reasons,
      reviewer1: answer(one),
      reviewer2: answer(two),
    };
    if (reasons.length > 0) {
      needsFreshReview.push(row);
      continue;
    }

    unchangedPairs.push(row);
    eligible++;
    if (one!.category === two!.category) {
      agreed++;
    } else {
      disagreements.push({
        id,
        reviewer1: { category: one!.category as Category, reason: one!.reason },
        reviewer2: { category: two!.category as Category, reason: two!.reason },
      });
    }
  }

  return {
    unchangedPairs,
    needsFreshReview,
    disagreements,
    agreement: {
      eligible,
      agreed,
      rate: eligible === 0 ? null : agreed / eligible,
    },
  };
}
