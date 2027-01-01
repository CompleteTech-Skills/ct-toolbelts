import type { SearchState, ResultRow } from "./search-view.ts";
import { el, type ViewNode } from "./picker-view.ts";

export type SourceResultCoverage = {
  source: string;
  exclusiveResults: number;
  sharedResults: number;
};

export type SearchSourceCoverage = {
  displayedResults: number;
  unattributedResults: number;
  sources: readonly SourceResultCoverage[];
  skipped: readonly { source: string; reason: string }[];
};

const SKIPPED_REASON_LABELS: Readonly<Record<string, string>> = {
  offline: "Offline",
  "limit-reached": "Rate limit reached",
  "sign-in-needed": "Sign-in needed",
  "bad-response": "Invalid response",
  "not-installed": "Not installed",
  timeout: "Timed out",
  error: "Search failed",
};

/** Compare source identifiers by exact UTF-16 code unit order, independent of host collation. */
export function compareSourceIdentifiers(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/** Counts source attribution per displayed row; equal names remain distinct rows. */
export function summarizeSearchSourceCoverage(
  state: SearchState,
): SearchSourceCoverage | null {
  if (state.state !== "results" && state.state !== "offline") return null;
  const { rows } = state;

  const counts = new Map<string, SourceResultCoverage>();
  let unattributedResults = 0;
  for (const row of rows) {
    const sources = [...new Set(row.sources)];
    if (sources.length === 0) {
      unattributedResults += 1;
      continue;
    }
    const shared = sources.length > 1;
    for (const source of sources) {
      const count = counts.get(source) ?? {
        source,
        exclusiveResults: 0,
        sharedResults: 0,
      };
      if (shared) count.sharedResults += 1;
      else count.exclusiveResults += 1;
      counts.set(source, count);
    }
  }

  return {
    displayedResults: rows.length,
    unattributedResults,
    sources: [...counts.values()].sort((a, b) =>
      compareSourceIdentifiers(a.source, b.source),
    ),
    skipped: state.skipped.map(({ source, reason }) => ({ source, reason })),
  };
}

/** A standalone section for source coverage in the currently displayed rows. */
export function searchSourceCoverageSection(
  state: SearchState,
): ViewNode | null {
  const summary = summarizeSearchSourceCoverage(state);
  if (summary === null) return null;

  const content: ViewNode[] = [
    el(
      "p",
      {},
      `Counts cover the ${summary.displayedResults} displayed ${summary.displayedResults === 1 ? "row" : "rows"} only. A shared result appears in each source's shared count.`,
    ),
  ];

  if (summary.sources.length > 0) {
    content.push(
      el(
        "ul",
        {},
        ...summary.sources.map((source) =>
          el(
            "li",
            {},
            `${source.source}: ${source.exclusiveResults} exclusive, ${source.sharedResults} shared`,
          ),
        ),
      ),
    );
  } else {
    content.push(el("p", {}, "No displayed results have source attribution."));
  }

  content.push(
    el(
      "p",
      {},
      `${summary.unattributedResults} displayed ${summary.unattributedResults === 1 ? "result has" : "results have"} no source attribution.`,
    ),
  );

  if (summary.skipped.length > 0) {
    content.push(
      el(
        "div",
        {},
        el("h3", {}, "Skipped requests"),
        el(
          "ul",
          {},
          ...summary.skipped.map(({ source, reason }) =>
            el(
              "li",
              {},
              `${source}: ${SKIPPED_REASON_LABELS[reason] ?? reason}`,
            ),
          ),
        ),
      ),
    );
  } else {
    content.push(el("p", {}, "No source requests were skipped."));
  }

  return el(
    "section",
    { "aria-label": "Displayed result source coverage" },
    el("h2", {}, "Result sources"),
    ...content,
  );
}
