import type { SourceScore } from "../../connectors/src/connector-contract.ts";
import type { SkippedSource } from "../../core/src/parallel-search.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import type { ResultRow, SearchState } from "./search-view.ts";

export type ResultScore = SourceScore & { source: string };

export type ComparableSearchState = Extract<
  SearchState,
  { state: "results" | "offline" }
>;

export type ScoreChangeKind =
  | "value-changed"
  | "scale-changed"
  | "type-changed"
  | "source-skipped"
  | "dropped-by-source"
  | "source-not-listed"
  | "added"
  | "added-after-skip"
  | "ambiguous";

export type ScoreChangeEntry = {
  readonly source: string;
  readonly label: string;
  readonly kind: ScoreChangeKind;
  readonly scaleChanged: boolean;
  readonly previous?: ResultScore;
  readonly current?: ResultScore;
  readonly previousScores?: readonly ResultScore[];
  readonly currentScores?: readonly ResultScore[];
  readonly skippedReasons?: readonly SkippedSource["reason"][];
};

export type ResultScoreChangeGroup = {
  readonly id: string;
  readonly name: string;
  readonly kind: ResultRow["kind"];
  readonly trust: string;
  readonly changes: readonly ScoreChangeEntry[];
};

export type AbsentResultEntry = {
  readonly id: string;
  readonly name: string;
  readonly kind: ResultRow["kind"];
  readonly previousSources: readonly string[];
  readonly previousScores: readonly ResultScore[];
  readonly skippedSources: readonly {
    readonly source: string;
    readonly reasons: readonly SkippedSource["reason"][];
  }[];
  readonly respondedSources: readonly string[];
};

export type AppearedResultEntry = {
  readonly id: string;
  readonly name: string;
  readonly kind: ResultRow["kind"];
  readonly sources: readonly string[];
  readonly scores: readonly ResultScore[];
};

export type SourceScoreComparison =
  | {
      readonly status: "omitted";
      readonly reason:
        | "no-previous"
        | "non-comparable-state"
        | "different-query"
        | "ambiguous-ids";
    }
  | {
      readonly status: "compared";
      readonly text: string;
      readonly results: readonly ResultScoreChangeGroup[];
      readonly absentResults: readonly AbsentResultEntry[];
      readonly appearedResults: readonly AppearedResultEntry[];
      readonly unchangedCount: number;
    };

const TITLE = "Site score changes";

const SKIPPED_REASON_LABELS: Readonly<Record<SkippedSource["reason"], string>> =
  {
    offline: "Offline",
    "limit-reached": "Rate limit reached",
    "sign-in-needed": "Sign-in needed",
    "bad-response": "Invalid response",
    "not-installed": "Not installed",
    timeout: "Timed out",
    error: "Search failed",
  };

function isComparableState(state: SearchState): state is ComparableSearchState {
  return state.state === "results" || state.state === "offline";
}

function normalizeNumber(value: number): number {
  return value === 0 ? 0 : value;
}

function normalizeScore(score: ResultScore): ResultScore {
  const value =
    typeof score.value === "number"
      ? normalizeNumber(score.value)
      : score.value;
  if (score.max === undefined) {
    return {
      source: score.source,
      label: score.label,
      value,
    };
  }
  return {
    source: score.source,
    label: score.label,
    value,
    max: normalizeNumber(score.max),
  };
}

function scoreKey(score: ResultScore): string {
  return JSON.stringify([score.source, score.label]);
}

function indexRowsById(
  rows: readonly ResultRow[],
): Map<string, ResultRow> | null {
  const byId = new Map<string, ResultRow>();
  for (const row of rows) {
    if (byId.has(row.id)) return null;
    byId.set(row.id, row);
  }
  return byId;
}

function indexSkippedBySource(
  skipped: readonly SkippedSource[],
): Map<string, SkippedSource["reason"][]> {
  const bySource = new Map<string, SkippedSource["reason"][]>();
  for (const entry of skipped) {
    const existing = bySource.get(entry.source);
    if (existing === undefined) {
      bySource.set(entry.source, [entry.reason]);
    } else if (!existing.includes(entry.reason)) {
      existing.push(entry.reason);
    }
  }
  return bySource;
}

function groupScores(
  scores: readonly ResultScore[],
): Map<string, ResultScore[]> {
  const grouped = new Map<string, ResultScore[]>();
  for (const raw of scores) {
    const score = normalizeScore(raw);
    const key = scoreKey(score);
    const list = grouped.get(key);
    if (list === undefined) {
      grouped.set(key, [score]);
    } else {
      list.push(score);
    }
  }
  return grouped;
}

function scoreValueKey(score: ResultScore): string {
  return JSON.stringify([
    typeof score.value,
    score.value,
    score.max === undefined ? ["no-max"] : ["max", score.max],
  ]);
}

function sameScoreMultiset(
  previous: readonly ResultScore[],
  current: readonly ResultScore[],
): boolean {
  if (previous.length !== current.length) return false;
  const counts = new Map<string, number>();
  for (const score of previous) {
    const key = scoreValueKey(score);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  for (const score of current) {
    const key = scoreValueKey(score);
    const count = counts.get(key);
    if (count === undefined) return false;
    if (count === 1) counts.delete(key);
    else counts.set(key, count - 1);
  }
  return counts.size === 0;
}

function formatValue(value: number | string): string {
  if (typeof value === "number") return String(normalizeNumber(value));
  return JSON.stringify(value);
}

function formatScoreValue(score: ResultScore): string {
  const base = formatValue(score.value);
  return score.max === undefined
    ? base
    : `${base} / ${normalizeNumber(score.max)}`;
}

function formatReasons(reasons: readonly SkippedSource["reason"][]): string {
  return reasons.map((reason) => SKIPPED_REASON_LABELS[reason]).join(", ");
}

function formatChangeEntry(entry: ScoreChangeEntry): string {
  const prefix = `${entry.source}: ${entry.label}`;
  switch (entry.kind) {
    case "value-changed":
      return `${prefix} changed from ${formatScoreValue(entry.previous!)} to ${formatScoreValue(entry.current!)}`;
    case "scale-changed":
      return `${prefix} changed from ${formatScoreValue(entry.previous!)} to ${formatScoreValue(entry.current!)} (scale changed; do not compare as improvement or decline)`;
    case "type-changed":
      return `${prefix} changed from ${formatScoreValue(entry.previous!)} to ${formatScoreValue(entry.current!)} (value type changed; do not compare as improvement or decline)`;
    case "source-skipped":
      return `${prefix} was previously ${formatScoreValue(entry.previous!)}; ${entry.source} was skipped (${formatReasons(entry.skippedReasons ?? [])})`;
    case "dropped-by-source":
      return `${prefix} was previously ${formatScoreValue(entry.previous!)}; ${entry.source} returned this result without this score`;
    case "source-not-listed":
      return `${prefix} was previously ${formatScoreValue(entry.previous!)}; ${entry.source} did not list this result and was not marked skipped`;
    case "added-after-skip":
      return `${prefix} is now ${formatScoreValue(entry.current!)}; ${entry.source} was skipped in the previous snapshot (${formatReasons(entry.skippedReasons ?? [])})`;
    case "added":
      return `${prefix} reported ${formatScoreValue(entry.current!)} (not present in the previous snapshot)`;
    case "ambiguous": {
      const prevText =
        entry.previousScores && entry.previousScores.length > 0
          ? entry.previousScores.map(formatScoreValue).join(", ")
          : "none";
      const currText =
        entry.currentScores && entry.currentScores.length > 0
          ? entry.currentScores.map(formatScoreValue).join(", ")
          : "none";
      return `${prefix} has multiple reported entries (previous: ${prevText}; current: ${currText}; not paired)`;
    }
  }
}

function compareRowScores(
  previous: ResultRow,
  current: ResultRow,
  previousSkipped: Map<string, SkippedSource["reason"][]>,
  currentSkipped: Map<string, SkippedSource["reason"][]>,
): ScoreChangeEntry[] {
  const prevGrouped = groupScores(previous.scores);
  const currGrouped = groupScores(current.scores);
  const currentSources = new Set(current.sources);

  const keys: string[] = [];
  const seenKeys = new Set<string>();
  for (const key of prevGrouped.keys()) {
    keys.push(key);
    seenKeys.add(key);
  }
  for (const key of currGrouped.keys()) {
    if (!seenKeys.has(key)) keys.push(key);
  }

  const changes: ScoreChangeEntry[] = [];
  for (const key of keys) {
    const prevList = prevGrouped.get(key) ?? [];
    const currList = currGrouped.get(key) ?? [];
    const sample = currList[0] ?? prevList[0]!;

    if (prevList.length > 1 || currList.length > 1) {
      if (sameScoreMultiset(prevList, currList)) continue;
      changes.push({
        source: sample.source,
        label: sample.label,
        kind: "ambiguous",
        scaleChanged: false,
        previousScores: prevList,
        currentScores: currList,
      });
      continue;
    }

    const prev = prevList[0];
    const curr = currList[0];

    if (prev !== undefined && curr !== undefined) {
      if (typeof prev.value !== typeof curr.value) {
        changes.push({
          source: curr.source,
          label: curr.label,
          kind: "type-changed",
          scaleChanged: true,
          previous: prev,
          current: curr,
        });
      } else if (prev.max !== curr.max) {
        changes.push({
          source: curr.source,
          label: curr.label,
          kind: "scale-changed",
          scaleChanged: true,
          previous: prev,
          current: curr,
        });
      } else if (prev.value !== curr.value) {
        changes.push({
          source: curr.source,
          label: curr.label,
          kind: "value-changed",
          scaleChanged: false,
          previous: prev,
          current: curr,
        });
      }
      continue;
    }

    if (prev !== undefined && curr === undefined) {
      const skippedReasons = currentSkipped.get(prev.source);
      if (skippedReasons !== undefined) {
        changes.push({
          source: prev.source,
          label: prev.label,
          kind: "source-skipped",
          scaleChanged: false,
          previous: prev,
          skippedReasons,
        });
      } else if (currentSources.has(prev.source)) {
        changes.push({
          source: prev.source,
          label: prev.label,
          kind: "dropped-by-source",
          scaleChanged: false,
          previous: prev,
        });
      } else {
        changes.push({
          source: prev.source,
          label: prev.label,
          kind: "source-not-listed",
          scaleChanged: false,
          previous: prev,
        });
      }
      continue;
    }

    if (prev === undefined && curr !== undefined) {
      const skippedReasons = previousSkipped.get(curr.source);
      if (skippedReasons !== undefined) {
        changes.push({
          source: curr.source,
          label: curr.label,
          kind: "added-after-skip",
          scaleChanged: false,
          current: curr,
          skippedReasons,
        });
      } else {
        changes.push({
          source: curr.source,
          label: curr.label,
          kind: "added",
          scaleChanged: false,
          current: curr,
        });
      }
    }
  }

  return changes;
}

/**
 * Compare reported site scores across two supplied search result snapshots.
 *
 * Read-only: does not rank, merge across sources, alter trust, or run searches.
 * Rows are matched strictly by `id`, and scores strictly by `(source, label)`.
 */
export function compareSourceScoreChanges(
  previous: SearchState | null | undefined,
  current: SearchState,
): SourceScoreComparison {
  if (previous === null || previous === undefined) {
    return { status: "omitted", reason: "no-previous" };
  }
  if (!isComparableState(previous) || !isComparableState(current)) {
    return { status: "omitted", reason: "non-comparable-state" };
  }
  if (previous.text.trim() !== current.text.trim()) {
    return { status: "omitted", reason: "different-query" };
  }

  const prevById = indexRowsById(previous.rows);
  const currById = indexRowsById(current.rows);
  if (prevById === null || currById === null) {
    return { status: "omitted", reason: "ambiguous-ids" };
  }

  const prevSkipped = indexSkippedBySource(previous.skipped);
  const currSkipped = indexSkippedBySource(current.skipped);

  const results: ResultScoreChangeGroup[] = [];
  const absentResults: AbsentResultEntry[] = [];
  const appearedResults: AppearedResultEntry[] = [];
  let unchangedCount = 0;

  for (const prevRow of previous.rows) {
    const currRow = currById.get(prevRow.id);
    if (currRow === undefined) {
      const skippedSources: {
        source: string;
        reasons: readonly SkippedSource["reason"][];
      }[] = [];
      const respondedSources: string[] = [];
      const seenSources = new Set<string>();
      for (const source of prevRow.sources) {
        if (seenSources.has(source)) continue;
        seenSources.add(source);
        const reasons = currSkipped.get(source);
        if (reasons !== undefined) {
          skippedSources.push({ source, reasons });
        } else {
          respondedSources.push(source);
        }
      }
      absentResults.push({
        id: prevRow.id,
        name: prevRow.name,
        kind: prevRow.kind,
        previousSources: [...prevRow.sources],
        previousScores: prevRow.scores.map(normalizeScore),
        skippedSources,
        respondedSources,
      });
      continue;
    }

    const changes = compareRowScores(
      prevRow,
      currRow,
      prevSkipped,
      currSkipped,
    );
    if (changes.length === 0) {
      unchangedCount += 1;
      continue;
    }
    results.push({
      id: currRow.id,
      name: currRow.name,
      kind: currRow.kind,
      trust: currRow.trust,
      changes,
    });
  }

  for (const currRow of current.rows) {
    if (!prevById.has(currRow.id)) {
      appearedResults.push({
        id: currRow.id,
        name: currRow.name,
        kind: currRow.kind,
        sources: [...currRow.sources],
        scores: currRow.scores.map(normalizeScore),
      });
    }
  }

  return {
    status: "compared",
    text: current.text,
    results,
    absentResults,
    appearedResults,
    unchangedCount,
  };
}

function rowHeading(row: { name: string; id: string }): string {
  return `${row.name} (id: ${row.id})`;
}

function omittedMessage(
  reason: Extract<SourceScoreComparison, { status: "omitted" }>["reason"],
): string {
  switch (reason) {
    case "no-previous":
      return "No previous snapshot was provided for score comparison.";
    case "non-comparable-state":
      return "Score comparison is available only for results or offline snapshots.";
    case "different-query":
      return "Score comparison was omitted because the snapshots are for different queries.";
    case "ambiguous-ids":
      return "Score comparison was omitted because duplicate result IDs were found.";
  }
}

function formatAbsentDetails(entry: AbsentResultEntry): string {
  const parts: string[] = [
    `${rowHeading(entry)} is absent from the current snapshot`,
  ];
  if (entry.skippedSources.length > 0) {
    const skippedList = entry.skippedSources
      .map((s) => `${s.source} (${formatReasons(s.reasons)})`)
      .join(", ");
    parts.push(`previously from skipped sources: ${skippedList}`);
  }
  if (entry.respondedSources.length > 0) {
    parts.push(
      `previously from sources not marked skipped: ${entry.respondedSources.join(", ")}`,
    );
  }
  return parts.join("; ");
}

function summaryText(
  comparison: Extract<SourceScoreComparison, { status: "compared" }>,
): string {
  const parts: string[] = [];
  if (comparison.results.length > 0) {
    parts.push(
      `${comparison.results.length} ${comparison.results.length === 1 ? "result" : "results"} with score changes`,
    );
  }
  if (comparison.absentResults.length > 0) {
    parts.push(
      `${comparison.absentResults.length} absent from current snapshot`,
    );
  }
  if (comparison.appearedResults.length > 0) {
    parts.push(`${comparison.appearedResults.length} only in current snapshot`);
  }
  if (parts.length === 0) {
    return "No site score changes between the supplied snapshots.";
  }
  return `${parts.join(", ")}.`;
}

/**
 * Render a read-only plain-text picker view showing which reported site scores
 * changed and where each value came from.
 */
export function sourceScoreChangesView(
  previous: SearchState | null | undefined,
  current: SearchState,
): PickerView {
  const comparison = compareSourceScoreChanges(previous, current);

  if (comparison.status === "omitted") {
    const message = omittedMessage(comparison.reason);
    return {
      title: TITLE,
      body: [
        el("h2", {}, TITLE),
        el("p", { id: "score-changes-omitted" }, message),
      ],
      announcement: message,
    };
  }

  const summary = summaryText(comparison);
  const body: ViewNode[] = [
    el("h2", {}, TITLE),
    el(
      "p",
      {},
      "Values are shown per reporting site and label. Rows are matched by ID. No ranking or trust change is computed.",
    ),
    el("p", { id: "score-changes-summary" }, summary),
  ];

  if (comparison.results.length > 0) {
    body.push(
      el(
        "section",
        {
          id: "score-changes-results",
          "aria-label": "Results with score changes",
        },
        el("h3", {}, "Changed scores"),
        el(
          "ul",
          {},
          ...comparison.results.map((group, groupIndex) =>
            el(
              "li",
              { id: `score-change-row-${groupIndex}` },
              el("h4", {}, rowHeading(group)),
              el(
                "ul",
                {},
                ...group.changes.map((entry) =>
                  el("li", {}, formatChangeEntry(entry)),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  if (comparison.absentResults.length > 0) {
    body.push(
      el(
        "section",
        { id: "score-changes-absent", "aria-label": "Absent results" },
        el("h3", {}, "Absent from current snapshot"),
        el(
          "ul",
          {},
          ...comparison.absentResults.map((entry, index) =>
            el(
              "li",
              { id: `score-change-absent-${index}` },
              formatAbsentDetails(entry),
            ),
          ),
        ),
      ),
    );
  }

  if (comparison.appearedResults.length > 0) {
    body.push(
      el(
        "section",
        {
          id: "score-changes-appeared",
          "aria-label": "Only in current snapshot",
        },
        el("h3", {}, "Only in current snapshot"),
        el(
          "ul",
          {},
          ...comparison.appearedResults.map((entry, index) => {
            const scoresText =
              entry.scores.length > 0
                ? entry.scores
                    .map(
                      (s) => `${s.source}: ${s.label} ${formatScoreValue(s)}`,
                    )
                    .join("; ")
                : "no scores reported";
            return el(
              "li",
              { id: `score-change-appeared-${index}` },
              `${rowHeading(entry)} — ${scoresText}`,
            );
          }),
        ),
      ),
    );
  }

  return {
    title: TITLE,
    body,
    announcement: summary,
  };
}
