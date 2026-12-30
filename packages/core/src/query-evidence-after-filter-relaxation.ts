import type { IndexEntry } from "./index-entry.ts";
import {
  searchIndex,
  type FieldMatch,
  type HiddenHit,
  type IndexFilters,
  type IndexHit,
  type IndexQuery,
  type IndexSearchResult,
} from "./index-search.ts";

export type FilterName = keyof IndexFilters;

export type FilterRelaxationOptions = {
  /** Maximum number of newly visible examples to return (1 to 50, default 5). */
  maxExamples?: number;
};

export type RevealedMatch = {
  readonly id: string;
  readonly line: string;
  readonly matched: readonly FieldMatch[];
  /** Zero-based position in the relaxed search result ordering. */
  readonly relaxedIndex: number;
  /** True when the relaxed match falls past the first page. */
  readonly beyondFirstPage: boolean;
};

export type FilterRelaxationExplanation = {
  readonly filter: FilterName;
  readonly removed: boolean;
  readonly remainingFilters: Readonly<IndexFilters>;
  readonly pageLimit: number;
  readonly baseline: {
    readonly total: number;
    readonly firstPageCount: number;
    readonly beyondFirstPageTotal: number;
    readonly hiddenTotal: number;
    readonly hiddenPreviewCount: number;
  };
  readonly relaxed: {
    readonly total: number;
    readonly hiddenTotal: number;
    readonly hiddenBest: readonly HiddenHit[];
  };
  readonly revealed: {
    readonly total: number;
    readonly beyondFirstPageTotal: number;
    readonly truncated: boolean;
    readonly examples: readonly RevealedMatch[];
  };
};

const DEFAULT_LIMIT = 5;
const DEFAULT_MAX_EXAMPLES = 5;
const MAX_LIMIT = 50;
const WORD_RE = /[\p{L}\p{M}\p{N}]/u;

const VALID_FILTERS: ReadonlySet<string> = new Set<FilterName>([
  "kind",
  "category",
  "task",
  "useCase",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isFilterActive(filters: IndexFilters, filter: FilterName): boolean {
  const value = filters[filter];
  if (value === undefined) return false;
  if (filter === "task" || filter === "useCase") {
    return typeof value === "string" && WORD_RE.test(value.normalize("NFKC"));
  }
  return true;
}

function cloneFilters(filters: IndexFilters | undefined): IndexFilters {
  if (filters === undefined) return {};
  if (!isRecord(filters)) {
    throw new TypeError("query.filters must be an object");
  }
  const copy: IndexFilters = {};
  if (filters.kind !== undefined) copy.kind = filters.kind;
  if (filters.category !== undefined) copy.category = filters.category;
  if (filters.task !== undefined) copy.task = filters.task;
  if (filters.useCase !== undefined) copy.useCase = filters.useCase;
  return copy;
}

function withoutFilter(
  filters: IndexFilters,
  filter: FilterName,
): IndexFilters {
  const remaining: IndexFilters = {};
  if (filter !== "kind" && filters.kind !== undefined) {
    remaining.kind = filters.kind;
  }
  if (filter !== "category" && filters.category !== undefined) {
    remaining.category = filters.category;
  }
  if (filter !== "task" && filters.task !== undefined) {
    remaining.task = filters.task;
  }
  if (filter !== "useCase" && filters.useCase !== undefined) {
    remaining.useCase = filters.useCase;
  }
  return remaining;
}

function hasAnyFilter(filters: IndexFilters): boolean {
  return (
    filters.kind !== undefined ||
    filters.category !== undefined ||
    filters.task !== undefined ||
    filters.useCase !== undefined
  );
}

function collectAllPages(
  entries: readonly IndexEntry[],
  text: string,
  filters: IndexFilters,
): {
  hits: IndexHit[];
  total: number;
  hidden: IndexSearchResult["hidden"];
} {
  const hits: IndexHit[] = [];
  let offset = 0;
  let total = 0;
  let hidden: IndexSearchResult["hidden"] = { total: 0, best: [] };
  const includeFilters = hasAnyFilter(filters);

  for (;;) {
    const pageQuery: IndexQuery = includeFilters
      ? { text, filters, limit: MAX_LIMIT, offset }
      : { text, limit: MAX_LIMIT, offset };
    const page = searchIndex(entries, pageQuery);
    if (offset === 0) {
      total = page.total;
      hidden = page.hidden;
    }
    hits.push(...page.hits);
    if (page.nextOffset === undefined) break;
    offset = page.nextOffset;
  }

  return { hits, total, hidden };
}

function cloneHiddenBest(hiddenBest: readonly HiddenHit[]): HiddenHit[] {
  return hiddenBest.map((item) => ({
    id: item.id,
    line: item.line,
    hiddenBy: [...item.hiddenBy],
  }));
}

/**
 * Explain which previously hidden matches become visible when a single named
 * filter is removed from a text query, reusing `searchIndex` for both passes.
 */
export function explainFilterRelaxation(
  entries: readonly IndexEntry[],
  query: IndexQuery,
  filter: FilterName,
  options?: FilterRelaxationOptions,
): FilterRelaxationExplanation {
  if (!isRecord(query)) {
    throw new TypeError("query must be an object");
  }
  if (
    typeof query.text !== "string" ||
    !WORD_RE.test(query.text.normalize("NFKC"))
  ) {
    throw new TypeError("query.text must contain at least one searchable word");
  }
  if (typeof filter !== "string" || !VALID_FILTERS.has(filter)) {
    throw new TypeError(
      'filter must be one of "kind", "category", "task", or "useCase"',
    );
  }

  const pageLimit = query.limit === undefined ? DEFAULT_LIMIT : query.limit;
  if (
    typeof pageLimit !== "number" ||
    !Number.isInteger(pageLimit) ||
    pageLimit < 1 ||
    pageLimit > MAX_LIMIT
  ) {
    throw new RangeError(`limit must be an integer from 1 to ${MAX_LIMIT}`);
  }

  let maxExamples = DEFAULT_MAX_EXAMPLES;
  if (options !== undefined) {
    if (!isRecord(options)) {
      throw new TypeError("options must be an object");
    }
    if (options.maxExamples !== undefined) {
      if (
        typeof options.maxExamples !== "number" ||
        !Number.isInteger(options.maxExamples) ||
        options.maxExamples < 1 ||
        options.maxExamples > MAX_LIMIT
      ) {
        throw new RangeError(
          `maxExamples must be an integer from 1 to ${MAX_LIMIT}`,
        );
      }
      maxExamples = options.maxExamples;
    }
  }

  const baselineFilters = cloneFilters(query.filters);
  const removed = isFilterActive(baselineFilters, filter);
  const remainingFilters = withoutFilter(baselineFilters, filter);

  const baselinePass = collectAllPages(entries, query.text, baselineFilters);
  const relaxedPass = removed
    ? collectAllPages(entries, query.text, remainingFilters)
    : baselinePass;

  const baselineVisibleIds = new Set(baselinePass.hits.map((hit) => hit.id));
  const baselineFirstPageCount = Math.min(baselinePass.total, pageLimit);
  const baselineBeyondFirstPageTotal = Math.max(
    0,
    baselinePass.total - pageLimit,
  );

  let revealedTotal = 0;
  let revealedBeyondFirstPageTotal = 0;
  const examples: RevealedMatch[] = [];

  for (let index = 0; index < relaxedPass.hits.length; index++) {
    const hit = relaxedPass.hits[index]!;
    if (baselineVisibleIds.has(hit.id)) continue;

    const beyondFirstPage = index >= pageLimit;
    revealedTotal += 1;
    if (beyondFirstPage) {
      revealedBeyondFirstPageTotal += 1;
    }
    if (examples.length < maxExamples) {
      examples.push({
        id: hit.id,
        line: hit.line,
        matched: hit.matched.map((item) => ({
          field: item.field,
          word: item.word,
        })),
        relaxedIndex: index,
        beyondFirstPage,
      });
    }
  }

  return {
    filter,
    removed,
    remainingFilters,
    pageLimit,
    baseline: {
      total: baselinePass.total,
      firstPageCount: baselineFirstPageCount,
      beyondFirstPageTotal: baselineBeyondFirstPageTotal,
      hiddenTotal: baselinePass.hidden.total,
      hiddenPreviewCount: baselinePass.hidden.best.length,
    },
    relaxed: {
      total: relaxedPass.total,
      hiddenTotal: relaxedPass.hidden.total,
      hiddenBest: cloneHiddenBest(relaxedPass.hidden.best),
    },
    revealed: {
      total: revealedTotal,
      beyondFirstPageTotal: revealedBeyondFirstPageTotal,
      truncated: revealedTotal > examples.length,
      examples,
    },
  };
}
