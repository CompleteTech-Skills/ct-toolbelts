import type { SkippedSource } from "../../core/src/parallel-search.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import type { ResultRow, SearchState } from "./search-view.ts";
import { compareSourceIdentifiers } from "./search-source-coverage.ts";

export type CoverageBucket =
  "listed" | "scored" | "unscored" | "unlisted-scored";

export type SourceScoreCoverageEntry = {
  source: string;
  listedRows: number;
  scoredRows: number;
  unscoredRows: number;
  unlistedScoredRows: number;
  listedRowIds: readonly string[];
  scoredRowIds: readonly string[];
  unscoredRowIds: readonly string[];
  unlistedScoredRowIds: readonly string[];
  skippedReasons: readonly SkippedSource["reason"][];
};

export type SkippedSourceEntry = {
  source: string;
  reason: SkippedSource["reason"];
  label: string;
};

export type SourceScoreCoverageSummary = {
  state: "results" | "offline";
  text: string;
  displayedResults: number;
  scoredResults: number;
  unscoredResults: number;
  unattributedResults: number;
  sources: readonly SourceScoreCoverageEntry[];
  skipped: readonly SkippedSourceEntry[];
  selectedIds: readonly string[];
};

export type CoverageNavigationTarget = {
  text: string;
  source: string;
  bucket: CoverageBucket;
  rowIds: readonly string[];
  targetElementIds: readonly string[];
  focusId: string | null;
  announcement: string;
};

export type CoverageNavigationResult =
  | {
      ok: true;
      state: SearchState;
      target: CoverageNavigationTarget;
    }
  | {
      ok: false;
      state: SearchState;
      message: string;
    };

export type SourceScoreCoverageViewOptions = {
  activeTarget?: CoverageNavigationTarget | null;
  /** Prefix used for DOM element ids to keep ids unique when embedded. */
  idPrefix?: string;
};

export const FOCUS_COVERAGE_RESULTS_ACTION = "focus-score-coverage-results";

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

const VALID_BUCKETS = new Set<CoverageBucket>([
  "listed",
  "scored",
  "unscored",
  "unlisted-scored",
]);

function countLabel(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function normalizeName(value: string): string {
  return typeof value === "string" ? value.trim() : "";
}

function uniqueSources(sources: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of sources) {
    const source = normalizeName(raw);
    if (source === "" || seen.has(source)) continue;
    seen.add(source);
    result.push(source);
  }
  return result;
}

function hasPublishedValue(value: number | string): boolean {
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value === "string") return value.trim().length > 0;
  return false;
}

function uniqueScoreSources(scores: ResultRow["scores"]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const score of scores) {
    const source = normalizeName(score.source);
    const label = normalizeName(score.label);
    if (source === "" || label === "" || !hasPublishedValue(score.value)) {
      continue;
    }
    if (seen.has(source)) continue;
    seen.add(source);
    result.push(source);
  }
  return result;
}

function makeSlug(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug === "" ? "source" : slug;
}

function assignUniqueSlugs(
  sources: readonly SourceScoreCoverageEntry[],
  prefix: string,
): Map<string, string> {
  const usedIds = new Set<string>();
  const assigned = new Map<string, string>();
  const buckets: readonly CoverageBucket[] = [
    "listed",
    "scored",
    "unscored",
    "unlisted-scored",
  ];
  const idsFor = (slug: string) =>
    buckets.map((bucket) => `${prefix}-${slug}-${bucket}`);
  const reserve = (source: string, slug: string) => {
    assigned.set(source, slug);
    for (const id of idsFor(slug)) usedIds.add(id);
  };

  for (const entry of sources) {
    const base = makeSlug(entry.source);
    if (!idsFor(base).some((id) => usedIds.has(id))) {
      reserve(entry.source, base);
    }
  }

  for (const entry of sources) {
    if (assigned.has(entry.source)) continue;
    const base = makeSlug(entry.source);
    let suffix = 1;
    let candidate = `${base}-${suffix}`;
    while (idsFor(candidate).some((id) => usedIds.has(id))) {
      suffix += 1;
      candidate = `${base}-${suffix}`;
    }
    reserve(entry.source, candidate);
  }

  return assigned;
}

/**
 * Summarize how much of the displayed result set has at least one published
 * score from each contributing source.
 *
 * Each row is counted at most once per source even when it carries multiple or
 * duplicate measures. Zero-valued finite numeric scores count as published.
 * Incompatible scales are never combined, and trust is never inferred.
 */
export function summarizeSourceScoreCoverage(
  state: SearchState,
): SourceScoreCoverageSummary | null {
  if (state.state !== "results" && state.state !== "offline") {
    return null;
  }

  type MutableBucket = {
    source: string;
    listedRowIds: string[];
    scoredRowIds: string[];
    unscoredRowIds: string[];
    unlistedScoredRowIds: string[];
    skippedReasons: SkippedSource["reason"][];
  };

  const buckets = new Map<string, MutableBucket>();
  const ensureBucket = (source: string): MutableBucket => {
    let bucket = buckets.get(source);
    if (bucket === undefined) {
      bucket = {
        source,
        listedRowIds: [],
        scoredRowIds: [],
        unscoredRowIds: [],
        unlistedScoredRowIds: [],
        skippedReasons: [],
      };
      buckets.set(source, bucket);
    }
    return bucket;
  };

  let scoredResults = 0;
  let unscoredResults = 0;
  let unattributedResults = 0;

  for (const row of state.rows) {
    const listedSources = uniqueSources(row.sources);
    const listedSet = new Set(listedSources);
    const scoreSources = uniqueScoreSources(row.scores);
    const scoreSet = new Set(scoreSources);

    if (listedSources.length === 0) unattributedResults += 1;
    if (scoreSources.length > 0) scoredResults += 1;
    else unscoredResults += 1;

    for (const source of listedSources) {
      const bucket = ensureBucket(source);
      bucket.listedRowIds.push(row.id);
      if (scoreSet.has(source)) {
        bucket.scoredRowIds.push(row.id);
      } else {
        bucket.unscoredRowIds.push(row.id);
      }
    }

    for (const source of scoreSources) {
      if (listedSet.has(source)) continue;
      const bucket = ensureBucket(source);
      bucket.unlistedScoredRowIds.push(row.id);
    }
  }

  const skipped: SkippedSourceEntry[] = [];
  for (const entry of state.skipped) {
    const source = normalizeName(entry.source);
    if (source === "") continue;
    const label = SKIPPED_REASON_LABELS[entry.reason];
    skipped.push({ source, reason: entry.reason, label });
    const existing = buckets.get(source);
    if (
      existing !== undefined &&
      !existing.skippedReasons.includes(entry.reason)
    ) {
      existing.skippedReasons.push(entry.reason);
    }
  }

  const sources: SourceScoreCoverageEntry[] = [...buckets.values()]
    .sort((a, b) => compareSourceIdentifiers(a.source, b.source))
    .map((bucket) => ({
      source: bucket.source,
      listedRows: bucket.listedRowIds.length,
      scoredRows: bucket.scoredRowIds.length,
      unscoredRows: bucket.unscoredRowIds.length,
      unlistedScoredRows: bucket.unlistedScoredRowIds.length,
      listedRowIds: bucket.listedRowIds,
      scoredRowIds: bucket.scoredRowIds,
      unscoredRowIds: bucket.unscoredRowIds,
      unlistedScoredRowIds: bucket.unlistedScoredRowIds,
      skippedReasons: bucket.skippedReasons,
    }));

  return {
    state: state.state,
    text: state.text,
    displayedResults: state.rows.length,
    scoredResults,
    unscoredResults,
    unattributedResults,
    sources,
    skipped,
    selectedIds: [...(state.selectedIds ?? [])],
  };
}

function rowIdsForBucket(
  entry: SourceScoreCoverageEntry,
  bucket: CoverageBucket,
): readonly string[] {
  switch (bucket) {
    case "listed":
      return entry.listedRowIds;
    case "scored":
      return entry.scoredRowIds;
    case "unscored":
      return entry.unscoredRowIds;
    case "unlisted-scored":
      return entry.unlistedScoredRowIds;
  }
}

function bucketDescription(bucket: CoverageBucket): string {
  switch (bucket) {
    case "listed":
      return "listed";
    case "scored":
      return "scored";
    case "unscored":
      return "listed with no published score";
    case "unlisted-scored":
      return "scored without source listing";
  }
}

function readSingleValue(
  values: ActionValues,
  key: string,
): string | undefined {
  if (!Object.hasOwn(values, key)) return undefined;
  const list = values[key];
  if (!Array.isArray(list) || list.length !== 1) return undefined;
  return list[0];
}

/**
 * Resolve a keyboard navigation action from the coverage summary into matching
 * result element ids without modifying the SearchState or its selectedIds.
 */
export function navigateSourceScoreCoverage(
  state: SearchState,
  values: ActionValues,
): CoverageNavigationResult {
  const action = readSingleValue(values, "action");
  if (action !== FOCUS_COVERAGE_RESULTS_ACTION) {
    return {
      ok: false,
      state,
      message: "Unsupported source score coverage action.",
    };
  }

  const summary = summarizeSourceScoreCoverage(state);
  if (summary === null) {
    return {
      ok: false,
      state,
      message: "Source score coverage is only available for completed results.",
    };
  }

  const submittedText = readSingleValue(values, "text");
  if (submittedText === undefined || submittedText !== summary.text) {
    return {
      ok: false,
      state,
      message:
        "Results changed since that coverage control was shown. Search again or use the current summary.",
    };
  }

  const source = readSingleValue(values, "source");
  const entry =
    source === undefined
      ? undefined
      : summary.sources.find((candidate) => candidate.source === source);
  if (entry === undefined) {
    return {
      ok: false,
      state,
      message: "Unknown source in score coverage navigation.",
    };
  }

  const rawBucket = readSingleValue(values, "bucket");
  if (
    rawBucket === undefined ||
    !VALID_BUCKETS.has(rawBucket as CoverageBucket)
  ) {
    return {
      ok: false,
      state,
      message: "Unknown coverage bucket.",
    };
  }

  const bucket = rawBucket as CoverageBucket;
  const rowIds = rowIdsForBucket(entry, bucket);
  const indexById = new Map<string, number>();
  const currentRows =
    state.state === "results" || state.state === "offline" ? state.rows : [];
  currentRows.forEach((row, index) => {
    if (!indexById.has(row.id)) indexById.set(row.id, index);
  });

  const targetElementIds: string[] = [];
  let focusId: string | null = null;
  for (const id of rowIds) {
    const index = indexById.get(id);
    if (index === undefined) continue;
    targetElementIds.push(`result-${index}`);
    if (focusId === null) {
      focusId =
        currentRows[index].kind === "belt"
          ? `view-belt-${index}`
          : `result-item-${index}`;
    }
  }

  const announcement =
    targetElementIds.length === 0
      ? `No ${bucketDescription(bucket)} results for ${entry.source}.`
      : `Focused ${countLabel(targetElementIds.length, "result", "results")} (${bucketDescription(bucket)}) for ${entry.source}. Selection unchanged.`;

  return {
    ok: true,
    state,
    target: {
      text: summary.text,
      source: entry.source,
      bucket,
      rowIds,
      targetElementIds,
      focusId,
      announcement,
    },
  };
}

function buildNavButton(
  text: string,
  source: string,
  bucket: CoverageBucket,
  count: number,
  buttonId: string,
  label: string,
): ViewNode {
  if (count === 0) return String(count);
  return actionForm(
    FOCUS_COVERAGE_RESULTS_ACTION,
    { text, source, bucket },
    el(
      "button",
      { type: "submit", id: buttonId, "aria-label": label },
      String(count),
    ),
  );
}

function formatSummaryAnnouncement(
  summary: SourceScoreCoverageSummary,
): string {
  const prefix =
    summary.state === "offline"
      ? "Offline saved results. "
      : summary.skipped.length > 0
        ? "Partial results. "
        : "";
  return `${prefix}${countLabel(summary.displayedResults, "displayed row", "displayed rows")}: ${summary.scoredResults} with at least one published score, ${summary.unscoredResults} with no published score, ${countLabel(summary.skipped.length, "skipped source", "skipped sources")}.`;
}

function renderActiveTargetNote(
  target: CoverageNavigationTarget,
  rows: readonly ResultRow[],
): ViewNode {
  const rowById = new Map<string, ResultRow>();
  for (const row of rows) rowById.set(row.id, row);

  const items: ViewNode[] = target.rowIds.map((id, index) => {
    const row = rowById.get(id);
    const elementId = target.targetElementIds[index];
    const display = row === undefined ? id : `${row.name} (${row.id})`;
    return el(
      "li",
      {},
      elementId === undefined
        ? display
        : `${display} — result target ${elementId}`,
    );
  });

  return el(
    "div",
    { "aria-label": "Focused coverage results" },
    el("h3", {}, "Focused results"),
    el("p", {}, target.announcement),
    ...(items.length > 0 ? [el("ul", {}, ...items)] : []),
  );
}

/**
 * Render a standalone plain-text, keyboard-accessible section showing published
 * score coverage per contributing source separately from skipped sources.
 */
export function sourceScoreCoverageSection(
  state: SearchState,
  options: SourceScoreCoverageViewOptions = {},
): ViewNode | null {
  const summary = summarizeSourceScoreCoverage(state);
  if (summary === null) return null;

  const prefix = options.idPrefix ?? "coverage";
  const slugsBySource = assignUniqueSlugs(summary.sources, prefix);

  const children: ViewNode[] = [
    el("h2", {}, "Published score coverage"),
    el("p", {}, formatSummaryAnnouncement(summary)),
    el(
      "p",
      {},
      "Counts cover displayed rows only. Each row is counted once per source even if it has multiple measures. Incompatible scales are not combined and trust is not inferred from scores.",
    ),
  ];

  if (summary.sources.length === 0) {
    children.push(
      el("p", {}, "No displayed results have source or score attribution."),
    );
  } else {
    const hasUnlistedScored = summary.sources.some(
      (entry) => entry.unlistedScoredRows > 0,
    );
    const headerCells: ViewNode[] = [
      el("th", { scope: "col" }, "Source"),
      el("th", { scope: "col" }, "Listed rows"),
      el("th", { scope: "col" }, "With published score"),
      el("th", { scope: "col" }, "Listed with no score"),
    ];
    if (hasUnlistedScored) {
      headerCells.push(el("th", { scope: "col" }, "Scored, not listed"));
    }

    const bodyRows: ViewNode[] = summary.sources.map((entry) => {
      const slug = slugsBySource.get(entry.source)!;
      const sourceHeading =
        entry.skippedReasons.length > 0
          ? `${entry.source} (cached; skipped: ${entry.skippedReasons.map((reason) => SKIPPED_REASON_LABELS[reason]).join(", ")})`
          : entry.source;
      const cells: ViewNode[] = [
        el("th", { scope: "row" }, sourceHeading),
        el(
          "td",
          {},
          buildNavButton(
            summary.text,
            entry.source,
            "listed",
            entry.listedRows,
            `${prefix}-${slug}-listed`,
            `Show ${countLabel(entry.listedRows, "listed result", "listed results")} for ${entry.source}`,
          ),
        ),
        el(
          "td",
          {},
          buildNavButton(
            summary.text,
            entry.source,
            "scored",
            entry.scoredRows,
            `${prefix}-${slug}-scored`,
            `Show ${countLabel(entry.scoredRows, "result", "results")} with published score from ${entry.source}`,
          ),
        ),
        el(
          "td",
          {},
          buildNavButton(
            summary.text,
            entry.source,
            "unscored",
            entry.unscoredRows,
            `${prefix}-${slug}-unscored`,
            `Show ${countLabel(entry.unscoredRows, "result", "results")} listed by ${entry.source} with no published score`,
          ),
        ),
      ];
      if (hasUnlistedScored) {
        cells.push(
          el(
            "td",
            {},
            buildNavButton(
              summary.text,
              entry.source,
              "unlisted-scored",
              entry.unlistedScoredRows,
              `${prefix}-${slug}-unlisted-scored`,
              `Show ${countLabel(entry.unlistedScoredRows, "result", "results")} scored by ${entry.source} without source listing`,
            ),
          ),
        );
      }
      return el("tr", {}, ...cells);
    });

    children.push(
      el(
        "table",
        { "aria-label": "Published score coverage by source" },
        el("thead", {}, el("tr", {}, ...headerCells)),
        el("tbody", {}, ...bodyRows),
      ),
    );
  }

  if (summary.unattributedResults > 0) {
    children.push(
      el(
        "p",
        {},
        `${countLabel(summary.unattributedResults, "displayed result has", "displayed results have")} no source listed.`,
      ),
    );
  }

  if (summary.skipped.length > 0) {
    children.push(
      el(
        "div",
        { "aria-label": "Skipped sources" },
        el("h3", {}, "Skipped sources"),
        el(
          "p",
          {},
          "Skipped sources could not be checked for this response and are counted separately from listed rows with no score.",
        ),
        el(
          "ul",
          {},
          ...summary.skipped.map((entry, index) =>
            el(
              "li",
              { id: `${prefix}-skipped-${index}` },
              `${entry.source}: ${entry.label}`,
            ),
          ),
        ),
      ),
    );
  } else {
    children.push(el("p", {}, "No source requests were skipped."));
  }

  const activeTarget = getCurrentActiveTarget(state, options.activeTarget);
  if (
    activeTarget !== null &&
    (state.state === "results" || state.state === "offline")
  ) {
    children.push(renderActiveTargetNote(activeTarget, state.rows));
  }

  return el(
    "section",
    { "aria-label": "Published score coverage" },
    ...children,
  );
}

/**
 * Render a complete PickerView for source score coverage across all SearchState
 * variants without mutating selectedIds or inferring trust.
 */
export function pickerSourceScoreCoverageView(
  state: SearchState,
  options: SourceScoreCoverageViewOptions = {},
): PickerView {
  const title = "Source score coverage";
  switch (state.state) {
    case "empty":
      return {
        title,
        body: [
          el(
            "p",
            {},
            "Enter a search term to see published score coverage by source.",
          ),
        ],
        announcement: null,
      };
    case "loading":
      return {
        title,
        body: [el("p", {}, "Searching for ", state.text, "...")],
        announcement: `Searching for ${state.text}.`,
      };
    case "error":
      return {
        title,
        body: [el("p", { class: "error" }, "Search failed: ", state.message)],
        announcement: `Search failed: ${state.message}`,
      };
    case "offline":
    case "results": {
      const summary = summarizeSourceScoreCoverage(state)!;
      const activeTarget = getCurrentActiveTarget(state, options.activeTarget);
      const section = sourceScoreCoverageSection(state, options)!;
      const announcement =
        activeTarget !== null
          ? activeTarget.announcement
          : formatSummaryAnnouncement(summary);
      return {
        title,
        body: [section],
        announcement,
      };
    }
  }
}

function getCurrentActiveTarget(
  state: SearchState,
  target: CoverageNavigationTarget | null | undefined,
): CoverageNavigationTarget | null {
  if (target === undefined || target === null) return null;
  const current = navigateSourceScoreCoverage(state, {
    action: [FOCUS_COVERAGE_RESULTS_ACTION],
    text: [target.text],
    source: [target.source],
    bucket: [target.bucket],
  });
  if (!current.ok) return null;
  if (
    current.target.text !== target.text ||
    current.target.source !== target.source ||
    current.target.bucket !== target.bucket ||
    current.target.rowIds.length !== target.rowIds.length ||
    current.target.rowIds.some((id, index) => id !== target.rowIds[index]) ||
    current.target.targetElementIds.length !== target.targetElementIds.length ||
    current.target.targetElementIds.some(
      (id, index) => id !== target.targetElementIds[index],
    )
  ) {
    return null;
  }
  return current.target;
}
