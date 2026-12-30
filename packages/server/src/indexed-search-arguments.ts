import { CATEGORIES, type Category } from "../../core/src/index-entry.ts";
import type { IndexFilters, IndexQuery } from "../../core/src/index-search.ts";
import type { LocalIndex } from "../../core/src/local-index.ts";
import {
  startLocalQuery,
  type LocalQueryPageOptions,
  type LocalQuerySession,
} from "../../core/src/local-query-pages.ts";

export type SearchToolArgs = {
  query?: unknown;
  category?: unknown;
  type?: unknown;
  task?: unknown;
  use_case?: unknown;
  [key: string]: unknown;
};

const ALLOWED_ARGS = new Set(["query", "category", "type", "task", "use_case"]);
const ALLOWED_TYPES = new Set<"skill" | "tool" | "belt">([
  "skill",
  "tool",
  "belt",
]);
const CATEGORY_SET: ReadonlySet<string> = new Set(CATEGORIES);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function optionalString(
  args: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw new TypeError(`${key} must be a string`);
  }
  return value;
}

export function mapSearchToolArguments(args: unknown): IndexQuery {
  if (!isPlainRecord(args)) {
    throw new TypeError("search arguments must be an object");
  }

  const unsupported = Object.keys(args).filter((key) => !ALLOWED_ARGS.has(key));
  if (unsupported.length > 0) {
    throw new TypeError(
      `Unsupported search filter${unsupported.length === 1 ? "" : "s"}: ${unsupported.join(", ")}. Allowed arguments: query, category, type, task, use_case.`,
    );
  }

  const query: IndexQuery = {};
  const rawQuery = optionalString(args, "query");
  if (rawQuery !== undefined) {
    const trimmed = rawQuery.trim();
    if (trimmed.length > 0) {
      query.text = trimmed;
    }
  }

  const filters: IndexFilters = {};

  const rawType = optionalString(args, "type");
  if (rawType !== undefined) {
    if (!ALLOWED_TYPES.has(rawType as "skill" | "tool" | "belt")) {
      throw new TypeError(
        `Unsupported type filter "${rawType}". Expected one of: skill, tool, belt.`,
      );
    }
    filters.kind = rawType as "skill" | "tool" | "belt";
  }

  const rawCategory = optionalString(args, "category");
  if (rawCategory !== undefined) {
    if (!CATEGORY_SET.has(rawCategory)) {
      throw new TypeError(
        `Unsupported category "${rawCategory}". Valid categories: ${CATEGORIES.join(", ")}.`,
      );
    }
    filters.category = rawCategory as Category;
  }

  const rawTask = optionalString(args, "task");
  if (rawTask !== undefined) {
    const trimmed = rawTask.trim();
    if (trimmed.length > 0) {
      filters.task = trimmed;
    }
  }

  const rawUseCase = optionalString(args, "use_case");
  if (rawUseCase !== undefined) {
    const trimmed = rawUseCase.trim();
    if (trimmed.length > 0) {
      filters.useCase = trimmed;
    }
  }

  if (Object.keys(filters).length > 0) {
    query.filters = filters;
  }

  if (query.text === undefined && query.filters === undefined) {
    throw new TypeError(
      "Search requires a non-blank query or at least one meaningful filter (category, type, task, use_case).",
    );
  }

  return query;
}

export function startIndexedSearch(
  index: Pick<LocalIndex, "all">,
  args: unknown,
  pageOptions?: LocalQueryPageOptions,
): LocalQuerySession {
  const query = mapSearchToolArguments(args);
  if (pageOptions !== undefined) {
    if (pageOptions.limit !== undefined) query.limit = pageOptions.limit;
    if (pageOptions.offset !== undefined) query.offset = pageOptions.offset;
  }
  return startLocalQuery(index, query);
}
