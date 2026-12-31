import {
  loadedItemsView,
  sortBySize,
  type LoadedRow,
  type LoadedSnapshot,
} from "./loaded-items.ts";
import { el, type PickerView, type ViewElement } from "./picker-view.ts";

export type UnloadRankSizeCohort = {
  readonly rankStart: number;
  readonly rankEnd: number;
  readonly rankRange: string;
  readonly tokens: number;
  readonly itemCount: number;
  readonly cohortTokens: number;
  readonly cumulativeTokens: number;
  readonly items: readonly LoadedRow[];
};

export type UnloadRankSizeCohortSummary = {
  readonly cohorts: readonly UnloadRankSizeCohort[];
  readonly loadedItemCount: number;
  readonly loadedTotalTokens: number;
  readonly stayingItemCount: number;
  readonly stayingTotalTokens: number;
};

function itemCountLabel(count: number): string {
  return count === 1 ? "1 item" : `${count} items`;
}

function formatCohortLine(cohort: UnloadRankSizeCohort): string {
  const rankLabel =
    cohort.rankStart === cohort.rankEnd
      ? `Rank ${cohort.rankRange}`
      : `Ranks ${cohort.rankRange}`;
  return `${rankLabel}: ${itemCountLabel(cohort.itemCount)} at about ${cohort.tokens} tokens each — cumulative ${cohort.cumulativeTokens} tokens (estimate)`;
}

/**
 * Groups the loaded rows from an actual snapshot by distinct estimated token
 * size in largest-first order without splitting ties, keeping staying items in
 * a separate subtotal.
 */
export function buildUnloadRankSizeCohorts(
  snapshot: LoadedSnapshot,
): UnloadRankSizeCohortSummary {
  const loaded = sortBySize(snapshot.loaded);
  const staying = sortBySize(snapshot.staying);

  const cohorts: UnloadRankSizeCohort[] = [];
  let cumulativeTokens = 0;
  let index = 0;

  while (index < loaded.length) {
    const tokens = loaded[index].tokens;
    const rankStart = index + 1;
    const items: LoadedRow[] = [];
    let cohortTokens = 0;

    while (index < loaded.length && loaded[index].tokens === tokens) {
      items.push(loaded[index]);
      cohortTokens += loaded[index].tokens;
      index += 1;
    }

    const rankEnd = index;
    const rankRange =
      rankStart === rankEnd ? `${rankStart}` : `${rankStart}-${rankEnd}`;
    cumulativeTokens += cohortTokens;

    cohorts.push({
      rankStart,
      rankEnd,
      rankRange,
      tokens,
      itemCount: items.length,
      cohortTokens,
      cumulativeTokens,
      items,
    });
  }

  let stayingTotalTokens = 0;
  for (const row of staying) {
    stayingTotalTokens += row.tokens;
  }

  return {
    cohorts,
    loadedItemCount: loaded.length,
    loadedTotalTokens: cumulativeTokens,
    stayingItemCount: staying.length,
    stayingTotalTokens,
  };
}

/** Renders a read-only cumulative rank cohort section from the loaded snapshot. */
export function unloadRankSizeCohortsSection(
  snapshot: LoadedSnapshot,
): ViewElement {
  const summary = buildUnloadRankSizeCohorts(snapshot);
  const children = [
    el("h2", {}, "Cumulative size by rank cohort"),
    summary.cohorts.length === 0
      ? el("p", {}, "No loaded items to rank.")
      : el(
          "ul",
          {},
          ...summary.cohorts.map((cohort) =>
            el("li", {}, formatCohortLine(cohort)),
          ),
        ),
    el(
      "p",
      {},
      `Loaded subtotal: ${itemCountLabel(summary.loadedItemCount)}, about ${summary.loadedTotalTokens} tokens (estimate).`,
    ),
    el(
      "p",
      {},
      `Staying subtotal: ${itemCountLabel(summary.stayingItemCount)}, about ${summary.stayingTotalTokens} tokens (estimate).`,
    ),
    el(
      "p",
      {},
      "Read-only estimates from the current snapshot. Unloading an item may leave text in context, so these totals do not guarantee reclaimed space.",
    ),
  ];

  return el(
    "section",
    { "aria-label": "Loaded size rank cohorts" },
    ...children,
  );
}

/** Appends the optional read-only rank cohort section without altering base controls. */
export function loadedItemsWithRankSizeCohorts(
  snapshot: LoadedSnapshot,
  notice?: string,
): PickerView {
  const base = loadedItemsView(snapshot, notice);
  return {
    title: base.title,
    body: [...base.body, unloadRankSizeCohortsSection(snapshot)],
    announcement: base.announcement,
  };
}
