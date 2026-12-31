import { taskText, type IndexEntry } from "../../core/src/index-entry.ts";
import {
  hasEffectiveQueryText,
  rankIndexEntries,
  searchValueMatchesQueryWord,
} from "../../core/src/index-search.ts";
import { applyIndexFilters, type IndexFilters } from "./index-filters.ts";
import { actionForm, el, type ViewElement } from "./picker-view.ts";

// Keep the first spelling of each case-insensitive menu option.
function taskLabels(entries: readonly IndexEntry[]): Map<string, string> {
  const labels = new Map<string, string>();
  for (const { tasks } of entries) {
    if (!tasks) continue;
    for (const task of tasks.value) {
      const value = taskText(task);
      const key = value.toLowerCase();
      if (!labels.has(key)) labels.set(key, value);
    }
  }
  return labels;
}

function taskCounts(entries: readonly IndexEntry[], value: string) {
  const ids = new Set<string>();
  let stated = 0;
  for (const { id, tasks } of entries) {
    if (!tasks || ids.has(id)) continue;
    // Navigation requires all filter words to match within a single label.
    if (
      tasks.value.some((task) =>
        searchValueMatchesQueryWord(taskText(task), value),
      )
    ) {
      ids.add(id);
      if (tasks.origin === "stated") stated++;
    }
  }
  return { total: ids.size, stated };
}

function optionFor(
  value: string,
  selected: boolean,
  { total, stated }: ReturnType<typeof taskCounts>,
): ViewElement {
  const inferred = total - stated;
  const origins = [];
  if (stated) origins.push(`${stated} stated by the source`);
  if (inferred) origins.push(`${inferred} inferred by Tool Belts`);
  return el(
    "option",
    { value, ...(selected ? { selected: true } : {}) },
    `${value} (${total} ${total === 1 ? "item" : "items"}, ${origins.join(", ")})`,
  );
}

/**
 * Build a section for the existing filter-index action from the current
 * local snapshot, with origins already supplied. Keep the query and type
 * fixed while offering replacements for the task across all result pages.
 */
export function categoryTaskNavigationSection(
  entries: readonly IndexEntry[],
  filters: IndexFilters,
  text = "",
): ViewElement | null {
  const { category, kind, task } = filters;
  if (category === undefined) return null;

  const scoped = applyIndexFilters(entries, { category, kind });
  const matches = hasEffectiveQueryText(text)
    ? rankIndexEntries(scoped, { text }).visible.map(({ entry }) => entry)
    : scoped;
  const labels = taskLabels(matches);
  const retained: Record<string, string> = {};
  if (text !== "") retained.text = text;
  if (kind !== undefined) retained.kind = kind;

  const content = [];
  if (text !== "") content.push(el("p", {}, `Search results for “${text}”`));
  if (labels.size === 0) {
    content.push(
      el(
        "p",
        {},
        matches.length === 0
          ? "No items match this category and the current search filters."
          : "No tasks are listed for these items.",
      ),
    );
  }

  if (labels.size > 0 || task !== undefined) {
    const options = [el("option", { value: "" }, "Any task")];
    if (task !== undefined) labels.set(task.toLowerCase(), task);
    for (const value of labels.values()) {
      const counts = taskCounts(matches, value);
      if (counts.total === 0) {
        options.push(
          el("option", { value, selected: true }, `${value} (unavailable)`),
        );
        content.push(el("p", {}, "Choose Any task to remove the task filter."));
      } else {
        options.push(optionFor(value, value === task, counts));
      }
    }
    content.push(
      actionForm(
        "filter-index",
        { ...retained, category },
        el("label", { for: "category-task" }, `Task in ${category}`),
        el("select", { id: "category-task", name: "task" }, ...options),
        el(
          "button",
          { id: "apply-category-task", type: "submit" },
          "Apply task filter",
        ),
      ),
    );
  }

  return el(
    "section",
    { "aria-labelledby": "category-task-heading" },
    el(
      "h2",
      { id: "category-task-heading" },
      `Tasks in ${category}${kind ? ` (${kind})` : ""}`,
    ),
    ...content,
    actionForm(
      "filter-index",
      { ...retained, ...(task === undefined ? {} : { task }) },
      el(
        "button",
        { id: "clear-task-category", type: "submit" },
        `Clear category filter (${category})`,
      ),
    ),
  );
}
