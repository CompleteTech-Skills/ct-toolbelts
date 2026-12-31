import { taskText, type IndexEntry } from "../../core/src/index-entry.ts";
import {
  hasEffectiveQueryText,
  searchIndex,
  searchValueMatchesQueryWord,
} from "../../core/src/index-search.ts";
import { inferFields } from "../../core/src/infer-fields.ts";
import type { FilteredNavigationState } from "./filtered-result-navigation.ts";
import {
  applyIndexFilters,
  taskOptions,
  type IndexFilters,
} from "./index-filters.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

const kinds = ["skill", "tool", "belt"] as const;

export type TaskKindAvailability = {
  readonly value: string;
  readonly selected: boolean;
  readonly counts: Readonly<Record<IndexEntry["kind"]["value"], number>>;
  readonly inferredOnly: boolean;
  readonly description: string;
};

// Keep the same spelling groups as the filtered navigation select.
function searchTaskKey(value: string): string {
  return value.normalize("NFKC").toLowerCase();
}

function describeTask(
  entries: readonly IndexEntry[],
  value: string,
  filters: IndexFilters,
): TaskKindAvailability {
  const ids = {
    skill: new Set<string>(),
    tool: new Set<string>(),
    belt: new Set<string>(),
  };
  let stated = false;
  let inferred = false;
  for (const { id, kind, tasks } of entries) {
    // All query words must match within one label, even on a multi-task item.
    if (
      !tasks?.value.some((task) =>
        searchValueMatchesQueryWord(taskText(task), value),
      )
    )
      continue;
    ids[kind.value].add(id);
    if (tasks.origin === "stated") stated = true;
    else inferred = true;
  }

  const counts = {
    skill: ids.skill.size,
    tool: ids.tool.size,
    belt: ids.belt.size,
  };
  const labels = kinds.map((kind) => {
    const count = counts[kind];
    const selected = filters.kind === kind ? " (selected)" : "";
    return `${count} ${kind}${count === 1 ? "" : "s"}${selected}`;
  });
  if (!stated && !inferred) labels.push("unavailable");
  else if (!stated) labels.push("task inferred only by Tool Belts");
  else if (inferred) labels.push("includes stated and inferred task labels");

  return {
    value,
    selected: value === filters.task,
    counts,
    inferredOnly: inferred && !stated,
    description: labels.join(", "),
  };
}

/** Pass the full current picker snapshot with field origins, before paging. */
export function buildTaskKindAvailability(
  entries: readonly IndexEntry[],
  filters: IndexFilters,
  text = "",
): TaskKindAvailability[] {
  const { category, task } = filters;
  if (category === undefined) return [];

  const scoped = applyIndexFilters(entries, { category });
  // Test membership without changing the order or ranking the results again.
  const matches = hasEffectiveQueryText(text)
    ? scoped.filter((entry) => searchIndex([entry], { text }).total > 0)
    : scoped;
  const values = taskOptions(matches, searchTaskKey);
  if (task) {
    const index = values.findIndex(
      (value) =>
        value.toLowerCase() === task.toLowerCase() &&
        searchTaskKey(value) === searchTaskKey(task),
    );
    // Keep the submitted spelling even if the last item for it disappeared.
    if (index < 0) values.push(task);
    else values[index] = task;
  }
  return values.map((value) => describeTask(matches, value, filters));
}

/**
 * Use the same raw snapshot as filtered navigation. Only the task options
 * change, leaving the native controls, page and recovery actions in place.
 */
export function taskKindAvailabilityView(
  entries: readonly IndexEntry[],
  {
    view,
    filters,
    text,
  }: Pick<FilteredNavigationState, "view" | "filters" | "text">,
): PickerView {
  if (filters.category === undefined) return view;

  function annotate(node: ViewNode): ViewNode {
    if (typeof node === "string") return node;
    if (node.tag === "select" && node.attrs.id === "filter-task") {
      const choices = buildTaskKindAvailability(
        entries.map(inferFields),
        filters,
        text,
      );
      return {
        ...node,
        children: [
          el("option", { value: "" }, "Any"),
          ...choices.map(({ value, selected, description }) =>
            el(
              "option",
              { value, ...(selected ? { selected: true } : {}) },
              `${value} — ${description}`,
            ),
          ),
        ],
      };
    }
    return { ...node, children: node.children.map(annotate) };
  }

  return { ...view, body: view.body.map(annotate) };
}
