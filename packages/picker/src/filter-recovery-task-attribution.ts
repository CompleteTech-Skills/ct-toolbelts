import { taskText, type IndexEntry } from "../../core/src/index-entry.ts";
import type { FilterName, IndexFilters } from "./index-filters.ts";
import { buildCategoryTaskProvenance } from "./filter-category-task-provenance.ts";
import { previewKeptSelections } from "./filter-removal-kept-selection.ts";
import { actionForm, el, type PickerView } from "./picker-view.ts";

export type RecoveredTaskEvidence = {
  readonly id: string;
  readonly name: string;
  readonly status: "stated" | "inferred" | "none";
  readonly tasks: readonly string[];
};

export type FilterRecoveryTaskAttribution = {
  readonly filter: Extract<FilterName, "category" | "task">;
  readonly remainingFilters: Readonly<IndexFilters>;
  readonly rows: readonly RecoveredTaskEvidence[];
  readonly provenance: ReturnType<typeof buildCategoryTaskProvenance>;
};

export type FilterRecoveryTaskAttributionPreview = {
  readonly suggestions: readonly FilterRecoveryTaskAttribution[];
};

/**
 * Explain which previously selected identities return when an empty category
 * and task combination loses one filter. Provenance is calculated only from
 * the selected identities that the proposed removal actually recovers.
 */
export function previewFilterRecoveryTaskAttribution(
  candidates: readonly IndexEntry[],
  selectedIds: readonly string[],
  filters: IndexFilters,
): FilterRecoveryTaskAttributionPreview | null {
  if (
    filters.category === undefined ||
    filters.task === undefined ||
    candidates.some(
      (entry) =>
        entry.category?.value === filters.category &&
        entry.tasks?.value.some(
          (task) =>
            taskText(task).toLowerCase() === filters.task?.toLowerCase(),
        ) &&
        (filters.kind === undefined || entry.kind.value === filters.kind),
    )
  ) {
    return null;
  }

  const kept = previewKeptSelections(candidates, selectedIds, filters);
  const suggestions: FilterRecoveryTaskAttribution[] = [];
  for (const filter of ["category", "task"] as const) {
    const remainingFilters: IndexFilters = { ...filters };
    delete remainingFilters[filter];
    const rows = kept.selections
      .filter(
        (selection) =>
          selection.status === "recovered" &&
          selection.recoveredBy.includes(filter),
      )
      .flatMap((selection) => {
        const entry = candidates.find(({ id }) => id === selection.id);
        if (!entry || selection.name === undefined) return [];
        return [
          {
            id: entry.id,
            name: entry.name,
            status: entry.tasks
              ? entry.tasks.origin === "stated"
                ? ("stated" as const)
                : ("inferred" as const)
              : ("none" as const),
            tasks: entry.tasks?.value.map(taskText) ?? [],
          },
        ];
      });
    if (rows.length === 0) continue;
    const recovered = rows.flatMap((row) => {
      const entry = candidates.find(({ id }) => id === row.id);
      return entry ? [entry] : [];
    });
    suggestions.push({
      filter,
      remainingFilters,
      rows,
      provenance: buildCategoryTaskProvenance(recovered, remainingFilters),
    });
  }
  return { suggestions };
}

function evidenceLabel(status: RecoveredTaskEvidence["status"]): string {
  if (status === "stated") return "task evidence stated by the source";
  if (status === "inferred") return "task evidence worked out by Tool Belts";
  return "no task evidence recorded";
}

/** Render the selected-result preview without changing picker navigation. */
export function filterRecoveryTaskAttributionView(
  preview: FilterRecoveryTaskAttributionPreview,
  filters: IndexFilters,
): PickerView | null {
  if (preview.suggestions.length === 0) return null;
  const body = preview.suggestions.map((suggestion) => {
    const label = suggestion.filter === "category" ? "category" : "task";
    const value = filters[suggestion.filter];
    const sectionId = `filter-recovery-task-${suggestion.filter}`;
    const rows = suggestion.rows.map((row) =>
      el(
        "li",
        {},
        el("strong", {}, `${row.name} [${row.id}]`),
        el("p", {}, evidenceLabel(row.status)),
        el(
          "p",
          {},
          row.tasks.length ? `Tasks: ${row.tasks.join(", ")}.` : "Tasks: none.",
        ),
      ),
    );
    return el(
      "section",
      { "aria-labelledby": `${sectionId}-heading` },
      el(
        "h2",
        { id: `${sectionId}-heading` },
        `Remove the ${label} filter “${value}”`,
      ),
      el(
        "p",
        {},
        `${rows.length} previously selected ${rows.length === 1 ? "result would" : "results would"} return.`,
      ),
      el("ul", {}, ...rows),
      actionForm(
        "filter-index",
        suggestion.remainingFilters,
        el(
          "button",
          { id: sectionId, type: "submit" },
          `Remove ${label} filter`,
        ),
      ),
    );
  });
  return {
    title: "Previously selected results after filter removal",
    announcement: preview.suggestions
      .map(
        (suggestion) =>
          `${suggestion.rows.length} selected ${suggestion.rows.length === 1 ? "result returns" : "results return"} when the ${suggestion.filter} filter is removed.`,
      )
      .join(" "),
    body,
  };
}
