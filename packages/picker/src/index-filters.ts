import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
} from "./picker-view.ts";
import {
  CATEGORIES,
  taskText,
  type Category,
  type FieldOrigin,
  type IndexEntry,
} from "../../core/src/index-entry.ts";

export type IndexFilters = {
  task?: string;
  category?: Category;
  kind?: "skill" | "tool" | "belt";
};
export type FilterName = "task" | "category" | "kind";

const filterNames: readonly FilterName[] = ["task", "category", "kind"];
const kinds = ["skill", "tool", "belt"] as const;

export function readIndexFilters(
  values: ActionValues,
): { ok: true; filters: IndexFilters } | { ok: false; message: string } {
  const keys = Object.keys(values);
  if (
    keys.some(
      (key) => key !== "action" && !filterNames.includes(key as FilterName),
    ) ||
    (Object.hasOwn(values, "action") &&
      (values.action?.length !== 1 || values.action[0] !== "filter-index"))
  ) {
    return { ok: false, message: "Unknown filter" };
  }

  const filters: IndexFilters = {};
  for (const name of filterNames) {
    if (!Object.hasOwn(values, name)) continue;
    const supplied = values[name];
    if (!Array.isArray(supplied) || supplied.length !== 1) {
      return { ok: false, message: `Choose one ${name} filter` };
    }
    const value = supplied[0];
    if (typeof value !== "string") {
      return { ok: false, message: `Invalid ${name} filter` };
    }
    if (value === "") continue;
    if (name === "task") {
      if (value.length > 250) {
        return {
          ok: false,
          message: "Task filters must be at most 250 characters",
        };
      }
      filters.task = value;
    } else if (name === "category") {
      if (!(CATEGORIES as readonly string[]).includes(value)) {
        return { ok: false, message: "Unknown category filter" };
      }
      filters.category = value as Category;
    } else {
      if (!(kinds as readonly string[]).includes(value)) {
        return { ok: false, message: "Unknown type filter" };
      }
      filters.kind = value as (typeof kinds)[number];
    }
  }
  return { ok: true, filters };
}

export function applyIndexFilters(
  entries: readonly IndexEntry[],
  filters: IndexFilters,
): IndexEntry[] {
  const task = filters.task?.toLowerCase();
  return entries.filter((entry) => {
    if (
      task !== undefined &&
      !entry.tasks?.value.some((item) => taskText(item).toLowerCase() === task)
    ) {
      return false;
    }
    if (
      filters.category !== undefined &&
      entry.category?.value !== filters.category
    ) {
      return false;
    }
    if (filters.kind !== undefined && entry.kind.value !== filters.kind) {
      return false;
    }
    return true;
  });
}

export function suggestRemoval(
  entries: readonly IndexEntry[],
  filters: IndexFilters,
): { filter: FilterName; found: number }[] {
  if (applyIndexFilters(entries, filters).length !== 0) return [];
  return filterNames
    .flatMap((filter) => {
      if (filters[filter] === undefined) return [];
      const without = { ...filters };
      delete without[filter];
      const found = applyIndexFilters(entries, without).length;
      return found > 0 ? [{ filter, found }] : [];
    })
    .sort(
      (left, right) =>
        right.found - left.found ||
        filterNames.indexOf(left.filter) - filterNames.indexOf(right.filter),
    );
}

function originText(origin: FieldOrigin): string {
  return origin === "worked-out"
    ? "worked out by Tool Belts"
    : "stated by the source";
}

function categoryText(category: IndexEntry["category"]): string {
  return category === undefined
    ? "Category not known"
    : `${category.value} (${originText(category.origin)})`;
}

function hiddenFilters(
  filters: IndexFilters,
  omit?: FilterName,
): Record<string, string> {
  const hidden: Record<string, string> = {};
  for (const name of filterNames) {
    const value = filters[name];
    if (name !== omit && value !== undefined) hidden[name] = value;
  }
  return hidden;
}

type OptionOrigin = FieldOrigin | "mixed";

function optionOrigins(
  name: FilterName,
  entries: readonly IndexEntry[],
): Map<string, OptionOrigin> {
  const origins = new Map<string, OptionOrigin>();
  function record(key: string, origin: FieldOrigin) {
    const previous = origins.get(key);
    origins.set(
      key,
      previous === undefined || previous === origin ? origin : "mixed",
    );
  }

  for (const entry of entries) {
    if (name === "task") {
      if (entry.tasks === undefined) continue;
      for (const task of entry.tasks.value) {
        record(taskText(task).toLowerCase(), entry.tasks.origin);
      }
    } else {
      const field = entry[name];
      if (field !== undefined) record(field.value, field.origin);
    }
  }
  return origins;
}

function optionOriginText(origin: OptionOrigin | undefined): string {
  if (origin === undefined) return "no matching entries";
  if (origin === "mixed") {
    return `some ${originText("stated")}, some ${originText("worked-out")}`;
  }
  return originText(origin);
}

function selectField(
  name: FilterName,
  label: string,
  current: string | undefined,
  options: readonly string[],
  entries: readonly IndexEntry[],
): ReturnType<typeof el> {
  const origins = optionOrigins(name, entries);
  let selected = current;
  let values = options;
  let unavailableTask = false;
  if (name === "task" && current !== undefined) {
    // Matching ignores case, but a native single select must submit one spelling.
    const key = current.toLowerCase();
    const matches = (value: string) => value.toLowerCase() === key;
    const available = options.includes(current)
      ? current
      : options.find(matches);
    if (available === undefined) {
      unavailableTask = true;
      values = [current, ...options];
    } else {
      selected = available;
      values = options.filter(
        (value) => value === available || !matches(value),
      );
    }
  }
  return el(
    "label",
    {},
    label,
    el(
      "select",
      { name },
      el("option", { value: "" }, "Any"),
      ...values.map((value) => {
        const key = name === "task" ? value.toLowerCase() : value;
        const detail =
          unavailableTask && value === current
            ? "no longer available"
            : optionOriginText(origins.get(key));
        return el(
          "option",
          { value, ...(value === selected ? { selected: true } : {}) },
          `${value} (${detail})`,
        );
      }),
    ),
  );
}

/** Keep one observed spelling per lowercase key and, for navigation, search key. */
export function taskOptions(
  entries: readonly IndexEntry[],
  searchKey?: (value: string) => string,
): string[] {
  const byKey = new Map<string, Map<string, string>>();
  for (const entry of entries) {
    for (const task of entry.tasks?.value ?? []) {
      const value = taskText(task);
      const key = value.toLowerCase();
      let group = byKey.get(key);
      if (group === undefined) {
        group = new Map();
        byKey.set(key, group);
      }
      const variant = searchKey?.(value) ?? key;
      const existing = group.get(variant);
      if (existing === undefined || value < existing) {
        group.set(variant, value);
      }
    }
  }
  return [...byKey.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .flatMap(([, group]) => [...group.values()].sort());
}

export function indexFilterView(
  entries: readonly IndexEntry[],
  filters: IndexFilters,
): PickerView {
  const isEmptyIndex = entries.length === 0;
  const matches = applyIndexFilters(entries, filters);
  const tasks = taskOptions(entries);
  // Each option replaces just its own filter when submitted.
  const { task, category, kind } = filters;
  const entriesWithoutCategory = applyIndexFilters(entries, { task, kind });
  const form = actionForm(
    "filter-index",
    {},
    selectField(
      "task",
      "Task",
      task,
      tasks,
      applyIndexFilters(entries, { category, kind }),
    ),
    selectField(
      "category",
      "Category",
      category,
      CATEGORIES,
      entriesWithoutCategory,
    ),
    selectField(
      "kind",
      "Type",
      kind,
      kinds,
      applyIndexFilters(entries, { task, category }),
    ),
    el("button", { type: "submit" }, "Show results"),
  );

  if (isEmptyIndex) {
    const hasActiveFilters = filterNames.some(
      (name) => filters[name] !== undefined,
    );
    return {
      title: "Browse index",
      body: [
        form,
        el(
          "section",
          {},
          el("h2", {}, "Empty index"),
          el(
            "p",
            {},
            hasActiveFilters
              ? "There are no indexed items to browse. Removing filters will not show results until items are indexed."
              : "There are no indexed items to browse.",
          ),
        ),
      ],
      announcement: "0 results; there are no indexed items to browse",
    };
  }

  const unknownCategoryCount = entriesWithoutCategory.filter(
    (entry) => entry.category === undefined,
  ).length;

  const suggestions = suggestRemoval(entries, filters);
  const first = suggestions[0];
  const hasOnlyCategoryFilter =
    filters.category !== undefined &&
    filters.task === undefined &&
    filters.kind === undefined;
  const hasEquivalentRecoveryAction =
    matches.length === 0 &&
    (suggestions.some((suggestion) => suggestion.filter === "category") ||
      (first === undefined && hasOnlyCategoryFilter));

  const categoryCounts = CATEGORIES.flatMap((category) => {
    const count = applyIndexFilters(entries, { ...filters, category }).length;
    return count > 0 ? [{ category, count }] : [];
  });
  const unknownCategoryNote =
    unknownCategoryCount > 0
      ? [
          el(
            "p",
            {},
            unknownCategoryCount === 1
              ? "1 otherwise matching entry has no category (Category not known). Choosing other selects only entries labelled other."
              : `${unknownCategoryCount} otherwise matching entries have no category (Category not known). Choosing other selects only entries labelled other.`,
          ),
        ]
      : [];
  const clearCategoryControl =
    filters.category !== undefined && !hasEquivalentRecoveryAction
      ? [
          actionForm(
            "filter-index",
            hiddenFilters(filters, "category"),
            el(
              "button",
              { type: "submit" },
              `Clear category filter (${entriesWithoutCategory.length} ${entriesWithoutCategory.length === 1 ? "result" : "results"})`,
            ),
          ),
        ]
      : [];
  const browse = el(
    "section",
    {},
    el("h2", {}, "Browse by category"),
    ...unknownCategoryNote,
    ...categoryCounts.map(({ category, count }) =>
      actionForm(
        "filter-index",
        { ...hiddenFilters(filters, "category"), category },
        el("button", { type: "submit" }, `${category} (${count})`),
      ),
    ),
    ...clearCategoryControl,
  );

  const resultNodes = matches.map((entry) => {
    const taskOrigin = entry.tasks?.origin;
    const taskItems = entry.tasks?.value.length
      ? entry.tasks.value.map((task) =>
          el("li", {}, `${taskText(task)} (${originText(taskOrigin!)})`),
        )
      : [el("li", {}, "None listed")];
    return el(
      "section",
      {},
      el("h3", {}, entry.name),
      el(
        "p",
        {},
        "Type: ",
        entry.kind.value,
        ` (${originText(entry.kind.origin)})`,
      ),
      el("p", {}, "Category: ", categoryText(entry.category)),
      el("p", {}, "Tasks:"),
      el("ul", {}, ...taskItems),
    );
  });

  const announcement = `${matches.length} ${matches.length === 1 ? "result" : "results"}${first === undefined ? "" : `; remove the ${first.filter} filter (${first.found} results)`}`;
  const body = [form, browse];
  if (matches.length > 0) {
    body.push(el("section", {}, el("h2", {}, "Results"), ...resultNodes));
  } else {
    body.push(el("p", {}, "No results match these filters."));
    if (first === undefined) {
      body.push(
        actionForm(
          "filter-index",
          {},
          el("button", { type: "submit" }, "Remove all filters"),
        ),
      );
    } else {
      for (const suggestion of suggestions) {
        body.push(
          actionForm(
            "filter-index",
            hiddenFilters(filters, suggestion.filter),
            el(
              "button",
              { type: "submit" },
              `Remove the ${suggestion.filter} filter (${suggestion.found} results)`,
            ),
          ),
        );
      }
    }
  }
  return { title: "Browse index", body, announcement };
}
