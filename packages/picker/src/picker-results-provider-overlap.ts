import type { SkippedSource } from "../../core/src/parallel-search.ts";
import { el, type ViewNode } from "./picker-view.ts";
import type { ResultRow, SearchState } from "./search-view.ts";

type ListedResult = Readonly<
  Pick<ResultRow, "id" | "kind" | "name" | "sources">
>;

export type ProviderOverlap = {
  readonly provider: string | null;
  readonly total: number;
  readonly byKind: Readonly<Record<ResultRow["kind"], number>>;
  readonly singleSource: number;
  readonly shared: number;
  readonly noSource: number;
  readonly sources: readonly string[];
  readonly results: readonly ListedResult[];
};

export type ResultsProviderOverlap = {
  readonly providers: readonly ProviderOverlap[];
  readonly skipped: readonly Pick<SkippedSource, "source" | "reason">[];
};

const skippedReasons: Record<SkippedSource["reason"], string> = {
  offline: "Offline",
  "limit-reached": "Rate limit reached",
  "sign-in-needed": "Sign-in needed",
  "bad-response": "Invalid response",
  "not-installed": "Not installed",
  timeout: "Timed out",
  error: "Search failed",
};

type ResultReports = Omit<ListedResult, "sources"> & { sources: Set<string> };

function summarizeProvider(
  provider: string | null,
  reports: ReadonlyMap<string, ResultReports>,
): ProviderOverlap {
  const byKind = { skill: 0, tool: 0, belt: 0 };
  const sources = new Set<string>();
  const results: ListedResult[] = [];
  let singleSource = 0;
  let shared = 0;
  let noSource = 0;
  for (const result of reports.values()) {
    byKind[result.kind]++;
    if (result.sources.size === 0) noSource++;
    else if (result.sources.size === 1) singleSource++;
    else shared++;
    for (const source of result.sources) sources.add(source);
    results.push({ ...result, sources: [...result.sources] });
  }
  return {
    provider,
    total: results.length,
    byKind,
    singleSource,
    shared,
    noSource,
    sources: [...sources],
    results,
  };
}

/** Combine all reports of each ID within its kind and displayed provider before counting. */
export function summarizeResultsProviderOverlap(
  state: SearchState,
): ResultsProviderOverlap | null {
  if (state.state !== "results" && state.state !== "offline") return null;

  const groups = new Map<string | null, Map<string, ResultReports>>();
  for (const { provider, kind, id, name, sources } of state.rows) {
    // A missing label must stay distinct from any literal provider name.
    const label = provider?.trim() ? provider : null;
    let reports = groups.get(label);
    if (!reports) {
      reports = new Map();
      groups.set(label, reports);
    }
    const key = `${kind}:${id}`;
    let result = reports.get(key);
    if (!result) {
      result = { id, kind, name, sources: new Set() };
      reports.set(key, result);
    }
    for (const raw of sources) {
      const source = raw.trim();
      if (source) result.sources.add(source);
    }
  }
  return {
    providers: Array.from(groups, ([provider, reports]) =>
      summarizeProvider(provider, reports),
    ),
    skipped: state.skipped.map(({ source, reason }) => ({ source, reason })),
  };
}

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

function providerDetails(group: ProviderOverlap): ViewNode {
  const { provider, byKind, total, singleSource, shared, noSource, sources } =
    group;
  return el(
    "div",
    {},
    provider === null
      ? el("h3", {}, "Provider not known")
      : el("h3", {}, "Listed provider — ", provider),
    el(
      "p",
      {},
      `${count(total, "result")} (${count(byKind.skill, "skill")}, ${count(byKind.tool, "tool")}, ${count(byKind.belt, "belt")}).`,
    ),
    el(
      "p",
      {},
      `${singleSource} on one source, ${shared} on multiple sources, ${noSource} with no source listed.`,
    ),
    el(
      "p",
      {},
      sources.length
        ? `${count(sources.length, "reporting source")} — ${sources.join(", ")}`
        : "No reporting sources listed.",
    ),
    el(
      "ul",
      {},
      ...group.results.map(({ name, kind, id, sources }) =>
        el(
          "li",
          {},
          name,
          ` (${kind}, `,
          id,
          ") — ",
          sources.length ? sources.join(", ") : "No source listed",
        ),
      ),
    ),
  );
}

function coverageNote(state: SearchState): string {
  if (state.state === "offline")
    return "Offline. Counts cover saved results only.";
  if (state.state === "results") {
    if (state.allSourcesFailed && state.skipped.length > 0)
      return "All sources failed. Counts cover available local results only.";
    if (state.skipped.length || state.pendingSources?.length)
      return "Partial results. Counts cover displayed results only.";
  }
  return "Counts cover displayed results only.";
}

/** Read-only attribution for the current search, including saved rows from skipped sites. */
export function resultsProviderOverlapSection(
  state: SearchState,
): ViewNode | null {
  const summary = summarizeResultsProviderOverlap(state);
  if (!summary) return null;
  const children: ViewNode[] = [
    el("h2", {}, "Results by provider"),
    el(
      "p",
      {},
      coverageNote(state),
      " Provider names and source counts do not establish trust.",
    ),
    ...summary.providers.map(providerDetails),
  ];
  if (!summary.providers.length)
    children.push(el("p", {}, "No results to group."));
  if (summary.skipped.length) {
    children.push(
      el("h3", {}, "Skipped sources"),
      el(
        "ul",
        {},
        ...summary.skipped.map(({ source, reason }) =>
          el("li", {}, source, " — ", skippedReasons[reason]),
        ),
      ),
    );
  }
  return el("section", { "aria-label": "Results by provider" }, ...children);
}
