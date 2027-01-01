import {
  CATEGORIES,
  type Category,
  type IndexEntry,
} from "../../core/src/index-entry.ts";
import { applyIndexFilters, type IndexFilters } from "./index-filters.ts";
import { el, type PickerView } from "./picker-view.ts";

export type TaskCategoryCrossing = {
  readonly category: Category;
  readonly total: number;
  readonly stated: number;
  readonly inferred: number;
};

export type TaskCategoryCrossings = {
  readonly task: string;
  readonly kind: "skill" | "tool" | "belt" | null;
  readonly resultCount: number;
  readonly categories: readonly TaskCategoryCrossing[];
  readonly missing: { readonly total: number };
};

function categoryCounts(
  entries: readonly IndexEntry[],
  filters: IndexFilters,
): TaskCategoryCrossing[] {
  return CATEGORIES.map((category) => {
    const matches = applyIndexFilters(entries, { ...filters, category });
    const stated = matches.filter(
      (entry) => entry.category?.origin === "stated",
    ).length;
    const inferred = matches.filter(
      (entry) => entry.category?.origin === "worked-out",
    ).length;
    return { category, total: matches.length, stated, inferred };
  });
}

/** Count task matches by category using the index's normal filter semantics. */
export function buildTaskCategoryCrossings(
  entries: readonly IndexEntry[],
  filters: Pick<IndexFilters, "task" | "kind">,
): TaskCategoryCrossings {
  const activeFilters: IndexFilters = {};
  if (filters.task !== undefined) activeFilters.task = filters.task;
  if (filters.kind !== undefined) activeFilters.kind = filters.kind;

  const matches = applyIndexFilters(entries, activeFilters);
  const categories = categoryCounts(entries, activeFilters);
  const missing = matches.filter(
    (entry) => entry.category === undefined,
  ).length;

  return {
    task: filters.task ?? "",
    kind: filters.kind ?? null,
    resultCount: matches.length,
    categories,
    missing: { total: missing },
  };
}

function countLabel(count: number): string {
  return `${count} ${count === 1 ? "entry" : "entries"}`;
}

function crossingText(crossing: TaskCategoryCrossing): string {
  return `${crossing.category}: ${countLabel(crossing.total)}; ${crossing.stated} stated, ${crossing.inferred} inferred (worked out by Tool Belts)`;
}

/** Render a text-only category breakdown with native document reading order. */
export function taskCategoryCrossingsView(
  entries: readonly IndexEntry[],
  filters: Pick<IndexFilters, "task" | "kind">,
): PickerView {
  const summary = buildTaskCategoryCrossings(entries, filters);
  const scope =
    summary.kind === null
      ? "Counts use the supplied entries for this task across all types. Each matching entry is counted once."
      : `Counts use the supplied entries for this task and type (${summary.kind}). Each matching entry is counted once.`;
  const possible = summary.categories.filter((item) => item.total > 0);
  const body = [
    el("h2", {}, "Categories for task"),
    el("p", {}, `Task: ${summary.task || "Any task"}`),
    el("p", {}, `${countLabel(summary.resultCount)} match. ${scope}`),
    ...(summary.resultCount === 0
      ? [el("p", {}, "No categories remain for this task.")]
      : [
          el("h3", {}, "Possible categories"),
          el(
            "ul",
            {},
            ...possible.map((item) => el("li", {}, crossingText(item))),
          ),
          ...(summary.missing.total === 0
            ? []
            : [
                el(
                  "p",
                  {},
                  `Category not known: ${countLabel(summary.missing.total)}. This is separate from entries labelled other.`,
                ),
              ]),
        ]),
  ];

  return {
    title: "Categories for task",
    body,
    announcement: `${summary.resultCount} matching ${summary.resultCount === 1 ? "entry" : "entries"}`,
  };
}
