import type { FieldOrigin, IndexEntry } from "../../core/src/index-entry.ts";
import { taskText } from "../../core/src/index-entry.ts";
import {
  applyIndexFilters,
  type FilterName,
  type IndexFilters,
} from "./index-filters.ts";
import { actionForm, el, type ViewNode } from "./picker-view.ts";

const filterNames: readonly FilterName[] = ["task", "category", "kind"];

function hasFilters(filters: IndexFilters): boolean {
  return filterNames.some((name) => filters[name] !== undefined);
}

function originDescription(origins: ReadonlySet<FieldOrigin>): string {
  if (origins.size > 1) return "mixed stated and worked out by Tool Belts";
  if (origins.has("worked-out")) return "worked out by Tool Belts";
  if (origins.has("stated")) return "stated by the source";
  return "origin unavailable";
}

function originsFor(
  entries: readonly IndexEntry[],
  name: FilterName,
  value: string,
): Set<FieldOrigin> {
  const origins = new Set<FieldOrigin>();
  for (const entry of entries) {
    if (name === "task") {
      if (
        entry.tasks?.value.some(
          (task) => taskText(task).toLowerCase() === value.toLowerCase(),
        )
      ) {
        if (entry.tasks !== undefined) origins.add(entry.tasks.origin);
      }
    } else if (name === "category") {
      if (entry.category?.value === value) origins.add(entry.category.origin);
    } else if (entry.kind.value === value) {
      origins.add(entry.kind.origin);
    }
  }
  return origins;
}

function labelFor(
  name: FilterName,
  value: string,
  entries: readonly IndexEntry[],
): string {
  const label = name === "kind" ? "type" : name;
  return `${label}: ${value} (${originDescription(originsFor(entries, name, value))})`;
}

/** Render removable active choices for a nonempty filtered result set. */
export function filterActiveChoiceSummary(
  entries: readonly IndexEntry[],
  filters: IndexFilters,
  text = "",
): ViewNode | null {
  if (!hasFilters(filters)) return null;
  const matching = applyIndexFilters(entries, filters);
  if (matching.length === 0) return null;

  const controls = filterNames.flatMap((name) => {
    const value = filters[name];
    if (value === undefined) return [];
    const hidden: Record<string, string> = {};
    if (text !== "") hidden.text = text;
    for (const retained of filterNames) {
      if (retained !== name && filters[retained] !== undefined) {
        hidden[retained] = filters[retained]!;
      }
    }
    return [
      actionForm(
        "filter-index",
        hidden,
        el(
          "button",
          { type: "submit", id: `remove-active-${name}` },
          `Remove ${labelFor(name, value, matching)}`,
        ),
      ),
    ];
  });

  return el(
    "section",
    { "aria-label": "Active filters" },
    el("h2", {}, "Active filters"),
    el(
      "p",
      {},
      `Review or remove a filter. ${matching.length} matching ${matching.length === 1 ? "result" : "results"}.`,
    ),
    ...controls,
  );
}
