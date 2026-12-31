import {
  loadedItemsView,
  sortBySize,
  type LoadedRow,
  type LoadedSnapshot,
} from "./loaded-items.ts";
import { el, type PickerView, type ViewElement } from "./picker-view.ts";

export type UnloadSizeConcentration = {
  loadedByKind: { skill: number; tool: number };
  stayingByKind: { skill: number; tool: number };
  loadedTotal: number;
  stayingTotal: number;
  largestLoadedRows: Array<LoadedRow & { percentOfLoaded: number | null }>;
};

function totals(rows: readonly LoadedRow[]): {
  byKind: { skill: number; tool: number };
  total: number;
} {
  const byKind = { skill: 0, tool: 0 };
  for (const row of rows) byKind[row.kind] += row.tokens;
  return { byKind, total: byKind.skill + byKind.tool };
}

/** Summarizes estimated token totals from the exact snapshot rendered by the picker. */
export function summarizeUnloadSizeConcentration(
  snapshot: LoadedSnapshot,
): UnloadSizeConcentration {
  const loaded = totals(snapshot.loaded);
  const staying = totals(snapshot.staying);
  const ordered = sortBySize(snapshot.loaded);
  const largest = ordered[0]?.tokens;
  const largestLoadedRows =
    largest === undefined
      ? []
      : ordered
          .filter((row) => row.tokens === largest)
          .map((row) => ({
            ...row,
            percentOfLoaded:
              loaded.total === 0
                ? null
                : Math.round((row.tokens / loaded.total) * 1000) / 10,
          }));

  return {
    loadedByKind: loaded.byKind,
    stayingByKind: staying.byKind,
    loadedTotal: loaded.total,
    stayingTotal: staying.total,
    largestLoadedRows,
  };
}

function kindTotals(
  label: string,
  totalsByKind: { skill: number; tool: number },
): string {
  return `${label}: skills ${totalsByKind.skill}, tools ${totalsByKind.tool} tokens (estimate)`;
}

/** Renders read-only kind totals and every row tied for largest among loaded rows. */
export function unloadSizeConcentrationSection(
  snapshot: LoadedSnapshot,
): ViewElement {
  const summary = summarizeUnloadSizeConcentration(snapshot);
  const largestText =
    summary.largestLoadedRows.length === 0
      ? "No loaded rows to compare."
      : summary.largestLoadedRows
          .map((row) => {
            const share =
              row.percentOfLoaded === null
                ? "share unavailable because the loaded estimate is zero"
                : `${row.percentOfLoaded}% of loaded estimate`;
            return `${row.kind}: ${row.name}, about ${row.tokens} tokens, ${share}`;
          })
          .join("; ");

  return el(
    "section",
    { "aria-label": "Loaded size concentration" },
    el("h2", {}, "Estimated size by kind and largest loaded rows"),
    el("p", {}, kindTotals("Loaded", summary.loadedByKind)),
    el("p", {}, kindTotals("Staying", summary.stayingByKind)),
    el("p", {}, `Largest loaded rows: ${largestText}`),
    el(
      "p",
      {},
      "Read-only token estimates describe size, not guaranteed reclaimed space.",
    ),
  );
}

/** Adds a read-only concentration summary beside the loaded items view. */
export function loadedItemsWithSizeConcentration(
  snapshot: LoadedSnapshot,
  notice?: string,
): PickerView {
  const base = loadedItemsView(snapshot, notice);
  return {
    title: base.title,
    body: [...base.body, unloadSizeConcentrationSection(snapshot)],
    announcement: base.announcement,
  };
}
