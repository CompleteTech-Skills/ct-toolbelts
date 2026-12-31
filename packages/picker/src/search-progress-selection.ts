import { searchView, type ResultRow, type SearchState } from "./search-view.ts";
import type { PickerView } from "./picker-view.ts";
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
    const state: SearchState = {
      state: "results",
      text: options.text,
      rows,
      skipped,
      selectedIds,
      pendingSources,
      unresolvedSelectionIds,
    };
    return {
      text: options.text,
      rows,
      pendingSources,
      exhaustive,
      skipped,
      selectedIds: [...selectedIds],
      unresolvedSelectionIds,
      view: searchView(state),
    };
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
