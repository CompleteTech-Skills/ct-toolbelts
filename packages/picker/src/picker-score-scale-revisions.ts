import {
  compareSourceScoreChanges,
  type ResultScore,
  type SourceScoreComparison,
} from "./picker-source-score-changes.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import type { SearchState } from "./search-view.ts";

export type ScoreScaleSnapshot = SearchState & {
  /**
   * Successful replies to this search, keyed by the responding site. Record
   * each site's own IDs before merging rows, including an empty set for a
   * successful reply with no results. Row credits do not establish a reply.
   */
  readonly returnedIdsBySource?: ReadonlyMap<string, ReadonlySet<string>>;
};

type Scale =
  | "changed"
  | "unchanged"
  | "missing-previous"
  | "missing-current"
  | "missing-both";
type ValueChange = "changed" | "unchanged" | "type-changed";

type Revision =
  | {
      kind: "paired";
      previous: ResultScore;
      current: ResultScore;
      valueChange: ValueChange;
      scale: Scale;
    }
  | { kind: "source-unavailable"; previous: ResultScore; reason: string }
  | { kind: "recovered"; current: ResultScore; reason: string }
  | {
      kind:
        | "dropped-by-source"
        | "source-not-listed"
        | "score-absent"
        | "result-absent";
      previous: ResultScore;
    }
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
  } & Revision
>;

type Omitted = Extract<SourceScoreComparison, { status: "omitted" }>;
export type ScoreScaleComparison =
  | Omitted
  | {
      readonly status: "compared";
      readonly revisions: readonly ScoreScaleRevision[];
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

// A saved score is still evidence. Consult availability only on the missing side.
function unavailableReason(
  state: SearchState | null | undefined,
  side: "previous" | "current",
) {
  const reasons = new Map<string, string>();
  let fallback: string | undefined;
  // A failed search can explain any missing score. Recovery needs evidence
  // that this particular site was skipped or present in saved offline rows.
  if (side === "previous") {
    if (state?.state === "offline") {
      for (const row of state.rows) {
        for (const source of row.sources) reasons.set(source, "offline");
        for (const score of row.scores) reasons.set(score.source, "offline");
      }
    }
  } else if (state?.state === "offline") {
    fallback = "offline";
  } else if (state?.state === "results") {
    if (state.allSourcesFailed) fallback = "all sources failed";
    for (const source of state.pendingSources ?? [])
      reasons.set(source, "pending");
  }
  if (state?.state === "results" || state?.state === "offline") {
    for (const entry of state.skipped)
      reasons.set(entry.source, `skipped (${entry.reason})`);
  }
  return (source: string) => reasons.get(source) ?? fallback;
}

/** Use the picker's ID and (source, label) matching, including its duplicate checks.
 * A missing maximum or a change of value type alone cannot establish a scale change.
 */
export function compareScoreScaleRevisions(
  previous: ScoreScaleSnapshot | null | undefined,
  current: ScoreScaleSnapshot,
): ScoreScaleComparison {
  const comparison = compareSourceScoreChanges(previous, current);
  if (comparison.status === "omitted") return comparison;

  const previousFailure = unavailableReason(previous, "previous");
  const nowUnavailable = unavailableReason(current, "current");
  const revisions: ScoreScaleRevision[] = [];

  const replies = current.returnedIdsBySource;

  function previousOnly(score: ResultScore, currentId?: string): Revision {
    const reason = nowUnavailable(score.source);
    if (reason) return { kind: "source-unavailable", previous: score, reason };
    if (currentId === undefined)
      return { kind: "result-absent", previous: score };
    const ids = replies?.get(score.source);
    if (!ids) return { kind: "score-absent", previous: score };
    return {
      kind: ids.has(currentId) ? "dropped-by-source" : "source-not-listed",
      previous: score,
    };
  }

  function currentOnly(
    score: ResultScore,
    kind: "added" | "result-appeared",
  ): Revision {
    const reason = previousFailure(score.source);
    return reason && replies?.has(score.source) && !nowUnavailable(score.source)
      ? { kind: "recovered", current: score, reason }
      : { kind, current: score };
  }

  for (const { id, name, changes } of comparison.results) {
    for (const change of changes) {
      const { source, label, previous, current } = change;
      const identity = { id, name, source, label };
      if (previous && current) {
        revisions.push({
          ...identity,
          kind: "paired",
          previous,
          current,
          valueChange: compareValue(previous.value, current.value),
          scale: compareScale(previous.max, current.max),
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
          revisions.push({ ...identity, ...currentOnly(score, "added") });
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
  for (const { id, name, scores } of comparison.appearedResults) {
    for (const score of scores) {
      revisions.push({
        id,
        name,
        source: score.source,
        label: score.label,
        ...currentOnly(score, "result-appeared"),
      });
    }
  }
  return { status: "compared", revisions };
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
        "Previously ",
        display(change.previous),
        ", now ",
        display(change.current),
        `. ${valueText[change.valueChange]} ${scaleText[change.scale]}`,
      ];
    case "source-unavailable":
      return [
        `Source ${change.reason}. Previously `,
        display(change.previous),
        ".",
      ];
    case "recovered":
      return [
        `Source recovered. Previous search status was “${change.reason}”. Now `,
        display(change.current),
        ".",
      ];
    case "score-absent":
      return [
        "Score only in previous results. Previously ",
        display(change.previous),
        ".",
      ];
    case "source-not-listed":
      return [
        "The source did not list this result. Previously ",
        display(change.previous),
        ".",
      ];
    case "dropped-by-source":
      return [
        "The source returned this result without the score. Previously ",
        display(change.previous),
        ".",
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

  const { revisions } = comparison;
  const count = revisions.filter(
    (r) => r.kind === "paired" && r.scale === "changed",
  ).length;
  const summary =
    revisions.length === 0
      ? "No site score changes."
      : count === 0
        ? "No confirmed scale changes."
        : `${count} confirmed scale ${count === 1 ? "change" : "changes"}.`;
  const context =
    current.state === "offline"
      ? "Showing saved offline results. "
      : previous?.state === "offline"
        ? "Comparing with saved offline results. "
        : "";
  const announcement = context + summary;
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
            ...describe(r),
          ),
        ),
      ),
    );
  }
  return { title, body, announcement };
}
