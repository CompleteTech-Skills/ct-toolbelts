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

type Progress = Omit<SearchProgressSnapshot, "view" | "unresolvedSelectionIds">;

/** Only resolved checkbox picks may be passed to the search form. */
export function progressSearchState(
  progress: Progress,
  selectedKinds?: ReadonlyMap<string, "skill" | "tool" | undefined>,
) {
  const { text, rows, skipped, pendingSources, respondingSources } = progress;
  const available = new Set<string>();
  for (const { id, kind } of rows) {
    if (kind !== "belt" && (!selectedKinds || selectedKinds.get(id) === kind)) {
      available.add(id);
    }
  }
  const selectedIds = progress.selectedIds.filter((id) => available.has(id));
  const unresolvedSelectionIds = progress.exhaustive
    ? progress.selectedIds.filter((id) => !available.has(id))
    : [];
  const base: SearchState = pendingSources.length
    ? { state: "results", text, rows, skipped, pendingSources }
    : searchStateFrom(text, rows, skipped, respondingSources);
  const state: SearchState =
    base.state === "results"
      ? { ...base, selectedIds, unresolvedSelectionIds }
      : base.state === "offline"
        ? { ...base, selectedIds }
        : base;
  const uncheckedCount =
    pendingSources.length || !skipped.length
      ? 0
      : progress.selectedIds.length - selectedIds.length;
  return { state, unresolvedSelectionIds, uncheckedCount };
}

// Missing and wrong-kind picks are absent from the form's selected IDs.
// Report them separately when skipped sources leave the search incomplete.
export function withUncheckedWarning(
  view: PickerView,
  skipped: readonly SkippedSource[],
  uncheckedCount: number,
): PickerView {
  if (uncheckedCount === 0) return view;
  const count =
    uncheckedCount === 1
      ? "1 selected item"
      : `${uncheckedCount} selected items`;
  const names = skipped.map(({ source }) => source).join(", ");
  const warning = el(
    "p",
    { "aria-label": "Selections could not be checked" },
    `${count} could not be checked because these sources were skipped: ${names}.`,
  );
  return {
    ...view,
    body: [...view.body, warning],
    announcement: `${view.announcement} ${count} could not be checked because sources were skipped: ${names}.`,
  };
}

/** Read the declared fields, including getters, without copying converter extras. */
export function cloneProgressRow(row: ResultRow): ResultRow {
  const {
    id,
    kind,
    name,
    description,
    provider,
    sources,
    trust,
    scores,
    beltMatch,
  } = row;
  return {
    id,
    kind,
    name,
    ...(description === undefined ? {} : { description }),
    provider,
    sources: [...sources],
    trust,
    scores: scores.map(({ source, label, value, max }) => ({
      source,
      label,
      value,
      ...(max === undefined ? {} : { max }),
    })),
    ...(beltMatch === undefined
      ? {}
      : {
          beltMatch: {
            covers: beltMatch.covers,
            matched: [...beltMatch.matched],
            missing: [...beltMatch.missing],
          },
        }),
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
      const row = cloneProgressRow(rowFromResult(result, source));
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
    const progress = {
      text: options.text,
      rows,
      pendingSources,
      respondingSources: found.size,
      exhaustive,
      skipped,
      selectedIds: [...selectedIds],
    };
    const { state, unresolvedSelectionIds, uncheckedCount } =
      progressSearchState(progress);
    return {
      ...progress,
      unresolvedSelectionIds,
      view: withUncheckedWarning(searchView(state), skipped, uncheckedCount),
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
