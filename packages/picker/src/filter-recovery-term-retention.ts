import {
  taskText,
  type FieldOrigin,
  type IndexEntry,
} from "../../core/src/index-entry.ts";
import {
  prepareIndexSearch,
  queryTermCoverage,
  type FieldMatch,
} from "../../core/src/index-search.ts";
import { inferFields } from "../../core/src/infer-fields.ts";
import type { LocalIndex } from "../../core/src/local-index.ts";
import {
  buildFilterRecoveryPagePreview,
  type FilterRecoveryPagePreview,
  type FilterRemovalPage,
} from "./filter-recovery-page-preview.ts";
import type { FilteredNavigationState } from "./filtered-result-navigation.ts";
import type { FilterName } from "./index-filters.ts";
import { actionForm, el, type PickerView } from "./picker-view.ts";

const names: readonly FilterName[] = ["task", "category", "kind"];
const labels: Record<FilterName, string> = {
  task: "task",
  category: "category",
  kind: "type",
};
const list = new Intl.ListFormat("en");

type CurrentQuery = Pick<FilteredNavigationState, "text" | "filters" | "limit">;

export type QueryTermRetentionStatus = "on-page" | "beyond-page" | "absent";

export type RetainedQueryTerm = {
  readonly term: string;
  readonly status: QueryTermRetentionStatus;
  /** Underlying coverage status when the term is absent throughout the recovered results. */
  readonly absenceReason?: "filtered" | "unmatched";
  /** Matched fields for represented terms (from the first page when on-page). */
  readonly matched: readonly FieldMatch[];
};

export type FilterRecoveryTermCandidate = FilterRemovalPage & {
  readonly retainedTerms: readonly string[];
  readonly onPageTerms: readonly string[];
  readonly beyondPageTerms: readonly string[];
  readonly absentTerms: readonly string[];
  readonly terms: readonly RetainedQueryTerm[];
};

export type FilterRecoveryTermRetention = Pick<
  FilterRecoveryPagePreview,
  "text" | "filters" | "limit" | "currentCount"
> & {
  readonly mode: "search" | "category-browse" | "filter-browse";
  readonly queryTerms: readonly string[];
  readonly candidates: readonly FilterRecoveryTermCandidate[];
};

function determineMode(
  preview: Pick<FilterRecoveryPagePreview, "text" | "filters">,
): FilterRecoveryTermRetention["mode"] {
  if (preview.text !== "") return "search";
  if (
    preview.filters.category !== undefined &&
    preview.filters.task === undefined &&
    preview.filters.kind === undefined
  ) {
    return "category-browse";
  }
  return "filter-browse";
}

function analyzeCandidateTerms(
  entries: readonly IndexEntry[],
  text: string,
  limit: number,
  row: FilterRemovalPage,
): Pick<
  FilterRecoveryTermCandidate,
  "retainedTerms" | "onPageTerms" | "beyondPageTerms" | "absentTerms" | "terms"
> {
  if (text === "") {
    return {
      retainedTerms: [],
      onPageTerms: [],
      beyondPageTerms: [],
      absentTerms: [],
      terms: [],
    };
  }

  const { visible } = prepareIndexSearch(entries, {
    text,
    filters: row.remainingFilters,
    limit,
  });
  const pageEntries = visible.slice(0, limit).map(({ entry }) => entry);

  const fullCoverage = queryTermCoverage(entries, {
    text,
    filters: row.remainingFilters,
  });
  const pageCoverage = queryTermCoverage(pageEntries, {
    text,
    filters: row.remainingFilters,
  });

  const terms: RetainedQueryTerm[] = fullCoverage.map((full, index) => {
    const page = pageCoverage[index];
    if (page?.status === "visible") {
      return {
        term: full.term,
        status: "on-page",
        matched: page.matched,
      };
    }
    if (full.status === "visible") {
      return {
        term: full.term,
        status: "beyond-page",
        matched: full.matched,
      };
    }
    return {
      term: full.term,
      status: "absent",
      absenceReason: full.status === "filtered" ? "filtered" : "unmatched",
      matched: [],
    };
  });

  const onPageTerms = terms
    .filter((item) => item.status === "on-page")
    .map((item) => item.term);
  const beyondPageTerms = terms
    .filter((item) => item.status === "beyond-page")
    .map((item) => item.term);
  const absentTerms = terms
    .filter((item) => item.status === "absent")
    .map((item) => item.term);
  const retainedTerms = terms
    .filter((item) => item.status !== "absent")
    .map((item) => item.term);

  return {
    retainedTerms,
    onPageTerms,
    beyondPageTerms,
    absentTerms,
    terms,
  };
}

/**
 * Compare single-filter removal candidates by which distinct original query
 * words appear on the first page of recovered results, only beyond the first
 * page, or nowhere in the recovered results. Reads the index at most once and
 * never mutates the caller's query or selection state.
 */
export function buildFilterRecoveryTermRetention(
  index: Pick<LocalIndex, "all">,
  current: CurrentQuery,
): FilterRecoveryTermRetention {
  let rawEntries: IndexEntry[] | undefined;
  const preview = buildFilterRecoveryPagePreview(
    {
      all() {
        rawEntries = structuredClone(index.all());
        return rawEntries;
      },
    },
    current,
  );
  const entries = (rawEntries ?? []).map(inferFields);
  const mode = determineMode(preview);
  const queryTerms =
    preview.text === ""
      ? []
      : queryTermCoverage(entries, { text: preview.text }).map(
          ({ term }) => term,
        );

  const candidates: FilterRecoveryTermCandidate[] = preview.suggestions.map(
    (row) => ({
      ...row,
      ...analyzeCandidateTerms(entries, preview.text, preview.limit, row),
    }),
  );

  return {
    text: preview.text,
    filters: preview.filters,
    limit: preview.limit,
    currentCount: preview.currentCount,
    mode,
    queryTerms,
    candidates,
  };
}

function marked(value: string, origin: FieldOrigin): string {
  const source =
    origin === "worked-out"
      ? "worked out by Tool Belts"
      : "stated by the source";
  return `${value} (${source})`;
}

function formatAbsentTerms(terms: readonly RetainedQueryTerm[]): string {
  const absent = terms.filter((item) => item.status === "absent");
  if (absent.length === 0) return "none";
  return list.format(
    absent.map((item) =>
      item.absenceReason === "unmatched"
        ? `${item.term} (not in index)`
        : `${item.term} (hidden by remaining filters)`,
    ),
  );
}

function termSummary(
  mode: FilterRecoveryTermRetention["mode"],
  candidate: FilterRecoveryTermCandidate,
): string {
  if (candidate.terms.length === 0) {
    return mode === "category-browse"
      ? "No typed query words to compare (category-only browse)."
      : "No typed query words to compare.";
  }
  const onPage = candidate.onPageTerms.length
    ? list.format(candidate.onPageTerms)
    : "none";
  const beyondPage = candidate.beyondPageTerms.length
    ? list.format(candidate.beyondPageTerms)
    : "none";
  const absent = formatAbsentTerms(candidate.terms);
  return `On current page: ${onPage}. Only beyond current page: ${beyondPage}. Absent throughout recovered results: ${absent}.`;
}

function matchItem(match: FilterRemovalPage["newOnFirstPage"][number]) {
  const { rank, name, kind, category, tasks } = match;
  return el(
    "li",
    {},
    el("strong", {}, `Rank ${rank}. `, name),
    el(
      "dl",
      {},
      el("dt", {}, "Type"),
      el("dd", {}, marked(kind.value, kind.origin)),
      el("dt", {}, "Category"),
      el(
        "dd",
        {},
        category ? marked(category.value, category.origin) : "Unknown",
      ),
      el("dt", {}, "Tasks"),
      el(
        "dd",
        {},
        tasks?.value.length
          ? marked(tasks.value.map(taskText).join(", "), tasks.origin)
          : "None listed",
      ),
    ),
  );
}

function countSummary(row: FilterRemovalPage): string {
  const count = row.newOnFirstPage.length;
  const first = count
    ? `${count} new ${count === 1 ? "match" : "matches"} on the first page.`
    : "No new matches on the first page.";
  const later = row.beyondFirstPage;
  const extra = later ? ` (${row.newBeyondFirstPage} newly visible)` : "";
  return `${first} ${later} ${later === 1 ? "match" : "matches"} beyond the first page${extra}.`;
}

function candidateSection(
  retention: FilterRecoveryTermRetention,
  candidate: FilterRecoveryTermCandidate,
) {
  const { text, filters, mode } = retention;
  const { filter, remainingFilters, newOnFirstPage } = candidate;
  const id = `filter-term-retention-${filter}`;
  const keptId = `${id}-kept`;
  const countsId = `${id}-counts`;
  const termsId = `${id}-terms`;
  const detailsId = `${id}-matches`;
  const filterText = `the ${labels[filter]} filter “${filters[filter]}”`;

  const kept = text ? [`the search “${text}”`] : [];
  for (const key of names) {
    const value = remainingFilters[key];
    if (value !== undefined) kept.push(`${labels[key]} “${value}”`);
  }

  return el(
    "section",
    { "aria-labelledby": `${id}-heading` },
    el("h2", { id: `${id}-heading` }, `Without ${filterText}`),
    el(
      "p",
      { id: keptId },
      kept.length
        ? `Keep ${list.format(kept)}.`
        : "Show all indexed items in ID order.",
    ),
    el("p", { id: countsId }, countSummary(candidate)),
    el("p", { id: termsId }, termSummary(mode, candidate)),
    ...(newOnFirstPage.length
      ? [el("ul", { id: detailsId }, ...newOnFirstPage.map(matchItem))]
      : []),
    actionForm(
      "filter-index",
      { ...(text ? { text } : {}), ...remainingFilters },
      el(
        "button",
        {
          id,
          type: "submit",
          "aria-describedby": `${keptId} ${countsId} ${termsId}`,
          ...(newOnFirstPage.length ? { "aria-details": detailsId } : {}),
        },
        `Remove ${filterText}`,
      ),
    ),
  );
}

/**
 * Render the term-retention comparison view for single-filter removals.
 * No live search is performed; only an explicit submit changes navigation.
 */
export function filterRecoveryTermRetentionView(
  retention: FilterRecoveryTermRetention,
): PickerView {
  const title = "Compare filter removals by query words";
  const first = retention.candidates[0];
  if (!first) {
    const message = Object.keys(retention.filters).length
      ? "No single filter removal reveals additional results."
      : "No active filters to remove.";
    return { title, body: [el("p", {}, message)], announcement: message };
  }

  const firstTerms = termSummary(retention.mode, first);
  return {
    title,
    announcement: `Preview without the ${labels[first.filter]} filter. ${countSummary(first)} ${firstTerms}`,
    body: retention.candidates.map((candidate) =>
      candidateSection(retention, candidate),
    ),
  };
}
