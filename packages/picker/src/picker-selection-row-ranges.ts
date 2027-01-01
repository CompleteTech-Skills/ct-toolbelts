import { el, type ViewNode } from "./picker-view.ts";
import type { ResultRow, SearchState } from "./search-view.ts";

export type SelectionRowRange = {
  readonly startRow: number;
  readonly endRow: number;
  readonly startIndex: number;
  readonly endIndex: number;
  readonly startId: string;
  readonly endId: string;
  readonly startLabel: string;
  readonly endLabel: string;
  readonly count: number;
};

export type SelectionRowRangeSummary = {
  readonly state: SearchState["state"];
  readonly totalRows: number;
  readonly totalSelectedIds: number;
  readonly visibleSelectedCount: number;
  readonly outsideVisibleCount: number;
  readonly outsideVisibleIds: readonly string[];
  readonly isOffline: boolean;
  readonly isPartial: boolean;
  readonly skippedCount: number;
  readonly ranges: readonly SelectionRowRange[];
  readonly visual: ViewNode;
  readonly spoken: string;
};

type SelectedPosition = {
  readonly index: number;
  readonly rowNumber: number;
  readonly row: ResultRow;
};

function countWord(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function buildRanges(
  positions: readonly SelectedPosition[],
): SelectionRowRange[] {
  const ranges: SelectionRowRange[] = [];
  for (const position of positions) {
    const previous = ranges[ranges.length - 1];
    if (previous !== undefined && position.rowNumber === previous.endRow + 1) {
      ranges[ranges.length - 1] = {
        ...previous,
        endRow: position.rowNumber,
        endIndex: position.index,
        endId: position.row.id,
        endLabel: position.row.name,
        count: previous.count + 1,
      };
    } else {
      ranges.push({
        startRow: position.rowNumber,
        endRow: position.rowNumber,
        startIndex: position.index,
        endIndex: position.index,
        startId: position.row.id,
        endId: position.row.id,
        startLabel: position.row.name,
        endLabel: position.row.name,
        count: 1,
      });
    }
  }
  return ranges;
}

function formatRangeVisual(range: SelectionRowRange): string {
  if (range.startRow === range.endRow) {
    return `Row ${range.startRow}: ${range.startLabel}`;
  }
  return `Rows ${range.startRow}\u2013${range.endRow}: ${range.startLabel} to ${range.endLabel}`;
}

function formatRangeSpoken(range: SelectionRowRange): string {
  if (range.startRow === range.endRow) {
    return `Row ${range.startRow}: ${range.startLabel}`;
  }
  return `Rows ${range.startRow} to ${range.endRow}: ${range.startLabel} to ${range.endLabel}`;
}

function statusPrefix(
  isOffline: boolean,
  isPartial: boolean,
  skippedCount: number,
): string | null {
  if (isOffline && isPartial) {
    return `Offline partial results (${countWord(skippedCount, "skipped source", "skipped sources")}).`;
  }
  if (isOffline) {
    return "Offline results.";
  }
  if (isPartial) {
    return `Partial results (${countWord(skippedCount, "skipped source", "skipped sources")}).`;
  }
  return null;
}

/**
 * Recompute a read-only summary of visible selected positions grouped into
 * contiguous ranges in current result order. Follows search-view selection
 * rules: belts are not selectable item rows and identities are matched by id.
 */
export function summarizeSelectionRowRanges(
  state: SearchState,
): SelectionRowRangeSummary {
  if (state.state !== "results" && state.state !== "offline") {
    const message =
      state.state === "loading"
        ? "Searching. Selected row ranges will update when results arrive."
        : state.state === "error"
          ? "Search failed. Selected row ranges are unavailable."
          : "No search results yet. No selected results.";
    return {
      state: state.state,
      totalRows: 0,
      totalSelectedIds: 0,
      visibleSelectedCount: 0,
      outsideVisibleCount: 0,
      outsideVisibleIds: [],
      isOffline: false,
      isPartial: false,
      skippedCount: 0,
      ranges: [],
      visual: el(
        "section",
        {
          id: "selection-row-ranges",
          "aria-label": "Selected result row ranges",
        },
        el("h2", {}, "Selected result row ranges"),
        el("p", {}, message),
      ),
      spoken: message,
    };
  }

  const selectedIds = new Set(state.selectedIds ?? []);
  const positions: SelectedPosition[] = [];
  const visibleSelectedIds = new Set<string>();

  for (let index = 0; index < state.rows.length; index++) {
    const row = state.rows[index]!;
    if (row.kind === "belt") continue;
    if (!selectedIds.has(row.id)) continue;
    visibleSelectedIds.add(row.id);
    positions.push({ index, rowNumber: index + 1, row });
  }

  const outsideVisibleIds: string[] = [];
  for (const id of selectedIds) {
    if (!visibleSelectedIds.has(id)) {
      outsideVisibleIds.push(id);
    }
  }

  const ranges = buildRanges(positions);
  const isOffline = state.state === "offline";
  const skippedCount = state.skipped.length;
  const isPartial = skippedCount > 0;
  const prefix = statusPrefix(isOffline, isPartial, skippedCount);

  const visibleCount = positions.length;
  const outsideCount = outsideVisibleIds.length;
  const outsideText =
    outsideCount === 0
      ? "0 selected identities outside visible results."
      : `${countWord(outsideCount, "selected identity", "selected identities")} outside visible results.`;

  const children: ViewNode[] = [el("h2", {}, "Selected result row ranges")];
  if (prefix !== null) {
    children.push(el("p", {}, prefix));
  }

  const spokenParts: string[] = [];
  if (prefix !== null) spokenParts.push(prefix);

  if (state.rows.length === 0) {
    const emptyLine = "No visible results.";
    children.push(el("p", {}, emptyLine));
    children.push(el("p", {}, outsideText));
    spokenParts.push(emptyLine, outsideText);
  } else if (ranges.length === 0) {
    const noneLine =
      outsideCount > 0
        ? "No selected rows in visible results."
        : "No selected rows.";
    children.push(el("p", {}, noneLine));
    children.push(el("p", {}, outsideText));
    spokenParts.push(noneLine, outsideText);
  } else {
    const overview = `${countWord(visibleCount, "visible selected row", "visible selected rows")} in ${countWord(ranges.length, "range", "ranges")}.`;
    children.push(el("p", {}, overview));
    children.push(
      el(
        "ol",
        { "aria-label": "Contiguous selected row ranges" },
        ...ranges.map((range) => el("li", {}, formatRangeVisual(range))),
      ),
    );
    children.push(el("p", {}, outsideText));
    spokenParts.push(
      overview,
      `${ranges.map(formatRangeSpoken).join("; ")}.`,
      outsideText,
    );
  }

  return {
    state: state.state,
    totalRows: state.rows.length,
    totalSelectedIds: selectedIds.size,
    visibleSelectedCount: visibleCount,
    outsideVisibleCount: outsideCount,
    outsideVisibleIds,
    isOffline,
    isPartial,
    skippedCount,
    ranges,
    visual: el(
      "section",
      {
        id: "selection-row-ranges",
        "aria-label": "Selected result row ranges",
      },
      ...children,
    ),
    spoken: spokenParts.join(" "),
  };
}
