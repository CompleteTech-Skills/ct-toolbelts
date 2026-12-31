import {
  CATEGORIES,
  type Category,
  type IndexEntry,
} from "../../core/src/index-entry.ts";
import { applyIndexFilters, type IndexFilters } from "./index-filters.ts";
import { el, type PickerView } from "./picker-view.ts";

const kinds = ["skill", "tool", "belt"] as const;
type Kind = (typeof kinds)[number];
const headings = { skill: "Skills", tool: "Tools", belt: "Belts" };

type Cell = { readonly total: number; readonly workedOut: number };
type Row = {
  readonly category: Category | null;
  readonly cells: Readonly<Record<Kind, Cell>>;
};

export type CategoryKindGrid = {
  readonly filters: Readonly<IndexFilters>;
  readonly taskCount: number;
  readonly currentCount: number;
  readonly rows: readonly Row[];
};

/** Only the task narrows the table. The other filters identify the current selection. */
export function buildCategoryKindGrid(
  entries: readonly IndexEntry[],
  { task, category, kind }: IndexFilters,
): CategoryKindGrid {
  const matches = applyIndexFilters(entries, { task });
  const rows = [...CATEGORIES, null].map((category) => ({
    category,
    cells: {
      skill: { total: 0, workedOut: 0 },
      tool: { total: 0, workedOut: 0 },
      belt: { total: 0, workedOut: 0 },
    },
  }));
  const byCategory = new Map(rows.map((row) => [row.category, row.cells]));
  for (const entry of matches) {
    const cells = byCategory.get(entry.category?.value ?? null)!;
    const cell = cells[entry.kind.value];
    cell.total++;
    if (entry.category?.origin === "worked-out") cell.workedOut++;
  }
  return {
    filters: { task, category, kind },
    taskCount: matches.length,
    currentCount: applyIndexFilters(matches, { category, kind }).length,
    rows,
  };
}

function resultCount(count: number): string {
  return `${count} ${count === 1 ? "result" : "results"}`;
}

function selectionSummary(grid: CategoryKindGrid): string {
  const { category, kind, task } = grid.filters;
  if (grid.taskCount === 0) {
    return task === undefined
      ? "No entries in the index."
      : "No results for this task.";
  }
  if (grid.currentCount > 0) {
    return `${resultCount(grid.currentCount)} with the current filters.`;
  }
  if (category === undefined || kind === undefined) {
    const filter = category === undefined ? "type" : "category";
    return `No results match. Remove the ${filter} filter to see ${resultCount(grid.taskCount)}.`;
  }

  const currentRow = grid.rows.find((row) => row.category === category)!;
  const sameRow = kinds.flatMap((type) => {
    const count = currentRow.cells[type].total;
    return count ? [`${count} ${type}${count === 1 ? "" : "s"}`] : [];
  });
  const sameColumn = grid.rows.flatMap((row) => {
    const count = row.cells[kind].total;
    if (!count) return [];
    return [
      row.category === null
        ? `${count} uncategorized`
        : `${count} in ${row.category}`,
    ];
  });
  const messages = [`No ${kind}s in ${category}.`];
  if (sameRow.length) {
    messages.push(`Remove the type filter to see ${sameRow.join(", ")}.`);
  }
  if (sameColumn.length) {
    messages.push(
      `Remove the category filter to see ${sameColumn.join(", ")}.`,
    );
  }
  if (!sameRow.length && !sameColumn.length) {
    messages.push(
      `Remove both the category and type filters to see ${resultCount(grid.taskCount)}.`,
    );
  }
  return messages.join(" ");
}

/** Native table navigation leaves the picker's filter controls and actions unchanged. */
export function categoryKindGridView(
  entries: readonly IndexEntry[],
  filters: IndexFilters,
): PickerView {
  const grid = buildCategoryKindGrid(entries, filters);
  const { task, category, kind } = grid.filters;
  const title = "Categories by type";
  const heading = `${title} — ${task ?? "Any task"}`;
  const announcement = selectionSummary(grid);
  const header = el(
    "tr",
    {},
    el("th", { scope: "col" }, "Category"),
    ...kinds.map((type) =>
      el(
        "th",
        { scope: "col" },
        headings[type] + (type === kind ? " (current type)" : ""),
      ),
    ),
  );
  const rows = grid.rows.map((row) =>
    el(
      "tr",
      {},
      el(
        "th",
        { scope: "row" },
        (row.category ?? "Uncategorized") +
          (row.category === category ? " (current category)" : ""),
      ),
      ...kinds.map((type) => {
        const cell = row.cells[type];
        return el(
          "td",
          {},
          row.category === null
            ? String(cell.total)
            : `${cell.total} (${cell.workedOut} worked out)`,
        );
      }),
    ),
  );

  return {
    title,
    announcement,
    body: [
      el("h2", {}, heading),
      el("p", {}, announcement),
      el(
        "p",
        {},
        "Each entry counts once. The number in parentheses counts entries whose category was worked out by Tool Belts.",
      ),
      el(
        "p",
        {},
        "Uncategorized entries have no category. The “other” row counts only entries labelled “other”.",
      ),
      el(
        "table",
        { "aria-label": heading },
        el("thead", {}, header),
        el("tbody", {}, ...rows),
      ),
    ],
  };
}
