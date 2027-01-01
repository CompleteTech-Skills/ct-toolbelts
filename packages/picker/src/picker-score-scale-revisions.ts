import {
  compareSourceScoreChanges,
  type ResultScore,
  type SourceScoreComparison,
} from "./picker-source-score-changes.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import type { ResultRow, SearchState } from "./search-view.ts";

type ReplyRow = Pick<ResultRow, "id" | "scores"> &
  Partial<Pick<ResultRow, "kind">>;

export type ScoreScaleSnapshot = SearchState & {
  /**
   * Successful replies for this search, keyed by the responding site. Keep
   * rows before merging and include an empty array for a successful empty
   * reply. Keep the kind when available to detect conflicting listings.
   * A catalog can return scores credited to other sites.
   */
  readonly repliesBySource?: ReadonlyMap<string, readonly ReplyRow[]>;
  /** IDs alone establish a reply and its listings, but not score ownership. */
  readonly returnedIdsBySource?: ReadonlyMap<string, ReadonlySet<string>>;
};

type Scale =
  | "changed"
  | "unchanged"
  | "missing-previous"
  | "missing-current"
  | "missing-both";
type ValueChange = "changed" | "unchanged" | "type-changed";

type Omission = {
  kind: "dropped-by-source" | "source-not-listed";
  otherScores: readonly ResultScore[];
  retainedScores: readonly ResultScore[];
};

type Revision =
  | {
      kind: "paired";
      previous: ResultScore;
      current: ResultScore;
      valueChange: ValueChange;
      scale: Scale;
      confirmed: boolean;
    }
  | { kind: "source-unavailable"; previous: ResultScore; reason: string }
  | (Omission & { previous: ResultScore })
  | { kind: "score-absent" | "result-absent"; previous: ResultScore }
  | { kind: "added" | "result-appeared"; current: ResultScore }
  | {
      kind: "ambiguous";
      previousScores: readonly ResultScore[];
      currentScores: readonly ResultScore[];
    };

export type ScoreScaleRevision = Readonly<
  {
    id: string;
    name: string;
    source: string;
    label: string;
    reason?: string;
  } & Revision
>;

type Omitted = Extract<SourceScoreComparison, { status: "omitted" }>;
export type ScoreScaleComparison =
  | Omitted
  | {
      readonly status: "compared";
      readonly revisions: readonly ScoreScaleRevision[];
      readonly recoveries: readonly { source: string; reason: string }[];
    };

function compareScale(previous?: number, current?: number): Scale {
  if (previous === undefined)
    return current === undefined ? "missing-both" : "missing-previous";
  if (current === undefined) return "missing-current";
  return previous === current ? "unchanged" : "changed";
}

function compareValue(
  previous: string | number,
  current: string | number,
): ValueChange {
  if (typeof previous !== typeof current) return "type-changed";
  return previous === current ? "unchanged" : "changed";
}

type ScoreReport =
  { kind: "reported"; scores: readonly ResultScore[] } | Omission;

function ratingKey({ value, max }: ResultScore): string {
  return JSON.stringify([value, max]);
}

function published({ value }: ResultScore): boolean {
  return typeof value === "number"
    ? Number.isFinite(value)
    : value.trim() !== "";
}

function sourceEvidence(state: ScoreScaleSnapshot | null | undefined) {
  const skipped = new Map<string, string>();
  const kinds = new Map<string, ResultRow["kind"]>();
  let ambiguousIds = false;
  if (state?.state === "results" || state?.state === "offline") {
    for (const entry of state.skipped)
      skipped.set(entry.source, `skipped (${entry.reason})`);
    for (const { id, kind } of state.rows) {
      if (kinds.has(id)) ambiguousIds = true;
      kinds.set(id, kind);
    }
  }
  const unavailable = new Map(skipped);
  const listings = new Map<string, ReadonlySet<string>>();
  const groups = new Map<
    string,
    {
      own: ResultScore[];
      verified: boolean;
      copies: Set<string>;
      otherScores: ResultScore[];
      retainedScores: ResultScore[];
    }
  >();

  function group(id: string, { source, label }: ResultScore) {
    const key = JSON.stringify([id, source, label]);
    let scores = groups.get(key);
    if (!scores) {
      scores = {
        own: [],
        verified: false,
        copies: new Set(),
        otherScores: [],
        retainedScores: [],
      };
      groups.set(key, scores);
    }
    return scores;
  }

  // Saved rows, skipped sites and pending requests cannot establish a reply.
  if (state?.state === "results" && !state.allSourcesFailed) {
    for (const source of state.pendingSources ?? [])
      unavailable.set(source, "pending");
    for (const [source, ids] of state.returnedIdsBySource ?? []) {
      if (!unavailable.has(source)) listings.set(source, ids);
    }
    for (const [source, rows] of state.repliesBySource ?? []) {
      if (unavailable.has(source)) continue;
      const ids = new Set<string>();
      listings.set(source, ids);
      for (const { id, kind, scores } of rows) {
        // The progress merge keeps only the first row's name and kind.
        const displayedKind = kinds.get(id);
        if (ids.has(id) || (kind && displayedKind && kind !== displayedKind))
          ambiguousIds = true;
        ids.add(id);
        for (const score of scores) {
          if (!published(score)) continue;
          const entry = group(id, score);
          if (score.source === source) entry.own.push(score);
          else entry.copies.add(ratingKey(score));
        }
      }
    }
    if (listings.size) {
      for (const { id, scores } of state.rows) {
        for (const score of scores) {
          if (!published(score)) continue;
          const entry = group(id, score);
          if (entry.copies.has(ratingKey(score))) entry.otherScores.push(score);
          else entry.retainedScores.push(score);
        }
      }
      // An inconsistent reply must never replace a displayed value.
      for (const scores of groups.values()) {
        if (!scores.own.length) continue;
        const shown = new Set(
          [...scores.otherScores, ...scores.retainedScores].map(ratingKey),
        );
        scores.verified = scores.own.every((s) => shown.has(ratingKey(s)));
      }
    }
  }

  function report(id: string, score: ResultScore): ScoreReport | undefined {
    const ids = listings.get(score.source);
    if (!ids) return;
    const { own, verified, otherScores, retainedScores } = group(id, score);
    if (!ids.has(id))
      return { kind: "source-not-listed", otherScores, retainedScores };
    if (!state?.repliesBySource?.has(score.source)) return;
    if (!own.length)
      return { kind: "dropped-by-source", otherScores, retainedScores };
    if (verified) return { kind: "reported", scores: own };
  }

  return { skipped, unavailable, listings, report, kinds, ambiguousIds };
}

type Evidence = ReturnType<typeof sourceEvidence>;

// Prefer a site's own scores over catalog copies. Exclude definite omissions
// before matching, since an unchanged merged score can conceal a drop.
function comparisonState(
  state: ScoreScaleSnapshot,
  evidence: Evidence,
  prior?: Evidence,
): { state: SearchState; replacements: ResultRow[] } {
  const replacements: ResultRow[] = [];
  if (state.state !== "results" && state.state !== "offline")
    return { state, replacements };
  const rows: ResultRow[] = [];
  for (const row of state.rows) {
    const previousKind = prior?.kinds.get(row.id);
    const replaced = previousKind !== undefined && previousKind !== row.kind;
    const included = new Set<readonly ResultScore[]>();
    const scores = row.scores.flatMap((score) => {
      if (!published(score)) return [];
      const report = evidence.report(row.id, score);
      if (!report) return [score];
      if (report.kind !== "reported") {
        return !replaced && prior?.report(row.id, score)?.kind === "reported"
          ? []
          : [score];
      }
      if (included.has(report.scores)) return [];
      included.add(report.scores);
      return report.scores;
    });
    // The shared matcher keys only by ID. Set replacements aside so the old
    // result is absent and the new one appears with its own scores.
    const target = replaced ? replacements : rows;
    target.push({ ...row, scores });
  }
  return { state: { ...state, rows }, replacements };
}

/** Match results by ID and kind, and their scores by source and label.
 * A missing maximum or a change of value type alone cannot establish a scale change.
 */
export function compareScoreScaleRevisions(
  previous: ScoreScaleSnapshot | null | undefined,
  current: ScoreScaleSnapshot,
): ScoreScaleComparison {
  const before = sourceEvidence(previous);
  const after = sourceEvidence(current);
  const { state, replacements } = comparisonState(current, after, before);
  const comparison = compareSourceScoreChanges(
    previous && comparisonState(previous, before).state,
    state,
  );
  if (comparison.status === "omitted") return comparison;
  if (before.ambiguousIds || after.ambiguousIds)
    return { status: "omitted", reason: "ambiguous-ids" };

  const revisions: ScoreScaleRevision[] = [];
  const recoveries = [];
  for (const [source, reason] of before.skipped) {
    if (after.listings.has(source)) recoveries.push({ source, reason });
  }

  function previousOnly(score: ResultScore, currentId?: string): Revision {
    const reason = after.unavailable.get(score.source);
    if (reason) return { kind: "source-unavailable", previous: score, reason };
    if (currentId === undefined)
      return { kind: "result-absent", previous: score };
    const report = after.report(currentId, score);
    if (
      report?.kind === "source-not-listed" ||
      (report?.kind === "dropped-by-source" &&
        before.report(currentId, score)?.kind === "reported")
    )
      return { ...report, previous: score };
    return { kind: "score-absent", previous: score };
  }

  for (const { id, name, changes } of comparison.results) {
    for (const change of changes) {
      const { source, label, previous, current } = change;
      const identity = {
        id,
        name,
        source,
        label,
        reason: after.unavailable.get(source),
      };
      if (previous && current) {
        revisions.push({
          ...identity,
          kind: "paired",
          previous,
          current,
          valueChange: compareValue(previous.value, current.value),
          scale: compareScale(previous.max, current.max),
          confirmed:
            before.report(id, previous)?.kind === "reported" &&
            after.report(id, current)?.kind === "reported",
        });
        continue;
      }

      // Duplicate labels only prevent pairing when both sides have scores.
      const previousScores = previous
        ? [previous]
        : (change.previousScores ?? []);
      const currentScores = current ? [current] : (change.currentScores ?? []);
      if (previousScores.length && currentScores.length) {
        revisions.push({
          ...identity,
          kind: "ambiguous",
          previousScores,
          currentScores,
        });
      } else if (previousScores.length) {
        for (const score of previousScores) {
          revisions.push({ ...identity, ...previousOnly(score, id) });
        }
      } else {
        for (const score of currentScores) {
          revisions.push({ ...identity, kind: "added", current: score });
        }
      }
    }
  }
  for (const { id, name, previousScores } of comparison.absentResults) {
    for (const score of previousScores) {
      revisions.push({
        id,
        name,
        source: score.source,
        label: score.label,
        ...previousOnly(score),
      });
    }
  }
  for (const { id, name, scores } of [
    ...comparison.appearedResults,
    ...replacements,
  ]) {
    for (const score of scores) {
      revisions.push({
        id,
        name,
        source: score.source,
        label: score.label,
        kind: "result-appeared",
        current: score,
        reason: after.unavailable.get(score.source),
      });
    }
  }
  return { status: "compared", revisions, recoveries };
}

const valueText: Record<ValueChange, string> = {
  changed: "Value changed.",
  unchanged: "Value unchanged.",
  "type-changed": "Value type changed.",
};
const scaleText: Record<Scale, string> = {
  changed: "Maximum changed.",
  unchanged: "Maximum unchanged.",
  "missing-previous": "Previous maximum unknown.",
  "missing-current": "Current maximum unknown.",
  "missing-both": "Both maxima unknown.",
};
const omittedText: Record<Omitted["reason"], string> = {
  "no-previous": "No previous search results are available.",
  "non-comparable-state": "Score comparison needs two sets of search results.",
  "different-query": "The searches used different queries.",
  "ambiguous-ids": "Duplicate result IDs prevent a score comparison.",
};

function scoreNumber(value: number): ViewNode {
  return el("span", { dir: "ltr" }, String(value));
}

// Escape literal backslashes first so a published escape sequence stays
// distinct from a run of spaces that HTML would collapse.
function visibleText(text: string): string {
  return JSON.stringify(text)
    .slice(1, -1)
    .replace(/ {2,}/g, (spaces) => "\\u0020".repeat(spaces.length));
}

function display({ value, max }: ResultScore): ViewNode {
  const rating =
    typeof value === "string"
      ? el("span", { dir: "auto" }, `"${visibleText(value)}"`)
      : scoreNumber(value);
  const scale = max === undefined ? [] : [" / ", scoreNumber(max)];
  return el("span", { dir: "ltr" }, rating, ...scale);
}

function displayScores(scores: readonly ResultScore[]): ViewNode[] {
  return scores.flatMap((score, index) =>
    index === 0 ? [display(score)] : [", ", display(score)],
  );
}

function describe(change: Revision): ViewNode[] {
  switch (change.kind) {
    case "paired":
      return [
        ...(change.confirmed ? [] : ["Snapshot comparison only. "]),
        "Previously ",
        display(change.previous),
        ", now ",
        display(change.current),
        `. ${valueText[change.valueChange]} ${scaleText[change.scale]}`,
      ];
    case "source-unavailable":
      return ["Previously ", display(change.previous), "."];
    case "score-absent":
      return [
        "Score only in previous results. Previously ",
        display(change.previous),
        ".",
      ];
    case "source-not-listed":
    case "dropped-by-source":
      return [
        change.kind === "source-not-listed"
          ? "The source did not list this result. Previously "
          : "The source returned this result without the score. Previously ",
        display(change.previous),
        ".",
        ...(change.otherScores.length
          ? [" Other sources show ", ...displayScores(change.otherScores), "."]
          : []),
        ...(change.retainedScores.length
          ? [
              " The snapshot still shows ",
              ...displayScores(change.retainedScores),
              ".",
            ]
          : []),
      ];
    case "added":
      return [
        "Score only in current results. Now ",
        display(change.current),
        ".",
      ];
    case "result-absent":
      return ["Result absent. Previously ", display(change.previous), "."];
    case "result-appeared":
      return [
        "Result only in current search. Now ",
        display(change.current),
        ".",
      ];
    case "ambiguous":
      return [
        "Duplicate labels prevent pairing. Previously ",
        ...displayScores(change.previousScores),
        ", now ",
        ...displayScores(change.currentScores),
        ".",
      ];
  }
}

function searchNotice(
  state: SearchState | null | undefined,
  side: "previous" | "current",
): string {
  if (state?.state === "offline") {
    return state.rows.length
      ? `The ${side} search used saved offline results. `
      : `The ${side} search was offline with no saved results. `;
  }
  if (state?.state === "results" && state.allSourcesFailed)
    return `All attempted sources failed in the ${side} search. `;
  return "";
}

export function scoreScaleRevisionsView(
  previous: ScoreScaleSnapshot | null | undefined,
  current: ScoreScaleSnapshot,
): PickerView {
  const comparison = compareScoreScaleRevisions(previous, current);
  const title = "Site score scales";
  const body: ViewNode[] = [el("h2", {}, title)];
  if (comparison.status === "omitted") {
    const announcement = omittedText[comparison.reason];
    return { title, body: [...body, el("p", {}, announcement)], announcement };
  }

  const { revisions, recoveries } = comparison;
  const count = revisions.filter(
    (r) => r.kind === "paired" && r.confirmed && r.scale === "changed",
  ).length;
  const summary =
    revisions.length === 0
      ? "No site score changes."
      : count === 0
        ? "No confirmed scale changes."
        : `${count} confirmed scale ${count === 1 ? "change" : "changes"}.`;
  const announcement =
    searchNotice(previous, "previous") +
    searchNotice(current, "current") +
    recoveries
      .map(
        ({ source, reason }) =>
          `${visibleText(source)} — Source recovered. It was ${reason} in the previous search. `,
      )
      .join("") +
    summary;
  body.push(el("p", {}, announcement));
  if (revisions.length) {
    body.push(
      el(
        "ul",
        {},
        ...revisions.map((r) =>
          el(
            "li",
            {},
            el("strong", {}, visibleText(r.name), " (", visibleText(r.id), ")"),
            " — ",
            visibleText(r.source),
            " — ",
            visibleText(r.label),
            ". ",
            ...(r.reason ? [`Source ${r.reason}. `] : []),
            ...describe(r),
          ),
        ),
      ),
    );
  }
  return { title, body, announcement };
}
