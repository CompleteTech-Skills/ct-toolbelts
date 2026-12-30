import { CATEGORIES, checkIndexEntry, type Category } from "./index-entry.ts";

export type CategoryReviewItem = {
  id: string;
  name: string;
  description?: string;
  category: "" | Category;
  reason: string;
};

export type CategoryReviewWorksheet = {
  reviewer: "reviewer-1" | "reviewer-2";
  categories: Category[];
  items: CategoryReviewItem[];
};

export type CategoryReviewWorksheetPair = {
  categories: Category[];
  reviewers: {
    reviewer1: CategoryReviewWorksheet;
    reviewer2: CategoryReviewWorksheet;
  };
};

type WorksheetSource = {
  id: string;
  name: string;
  description?: string;
};

const compareCodeUnits = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function toBlankItem(source: WorksheetSource): CategoryReviewItem {
  const item: CategoryReviewItem = {
    id: source.id,
    name: source.name,
    category: "",
    reason: "",
  };
  if (source.description !== undefined) {
    item.description = source.description;
  }
  return item;
}

/**
 * Turns validated index entries into two independent blind category-sorting
 * worksheets. Existing category choices, inferred labels, and source metadata
 * are omitted so each reviewer sorts strictly from stable ID, name, and
 * optional description.
 */
export function createCategoryReviewWorksheet(
  listings: readonly unknown[],
): CategoryReviewWorksheetPair {
  if (!Array.isArray(listings)) {
    throw new TypeError("listings must be an array");
  }

  const seen = new Set<string>();
  const duplicates = new Set<string>();
  const sources: WorksheetSource[] = [];

  for (let index = 0; index < listings.length; index++) {
    if (!Object.hasOwn(listings, index)) {
      throw new TypeError(`listings[${index}] is missing`);
    }
    const entry = checkIndexEntry(listings[index]);
    if (seen.has(entry.id)) {
      duplicates.add(entry.id);
      continue;
    }
    seen.add(entry.id);
    const source: WorksheetSource = {
      id: entry.id,
      name: entry.name,
    };
    if (entry.description !== undefined) {
      source.description = entry.description;
    }
    sources.push(source);
  }

  if (duplicates.size > 0) {
    const ids = [...duplicates].sort(compareCodeUnits).join(", ");
    throw new TypeError(`duplicate listing IDs: ${ids}`);
  }

  sources.sort((left, right) => compareCodeUnits(left.id, right.id));

  return {
    categories: [...CATEGORIES],
    reviewers: {
      reviewer1: {
        reviewer: "reviewer-1",
        categories: [...CATEGORIES],
        items: sources.map(toBlankItem),
      },
      reviewer2: {
        reviewer: "reviewer-2",
        categories: [...CATEGORIES],
        items: sources.map(toBlankItem),
      },
    },
  };
}
