import { CATEGORIES, type Category } from "./index-entry.ts";
import {
  createCategoryReviewWorksheet,
  type CategoryReviewItem,
  type CategoryReviewWorksheet,
  type CategoryReviewWorksheetPair,
} from "./category-review-worksheet.ts";

export type CategoryReviewResumeResult = CategoryReviewWorksheetPair & {
  retiredIdentifiers: string[];
};

type ReviewerKey = "reviewer1" | "reviewer2";

const compareCodeUnits = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function record(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${field} must be an object`);
  }
  return value as Record<string, unknown>;
}

function hasExactCategories(value: unknown): value is Category[] {
  if (!Array.isArray(value) || value.length !== CATEGORIES.length) {
    return false;
  }
  for (let index = 0; index < CATEGORIES.length; index++) {
    if (!Object.hasOwn(value, index) || value[index] !== CATEGORIES[index]) {
      return false;
    }
  }
  return true;
}

function readPreviousItems(
  pair: Record<string, unknown>,
  key: ReviewerKey,
): Map<string, CategoryReviewItem> {
  const reviewers = record(pair.reviewers, "previous worksheet.reviewers");
  const worksheet = record(
    reviewers[key],
    `previous worksheet.reviewers.${key}`,
  );
  const expectedReviewer = key === "reviewer1" ? "reviewer-1" : "reviewer-2";
  if (worksheet.reviewer !== expectedReviewer) {
    throw new TypeError(`previous ${key} has an invalid reviewer`);
  }
  if (!hasExactCategories(worksheet.categories)) {
    throw new TypeError(`previous ${key} has invalid categories`);
  }
  if (!Array.isArray(worksheet.items)) {
    throw new TypeError(`previous ${key}.items must be an array`);
  }

  const items = new Map<string, CategoryReviewItem>();
  for (let index = 0; index < worksheet.items.length; index++) {
    if (!Object.hasOwn(worksheet.items, index)) {
      throw new TypeError(`previous ${key}.items[${index}] is missing`);
    }
    const item = record(
      worksheet.items[index],
      `previous ${key}.items[${index}]`,
    );
    const allowedKeys = ["id", "name", "description", "category", "reason"];
    if (Object.keys(item).some((field) => !allowedKeys.includes(field))) {
      throw new TypeError(
        `previous ${key}.items[${index}] has an unknown field`,
      );
    }
    if (typeof item.id !== "string" || item.id.length === 0) {
      throw new TypeError(`previous ${key}.items[${index}].id is invalid`);
    }
    if (typeof item.name !== "string" || item.name.length === 0) {
      throw new TypeError(`previous ${key}.items[${index}].name is invalid`);
    }
    if (
      Object.hasOwn(item, "description") &&
      (typeof item.description !== "string" || item.description.length === 0)
    ) {
      throw new TypeError(
        `previous ${key}.items[${index}].description is invalid`,
      );
    }
    if (
      item.category !== "" &&
      (typeof item.category !== "string" ||
        !CATEGORIES.includes(item.category as Category))
    ) {
      throw new TypeError(
        `previous ${key}.items[${index}].category is invalid`,
      );
    }
    if (typeof item.reason !== "string") {
      throw new TypeError(`previous ${key}.items[${index}].reason is invalid`);
    }
    if (items.has(item.id)) {
      throw new TypeError(`duplicate previous listing ID: ${item.id}`);
    }
    const copied: CategoryReviewItem = {
      id: item.id,
      name: item.name,
      category: item.category as "" | Category,
      reason: item.reason,
    };
    if (Object.hasOwn(item, "description")) {
      copied.description = item.description as string;
    }
    items.set(item.id, copied);
  }
  return items;
}

function reconcileReviewer(
  fresh: CategoryReviewWorksheet,
  previousItems: Map<string, CategoryReviewItem>,
): CategoryReviewWorksheet {
  return {
    reviewer: fresh.reviewer,
    categories: [...fresh.categories],
    items: fresh.items.map((item) => {
      const old = previousItems.get(item.id);
      if (
        old === undefined ||
        old.name !== item.name ||
        old.description !== item.description
      ) {
        return { ...item };
      }
      return { ...item, category: old.category, reason: old.reason };
    }),
  };
}

/**
 * Resumes each reviewer's answers only for listings with unchanged visible
 * identity, name, and description. New worksheet rows come from the blind
 * worksheet factory, so source metadata is never returned.
 */
export function resumeCategoryReviewWorksheet(
  listings: readonly unknown[],
  previous: CategoryReviewWorksheetPair,
): CategoryReviewResumeResult {
  const pair = record(previous, "previous worksheet");
  if (!hasExactCategories(pair.categories)) {
    throw new TypeError("previous worksheet has invalid categories");
  }
  const prior1 = readPreviousItems(pair, "reviewer1");
  const prior2 = readPreviousItems(pair, "reviewer2");
  const fresh = createCategoryReviewWorksheet(listings);
  const currentIds = new Set(
    fresh.reviewers.reviewer1.items.map((item) => item.id),
  );
  const retiredIdentifiers = [...new Set([...prior1.keys(), ...prior2.keys()])]
    .filter((id) => !currentIds.has(id))
    .sort(compareCodeUnits);

  return {
    categories: [...fresh.categories],
    reviewers: {
      reviewer1: reconcileReviewer(fresh.reviewers.reviewer1, prior1),
      reviewer2: reconcileReviewer(fresh.reviewers.reviewer2, prior2),
    },
    retiredIdentifiers,
  };
}
