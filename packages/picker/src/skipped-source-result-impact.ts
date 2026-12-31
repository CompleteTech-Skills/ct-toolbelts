import type { SkippedSource } from "../../core/src/parallel-search.ts";
import {
  compareSearchResults,
  type ComparableSearchState,
  type SearchSnapshot,
} from "./picker-search-result-changes.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import { searchView, type ResultRow, type SearchState } from "./search-view.ts";

type EarlierResult = {
  readonly id: string;
  readonly name: string;
  readonly kind: ResultRow["kind"];
  readonly previousSources: readonly string[];
};

type VisibleResult = EarlierResult & {
  readonly currentName: string;
  readonly otherSources: readonly string[];
};

type SourceGroup = {
  source: string;
  reasons: SkippedSource["reason"][];
  absentOnlyHere: EarlierResult[];
  absentShared: EarlierResult[];
  stillVisible: VisibleResult[];
};

export type SkippedSourceResultImpact = {
  readonly sources: readonly SourceGroup[];
  readonly otherAbsent: readonly EarlierResult[];
  readonly totals: {
    readonly absent: number;
    readonly absentOnlyHere: number;
    readonly absentShared: number;
    readonly stillVisible: number;
  };
};

function completed(state: SearchState): state is ComparableSearchState {
  return (
    state.state === "offline" ||
    (state.state === "results" && !state.pendingSources?.length)
  );
}

/** Compare completed views of the same query and page. Each earlier ID
 * contributes once to totals, even when several skipped sources listed it. */
export function compareSkippedSourceResultImpact(
  previous: SearchSnapshot | null | undefined,
  current: SearchSnapshot,
): SkippedSourceResultImpact | null {
  if (
    !previous ||
    !completed(previous.state) ||
    !completed(current.state) ||
    current.state.skipped.length === 0
  ) {
    return null;
  }

  const comparison = compareSearchResults(previous, current);
  if (comparison.status === "omitted") return null;

  const groups = new Map<string, SourceGroup>();
  for (const { source, reason } of current.state.skipped) {
    const group = groups.get(source);
    if (!group) {
      groups.set(source, {
        source,
        reasons: [reason],
        absentOnlyHere: [],
        absentShared: [],
        stillVisible: [],
      });
    } else if (!group.reasons.includes(reason)) {
      group.reasons.push(reason);
    }
  }

  const currentById = new Map(current.state.rows.map((row) => [row.id, row]));
  const otherAbsent: EarlierResult[] = [];
  const totals = {
    absent: comparison.absent.length,
    absentOnlyHere: 0,
    absentShared: 0,
    stillVisible: 0,
  };
  for (const { id, name, kind, sources } of previous.state.rows) {
    const previousSources = [...new Set(sources)];
    const matches: SourceGroup[] = [];
    for (const source of previousSources) {
      const group = groups.get(source);
      if (group) matches.push(group);
    }

    const earlier = { id, name, kind, previousSources };
    const now = currentById.get(id);
    if (matches.length === 0) {
      if (!now) otherAbsent.push(earlier);
    } else if (now) {
      // Saved rows can still name a skipped source, even when offline.
      const otherSources = [...new Set(now.sources)].filter(
        (source) => !groups.has(source),
      );
      const visible = { ...earlier, currentName: now.name, otherSources };
      totals.stillVisible++;
      for (const group of matches) group.stillVisible.push(visible);
    } else if (previousSources.length === 1) {
      totals.absentOnlyHere++;
      matches[0].absentOnlyHere.push(earlier);
    } else {
      totals.absentShared++;
      for (const group of matches) group.absentShared.push(earlier);
    }
  }
  return { sources: [...groups.values()], otherAbsent, totals };
}

const reasonLabels: Record<SkippedSource["reason"], string> = {
  offline: "Offline",
  "limit-reached": "Rate limit reached",
  "sign-in-needed": "Sign-in needed",
  "bad-response": "Invalid response",
  "not-installed": "Not installed",
  timeout: "Timed out",
  error: "Search failed",
};

function resultLabel(row: EarlierResult): string {
  return `${row.name} (${row.kind}, ID ${row.id})`;
}

function previousListing(row: EarlierResult): string {
  const sources = row.previousSources.join(", ") || "No source listed";
  return `${resultLabel(row)} — ${sources}`;
}

function visibleLabel(row: VisibleResult): string {
  const rename =
    row.currentName === row.name ? "" : `, now shown as ${row.currentName}`;
  const sources = row.otherSources.length
    ? `Now shown under ${row.otherSources.join(", ")}.`
    : "No other source shown outside the skipped list.";
  return `${resultLabel(row)}${rename}. ${sources}`;
}

function resultList<T>(
  title: string,
  rows: readonly T[],
  label: (row: T) => string,
  heading: "h3" | "h4" = "h4",
): ViewNode[] {
  if (!rows.length) return [];
  return [
    el(heading, {}, `${title} (${rows.length})`),
    el("ul", {}, ...rows.map((row) => el("li", {}, label(row)))),
  ];
}

function sourceDetails(group: SourceGroup): ViewNode {
  const lists = [
    ...resultList(
      "Absent · Previously listed only here",
      group.absentOnlyHere,
      resultLabel,
    ),
    ...resultList(
      "Absent · Previously listed by multiple sources",
      group.absentShared,
      previousListing,
    ),
    ...resultList("Still visible", group.stillVisible, visibleLabel),
  ];
  return el(
    "div",
    {},
    el(
      "h3",
      {},
      group.source,
      " — ",
      group.reasons.map((reason) => reasonLabels[reason]).join(", "),
    ),
    ...(lists.length
      ? lists
      : [el("p", {}, "No earlier results listed this source.")]),
  );
}

function summary({
  absent,
  stillVisible,
}: SkippedSourceResultImpact["totals"]): string {
  const missing = `${absent} earlier ${absent === 1 ? "result is" : "results are"} absent from this view.`;
  const visible = `Of the results previously listed by skipped sources, ${stillVisible} ${stillVisible === 1 ? "is" : "are"} still visible.`;
  return `${missing} ${visible}`;
}

/** Leave the current search, its controls and its skip explanations intact. */
export function searchViewWithSkippedSourceResultImpact(
  previous: SearchSnapshot | null | undefined,
  current: SearchSnapshot,
): { impact: SkippedSourceResultImpact | null; view: PickerView } {
  const view = searchView(current.state);
  const impact = compareSkippedSourceResultImpact(previous, current);
  if (!impact) return { impact, view };

  const title = "Earlier results and skipped sources";
  const counts = summary(impact.totals);
  const section = el(
    "section",
    { id: "skipped-source-result-impact", "aria-label": title },
    el("h2", {}, title),
    el("p", {}, counts),
    el(
      "p",
      {},
      "We cannot tell why a result is absent. A shared result can appear under several sources and counts once in the totals.",
    ),
    ...impact.sources.map(sourceDetails),
    ...resultList(
      "Other absent results",
      impact.otherAbsent,
      previousListing,
      "h3",
    ),
  );

  return {
    impact,
    view: {
      ...view,
      body: [...view.body, section],
      announcement: [view.announcement, counts].join(" "),
    },
  };
}
