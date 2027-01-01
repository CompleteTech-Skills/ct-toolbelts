import { CATEGORIES, type Category } from "./index-entry.ts";
import type {
  CategoryReviewItem,
  CategoryReviewWorksheet,
} from "./category-review-worksheet.ts";

export type CategoryWorksheetTextIssueCode =
  | "invalid-document"
  | "wrong-reviewer"
  | "invalid-categories"
  | "missing"
  | "duplicate"
  | "added"
  | "changed-name"
  | "changed-description"
  | "invalid-category"
  | "other-reason-required";

export type CategoryWorksheetTextIssue = {
  code: CategoryWorksheetTextIssueCode;
  id?: string;
  message: string;
};

export type CategoryWorksheetTextImportResult = {
  accepted: boolean;
  complete: boolean;
  issues: CategoryWorksheetTextIssue[];
  worksheet?: CategoryReviewWorksheet;
};

const categorySet: ReadonlySet<string> = new Set(CATEGORIES);
const compareIds = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function copyItem(item: CategoryReviewItem): CategoryReviewItem {
  return {
    id: item.id,
    name: item.name,
    ...(item.description === undefined
      ? {}
      : { description: item.description }),
    category: item.category,
    reason: item.reason,
  };
}

type RowChoiceIssueCode = "invalid-category" | "other-reason-required";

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

function validateRowChoice(
  category: unknown,
  reason: unknown,
): RowChoiceIssueCode | undefined {
  if (
    category !== "" &&
    (typeof category !== "string" || !categorySet.has(category))
  ) {
    return "invalid-category";
  }
  if (
    category === "other" &&
    (typeof reason !== "string" || reason.trim().length === 0)
  ) {
    return "other-reason-required";
  }
  return undefined;
}

function validateWorksheet(
  value: unknown,
  field: string,
): asserts value is CategoryReviewWorksheet {
  if (!isRecord(value) || !Array.isArray(value.items)) {
    throw new TypeError(`${field} must be a category review worksheet`);
  }
  if (value.reviewer !== "reviewer-1" && value.reviewer !== "reviewer-2") {
    throw new TypeError(`${field}.reviewer is invalid`);
  }
  if (!hasExactCategories(value.categories)) {
    throw new TypeError(
      `${field}.categories must match the fixed category list`,
    );
  }
  const seen = new Set<string>();
  for (let index = 0; index < value.items.length; index++) {
    if (!Object.hasOwn(value.items, index)) {
      throw new TypeError(`${field}.items[${index}] is missing`);
    }
    const item: unknown = value.items[index];
    if (
      !isRecord(item) ||
      typeof item.id !== "string" ||
      item.id.length === 0 ||
      typeof item.name !== "string" ||
      item.name.length === 0 ||
      (item.description !== undefined &&
        typeof item.description !== "string") ||
      (item.category !== "" && typeof item.category !== "string") ||
      typeof item.reason !== "string"
    ) {
      throw new TypeError(`${field}.items[${index}] is invalid`);
    }
    const choiceIssue = validateRowChoice(item.category, item.reason);
    if (choiceIssue === "invalid-category") {
      throw new TypeError(`${field}.items[${index}].category is invalid`);
    }
    if (choiceIssue === "other-reason-required") {
      throw new TypeError(
        `${field}.items[${index}].reason is required for category other`,
      );
    }
    if (seen.has(item.id))
      throw new TypeError(`${field} has duplicate ID ${item.id}`);
    seen.add(item.id);
  }
}

/** Encodes exactly one reviewer's blind worksheet as editable, reversible JSON text. */
export function exportCategoryReviewWorksheetText(
  worksheet: CategoryReviewWorksheet,
): string {
  validateWorksheet(worksheet, "worksheet");
  return `${JSON.stringify(
    {
      reviewer: worksheet.reviewer,
      categories: [...worksheet.categories],
      items: worksheet.items.map(copyItem),
    },
    null,
    2,
  )}\n`;
}

/** Reads one completed or in-progress reviewer document against its original sheet. */
export function importCategoryReviewWorksheetText(
  original: CategoryReviewWorksheet,
  text: string,
): CategoryWorksheetTextImportResult {
  validateWorksheet(original, "original");
  if (typeof text !== "string") {
    return {
      accepted: false,
      complete: false,
      issues: [{ code: "invalid-document", message: "Document must be text." }],
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return {
      accepted: false,
      complete: false,
      issues: [
        { code: "invalid-document", message: "Document is not valid JSON." },
      ],
    };
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.items)) {
    return {
      accepted: false,
      complete: false,
      issues: [
        {
          code: "invalid-document",
          message:
            "Document must contain a reviewer worksheet and items array.",
        },
      ],
    };
  }

  const issues: CategoryWorksheetTextIssue[] = [];
  if (parsed.reviewer !== original.reviewer) {
    issues.push({
      code: "wrong-reviewer",
      message: `Expected ${original.reviewer}.`,
    });
  }
  if (!hasExactCategories(parsed.categories)) {
    issues.push({
      code: "invalid-categories",
      message: "Category choices do not match the fixed list.",
    });
  }

  const baseline = new Map(original.items.map((item) => [item.id, item]));
  const rows = new Map<string, Record<string, unknown>[]>();
  for (let index = 0; index < parsed.items.length; index++) {
    const row = parsed.items[index] as unknown;
    if (!isRecord(row) || typeof row.id !== "string" || row.id.length === 0) {
      issues.push({
        code: "invalid-document",
        message: `items[${index}] must have a non-empty ID.`,
      });
      continue;
    }
    if (
      Object.keys(row).some(
        (key) =>
          !["id", "name", "description", "category", "reason"].includes(key),
      )
    ) {
      issues.push({
        code: "invalid-document",
        id: row.id,
        message: `Listing ${row.id} has an unexpected field.`,
      });
    }
    const matches = rows.get(row.id) ?? [];
    matches.push(row);
    rows.set(row.id, matches);
  }

  for (const id of [...new Set([...baseline.keys(), ...rows.keys()])].sort(
    compareIds,
  )) {
    const source = baseline.get(id);
    const matches = rows.get(id) ?? [];
    if (!source) {
      issues.push({ code: "added", id, message: `Unexpected listing ${id}.` });
      continue;
    }
    if (matches.length === 0) {
      issues.push({ code: "missing", id, message: `Missing listing ${id}.` });
      continue;
    }
    if (matches.length > 1) {
      issues.push({
        code: "duplicate",
        id,
        message: `Listing ${id} appears ${matches.length} times.`,
      });
    }
    for (const row of matches) {
      if (row.name !== source.name) {
        issues.push({
          code: "changed-name",
          id,
          message: `Name changed for listing ${id}.`,
        });
      }
      if (row.description !== source.description) {
        issues.push({
          code: "changed-description",
          id,
          message: `Description changed for listing ${id}.`,
        });
      }
      const choiceIssue = validateRowChoice(row.category, row.reason);
      if (choiceIssue === "invalid-category") {
        issues.push({
          code: "invalid-category",
          id,
          message: `Invalid category for listing ${id}.`,
        });
      } else if (choiceIssue === "other-reason-required") {
        issues.push({
          code: "other-reason-required",
          id,
          message: `Listing ${id} needs a reason for category other.`,
        });
      }
      if (typeof row.reason !== "string") {
        issues.push({
          code: "invalid-document",
          id,
          message: `Reason for listing ${id} must be text.`,
        });
      }
    }
  }

  const accepted = issues.length === 0;
  const complete =
    accepted &&
    parsed.items.every(
      (row) =>
        isRecord(row) &&
        typeof row.category === "string" &&
        row.category !== "",
    );
  if (!accepted) return { accepted: false, complete: false, issues };

  const worksheet: CategoryReviewWorksheet = {
    reviewer: original.reviewer,
    categories: [...CATEGORIES],
    items: parsed.items.map((row) => {
      const item = row as Record<string, unknown>;
      const copied: CategoryReviewItem = {
        id: item.id as string,
        name: item.name as string,
        category: item.category as "" | Category,
        reason: item.reason as string,
      };
      if (item.description !== undefined)
        copied.description = item.description as string;
      return copied;
    }),
  };
  return { accepted: true, complete, issues: [], worksheet };
}
