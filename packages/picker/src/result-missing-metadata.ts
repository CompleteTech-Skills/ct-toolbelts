import { el, type ViewNode } from "./picker-view.ts";
import type { ResultRow } from "./search-view.ts";
import type { SkippedSource } from "../../core/src/parallel-search.ts";
import type { SourceScore } from "../../connectors/src/connector-contract.ts";

type AttributedScore = SourceScore & { source: string };

export type RowMissingMetadataSummary = {
  id: string;
  name: string;
  kind: ResultRow["kind"];
  trust: string;
  provider: string | null;
  missingProvider: boolean;
  sources: readonly string[];
  scoredSources: readonly string[];
  sourcesWithoutScore: readonly string[];
  scores: readonly AttributedScore[];
  noSources: boolean;
};

export type ResultMissingMetadataSummary = {
  rows: readonly RowMissingMetadataSummary[];
  skipped: readonly SkippedSource[];
};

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

function retryTimeLabel(entry: SkippedSource): string {
  if (entry.reason !== "limit-reached" || entry.retryAt === undefined) {
    return "";
  }
  const date = new Date(entry.retryAt);
  if (!Number.isFinite(entry.retryAt) || !Number.isFinite(date.getTime())) {
    return "";
  }
  return ` (retry at ${date.toISOString()})`;
}

function renderScore(score: AttributedScore): string {
  const base = `${score.source}: ${score.label} ${score.value}`;
  return score.max === undefined ? base : `${base} / ${score.max}`;
}

function uniqueSources(sources: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const source of sources) {
    if (!seen.has(source)) {
      seen.add(source);
      result.push(source);
    }
  }
  return result;
}

/**
 * Summarizes missing provider metadata, sources that listed an item without a
 * score, and sources skipped for the entire query. Preserves input row order,
 * trust labels, and all recorded scores without ranking or inferring absences.
 */
export function summarizeResultMissingMetadata(
  rows: readonly ResultRow[],
  skipped: readonly SkippedSource[] = [],
): ResultMissingMetadataSummary {
  const rowSummaries: RowMissingMetadataSummary[] = rows.map((row) => {
    const sources = uniqueSources(row.sources);
    const sourcesWithScore = new Set(row.scores.map((score) => score.source));
    const scoredSources = sources.filter((source) =>
      sourcesWithScore.has(source),
    );
    const sourcesWithoutScore = sources.filter(
      (source) => !sourcesWithScore.has(source),
    );
    const hasProvider = row.provider !== null && row.provider.trim() !== "";
    return {
      id: row.id,
      name: row.name,
      kind: row.kind,
      trust: row.trust,
      provider: hasProvider ? row.provider : null,
      missingProvider: !hasProvider,
      sources,
      scoredSources,
      sourcesWithoutScore,
      scores: row.scores.map((score) => ({ ...score })),
      noSources: sources.length === 0,
    };
  });

  return {
    rows: rowSummaries,
    skipped: skipped.map((entry) => ({ ...entry })),
  };
}

function renderSkippedQuerySources(
  skipped: readonly SkippedSource[],
): ViewNode {
  if (skipped.length === 0) {
    return el(
      "div",
      { "aria-label": "Skipped sources" },
      el("h3", {}, "Skipped sources"),
      el("p", {}, "No sources were skipped for this query."),
    );
  }

  return el(
    "div",
    { "aria-label": "Skipped sources" },
    el("h3", {}, "Skipped sources"),
    el(
      "p",
      {},
      "These sources were skipped for the entire query and did not return results for any item.",
    ),
    el(
      "ul",
      {},
      ...skipped.map((entry, index) =>
        el(
          "li",
          { id: `missing-metadata-skipped-${index}` },
          `${entry.source}: ${SKIPPED_REASON_LABELS[entry.reason]}${retryTimeLabel(entry)}`,
        ),
      ),
    ),
  );
}

function renderRowDetail(
  row: RowMissingMetadataSummary,
  index: number,
  skippedSourceNames: ReadonlySet<string>,
): ViewNode {
  const detailChildren: ViewNode[] = [
    el("h4", {}, row.name),
    el(
      "dl",
      {},
      el("dt", {}, "Kind"),
      el("dd", {}, row.kind),
      el("dt", {}, "Provider"),
      el("dd", {}, row.missingProvider ? "Provider not known" : row.provider!),
      el("dt", {}, "Sources"),
      el("dd", {}, row.noSources ? "None" : row.sources.join(", ")),
      el("dt", {}, "Trust"),
      el("dd", {}, row.trust),
    ),
  ];

  const notes: ViewNode[] = [];
  if (row.missingProvider) {
    notes.push(el("li", {}, "Missing provider: Provider not known."));
  }
  if (row.noSources) {
    notes.push(
      el(
        "li",
        {},
        "No sources reported this item. Missing source attribution does not mean a source was unavailable.",
      ),
    );
  }
  for (const source of row.sourcesWithoutScore) {
    notes.push(el("li", {}, `${source}: Listed this item without a score.`));
  }

  if (notes.length > 0) {
    detailChildren.push(
      el("ul", { "aria-label": "Missing metadata details" }, ...notes),
    );
  } else {
    detailChildren.push(
      el("p", {}, "Provider and scores were reported by every listed source."),
    );
  }

  if (row.scores.length > 0) {
    detailChildren.push(
      el(
        "div",
        {},
        el("h5", {}, "Recorded scores"),
        el(
          "ul",
          { "aria-label": "Scores" },
          ...row.scores.map((score) => {
            const label = renderScore(score);
            const suffix = skippedSourceNames.has(score.source)
              ? " (previously recorded; source skipped for this query)"
              : "";
            return el("li", {}, `${label}${suffix}`);
          }),
        ),
      ),
    );
  }

  return el("li", { id: `missing-metadata-row-${index}` }, ...detailChildren);
}

/**
 * Renders a read-only picker detail section to compare incomplete result rows
 * after a partial search. Distinguishes missing providers, sources that listed
 * an item without a score, and sources skipped for the entire query.
 */
export function resultMissingMetadataSection(
  rows: readonly ResultRow[],
  skipped: readonly SkippedSource[] = [],
): ViewNode {
  const summary = summarizeResultMissingMetadata(rows, skipped);
  const skippedSourceNames = new Set(
    summary.skipped.map((entry) => entry.source),
  );

  const body: ViewNode[] = [
    el("h2", {}, "Missing metadata details"),
    el(
      "p",
      {},
      "Results keep their original order and trust labels. No ranking is applied and no metadata is fetched. A source absent from a result row is not assumed unavailable unless it appears under Skipped sources.",
    ),
    renderSkippedQuerySources(summary.skipped),
  ];

  if (summary.rows.length === 0) {
    body.push(el("p", {}, "No results"));
  } else {
    body.push(
      el("h3", {}, "Result rows"),
      el(
        "ol",
        { id: "missing-metadata-rows" },
        ...summary.rows.map((row, index) =>
          renderRowDetail(row, index, skippedSourceNames),
        ),
      ),
    );
  }

  return el("section", { "aria-label": "Missing metadata details" }, ...body);
}
