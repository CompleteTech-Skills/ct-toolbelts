import {
  applyIndexFilters,
  type FilterName,
  type IndexFilters,
} from "./index-filters.ts";
import type { IndexEntry } from "../../core/src/index-entry.ts";

export type KeptSelectionPreview = {
  scope: string;
  selections: {
    id: string;
    name?: string;
    status: "visible" | "recovered" | "hidden" | "absent";
    recoveredBy: FilterName[];
  }[];
};

const filterNames: readonly FilterName[] = ["task", "category", "kind"];

/** Preview which selected result IDs can be seen after removing one active filter. */
export function previewKeptSelections(
  candidates: readonly IndexEntry[],
  selectedIds: readonly string[],
  filters: IndexFilters,
): KeptSelectionPreview {
  const candidatesById = new Map(
    candidates.map((candidate) => [candidate.id, candidate]),
  );
  const visibleIds = new Set(
    applyIndexFilters(candidates, filters).map(({ id }) => id),
  );
  const recoveredById = new Map<string, FilterName[]>();

  for (const filter of filterNames) {
    if (filters[filter] === undefined) continue;
    const withoutFilter = { ...filters };
    delete withoutFilter[filter];
    for (const { id } of applyIndexFilters(candidates, withoutFilter)) {
      const recoveredBy = recoveredById.get(id) ?? [];
      recoveredBy.push(filter);
      recoveredById.set(id, recoveredBy);
    }
  }

  return {
    scope: `This preview covers the supplied candidate set (${candidates.length} candidates); absent IDs are not evidence of deletion.`,
    selections: selectedIds.map((id) => {
      const candidate = candidatesById.get(id);
      if (candidate === undefined) {
        return { id, status: "absent", recoveredBy: [] };
      }
      if (visibleIds.has(id)) {
        return { id, name: candidate.name, status: "visible", recoveredBy: [] };
      }
      const recoveredBy = recoveredById.get(id) ?? [];
      if (recoveredBy.length > 0) {
        return { id, name: candidate.name, status: "recovered", recoveredBy };
      }
      return { id, name: candidate.name, status: "hidden", recoveredBy: [] };
    }),
  };
}
