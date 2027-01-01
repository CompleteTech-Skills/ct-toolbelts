import { el, type ViewNode } from "./picker-view.ts";

export type EmptyResultSourceProgress =
  | { source: string; state: "pending"; previousReason?: string }
  | { source: string; state: "empty"; previousReason?: string }
  | { source: string; state: "results"; count: number; previousReason?: string }
  | { source: string; state: "skipped"; reason: string };

export type SearchEmptyResultSnapshot = {
  query: string;
  sources: readonly EmptyResultSourceProgress[];
};

export type SearchEmptyResultReasons =
  | {
      kind: "stale";
      pending: readonly string[];
      responding: readonly string[];
      skipped: readonly { source: string; reason: string }[];
    }
  | {
      kind: "waiting" | "partial-empty" | "unavailable" | "has-results";
      pending: readonly string[];
      responding: readonly string[];
      skipped: readonly { source: string; reason: string }[];
    };

const REASON_LABELS: Readonly<Record<string, string>> = {
  offline: "Offline",
  "limit-reached": "Rate limit reached",
  "sign-in-needed": "Sign-in needed",
  "bad-response": "Invalid response",
  "not-installed": "Not installed",
  timeout: "Timed out",
  error: "Search failed",
};

/** Derives empty-search copy from source outcomes belonging to the active query. */
export function summarizeSearchEmptyResultReasons(
  search: SearchEmptyResultSnapshot,
  activeQuery: string,
): SearchEmptyResultReasons {
  const names = new Set<string>();
  for (const entry of search.sources) {
    if (names.has(entry.source)) {
      throw new RangeError("source names must be unique");
    }
    names.add(entry.source);
  }

  const pending = search.sources
    .filter((entry) => entry.state === "pending")
    .map((entry) => entry.source);
  const responding = search.sources
    .filter((entry) => entry.state === "empty" || entry.state === "results")
    .map((entry) => entry.source);
  const skipped = search.sources
    .filter((entry) => entry.state === "skipped")
    .map((entry) => ({ source: entry.source, reason: entry.reason }));

  if (search.query !== activeQuery) {
    return { kind: "stale", pending, responding, skipped };
  }
  if (
    search.sources.some((entry) => entry.state === "results" && entry.count > 0)
  ) {
    return { kind: "has-results", pending, responding, skipped };
  }
  if (pending.length > 0) {
    return { kind: "waiting", pending, responding, skipped };
  }
  if (responding.length > 0) {
    return { kind: "partial-empty", pending, responding, skipped };
  }
  return { kind: "unavailable", pending, responding, skipped };
}

/** A standalone accessible message for the current search's empty state. */
export function searchEmptyResultReasonsView(
  search: SearchEmptyResultSnapshot,
  activeQuery: string,
): ViewNode | null {
  const summary = summarizeSearchEmptyResultReasons(search, activeQuery);
  if (summary.kind === "stale" || summary.kind === "has-results") return null;

  const children: ViewNode[] = [];
  if (summary.kind === "waiting") {
    children.push(
      el(
        "p",
        {},
        `Still waiting for ${summary.pending.join(", ")}.`,
        summary.responding.length > 0
          ? ` No matches among ${summary.responding.length === 1 ? "the source that finished" : "the sources that finished"} yet.`
          : "",
      ),
    );
  } else if (summary.kind === "partial-empty") {
    children.push(
      el(
        "p",
        {},
        `No matches among the sources that finished (${summary.responding.length}).`,
      ),
    );
  } else {
    children.push(el("p", {}, "No source could answer this search."));
  }

  if (summary.skipped.length > 0) {
    children.push(
      el(
        "ul",
        { "aria-label": "Sources that could not answer" },
        ...summary.skipped.map(({ source, reason }) =>
          el("li", {}, `${source}: ${REASON_LABELS[reason] ?? reason}`),
        ),
      ),
    );
  }

  return el("section", { "aria-label": "Search progress" }, ...children);
}
