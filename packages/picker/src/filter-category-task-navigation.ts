import { taskText, type IndexEntry } from "../../core/src/index-entry.ts";
import {
  hasEffectiveQueryText,
  rankIndexEntries,
} from "../../core/src/index-search.ts";
import { applyIndexFilters, type IndexFilters } from "./index-filters.ts";
import { actionForm, el, type ViewElement } from "./picker-view.ts";

type TaskChoice = {
  value: string;
  ids: Set<string>;
  stated: number;
};

// Use the same case-insensitive identity as applyIndexFilters, keeping the
// original task text separate from the count and origin shown to the user.
function taskChoices(entries: readonly IndexEntry[]): Map<string, TaskChoice> {
  const choices = new Map<string, TaskChoice>();
  for (const { id, tasks } of entries) {
    if (!tasks) continue;
    for (const task of tasks.value) {
      const value = taskText(task);
      const key = value.toLowerCase();
      let choice = choices.get(key);
      if (!choice) {
        choice = { value, ids: new Set(), stated: 0 };
        choices.set(key, choice);
      }
      if (choice.ids.has(id)) continue;
      choice.ids.add(id);
      if (tasks.origin === "stated") choice.stated++;
    }
  }
  return choices;
}

function optionFor(choice: TaskChoice, activeTask?: string): ViewElement {
  const total = choice.ids.size;
  const inferred = total - choice.stated;
  const origins = [];
  if (choice.stated) origins.push(`${choice.stated} stated by the source`);
  if (inferred) origins.push(`${inferred} inferred by Tool Belts`);
  const value = activeTask ?? choice.value;
  return el(
    "option",
    { value, ...(activeTask === undefined ? {} : { selected: true }) },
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
  const choices = taskChoices(matches);
  const active = task?.toLowerCase();
  const retained: Record<string, string> = {};
  if (text !== "") retained.text = text;
  if (kind !== undefined) retained.kind = kind;

  const content = [];
  if (text !== "") content.push(el("p", {}, `Search results for “${text}”`));
  if (choices.size === 0) {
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

  if (choices.size > 0 || task !== undefined) {
    const options = [el("option", { value: "" }, "Any task")];
    if (task !== undefined && !choices.has(task.toLowerCase())) {
      options.push(
        el("option", { value: task, selected: true }, `${task} (unavailable)`),
      );
      content.push(el("p", {}, "Choose Any task to remove the task filter."));
    }
    for (const [key, choice] of choices) {
      options.push(optionFor(choice, key === active ? task : undefined));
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
