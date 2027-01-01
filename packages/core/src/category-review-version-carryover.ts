import {
  CATEGORIES,
  checkIndexEntry,
  type Category,
  type IndexEntry,
} from "./index-entry.ts";
import {
  createCategoryReviewWorksheet,
  type CategoryReviewItem,
  type CategoryReviewWorksheetPair,
} from "./category-review-worksheet.ts";

export type CarryoverReviewerAnswer = {
  category: "" | Category;
  reason: string;
};

export type CarryoverCompleteReviewerAnswer = {
  category: Category;
  reason: string;
};

export type CarryoverTextField = "name" | "description";

export type CarryoverUnchangedRow = {
  id: string;
  classification: "unchanged" | "version-only-replacement";
  name: string;
  description?: string;
  previousVersion?: string;
  refreshedVersion?: string;
  reviewer1: CarryoverReviewerAnswer;
  reviewer2: CarryoverReviewerAnswer;
  status: "agreed" | "disagreed" | "incomplete";
};

export type CarryoverChangedTextRow = {
  id: string;
  classification: "changed-text";
  versionChanged: boolean;
  changedFields: CarryoverTextField[];
  previousVersion?: string;
  refreshedVersion?: string;
  previousName: string;
  refreshedName: string;
  previousDescription?: string;
  refreshedDescription?: string;
  reviewer1: CarryoverReviewerAnswer;
  reviewer2: CarryoverReviewerAnswer;
};

export type CarryoverAddedRow = {
  id: string;
  classification: "added";
  refreshedVersion?: string;
  refreshedName: string;
  refreshedDescription?: string;
};

export type CarryoverRemovedRow = {
  id: string;
  classification: "removed";
  previousVersion?: string;
  previousName: string;
  previousDescription?: string;
  reviewer1: CarryoverReviewerAnswer;
  reviewer2: CarryoverReviewerAnswer;
};

export type CarryoverFreshReviewReason =
  "changed-text" | "added" | "incomplete-answer";

export type CarryoverFreshReviewRow = {
  id: string;
  reason: CarryoverFreshReviewReason;
  changedFields?: CarryoverTextField[];
  versionChanged?: boolean;
};

export type CarryoverDisagreement = {
  id: string;
  classification: "unchanged" | "version-only-replacement" | "changed-text";
  name: string;
  description?: string;
  previousVersion?: string;
  refreshedVersion?: string;
  reviewer1: CarryoverCompleteReviewerAnswer;
  reviewer2: CarryoverCompleteReviewerAnswer;
};

export type CarryoverAgreementSummary = {
  denominator: number;
  agreed: number;
  disagreed: number;
  rate: number | null;
};

export type CategoryReviewVersionCarryoverReport = {
  categories: Category[];
  counts: {
    previousTotal: number;
    refreshedTotal: number;
    unchanged: number;
    versionOnlyReplacements: number;
    unchangedReviewText: number;
    changedText: number;
    added: number;
    removed: number;
    incompleteUnchanged: number;
    needsFreshReview: number;
  };
  unchanged: CarryoverUnchangedRow[];
  versionOnlyReplacements: CarryoverUnchangedRow[];
  changedText: CarryoverChangedTextRow[];
  added: CarryoverAddedRow[];
  removed: CarryoverRemovedRow[];
  unchangedReviewText: {
    totalRows: number;
    incompleteCount: number;
    agreement: CarryoverAgreementSummary;
    disagreements: CarryoverDisagreement[];
  };
  needsFreshReview: {
    count: number;
    refreshedDenominator: number;
    share: number | null;
    rows: CarryoverFreshReviewRow[];
    priorAgreement: CarryoverAgreementSummary;
    priorDisagreements: CarryoverDisagreement[];
  };
  freshReviewWorksheet: CategoryReviewWorksheetPair;
};

const CATEGORY_SET: ReadonlySet<string> = new Set(CATEGORIES);
const WORKSHEET_PAIR_KEYS = ["categories", "reviewers"] as const;
const REVIEWERS_KEYS = ["reviewer1", "reviewer2"] as const;
const WORKSHEET_KEYS = ["reviewer", "categories", "items"] as const;
const ITEM_KEYS = ["id", "name", "description", "category", "reason"] as const;

const compareCodeUnits = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function assertPlainObject(
  value: unknown,
  field: string,
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${field} must be a plain object`);
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    throw new TypeError(`${field} must be a plain object`);
  }
  if (Reflect.ownKeys(value).some((key) => typeof key !== "string")) {
    throw new TypeError(`${field} contains an invalid key`);
  }
  return value as Record<string, unknown>;
}

function assertExactKeys(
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

function assertDenseArray(value: unknown, field: string): unknown[] {
  if (!Array.isArray(value)) {
    throw new TypeError(`${field} must be an array`);
  }
  for (let index = 0; index < value.length; index++) {
    if (!Object.hasOwn(value, index)) {
      throw new TypeError(`${field}[${index}] is missing`);
    }
  }
  return value;
}

function assertFixedCategories(value: unknown, field: string): void {
  const entries = assertDenseArray(value, field);
  if (
    entries.length !== CATEGORIES.length ||
    CATEGORIES.some((category, index) => entries[index] !== category)
  ) {
    throw new TypeError(`${field} must match the fixed CATEGORIES list`);
  }
}

function indexValidatedListings(
  listings: readonly unknown[],
  field: string,
): { map: Map<string, IndexEntry>; ordered: IndexEntry[] } {
  const raw = assertDenseArray(listings, field);
  const map = new Map<string, IndexEntry>();
  const duplicates = new Set<string>();

  for (let index = 0; index < raw.length; index++) {
    const entry = checkIndexEntry(raw[index]);
    if (map.has(entry.id)) {
      duplicates.add(entry.id);
      continue;
    }
    map.set(entry.id, entry);
  }

  if (duplicates.size > 0) {
    const ids = [...duplicates].sort(compareCodeUnits).join(", ");
    throw new TypeError(`${field} has duplicate listing IDs: ${ids}`);
  }

  const ordered = [...map.values()].sort((left, right) =>
    compareCodeUnits(left.id, right.id),
  );
  return { map, ordered };
}

function parseReviewerWorksheet(
  value: unknown,
  field: string,
  expectedReviewer: "reviewer-1" | "reviewer-2",
  previousListings: Map<string, IndexEntry>,
): Map<string, CategoryReviewItem> {
  const sheet = assertPlainObject(value, field);
  assertExactKeys(sheet, WORKSHEET_KEYS, field);

  if (sheet.reviewer !== expectedReviewer) {
    throw new TypeError(`${field}.reviewer must be ${expectedReviewer}`);
  }
  if (!Object.hasOwn(sheet, "categories")) {
    throw new TypeError(`${field}.categories is required`);
  }
  assertFixedCategories(sheet.categories, `${field}.categories`);

  if (!Object.hasOwn(sheet, "items")) {
    throw new TypeError(`${field}.items is required`);
  }
  const rawItems = assertDenseArray(sheet.items, `${field}.items`);
  const items = new Map<string, CategoryReviewItem>();
  const duplicates = new Set<string>();

  for (let index = 0; index < rawItems.length; index++) {
    const itemField = `${field}.items[${index}]`;
    const record = assertPlainObject(rawItems[index], itemField);
    assertExactKeys(record, ITEM_KEYS, itemField);

    for (const required of ["id", "name", "category", "reason"] as const) {
      if (!Object.hasOwn(record, required)) {
        throw new TypeError(`${itemField}.${required} is required`);
      }
    }

    if (typeof record.id !== "string" || record.id.trim().length === 0) {
      throw new TypeError(`${itemField}.id must be a non-empty string`);
    }
    if (typeof record.name !== "string" || record.name.trim().length === 0) {
      throw new TypeError(`${itemField}.name must be a non-empty string`);
    }
    if (
      Object.hasOwn(record, "description") &&
      typeof record.description !== "string"
    ) {
      throw new TypeError(`${itemField}.description must be a string`);
    }
    if (
      typeof record.category !== "string" ||
      (record.category !== "" && !CATEGORY_SET.has(record.category))
    ) {
      throw new TypeError(
        `${itemField}.category must be a fixed category or empty string`,
      );
    }
    if (typeof record.reason !== "string") {
      throw new TypeError(`${itemField}.reason must be a string`);
    }

    if (items.has(record.id)) {
      duplicates.add(record.id);
      continue;
    }

    const copied: CategoryReviewItem = {
      id: record.id,
      name: record.name,
      category: record.category as "" | Category,
      reason: record.reason,
    };
    if (Object.hasOwn(record, "description")) {
      copied.description = record.description as string;
    }
    items.set(record.id, copied);
  }

  if (duplicates.size > 0) {
    const ids = [...duplicates].sort(compareCodeUnits).join(", ");
    throw new TypeError(`${field} has duplicate listing IDs: ${ids}`);
  }

  const extraIds = [...items.keys()]
    .filter((id) => !previousListings.has(id))
    .sort(compareCodeUnits);
  if (extraIds.length > 0) {
    throw new TypeError(
      `${field} contains unknown listing IDs: ${extraIds.join(", ")}`,
    );
  }

  const missingIds = [...previousListings.keys()]
    .filter((id) => !items.has(id))
    .sort(compareCodeUnits);
  if (missingIds.length > 0) {
    throw new TypeError(
      `${field} is missing listing IDs: ${missingIds.join(", ")}`,
    );
  }

  for (const [id, listing] of previousListings) {
    const item = items.get(id)!;
    if (item.name !== listing.name) {
      throw new TypeError(
        `${field} name does not match previousListings for ${id}`,
      );
    }
    if (item.description !== listing.description) {
      throw new TypeError(
        `${field} description does not match previousListings for ${id}`,
      );
    }
  }

  return items;
}

function parsePreviousReview(
  value: unknown,
  previousListings: Map<string, IndexEntry>,
): {
  reviewer1: Map<string, CategoryReviewItem>;
  reviewer2: Map<string, CategoryReviewItem>;
} {
  const pair = assertPlainObject(value, "previousReview");
  assertExactKeys(pair, WORKSHEET_PAIR_KEYS, "previousReview");

  if (!Object.hasOwn(pair, "categories")) {
    throw new TypeError("previousReview.categories is required");
  }
  assertFixedCategories(pair.categories, "previousReview.categories");

  if (!Object.hasOwn(pair, "reviewers")) {
    throw new TypeError("previousReview.reviewers is required");
  }
  const reviewers = assertPlainObject(
    pair.reviewers,
    "previousReview.reviewers",
  );
  assertExactKeys(reviewers, REVIEWERS_KEYS, "previousReview.reviewers");

  if (!Object.hasOwn(reviewers, "reviewer1")) {
    throw new TypeError("previousReview.reviewers.reviewer1 is required");
  }
  if (!Object.hasOwn(reviewers, "reviewer2")) {
    throw new TypeError("previousReview.reviewers.reviewer2 is required");
  }

  return {
    reviewer1: parseReviewerWorksheet(
      reviewers.reviewer1,
      "previousReview.reviewers.reviewer1",
      "reviewer-1",
      previousListings,
    ),
    reviewer2: parseReviewerWorksheet(
      reviewers.reviewer2,
      "previousReview.reviewers.reviewer2",
      "reviewer-2",
      previousListings,
    ),
  };
}

function copyAnswer(item: CategoryReviewItem): CarryoverReviewerAnswer {
  return { category: item.category, reason: item.reason };
}

function buildAgreementSummary(
  agreed: number,
  disagreed: number,
): CarryoverAgreementSummary {
  const denominator = agreed + disagreed;
  return {
    denominator,
    agreed,
    disagreed,
    rate: denominator === 0 ? null : agreed / denominator,
  };
}

/**
 * Measures how much of an existing two-person blind category review still
 * describes a refreshed sample of validated index entries.
 *
 * Entries are matched strictly by stable `id`, and review text is compared by
 * exact `name` and optional `description` shown on the blind worksheets.
 * Version-only replacements are reported separately from changed review text,
 * additions, and removals. Agreement for unchanged review text is reported
 * separately from rows needing another reading, with both denominators and
 * original disagreement reasons. Fresh blind worksheets are always created
 * blank via `createCategoryReviewWorksheet`.
 */
export function measureCategoryReviewVersionCarryover(
  previousListings: readonly unknown[],
  previousReview: CategoryReviewWorksheetPair,
  refreshedListings: readonly unknown[],
): CategoryReviewVersionCarryoverReport {
  const previous = indexValidatedListings(previousListings, "previousListings");
  const refreshed = indexValidatedListings(
    refreshedListings,
    "refreshedListings",
  );
  const prior = parsePreviousReview(previousReview, previous.map);

  const allIds = [
    ...new Set([...previous.map.keys(), ...refreshed.map.keys()]),
  ].sort(compareCodeUnits);

  const unchanged: CarryoverUnchangedRow[] = [];
  const versionOnlyReplacements: CarryoverUnchangedRow[] = [];
  const changedText: CarryoverChangedTextRow[] = [];
  const added: CarryoverAddedRow[] = [];
  const removed: CarryoverRemovedRow[] = [];
  const freshReviewRows: CarryoverFreshReviewRow[] = [];
  const freshReviewEntries: IndexEntry[] = [];

  const unchangedDisagreements: CarryoverDisagreement[] = [];
  const priorDisagreements: CarryoverDisagreement[] = [];

  let unchangedAgreed = 0;
  let unchangedDisagreed = 0;
  let incompleteUnchanged = 0;
  let priorAgreed = 0;
  let priorDisagreed = 0;

  for (const id of allIds) {
    const prevEntry = previous.map.get(id);
    const nextEntry = refreshed.map.get(id);

    if (prevEntry !== undefined && nextEntry === undefined) {
      const r1 = prior.reviewer1.get(id)!;
      const r2 = prior.reviewer2.get(id)!;
      const row: CarryoverRemovedRow = {
        id,
        classification: "removed",
        previousName: prevEntry.name,
        reviewer1: copyAnswer(r1),
        reviewer2: copyAnswer(r2),
      };
      if (prevEntry.version !== undefined) {
        row.previousVersion = prevEntry.version;
      }
      if (prevEntry.description !== undefined) {
        row.previousDescription = prevEntry.description;
      }
      removed.push(row);
      continue;
    }

    if (prevEntry === undefined && nextEntry !== undefined) {
      const row: CarryoverAddedRow = {
        id,
        classification: "added",
        refreshedName: nextEntry.name,
      };
      if (nextEntry.version !== undefined) {
        row.refreshedVersion = nextEntry.version;
      }
      if (nextEntry.description !== undefined) {
        row.refreshedDescription = nextEntry.description;
      }
      added.push(row);
      freshReviewRows.push({ id, reason: "added" });
      freshReviewEntries.push(nextEntry);
      continue;
    }

    const prev = prevEntry!;
    const next = nextEntry!;
    const r1 = prior.reviewer1.get(id)!;
    const r2 = prior.reviewer2.get(id)!;
    const versionChanged = prev.version !== next.version;

    const changedFields: CarryoverTextField[] = [];
    if (prev.name !== next.name) changedFields.push("name");
    if (prev.description !== next.description) {
      changedFields.push("description");
    }

    if (changedFields.length > 0) {
      const row: CarryoverChangedTextRow = {
        id,
        classification: "changed-text",
        versionChanged,
        changedFields,
        previousName: prev.name,
        refreshedName: next.name,
        reviewer1: copyAnswer(r1),
        reviewer2: copyAnswer(r2),
      };
      if (prev.version !== undefined) row.previousVersion = prev.version;
      if (next.version !== undefined) row.refreshedVersion = next.version;
      if (prev.description !== undefined) {
        row.previousDescription = prev.description;
      }
      if (next.description !== undefined) {
        row.refreshedDescription = next.description;
      }
      changedText.push(row);

      freshReviewRows.push({
        id,
        reason: "changed-text",
        changedFields: [...changedFields],
        versionChanged,
      });
      freshReviewEntries.push(next);

      if (r1.category !== "" && r2.category !== "") {
        if (r1.category === r2.category) {
          priorAgreed += 1;
        } else {
          priorDisagreed += 1;
          const disagreement: CarryoverDisagreement = {
            id,
            classification: "changed-text",
            name: prev.name,
            reviewer1: { category: r1.category, reason: r1.reason },
            reviewer2: { category: r2.category, reason: r2.reason },
          };
          if (prev.description !== undefined) {
            disagreement.description = prev.description;
          }
          if (prev.version !== undefined) {
            disagreement.previousVersion = prev.version;
          }
          if (next.version !== undefined) {
            disagreement.refreshedVersion = next.version;
          }
          priorDisagreements.push(disagreement);
        }
      }
      continue;
    }

    const classification = versionChanged
      ? "version-only-replacement"
      : "unchanged";
    const isComplete = r1.category !== "" && r2.category !== "";
    const status = !isComplete
      ? "incomplete"
      : r1.category === r2.category
        ? "agreed"
        : "disagreed";

    const row: CarryoverUnchangedRow = {
      id,
      classification,
      name: next.name,
      reviewer1: copyAnswer(r1),
      reviewer2: copyAnswer(r2),
      status,
    };
    if (next.description !== undefined) {
      row.description = next.description;
    }
    if (prev.version !== undefined) {
      row.previousVersion = prev.version;
    }
    if (next.version !== undefined) {
      row.refreshedVersion = next.version;
    }

    if (classification === "version-only-replacement") {
      versionOnlyReplacements.push(row);
    } else {
      unchanged.push(row);
    }

    if (!isComplete) {
      incompleteUnchanged += 1;
      freshReviewRows.push({
        id,
        reason: "incomplete-answer",
        versionChanged,
      });
      freshReviewEntries.push(next);
    } else if (r1.category === r2.category) {
      unchangedAgreed += 1;
    } else {
      unchangedDisagreed += 1;
      const disagreement: CarryoverDisagreement = {
        id,
        classification,
        name: next.name,
        reviewer1: {
          category: r1.category as Category,
          reason: r1.reason,
        },
        reviewer2: {
          category: r2.category as Category,
          reason: r2.reason,
        },
      };
      if (next.description !== undefined) {
        disagreement.description = next.description;
      }
      if (prev.version !== undefined) {
        disagreement.previousVersion = prev.version;
      }
      if (next.version !== undefined) {
        disagreement.refreshedVersion = next.version;
      }
      unchangedDisagreements.push(disagreement);
    }
  }

  const unchangedReviewTextCount =
    unchanged.length + versionOnlyReplacements.length;
  const refreshedTotal = refreshed.ordered.length;

  return {
    categories: [...CATEGORIES],
    counts: {
      previousTotal: previous.ordered.length,
      refreshedTotal,
      unchanged: unchanged.length,
      versionOnlyReplacements: versionOnlyReplacements.length,
      unchangedReviewText: unchangedReviewTextCount,
      changedText: changedText.length,
      added: added.length,
      removed: removed.length,
      incompleteUnchanged,
      needsFreshReview: freshReviewRows.length,
    },
    unchanged,
    versionOnlyReplacements,
    changedText,
    added,
    removed,
    unchangedReviewText: {
      totalRows: unchangedReviewTextCount,
      incompleteCount: incompleteUnchanged,
      agreement: buildAgreementSummary(unchangedAgreed, unchangedDisagreed),
      disagreements: unchangedDisagreements,
    },
    needsFreshReview: {
      count: freshReviewRows.length,
      refreshedDenominator: refreshedTotal,
      share:
        refreshedTotal === 0 ? null : freshReviewRows.length / refreshedTotal,
      rows: freshReviewRows,
      priorAgreement: buildAgreementSummary(priorAgreed, priorDisagreed),
      priorDisagreements,
    },
    freshReviewWorksheet: createCategoryReviewWorksheet(freshReviewEntries),
  };
}
