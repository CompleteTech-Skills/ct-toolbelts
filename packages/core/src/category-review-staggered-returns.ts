import { CATEGORIES, type Category } from "./index-entry.ts";
import {
  createCategoryReviewWorksheet,
  type CategoryReviewItem,
  type CategoryReviewWorksheet,
  type CategoryReviewWorksheetPair,
} from "./category-review-worksheet.ts";

export type StaggeredReturnRevisitReason = "missing" | "unanswered" | "changed";

export type CategoryReviewRevisitItem = {
  id: string;
  name: string;
  description?: string;
  category: "";
  reason: "";
  revisitReason: StaggeredReturnRevisitReason;
};

export type CategoryReviewReviewerFollowUp = {
  reviewer: "reviewer-1" | "reviewer-2";
  categories: Category[];
  items: CategoryReviewRevisitItem[];
};

export type CategoryReviewDisagreement = {
  id: string;
  name: string;
  description?: string;
  reviewer1: { category: Category; reason: string };
  reviewer2: { category: Category; reason: string };
};

export type CategoryReviewStaggeredAgreement = {
  totalListings: number;
  compared: number;
  agreed: number;
  disagreed: number;
  pending: number;
  agreementRate: number | null;
};

export type CategoryReviewStaggeredReturnsResult = {
  categories: Category[];
  worksheets: CategoryReviewWorksheetPair;
  revisit: {
    reviewer1: CategoryReviewReviewerFollowUp;
    reviewer2: CategoryReviewReviewerFollowUp;
  };
  agreement: CategoryReviewStaggeredAgreement;
  disagreements: CategoryReviewDisagreement[];
  retiredIdentifiers: string[];
};

const CATEGORY_SET: ReadonlySet<string> = new Set(CATEGORIES);
const WORKSHEET_KEYS = ["reviewer", "categories", "items"] as const;
const ITEM_KEYS = ["id", "name", "description", "category", "reason"] as const;

const compareCodeUnits = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function plainObject(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${field} must be a plain object`);
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError(`${field} must be a plain object`);
  }
  if (Reflect.ownKeys(value).some((key) => typeof key !== "string")) {
    throw new TypeError(`${field} has an unknown key`);
  }
  return value as Record<string, unknown>;
}

function exactKeys(
  record: Record<string, unknown>,
  allowed: readonly string[],
  field: string,
): void {
  for (const key of Object.getOwnPropertyNames(record)) {
    if (!allowed.includes(key)) {
      throw new TypeError(`${field} has unknown key ${key}`);
    }
  }
}

function parseReturnedWorksheet(
  value: unknown,
  expectedReviewer: "reviewer-1" | "reviewer-2",
  field: string,
): Map<string, CategoryReviewItem> {
  const worksheet = plainObject(value, field);
  exactKeys(worksheet, WORKSHEET_KEYS, field);

  if (worksheet.reviewer !== expectedReviewer) {
    throw new TypeError(`${field}.reviewer must be ${expectedReviewer}`);
  }
  const categories = worksheet.categories;
  if (
    !Array.isArray(categories) ||
    categories.length !== CATEGORIES.length ||
    CATEGORIES.some(
      (category, index) =>
        !Object.hasOwn(categories, index) || categories[index] !== category,
    )
  ) {
    throw new TypeError(`${field}.categories must match the fixed categories`);
  }
  if (!Array.isArray(worksheet.items)) {
    throw new TypeError(`${field}.items must be an array`);
  }

  const items = new Map<string, CategoryReviewItem>();
  const duplicates = new Set<string>();

  for (let index = 0; index < worksheet.items.length; index++) {
    const itemField = `${field}.items[${index}]`;
    if (!Object.hasOwn(worksheet.items, index)) {
      throw new TypeError(`${itemField} is missing`);
    }
    const item = plainObject(worksheet.items[index], itemField);
    exactKeys(item, ITEM_KEYS, itemField);

    if (typeof item.id !== "string" || item.id.trim().length === 0) {
      throw new TypeError(`${itemField}.id must be a non-empty string`);
    }
    if (typeof item.name !== "string" || item.name.trim().length === 0) {
      throw new TypeError(`${itemField}.name must be a non-empty string`);
    }
    if (
      Object.hasOwn(item, "description") &&
      (typeof item.description !== "string" || item.description.length === 0)
    ) {
      throw new TypeError(
        `${itemField}.description must be a non-empty string`,
      );
    }
    if (
      typeof item.category !== "string" ||
      (item.category !== "" && !CATEGORY_SET.has(item.category))
    ) {
      throw new TypeError(
        `${itemField}.category must be empty or a valid category`,
      );
    }
    if (typeof item.reason !== "string") {
      throw new TypeError(`${itemField}.reason must be a string`);
    }

    if (items.has(item.id)) {
      duplicates.add(item.id);
      continue;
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

  if (duplicates.size > 0) {
    const ids = [...duplicates].sort(compareCodeUnits).join(", ");
    throw new TypeError(`${field} has duplicate listing IDs: ${ids}`);
  }

  return items;
}

function sameVisibleListing(
  returned: CategoryReviewItem,
  current: CategoryReviewItem,
): boolean {
  return (
    returned.name === current.name &&
    Object.hasOwn(returned, "description") ===
      Object.hasOwn(current, "description") &&
    returned.description === current.description
  );
}

function toRevisitItem(
  current: CategoryReviewItem,
  revisitReason: StaggeredReturnRevisitReason,
): CategoryReviewRevisitItem {
  const item: CategoryReviewRevisitItem = {
    id: current.id,
    name: current.name,
    category: "",
    reason: "",
    revisitReason,
  };
  if (Object.hasOwn(current, "description")) {
    item.description = current.description;
  }
  return item;
}

function reconcileSingleReviewer(
  fresh: CategoryReviewWorksheet,
  returned: Map<string, CategoryReviewItem>,
): {
  worksheet: CategoryReviewWorksheet;
  followUp: CategoryReviewReviewerFollowUp;
  currentAnswers: Map<string, { category: Category; reason: string }>;
} {
  const worksheetItems: CategoryReviewItem[] = [];
  const revisitItems: CategoryReviewRevisitItem[] = [];
  const currentAnswers = new Map<
    string,
    { category: Category; reason: string }
  >();

  for (const current of fresh.items) {
    const old = returned.get(current.id);
    if (old === undefined) {
      worksheetItems.push({ ...current });
      revisitItems.push(toRevisitItem(current, "missing"));
      continue;
    }
    if (!sameVisibleListing(old, current)) {
      worksheetItems.push({ ...current });
      revisitItems.push(toRevisitItem(current, "changed"));
      continue;
    }
    if (old.category === "") {
      worksheetItems.push({ ...current, category: "", reason: old.reason });
      revisitItems.push(toRevisitItem(current, "unanswered"));
      continue;
    }
    worksheetItems.push({
      ...current,
      category: old.category,
      reason: old.reason,
    });
    currentAnswers.set(current.id, {
      category: old.category,
      reason: old.reason,
    });
  }

  return {
    worksheet: {
      reviewer: fresh.reviewer,
      categories: [...fresh.categories],
      items: worksheetItems,
    },
    followUp: {
      reviewer: fresh.reviewer,
      categories: [...fresh.categories],
      items: revisitItems,
    },
    currentAnswers,
  };
}

/**
 * Reconciles two independent category-review worksheets returned against
 * possibly different revisions of a listing sample.
 *
 * Each returned item is compared strictly against the current visible `name`
 * and optional `description`. Each reviewer receives a separate revisit list
 * containing only their own missing, unanswered, or changed items without
 * disclosing the other reviewer's answers or non-visible listing metadata.
 * Agreement counts and disagreements include only pairs that are current and
 * answered on both sides. No human category decision is ever inferred.
 */
export function reconcileStaggeredCategoryReturns(
  currentListings: readonly unknown[],
  reviewer1Return: CategoryReviewWorksheet,
  reviewer2Return: CategoryReviewWorksheet,
): CategoryReviewStaggeredReturnsResult {
  const returned1 = parseReturnedWorksheet(
    reviewer1Return,
    "reviewer-1",
    "reviewer1Return",
  );
  const returned2 = parseReturnedWorksheet(
    reviewer2Return,
    "reviewer-2",
    "reviewer2Return",
  );
  const fresh = createCategoryReviewWorksheet(currentListings);

  const r1 = reconcileSingleReviewer(fresh.reviewers.reviewer1, returned1);
  const r2 = reconcileSingleReviewer(fresh.reviewers.reviewer2, returned2);

  const currentIds = new Set(
    fresh.reviewers.reviewer1.items.map((item) => item.id),
  );
  const retiredIdentifiers = [
    ...new Set([...returned1.keys(), ...returned2.keys()]),
  ]
    .filter((id) => !currentIds.has(id))
    .sort(compareCodeUnits);

  let compared = 0;
  let agreed = 0;
  let disagreed = 0;
  const disagreements: CategoryReviewDisagreement[] = [];

  for (const item of fresh.reviewers.reviewer1.items) {
    const answer1 = r1.currentAnswers.get(item.id);
    const answer2 = r2.currentAnswers.get(item.id);
    if (answer1 === undefined || answer2 === undefined) {
      continue;
    }
    compared += 1;
    if (answer1.category === answer2.category) {
      agreed += 1;
    } else {
      disagreed += 1;
      const disagreement: CategoryReviewDisagreement = {
        id: item.id,
        name: item.name,
        reviewer1: { ...answer1 },
        reviewer2: { ...answer2 },
      };
      if (Object.hasOwn(item, "description")) {
        disagreement.description = item.description;
      }
      disagreements.push(disagreement);
    }
  }

  const totalListings = fresh.reviewers.reviewer1.items.length;

  return {
    categories: [...CATEGORIES],
    worksheets: {
      categories: [...CATEGORIES],
      reviewers: {
        reviewer1: r1.worksheet,
        reviewer2: r2.worksheet,
      },
    },
    revisit: {
      reviewer1: r1.followUp,
      reviewer2: r2.followUp,
    },
    agreement: {
      totalListings,
      compared,
      agreed,
      disagreed,
      pending: totalListings - compared,
      agreementRate: compared === 0 ? null : agreed / compared,
    },
    disagreements,
    retiredIdentifiers,
  };
}
