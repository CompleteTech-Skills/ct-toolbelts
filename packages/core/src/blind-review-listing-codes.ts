import { CATEGORIES, type Category } from "./index-entry.ts";
import {
  createCategoryReviewWorksheet,
  type CategoryReviewItem,
  type CategoryReviewWorksheet,
  type CategoryReviewWorksheetPair,
} from "./category-review-worksheet.ts";

export type BlindCategoryReviewResult = {
  worksheets: CategoryReviewWorksheetPair;
  restoreAnswers: (answers: {
    reviewer1: CategoryReviewWorksheet;
    reviewer2: CategoryReviewWorksheet;
  }) => {
    worksheets: CategoryReviewWorksheetPair;
    unanswered: { reviewer1: string[]; reviewer2: string[] };
  };
};

const categorySet: ReadonlySet<string> = new Set(CATEGORIES);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function checkAnswers(
  value: unknown,
  expectedReviewer: CategoryReviewWorksheet["reviewer"],
  codeToSourceId: ReadonlyMap<string, string>,
): Map<string, Pick<CategoryReviewItem, "category" | "reason">> {
  if (
    !isRecord(value) ||
    value.reviewer !== expectedReviewer ||
    !Array.isArray(value.items)
  ) {
    throw new TypeError(`answers for ${expectedReviewer} must be a worksheet`);
  }

  const bySourceId = new Map<
    string,
    Pick<CategoryReviewItem, "category" | "reason">
  >();
  const seenCodes = new Set<string>();
  for (let index = 0; index < value.items.length; index += 1) {
    if (!Object.hasOwn(value.items, index)) {
      throw new TypeError(`${expectedReviewer}.items[${index}] is missing`);
    }
    const item = value.items[index];
    if (!isRecord(item) || typeof item.id !== "string") {
      throw new TypeError(
        `${expectedReviewer}.items[${index}] must have a row code`,
      );
    }
    const sourceId = codeToSourceId.get(item.id);
    if (sourceId === undefined)
      throw new TypeError(`unknown row code: ${item.id}`);
    if (seenCodes.has(item.id))
      throw new TypeError(`repeated row code: ${item.id}`);
    seenCodes.add(item.id);

    const category = item.category;
    if (
      category !== "" &&
      (typeof category !== "string" || !categorySet.has(category))
    ) {
      throw new TypeError(
        `${expectedReviewer}.items[${index}].category is invalid`,
      );
    }
    if (typeof item.reason !== "string") {
      throw new TypeError(
        `${expectedReviewer}.items[${index}].reason must be a string`,
      );
    }
    bySourceId.set(sourceId, {
      category: category as "" | Category,
      reason: item.reason,
    });
  }
  return bySourceId;
}

/** Creates blind category worksheets with neutral row codes and a private per-call source lookup. */
export function createBlindReviewListingCodes(
  listings: readonly unknown[],
): BlindCategoryReviewResult {
  const sourceWorksheets = createCategoryReviewWorksheet(listings);
  const codeToSourceId = new Map<string, string>();
  let nextCode = 1;
  const codedItems = sourceWorksheets.reviewers.reviewer1.items.map((item) => {
    const code = `row-${String(nextCode++).padStart(6, "0")}`;
    codeToSourceId.set(code, item.id);
    return { ...item, id: code };
  });
  const worksheets: CategoryReviewWorksheetPair = {
    categories: [...sourceWorksheets.categories],
    reviewers: {
      reviewer1: {
        reviewer: "reviewer-1",
        categories: [...sourceWorksheets.reviewers.reviewer1.categories],
        items: codedItems.map((item) => ({ ...item })),
      },
      reviewer2: {
        reviewer: "reviewer-2",
        categories: [...sourceWorksheets.reviewers.reviewer2.categories],
        items: codedItems.map((item) => ({ ...item })),
      },
    },
  };

  return {
    worksheets,
    restoreAnswers(answers) {
      if (!isRecord(answers)) throw new TypeError("answers must be an object");
      const reviewer1 = checkAnswers(
        answers.reviewer1,
        "reviewer-1",
        codeToSourceId,
      );
      const reviewer2 = checkAnswers(
        answers.reviewer2,
        "reviewer-2",
        codeToSourceId,
      );
      const restoreReviewer = (
        reviewer: "reviewer-1" | "reviewer-2",
        bySourceId: ReadonlyMap<
          string,
          Pick<CategoryReviewItem, "category" | "reason">
        >,
      ): { worksheet: CategoryReviewWorksheet; unanswered: string[] } => {
        const unanswered: string[] = [];
        const items = sourceWorksheets.reviewers[
          reviewer === "reviewer-1" ? "reviewer1" : "reviewer2"
        ].items.map((sourceItem) => {
          const answer = bySourceId.get(sourceItem.id);
          const category = answer?.category ?? "";
          if (category === "") unanswered.push(sourceItem.id);
          return { ...sourceItem, category, reason: answer?.reason ?? "" };
        });
        return {
          worksheet: { reviewer, categories: [...CATEGORIES], items },
          unanswered,
        };
      };

      const first = restoreReviewer("reviewer-1", reviewer1);
      const second = restoreReviewer("reviewer-2", reviewer2);
      return {
        worksheets: {
          categories: [...CATEGORIES],
          reviewers: {
            reviewer1: first.worksheet,
            reviewer2: second.worksheet,
          },
        },
        unanswered: {
          reviewer1: first.unanswered,
          reviewer2: second.unanswered,
        },
      };
    },
  };
}
