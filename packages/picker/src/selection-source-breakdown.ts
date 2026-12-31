import type { SkippedSource } from "../../core/src/parallel-search.ts";
import { el, type ViewNode } from "./picker-view.ts";
import type {
  SearchSelectionSnapshot,
  SelectionItemTarget,
} from "./search-result-selection.ts";

export type SelectionSourceBreakdownInput = {
  snapshot: Pick<SearchSelectionSnapshot, "skipped">;
  target: SelectionItemTarget | null;
};

const SKIPPED_REASON_LABELS: Record<SkippedSource["reason"], string> = {
  offline: "Offline",
  "limit-reached": "Rate limit reached",
  "sign-in-needed": "Sign-in needed",
  "bad-response": "Invalid response",
  "not-installed": "Not installed",
  timeout: "Timed out",
  error: "Search failed",
};

function rowLabel(row: { kind: string; name: string }): string {
  return `${row.kind}: ${row.name}`;
}

/** Build a read-only attribution view from the current search snapshot. */
export function selectionSourceBreakdown(
  input: SelectionSourceBreakdownInput,
): ViewNode {
  const target = input.target;
  const selectedRows =
    target === null ? [] : target.kind === "belt" ? [target.row] : target.rows;
  const selectedById = new Map(selectedRows.map((row) => [row.id, row]));
  const groups = new Map<string, Map<string, (typeof selectedRows)[number]>>();
  const localRows = new Map<string, (typeof selectedRows)[number]>();

  for (const row of selectedRows) {
    const sources = [...new Set(row.sources)].filter(
      (source) => source.trim() !== "",
    );
    if (sources.length === 0) {
      localRows.set(row.id, row);
      continue;
    }
    for (const source of sources) {
      let group = groups.get(source);
      if (group === undefined) {
        group = new Map();
        groups.set(source, group);
      }
      group.set(row.id, row);
    }
  }

  const multiSiteRows = [...selectedById.values()].filter(
    (row) =>
      new Set(row.sources.filter((source) => source.trim() !== "")).size > 1,
  );
  const children: ViewNode[] = [
    el("h3", {}, "Selected results by source"),
    el("p", {}, `Selected results: ${selectedById.size}.`),
  ];

  if (target === null) {
    children.push(el("p", {}, "Selection unavailable."));
  } else if (target.kind === "belt") {
    children.push(
      el(
        "p",
        {},
        "Selected belt: ",
        target.row.name,
        ". Its contents are not counted as separate selections.",
      ),
    );
  }

  if (groups.size === 0 && localRows.size === 0) {
    children.push(el("p", {}, "No source attribution available."));
  } else {
    const sourceItems: ViewNode[] = [];
    for (const [source, rows] of groups) {
      sourceItems.push(
        el(
          "li",
          {},
          `${source}: ${rows.size} selected ${rows.size === 1 ? "result" : "results"}`,
          el(
            "ul",
            {},
            ...[...rows.values()].map((row) => el("li", {}, rowLabel(row))),
          ),
        ),
      );
    }
    if (localRows.size > 0) {
      sourceItems.push(
        el(
          "li",
          {},
          `Local results: ${localRows.size} selected ${localRows.size === 1 ? "result" : "results"}`,
          el(
            "ul",
            {},
            ...[...localRows.values()].map((row) =>
              el("li", {}, rowLabel(row)),
            ),
          ),
        ),
      );
    }
    children.push(el("ul", {}, ...sourceItems));
  }

  if (multiSiteRows.length > 0) {
    children.push(
      el(
        "section",
        { "aria-label": "Results found on several sites" },
        el("h4", {}, "Appeared on several sites"),
        el(
          "ul",
          {},
          ...multiSiteRows.map((row) => el("li", {}, rowLabel(row))),
        ),
      ),
    );
  }

  if (input.snapshot.skipped.length > 0) {
    children.push(
      el(
        "section",
        { "aria-label": "Skipped sites" },
        el("h4", {}, "Skipped sites"),
        el(
          "ul",
          {},
          ...input.snapshot.skipped.map((entry) =>
            el(
              "li",
              {},
              `${entry.source}: ${SKIPPED_REASON_LABELS[entry.reason]}`,
            ),
          ),
        ),
      ),
    );
  }

  return el(
    "section",
    { "aria-label": "Selection source breakdown" },
    ...children,
  );
}
