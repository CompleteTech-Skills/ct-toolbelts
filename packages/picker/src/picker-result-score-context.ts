import type { ResultRow } from "./search-view.ts";
import { el, type ViewNode } from "./picker-view.ts";

type PublishedScore = ResultRow["scores"][number];

function scoreNumber(value: number): ViewNode {
  return el("span", { dir: "ltr" }, String(value));
}

function scoreEntry({ label, value, max }: PublishedScore): ViewNode {
  const rating =
    typeof value === "string"
      ? el("span", { dir: "auto" }, `"${value}"`)
      : scoreNumber(value);
  const scale =
    max === undefined ? [" (no maximum supplied)"] : [" / ", scoreNumber(max)];
  return el(
    "li",
    {},
    el("span", { dir: "auto" }, label),
    ": ",
    el("span", { dir: "ltr" }, rating, ...scale),
  );
}

function collectSources(row: ResultRow): {
  ordered: string[];
  listed: Set<string>;
} {
  const listed = new Set<string>();
  const ordered: string[] = [];
  for (const source of row.sources) {
    if (!listed.has(source)) {
      listed.add(source);
      ordered.push(source);
    }
  }
  for (const score of row.scores) {
    if (!listed.has(score.source) && !ordered.includes(score.source)) {
      ordered.push(score.source);
    }
  }
  return { ordered, listed };
}

/** Optional read-only section grouping published site scores by source for one selected result row. */
export function pickerResultScoreContext(row: ResultRow): ViewNode | null {
  if (row.sources.length === 0 && row.scores.length === 0) return null;

  const { ordered, listed } = collectSources(row);
  const bySource = new Map<string, PublishedScore[]>();
  for (const score of row.scores) {
    const entries = bySource.get(score.source) ?? [];
    entries.push(score);
    bySource.set(score.source, entries);
  }

  return el(
    "section",
    { "aria-label": `Published site scores for ${row.name}` },
    el("h2", {}, "Published site scores for ", row.name),
    el("p", {}, "Result ID: ", row.id),
    el(
      "p",
      {},
      "Published values are grouped by source using each source's own label and supplied maximum. No common scale or recommendation is calculated. A reported value of 0 is distinct from a missing score.",
    ),
    ...ordered.map((source) => {
      const scores = bySource.get(source) ?? [];
      const suffix = listed.has(source) ? "" : " (not in listed sources)";
      const content: ViewNode =
        scores.length === 0
          ? el("p", {}, "No score reported by this source.")
          : el("ul", {}, ...scores.map(scoreEntry));
      return el(
        "section",
        { "aria-label": `Scores from ${source}` },
        el("h3", {}, source, suffix),
        content,
      );
    }),
  );
}
