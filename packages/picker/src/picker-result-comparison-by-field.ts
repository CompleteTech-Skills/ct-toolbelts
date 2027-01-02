import type { SkippedSource } from "../../core/src/parallel-search.ts";
import type { ResultRow } from "./search-view.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

type SelectedColumn =
  | { readonly id: string; readonly row: ResultRow }
  | { readonly id: string; readonly row: null };

function uniqueInOrder(values: readonly string[]): string[] {
  const seen = new Set<string>();
  return values.filter((value) => {
    if (seen.has(value)) return false;
    seen.add(value);
    return true;
  });
}

function selectedColumns(
  rows: readonly ResultRow[],
  selectedIds: readonly string[],
): SelectedColumn[] {
  const byId = new Map<string, ResultRow>();
  for (const row of rows) {
    if (!byId.has(row.id)) byId.set(row.id, row);
  }
  return uniqueInOrder(selectedIds).map((id) => ({
    id,
    row: byId.get(id) ?? null,
  }));
}

function scoreSources(columns: readonly SelectedColumn[]): string[] {
  const sources: string[] = [];
  for (const column of columns) {
    if (column.row === null) continue;
    for (const score of column.row.scores) {
      if (!sources.includes(score.source)) sources.push(score.source);
    }
  }
  return sources;
}

function cellText(
  column: SelectedColumn,
  field: "kind" | "provider" | "trust" | "sources" | "description",
): string {
  if (column.row === null) return "Selection no longer available";
  const row = column.row;
  switch (field) {
    case "kind":
      return row.kind;
    case "provider":
      return row.provider ?? "Provider not known";
    case "trust":
      return row.trust || "Trust not supplied";
    case "sources":
      return row.sources.length ? row.sources.join(", ") : "No sources listed";
    case "description":
      return row.description?.trim()
        ? row.description
        : "No description supplied";
  }
}

function scoreCell(column: SelectedColumn, source: string): string {
  if (column.row === null) return "Selection no longer available";
  const scores = column.row.scores.filter((score) => score.source === source);
  if (scores.length === 0) return "No score reported";
  return scores
    .map(
      (score) =>
        `${source}: ${score.label} ${String(score.value)}${score.max === undefined ? "" : ` / ${String(score.max)}`}`,
    )
    .join("; ");
}

function skippedSourcesView(
  skipped: readonly SkippedSource[],
): ViewNode | null {
  if (skipped.length === 0) return null;
  const reasonLabels: Record<SkippedSource["reason"], string> = {
    offline: "Offline",
    "limit-reached": "Rate limit reached",
    "sign-in-needed": "Sign-in needed",
    "bad-response": "Invalid response",
    "not-installed": "Not installed",
    timeout: "Timed out",
    error: "Search failed",
  };
  return el(
    "section",
    { "aria-label": "Skipped sources" },
    el("h2", {}, "Skipped sources"),
    el(
      "ul",
      {},
      ...skipped.map((entry) =>
        el(
          "li",
          {},
          `${entry.source}: ${reasonLabels[entry.reason]}${entry.message ? `: ${entry.message}` : ""}`,
        ),
      ),
    ),
  );
}

/** Build a read-only field comparison in the caller's selected ID order. */
export function pickerResultComparisonByField(
  rows: readonly ResultRow[],
  selectedIds: readonly string[],
  skipped: readonly SkippedSource[] = [],
): PickerView {
  const columns = selectedColumns(rows, selectedIds);
  const body: ViewNode[] = [];
  if (columns.length === 0) {
    body.push(el("p", {}, "No results selected."));
  } else {
    const headers = [
      el("th", { scope: "col" }, "Field"),
      ...columns.map((column) =>
        el(
          "th",
          { scope: "col" },
          column.row === null
            ? `Unavailable selection (${column.id})`
            : `${column.row.name} (${column.id})`,
        ),
      ),
    ];
    const fields = [
      "kind",
      "provider",
      "trust",
      "sources",
      "description",
    ] as const;
    const tableRows: ViewNode[] = fields.map((field) =>
      el(
        "tr",
        {},
        el(
          "th",
          { scope: "row" },
          field === "kind"
            ? "Item kind"
            : field[0]!.toUpperCase() + field.slice(1),
        ),
        ...columns.map((column) => el("td", {}, cellText(column, field))),
      ),
    );
    for (const source of scoreSources(columns)) {
      tableRows.push(
        el(
          "tr",
          {},
          el("th", { scope: "row" }, `Scores from ${source}`),
          ...columns.map((column) => el("td", {}, scoreCell(column, source))),
        ),
      );
    }
    body.push(
      el(
        "table",
        { "aria-label": "Selected results compared by field" },
        el("thead", {}, el("tr", {}, ...headers)),
        el("tbody", {}, ...tableRows),
      ),
    );
  }
  const skippedView = skippedSourcesView(skipped);
  if (skippedView !== null) body.push(skippedView);
  return { title: "Compare selected results", body, announcement: null };
}
