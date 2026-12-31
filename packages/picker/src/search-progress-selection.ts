import {
  searchStateFrom,
  searchView,
  type ResultRow,
  type SearchState,
} from "./search-view.ts";
import { el, type PickerView } from "./picker-view.ts";
import {
  searchAllSources,
  type SearchSource,
  type SkippedSource,
  type SourceOutcome,
  type StartTimer,
} from "../../core/src/parallel-search.ts";

export type SearchProgressSnapshot = {
  text: string;
  rows: readonly ResultRow[];
  pendingSources: readonly string[];
  /** Includes successful responses with no rows. */
  respondingSources: number;
  /** All sources succeeded and none reported another page. */
  exhaustive: boolean;
  skipped: readonly SkippedSource[];
  selectedIds: readonly string[];
  unresolvedSelectionIds: readonly string[];
  view: PickerView;
};

export type SearchProgressOptions<I, R> = {
  text: string;
  sources: readonly SearchSource<I, R>[];
  input: I;
  timeLimitMs: number;
  selectedIds?: readonly string[];
  rowFromResult: (result: R, source: string) => ResultRow;
  onUpdate?: (snapshot: SearchProgressSnapshot) => void;
  startTimer?: StartTimer;
};

/** Use the same source outcomes for the plain and retained progress views. */
export function progressSearchView(
  progress: Omit<SearchProgressSnapshot, "view" | "exhaustive">,
): { state: SearchState; view: PickerView } {
  const {
    text,
    rows,
    skipped,
    pendingSources,
    respondingSources,
    selectedIds,
    unresolvedSelectionIds,
  } = progress;
  const base: SearchState = pendingSources.length
    ? { state: "results", text, rows, skipped, pendingSources }
    : searchStateFrom(text, rows, skipped, respondingSources);
  const state: SearchState =
    base.state === "results"
      ? { ...base, selectedIds, unresolvedSelectionIds }
      : base.state === "offline"
        ? { ...base, selectedIds }
        : base;
  const view = searchView(state);
  if (state.state !== "offline" || selectedIds.length === 0) {
    return { state, view };
  }

  // The offline page has no selection warning. With no successful sources
  // this search has no rows against which to check any of the picks.
  const count =
    selectedIds.length === 1
      ? "1 selected item"
      : `${selectedIds.length} selected items`;
  const names = skipped.map(({ source }) => source).join(", ");
  const warning = el(
    "p",
    { "aria-label": "Selections could not be checked" },
    `${count} could not be checked because these sources were skipped: ${names}.`,
  );
  return {
    state,
    view: {
      ...view,
      body: [...view.body, warning],
      announcement: `${view.announcement} ${count} could not be checked because sources were skipped: ${names}.`,
    },
  };
}

function combineRows<R>(
  found: ReadonlyMap<string, readonly R[]>,
  rowFromResult: (result: R, source: string) => ResultRow,
): ResultRow[] {
  const rows: ResultRow[] = [];
  const indexes = new Map<string, number>();
  for (const [source, results] of found) {
    for (const result of results) {
      const row = rowFromResult(result, source);
      const index = indexes.get(row.id);
      if (index === undefined) {
        indexes.set(row.id, rows.length);
        rows.push({ ...row, sources: [...new Set([...row.sources, source])] });
        continue;
      }
      const previous = rows[index]!;
      rows[index] = {
        ...previous,
        sources: [...new Set([...previous.sources, ...row.sources, source])],
        scores: [
          ...previous.scores,
          ...row.scores.filter(
            (score) =>
              !previous.scores.some(
                (old) =>
                  old.source === score.source &&
                  old.label === score.label &&
                  old.value === score.value &&
                  old.max === score.max,
              ),
          ),
        ],
      };
    }
  }
  return rows;
}

/**
 * Build incremental picker snapshots from the coordinator's per-source events.
 * Result IDs come from the supplied row converter and must be stable for the
 * same result across sources and updates.
 */
export function searchWithProgress<I, R>(
  options: SearchProgressOptions<I, R>,
): Promise<SearchProgressSnapshot> {
  const sourceNames = options.sources.map((source) => source.source);
  if (new Set(sourceNames).size !== sourceNames.length) {
    throw new RangeError("source names must be unique");
  }
  const outcomes = new Map<string, SourceOutcome<R>>();
  const selectedIds = [...new Set(options.selectedIds ?? [])];

  const snapshot = (): SearchProgressSnapshot => {
    const found = new Map<string, readonly R[]>();
    const skipped: SkippedSource[] = [];
    for (const [source, outcome] of outcomes) {
      if (outcome.status === "found") found.set(source, outcome.results);
      else
        skipped.push({
          source: outcome.source,
          reason: outcome.reason,
          message: outcome.message,
          ...(outcome.retryAt === undefined
            ? {}
            : { retryAt: outcome.retryAt }),
        });
    }
    const rows = combineRows(found, options.rowFromResult);
    const pendingSources = sourceNames.filter(
      (source) => !outcomes.has(source),
    );
    const sourcesWithMore = [...outcomes.values()].some(
      (outcome) => outcome.status === "found" && outcome.more,
    );
    const exhaustive =
      pendingSources.length === 0 && skipped.length === 0 && !sourcesWithMore;
    const rowIds = new Set(rows.map((row) => row.id));
    const unresolvedSelectionIds = exhaustive
      ? selectedIds.filter((id) => !rowIds.has(id))
      : [];
    const progress = {
      text: options.text,
      rows: structuredClone(rows),
      pendingSources,
      respondingSources: found.size,
      exhaustive,
      skipped,
      selectedIds: [...selectedIds],
      unresolvedSelectionIds,
    };
    return { ...progress, view: progressSearchView(progress).view };
  };

  return searchAllSources(options.sources, options.input, {
    timeLimitMs: options.timeLimitMs,
    ...(options.startTimer === undefined
      ? {}
      : { startTimer: options.startTimer }),
    onSource(outcome) {
      outcomes.set(outcome.source, outcome);
      options.onUpdate?.(snapshot());
    },
  }).then(() => snapshot());
}
