import type { SkippedSource } from "../../core/src/parallel-search.ts";
import { el, type ViewNode } from "./picker-view.ts";

export type SkippedScoreAge = {
  readonly source: string;
  readonly label: string;
  readonly value: number | string;
  readonly max?: number;
  /** Exact listing URL that supplied this score. */
  readonly listingUrl?: string;
};

export type SkippedScoreAgeRow = {
  readonly id: string;
  readonly name: string;
  readonly scores: readonly SkippedScoreAge[];
};

export type CachedScorePage = {
  readonly source: string;
  readonly page: number;
  readonly fetchedAt: number | null;
  readonly listings: readonly {
    readonly listingUrl: string;
    readonly scores: readonly {
      readonly label: string;
      readonly value: number | string;
      readonly max?: number;
    }[];
  }[];
};

export type SkippedSourceScoreAgeInput = {
  readonly rows: readonly SkippedScoreAgeRow[];
  readonly selectedIds?: readonly string[];
  readonly cachedPages: readonly CachedScorePage[];
  readonly skipped: readonly SkippedSource[];
};

function scoreMatches(
  left: SkippedScoreAge,
  right: CachedScorePage["listings"][number]["scores"][number],
): boolean {
  return (
    left.label === right.label &&
    left.value === right.value &&
    left.max === right.max
  );
}

function fetchTime(
  score: SkippedScoreAge,
  pages: readonly CachedScorePage[],
): string | null {
  if (score.listingUrl === undefined || score.listingUrl === "") return null;
  const matches = pages.flatMap((page) =>
    page.source === score.source
      ? page.listings
          .filter((listing) => listing.listingUrl === score.listingUrl)
          .flatMap((listing) =>
            listing.scores.some((cached) => scoreMatches(score, cached))
              ? [page.fetchedAt]
              : [],
          )
      : [],
  );
  if (matches.length === 0 || matches.some((time) => time === null))
    return null;
  const unique = new Set(matches);
  if (unique.size !== 1) return null;
  const timestamp = matches[0]!;
  if (!Number.isFinite(timestamp) || timestamp! < 0) return null;
  const date = new Date(timestamp!);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function retryText(entry: SkippedSource): string {
  if (
    entry.reason !== "limit-reached" ||
    entry.retryAt === undefined ||
    !Number.isFinite(entry.retryAt)
  ) {
    return "";
  }
  const date = new Date(entry.retryAt);
  return Number.isFinite(date.getTime())
    ? ` (retry at ${date.toISOString()})`
    : "";
}

/** Render supplied rows with cache-age labels only for currently skipped sources. */
export function pickerSkippedSourceScoreAgeView(
  input: SkippedSourceScoreAgeInput,
): ViewNode {
  const skipped = new Map(input.skipped.map((entry) => [entry.source, entry]));
  const selected = new Set(input.selectedIds ?? []);
  return el(
    "section",
    { "aria-label": "Search results" },
    el(
      "ul",
      {},
      ...input.rows.map((row, index) =>
        el(
          "li",
          {},
          el("h2", {}, row.name),
          el("input", {
            type: "checkbox",
            name: "item",
            value: row.id,
            "aria-label": `Select ${row.name}`,
            ...(selected.has(row.id) ? { checked: true } : {}),
          }),
          ...row.scores.map((score) => {
            const displayed = `${score.source}: ${score.label} ${score.value}${score.max === undefined ? "" : ` / ${score.max}`}`;
            const currentSkip = skipped.get(score.source);
            if (currentSkip === undefined) return el("p", {}, displayed);
            const fetched = fetchTime(score, input.cachedPages);
            const provenance =
              fetched === null
                ? "cached; fetch time unknown"
                : `cached; fetched ${fetched}`;
            return el(
              "p",
              {},
              `${displayed} (${provenance}; source skipped${retryText(currentSkip)})`,
            );
          }),
          el("span", { "aria-hidden": "true" }, String(index + 1)),
        ),
      ),
    ),
  );
}
