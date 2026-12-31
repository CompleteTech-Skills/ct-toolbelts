import type { IndexEntry } from "./index-entry.ts";
import {
  searchValueMatchesQueryWord,
  type FieldMatch,
  type IndexHit,
  type IndexQuery,
} from "./index-search.ts";
import { taskText } from "./index-entry.ts";

export type QueryMatchPage = {
  readonly query: Omit<IndexQuery, "offset">;
  /** An opaque object shared by pages read from one immutable index snapshot. */
  readonly snapshot: object;
  readonly offset: number;
  readonly hits: readonly IndexHit[];
  /** Entries corresponding to hits on this page, in any order. */
  readonly entries: readonly IndexEntry[];
};

export type QueryPageFieldValue<T> = {
  readonly id: string;
  readonly value: T;
  readonly origin: "stated" | "worked-out";
};

export type QueryPageMatchContinuity = {
  readonly tasks: {
    readonly new: readonly QueryPageFieldValue<{
      verb: string;
      object: string;
    }>[];
    readonly repeated: readonly QueryPageFieldValue<{
      verb: string;
      object: string;
    }>[];
  };
  readonly categories: {
    readonly new: readonly QueryPageFieldValue<string>[];
    readonly repeated: readonly QueryPageFieldValue<string>[];
  };
};

type PageFieldValues = {
  tasks: QueryPageFieldValue<{ verb: string; object: string }>[];
  categories: QueryPageFieldValue<string>[];
};

function queryKey(query: Omit<IndexQuery, "offset">): string {
  if (query === null || typeof query !== "object" || Array.isArray(query)) {
    throw new TypeError("page.query must be an object");
  }
  if (Object.hasOwn(query, "offset")) {
    throw new TypeError("page.query must not include offset");
  }
  const filters = query.filters;
  if (
    filters !== undefined &&
    (filters === null || typeof filters !== "object" || Array.isArray(filters))
  ) {
    throw new TypeError("page.query.filters must be an object");
  }
  return JSON.stringify({
    text: query.text,
    limit: query.limit,
    filters:
      filters === undefined
        ? undefined
        : Object.fromEntries(
            Object.entries(filters).sort(([a], [b]) =>
              a < b ? -1 : a > b ? 1 : 0,
            ),
          ),
  });
}

function validatePage(page: QueryMatchPage, label: string): void {
  if (page === null || typeof page !== "object" || Array.isArray(page)) {
    throw new TypeError(`${label} must be an object`);
  }
  if (page.snapshot === null || typeof page.snapshot !== "object") {
    throw new TypeError(`${label}.snapshot must be an object`);
  }
  if (!Number.isSafeInteger(page.offset) || page.offset < 0) {
    throw new RangeError(`${label}.offset must be a non-negative safe integer`);
  }
  if (!Array.isArray(page.hits) || !Array.isArray(page.entries)) {
    throw new TypeError(`${label}.hits and ${label}.entries must be arrays`);
  }
  if (page.hits.length !== page.entries.length) {
    throw new TypeError(
      `${label} must provide one corresponding entry for each hit`,
    );
  }
}

function fieldValues(page: QueryMatchPage): PageFieldValues {
  const entries = new Map<string, IndexEntry>();
  for (const entry of page.entries) {
    if (entries.has(entry.id))
      throw new TypeError("page.entries must have unique IDs");
    entries.set(entry.id, entry);
  }

  const tasks: PageFieldValues["tasks"] = [];
  const categories: PageFieldValues["categories"] = [];
  for (const hit of page.hits) {
    const entry = entries.get(hit.id);
    if (entry === undefined)
      throw new TypeError(`No entry corresponds to hit ${hit.id}`);
    const matchedTasks = hit.matched.filter((item) => item.field === "task");
    if (matchedTasks.length > 0 && entry.tasks !== undefined) {
      for (const value of entry.tasks.value) {
        if (
          page.query.filters?.task !== undefined &&
          !searchValueMatchesQueryWord(taskText(value), page.query.filters.task)
        )
          continue;
        if (
          !matchedTasks.some((item) =>
            searchValueMatchesQueryWord(taskText(value), item.word),
          )
        )
          continue;
        tasks.push({
          id: entry.id,
          value: { verb: value.verb, object: value.object },
          origin: entry.tasks.origin,
        });
      }
    }
    const matchedCategories = hit.matched.filter(
      (item) => item.field === "category",
    );
    if (
      entry.category !== undefined &&
      matchedCategories.some((item) =>
        searchValueMatchesQueryWord(entry.category!.value, item.word),
      )
    ) {
      categories.push({
        id: entry.id,
        value: entry.category.value,
        origin: entry.category.origin,
      });
    }
  }
  return { tasks, categories };
}

function taskKey(value: { verb: string; object: string }): string {
  return JSON.stringify([value.verb, value.object]);
}

function partition<T>(
  previous: readonly QueryPageFieldValue<T>[],
  current: readonly QueryPageFieldValue<T>[],
  key: (value: T) => string,
): { new: QueryPageFieldValue<T>[]; repeated: QueryPageFieldValue<T>[] } {
  const earlier = new Set(previous.map((item) => key(item.value)));
  const fresh: QueryPageFieldValue<T>[] = [];
  const repeated: QueryPageFieldValue<T>[] = [];
  for (const item of current) {
    (earlier.has(key(item.value)) ? repeated : fresh).push(item);
  }
  return { new: fresh, repeated };
}

/** Compare field values supported by existing match evidence on consecutive pages. */
export function compareQueryPageMatchContinuity(
  previous: QueryMatchPage,
  current: QueryMatchPage,
): QueryPageMatchContinuity {
  validatePage(previous, "previous");
  validatePage(current, "current");
  if (queryKey(previous.query) !== queryKey(current.query)) {
    throw new TypeError("Pages must use the same query");
  }
  if (previous.snapshot !== current.snapshot) {
    throw new TypeError("Pages must use the same index snapshot");
  }
  if (current.offset !== previous.offset + previous.hits.length) {
    throw new RangeError("Pages must be consecutive");
  }

  const before = fieldValues(previous);
  const after = fieldValues(current);
  return {
    tasks: partition(before.tasks, after.tasks, taskKey),
    categories: partition(
      before.categories,
      after.categories,
      (value) => value,
    ),
  };
}
