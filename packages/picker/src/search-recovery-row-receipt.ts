import type { SkippedSource } from "../../core/src/parallel-search.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import { searchView, type ResultRow, type SearchState } from "./search-view.ts";

export type ComparableSearchState = Extract<
  SearchState,
  { state: "results" | "offline" }
>;

export type RecoveryNewResult = {
  readonly id: string;
  readonly name: string;
  readonly kind: ResultRow["kind"];
  readonly provider: string | null;
  readonly sources: readonly string[];
};

export type RecoveryGainedListing = {
  readonly id: string;
  readonly name: string;
  readonly kind: ResultRow["kind"];
  readonly addedSources: readonly string[];
};

export type SearchRecoveryRowReceipt =
  | {
      readonly status: "unavailable";
      readonly reason:
        | "non-comparable-state"
        | "different-query"
        | "no-retried-sources"
        | "ambiguous-ids";
      readonly retriedSources: readonly string[];
    }
  | {
      readonly status: "compared";
      readonly query: string;
      readonly retriedSources: readonly string[];
      readonly recoveredSources: readonly string[];
      readonly newResults: readonly RecoveryNewResult[];
      readonly existingRowsWithNewListings: readonly RecoveryGainedListing[];
      readonly recoveredWithoutResults: readonly string[];
      readonly stillUnavailable: readonly SkippedSource[];
      readonly newlyUnavailable: readonly SkippedSource[];
      readonly notPreviouslySkipped: readonly string[];
      readonly unrelatedAddedIds: readonly string[];
      readonly unrelatedRemovedIds: readonly string[];
      readonly returnedFromOffline: boolean;
    };

export type SearchRecoveryRowReceiptView = {
  readonly receipt: SearchRecoveryRowReceipt;
  readonly view: PickerView;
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

const UNAVAILABLE_MESSAGES: Readonly<
  Record<
    Extract<SearchRecoveryRowReceipt, { status: "unavailable" }>["reason"],
    string
  >
> = {
  "non-comparable-state":
    "Retry recovery comparison is unavailable for this search state.",
  "different-query":
    "Retry recovery comparison is unavailable because the query changed.",
  "no-retried-sources":
    "Retry recovery comparison is unavailable because no retried sources were specified.",
  "ambiguous-ids":
    "Retry recovery comparison is unavailable because result IDs are duplicated.",
};

const compareText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function isComparableState(state: SearchState): state is ComparableSearchState {
  return state.state === "results" || state.state === "offline";
}

function normalizeRetriedSources(sources: readonly string[]): string[] {
  const unique = new Set<string>();
  for (const source of sources) {
    const trimmed = source.trim();
    if (trimmed !== "") unique.add(trimmed);
  }
  return [...unique].sort(compareText);
}

function indexRowsById(
  rows: readonly ResultRow[],
): Map<string, ResultRow> | null {
  const byId = new Map<string, ResultRow>();
  for (const row of rows) {
    if (byId.has(row.id)) return null;
    byId.set(row.id, row);
  }
  return byId;
}

function cloneSkipped(entry: SkippedSource): SkippedSource {
  return entry.retryAt === undefined
    ? { source: entry.source, reason: entry.reason, message: entry.message }
    : {
        source: entry.source,
        reason: entry.reason,
        message: entry.message,
        retryAt: entry.retryAt,
      };
}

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

function countLabel(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function rowLabel(row: { readonly name: string; readonly id: string }): string {
  return `${row.name} (id: ${row.id})`;
}

/**
 * Compares two SearchState snapshots for the same query and explicitly retried
 * sources without issuing search requests or modifying selection state.
 */
export function buildSearchRecoveryRowReceipt(
  previous: SearchState,
  current: SearchState,
  retriedSources: readonly string[],
): SearchRecoveryRowReceipt {
  const normalizedRetried = normalizeRetriedSources(retriedSources);

  if (normalizedRetried.length === 0) {
    return {
      status: "unavailable",
      reason: "no-retried-sources",
      retriedSources: [],
    };
  }
  if (!isComparableState(previous) || !isComparableState(current)) {
    return {
      status: "unavailable",
      reason: "non-comparable-state",
      retriedSources: normalizedRetried,
    };
  }
  if (previous.text.trim() !== current.text.trim()) {
    return {
      status: "unavailable",
      reason: "different-query",
      retriedSources: normalizedRetried,
    };
  }

  const previousById = indexRowsById(previous.rows);
  const currentById = indexRowsById(current.rows);
  if (previousById === null || currentById === null) {
    return {
      status: "unavailable",
      reason: "ambiguous-ids",
      retriedSources: normalizedRetried,
    };
  }

  const previousSkipped = new Set(previous.skipped.map((s) => s.source));
  const currentSkippedBySource = new Map<string, SkippedSource>();
  for (const entry of current.skipped) {
    currentSkippedBySource.set(entry.source, entry);
  }

  const recoveredSources: string[] = [];
  const stillUnavailable: SkippedSource[] = [];
  const newlyUnavailable: SkippedSource[] = [];
  const notPreviouslySkipped: string[] = [];

  for (const source of normalizedRetried) {
    const currentFailure = currentSkippedBySource.get(source);
    if (currentFailure !== undefined) {
      if (previousSkipped.has(source)) {
        stillUnavailable.push(cloneSkipped(currentFailure));
      } else {
        newlyUnavailable.push(cloneSkipped(currentFailure));
      }
      continue;
    }
    if (!previousSkipped.has(source)) {
      notPreviouslySkipped.push(source);
      continue;
    }
    recoveredSources.push(source);
  }

  const recoveredSet = new Set(recoveredSources);
  const contributingSources = new Set<string>();
  const newResults: RecoveryNewResult[] = [];
  const existingRowsWithNewListings: RecoveryGainedListing[] = [];
  const unrelatedAddedIds: string[] = [];
  const unrelatedRemovedIds: string[] = [];

  for (const row of current.rows) {
    const rowSources = new Set(row.sources);
    const matchingRecovered = [...rowSources]
      .filter((source) => recoveredSet.has(source))
      .sort(compareText);
    const prevRow = previousById.get(row.id);

    if (prevRow === undefined) {
      if (matchingRecovered.length > 0) {
        for (const source of matchingRecovered) {
          contributingSources.add(source);
        }
        newResults.push({
          id: row.id,
          name: row.name,
          kind: row.kind,
          provider: row.provider,
          sources: matchingRecovered,
        });
      } else {
        unrelatedAddedIds.push(row.id);
      }
      continue;
    }

    const prevSources = new Set(prevRow.sources);
    const addedSources = matchingRecovered.filter(
      (source) => !prevSources.has(source),
    );
    if (addedSources.length > 0) {
      for (const source of addedSources) {
        contributingSources.add(source);
      }
      existingRowsWithNewListings.push({
        id: row.id,
        name: row.name,
        kind: row.kind,
        addedSources,
      });
    }
  }

  for (const row of previous.rows) {
    if (!currentById.has(row.id)) unrelatedRemovedIds.push(row.id);
  }

  const recoveredWithoutResults = recoveredSources.filter(
    (source) => !contributingSources.has(source),
  );

  return {
    status: "compared",
    query: current.text,
    retriedSources: normalizedRetried,
    recoveredSources,
    newResults,
    existingRowsWithNewListings,
    recoveredWithoutResults,
    stillUnavailable,
    newlyUnavailable,
    notPreviouslySkipped,
    unrelatedAddedIds,
    unrelatedRemovedIds,
    returnedFromOffline:
      previous.state === "offline" &&
      current.state === "results" &&
      recoveredSources.length > 0,
  };
}

function receiptAnnouncement(receipt: SearchRecoveryRowReceipt): string {
  if (receipt.status === "unavailable") {
    return UNAVAILABLE_MESSAGES[receipt.reason];
  }

  const parts: string[] = [];
  if (receipt.returnedFromOffline) {
    parts.push("Recovered from offline.");
  }
  if (receipt.newResults.length > 0) {
    parts.push(
      `${countLabel(receipt.newResults.length, "new result", "new results")} from retry`,
    );
  }
  if (receipt.existingRowsWithNewListings.length > 0) {
    parts.push(
      `${countLabel(receipt.existingRowsWithNewListings.length, "existing row gained a listing", "existing rows gained listings")}`,
    );
  }
  if (receipt.recoveredWithoutResults.length > 0) {
    parts.push(
      `${countLabel(receipt.recoveredWithoutResults.length, "recovered source returned no new results", "recovered sources returned no new results")}`,
    );
  }
  if (receipt.stillUnavailable.length > 0) {
    parts.push(
      `${countLabel(receipt.stillUnavailable.length, "retried source still unavailable", "retried sources still unavailable")}`,
    );
  }
  if (receipt.newlyUnavailable.length > 0) {
    parts.push(
      `${countLabel(receipt.newlyUnavailable.length, "retried source became unavailable", "retried sources became unavailable")}`,
    );
  }

  const unrelatedRowChanges =
    receipt.unrelatedAddedIds.length + receipt.unrelatedRemovedIds.length;
  if (unrelatedRowChanges > 0) {
    parts.push(
      `${countLabel(unrelatedRowChanges, "other row change", "other row changes")} not attributed to the retry`,
    );
  }

  if (parts.length === 0) {
    return "Retry did not change visible results.";
  }
  return `${parts.join(", ")}.`.replace(".,", ".");
}

function renderReceiptSection(receipt: SearchRecoveryRowReceipt): ViewNode {
  if (receipt.status === "unavailable") {
    return el(
      "section",
      {
        id: "search-recovery-row-receipt",
        "aria-label": "Search retry recovery receipt",
      },
      el("h2", {}, "Retry recovery receipt"),
      el("p", {}, UNAVAILABLE_MESSAGES[receipt.reason]),
    );
  }

  const children: ViewNode[] = [el("h2", {}, "Retry recovery receipt")];

  if (receipt.returnedFromOffline) {
    children.push(
      el("p", {}, "Returned from offline after retrying failed sources."),
    );
  }

  children.push(el("p", {}, receiptAnnouncement(receipt)));

  if (receipt.newResults.length > 0) {
    children.push(el("h3", {}, "New results from retry"));
    children.push(
      el(
        "ul",
        { id: "recovery-new-results" },
        ...receipt.newResults.map((row) =>
          el("li", {}, `${rowLabel(row)} from ${row.sources.join(", ")}`),
        ),
      ),
    );
  }

  if (receipt.existingRowsWithNewListings.length > 0) {
    children.push(el("h3", {}, "Existing results that gained a listing"));
    children.push(
      el(
        "ul",
        { id: "recovery-gained-listings" },
        ...receipt.existingRowsWithNewListings.map((row) =>
          el("li", {}, `${rowLabel(row)} added ${row.addedSources.join(", ")}`),
        ),
      ),
    );
  }

  if (receipt.recoveredWithoutResults.length > 0) {
    children.push(el("h3", {}, "Recovered sources with no new results"));
    children.push(
      el(
        "ul",
        { id: "recovery-empty-sources" },
        ...receipt.recoveredWithoutResults.map((source) =>
          el("li", {}, source),
        ),
      ),
    );
  }

  if (receipt.stillUnavailable.length > 0) {
    children.push(el("h3", {}, "Still unavailable after retry"));
    children.push(
      el(
        "ul",
        { id: "recovery-still-unavailable" },
        ...receipt.stillUnavailable.map((entry) =>
          el(
            "li",
            {},
            `${entry.source}: ${SKIPPED_REASON_LABELS[entry.reason]}${retryTimeLabel(entry)}`,
          ),
        ),
      ),
    );
  }

  if (receipt.newlyUnavailable.length > 0) {
    children.push(el("h3", {}, "Unavailable after retry"));
    children.push(
      el(
        "ul",
        { id: "recovery-newly-unavailable" },
        ...receipt.newlyUnavailable.map((entry) =>
          el(
            "li",
            {},
            `${entry.source}: ${SKIPPED_REASON_LABELS[entry.reason]}${retryTimeLabel(entry)}`,
          ),
        ),
      ),
    );
  }

  if (receipt.notPreviouslySkipped.length > 0) {
    children.push(
      el(
        "p",
        {},
        `Not previously skipped (not attributed as recovered): ${receipt.notPreviouslySkipped.join(", ")}.`,
      ),
    );
  }

  const unrelatedRowChanges =
    receipt.unrelatedAddedIds.length + receipt.unrelatedRemovedIds.length;
  if (unrelatedRowChanges > 0) {
    children.push(
      el(
        "p",
        {},
        `${countLabel(unrelatedRowChanges, "other row change was", "other row changes were")} not attributed to the retried sources.`,
      ),
    );
  }

  return el(
    "section",
    {
      id: "search-recovery-row-receipt",
      "aria-label": "Search retry recovery receipt",
    },
    ...children,
  );
}

/**
 * Composes the existing searchView with a plain-text retry recovery receipt
 * and a short accessible announcement.
 */
export function searchViewWithRecoveryReceipt(
  previous: SearchState,
  current: SearchState,
  retriedSources: readonly string[],
): SearchRecoveryRowReceiptView {
  const baseView = searchView(current);
  const receipt = buildSearchRecoveryRowReceipt(
    previous,
    current,
    retriedSources,
  );

  const section = renderReceiptSection(receipt);
  const body =
    baseView.body.length > 0
      ? [baseView.body[0]!, section, ...baseView.body.slice(1)]
      : [section];

  const announcementParts: string[] = [];
  if (baseView.announcement !== null) {
    announcementParts.push(baseView.announcement);
  }
  announcementParts.push(receiptAnnouncement(receipt));

  return {
    receipt,
    view: {
      title: baseView.title,
      body,
      announcement: announcementParts.join(" "),
    },
  };
}
