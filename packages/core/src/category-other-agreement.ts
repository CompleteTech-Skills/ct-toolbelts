import { CATEGORIES, type Category } from "./index-entry.ts";

export type CategoryChoiceCount = { category: Category; count: number };
export type SpecificChoicePairCount = {
  reviewer1Category: Exclude<Category, "other">;
  reviewer2Category: Exclude<Category, "other">;
  count: number;
};

export type CategoryOtherAgreementReport = {
  listingCount: number;
  overallAgreement: {
    agreedCount: number;
    denominator: number;
    rate: number | null;
  };
  specificAgreement: {
    agreedCount: number;
    denominator: number;
    rate: number | null;
  };
  pairedSpecificChoices: SpecificChoicePairCount[];
  bothOtherCount: number;
  oneOther: {
    reviewer1Other: {
      count: number;
      otherReviewerCategories: CategoryChoiceCount[];
    };
    reviewer2Other: {
      count: number;
      otherReviewerCategories: CategoryChoiceCount[];
    };
  };
  incomplete: {
    reviewer1OnlyCount: number;
    reviewer2OnlyCount: number;
    neitherCount: number;
    totalCount: number;
  };
};

const categorySet: ReadonlySet<string> = new Set(CATEGORIES);
const compare = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function worksheetItems(
  value: unknown,
  reviewer: "reviewer-1" | "reviewer-2",
  field: string,
) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${field} must be an object`);
  }
  const worksheet = value as Record<string, unknown>;
  if (worksheet.reviewer !== reviewer || !Array.isArray(worksheet.items)) {
    throw new TypeError(`${field} is not a valid ${reviewer} worksheet`);
  }
  const items = new Map<string, Category | "">();
  for (let index = 0; index < worksheet.items.length; index += 1) {
    const item = worksheet.items[index];
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      throw new TypeError(`${field}.items[${index}] must be an object`);
    }
    const row = item as Record<string, unknown>;
    if (typeof row.id !== "string" || row.id.trim() === "") {
      throw new TypeError(
        `${field}.items[${index}].id must be a non-empty string`,
      );
    }
    if (
      typeof row.category !== "string" ||
      (row.category !== "" && !categorySet.has(row.category))
    ) {
      throw new TypeError(
        `${field}.items[${index}].category must be empty or a valid category`,
      );
    }
    if (items.has(row.id))
      throw new TypeError(`${field} has duplicate listing ID ${row.id}`);
    items.set(row.id, row.category as Category | "");
  }
  return items;
}

/** Summarizes synthetic or supplied reviewer worksheets by stable listing ID. */
export function analyzeCategoryOtherAgreement(
  worksheets: unknown,
): CategoryOtherAgreementReport {
  if (
    worksheets === null ||
    typeof worksheets !== "object" ||
    Array.isArray(worksheets)
  ) {
    throw new TypeError("worksheets must be an object");
  }
  const pair = worksheets as Record<string, unknown>;
  if (
    pair.reviewers === null ||
    typeof pair.reviewers !== "object" ||
    Array.isArray(pair.reviewers)
  ) {
    throw new TypeError("worksheets.reviewers must be an object");
  }
  const reviewers = pair.reviewers as Record<string, unknown>;
  const first = worksheetItems(
    reviewers.reviewer1,
    "reviewer-1",
    "reviewers.reviewer1",
  );
  const second = worksheetItems(
    reviewers.reviewer2,
    "reviewer-2",
    "reviewers.reviewer2",
  );
  const ids = [...new Set([...first.keys(), ...second.keys()])].sort(compare);
  const choicePairs = new Map<string, SpecificChoicePairCount>();
  const firstOtherCategories = new Map<Category, number>();
  const secondOtherCategories = new Map<Category, number>();
  let complete = 0;
  let overallAgreed = 0;
  let specific = 0;
  let specificAgreed = 0;
  let bothOtherCount = 0;
  let reviewer1OnlyCount = 0;
  let reviewer2OnlyCount = 0;
  let neitherCount = 0;

  for (const id of ids) {
    const a = first.get(id) ?? "";
    const b = second.get(id) ?? "";
    if (!a && !b) {
      neitherCount += 1;
      continue;
    }
    if (!a) {
      reviewer2OnlyCount += 1;
      continue;
    }
    if (!b) {
      reviewer1OnlyCount += 1;
      continue;
    }
    complete += 1;
    if (a === b) overallAgreed += 1;
    if (a === "other" && b === "other") {
      bothOtherCount += 1;
      continue;
    }
    if (a === "other") {
      secondOtherCategories.set(b, (secondOtherCategories.get(b) ?? 0) + 1);
      continue;
    }
    if (b === "other") {
      firstOtherCategories.set(a, (firstOtherCategories.get(a) ?? 0) + 1);
      continue;
    }
    specific += 1;
    if (a === b) specificAgreed += 1;
    const key = `${a}\u0000${b}`;
    const found = choicePairs.get(key);
    if (found) found.count += 1;
    else
      choicePairs.set(key, {
        reviewer1Category: a,
        reviewer2Category: b,
        count: 1,
      });
  }

  const choices = (counts: Map<Category, number>): CategoryChoiceCount[] =>
    [...counts]
      .map(([category, count]) => ({ category, count }))
      .sort((a, b) => compare(a.category, b.category));
  return {
    listingCount: ids.length,
    overallAgreement: {
      agreedCount: overallAgreed,
      denominator: complete,
      rate: complete ? overallAgreed / complete : null,
    },
    specificAgreement: {
      agreedCount: specificAgreed,
      denominator: specific,
      rate: specific ? specificAgreed / specific : null,
    },
    pairedSpecificChoices: [...choicePairs.values()].sort(
      (a, b) =>
        compare(a.reviewer1Category, b.reviewer1Category) ||
        compare(a.reviewer2Category, b.reviewer2Category),
    ),
    bothOtherCount,
    oneOther: {
      reviewer1Other: {
        count: [...secondOtherCategories.values()].reduce(
          (sum, value) => sum + value,
          0,
        ),
        otherReviewerCategories: choices(secondOtherCategories),
      },
      reviewer2Other: {
        count: [...firstOtherCategories.values()].reduce(
          (sum, value) => sum + value,
          0,
        ),
        otherReviewerCategories: choices(firstOtherCategories),
      },
    },
    incomplete: {
      reviewer1OnlyCount,
      reviewer2OnlyCount,
      neitherCount,
      totalCount: reviewer1OnlyCount + reviewer2OnlyCount + neitherCount,
    },
  };
}
