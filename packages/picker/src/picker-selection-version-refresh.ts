import type { SourceListing } from "../../connectors/src/connector-contract.ts";
import type { ResultRow, SearchState } from "./search-view.ts";
import { el, type ViewNode } from "./picker-view.ts";

export type SelectionVersionRefreshStatus =
  | "changed"
  | "unchanged"
  | "missing-information"
  | "added-listing"
  | "unavailable"
  | "disappeared-source";

export type SelectionVersionRefreshItem = {
  readonly resultId: string;
  readonly resultName: string;
  readonly source: string;
  readonly listingUrl: string;
  readonly provider: string | null;
  readonly item: string;
  readonly previousVersion: string | null;
  readonly currentVersion: string | null;
  readonly status: SelectionVersionRefreshStatus;
};

export type CompareSelectionVersionRefreshInput = {
  readonly previous: SearchState;
  readonly current: SearchState;
  readonly previousListings: ReadonlyMap<string, readonly SourceListing[]>;
  readonly currentListings: ReadonlyMap<string, readonly SourceListing[]>;
  /** Overrides `previous.selectedIds` when provided. */
  readonly previousSelectedIds?: readonly string[];
};

export type SelectionVersionRefreshSummary = {
  readonly items: readonly SelectionVersionRefreshItem[];
  readonly changed: readonly SelectionVersionRefreshItem[];
  readonly unchanged: readonly SelectionVersionRefreshItem[];
  readonly missingInformation: readonly SelectionVersionRefreshItem[];
  readonly addedListings: readonly SelectionVersionRefreshItem[];
  readonly unavailableSources: readonly SelectionVersionRefreshItem[];
  readonly disappearedSources: readonly SelectionVersionRefreshItem[];
  readonly selectionChanged: false;
  readonly loadInvoked: false;
};

export type SelectionVersionRefreshView = {
  readonly summary: SelectionVersionRefreshSummary;
  readonly section: ViewNode | null;
};

function rowsById(state: SearchState): Map<string, ResultRow> {
  const rows = new Map<string, ResultRow>();
  if (state.state === "results" || state.state === "offline") {
    for (const row of state.rows) if (!rows.has(row.id)) rows.set(row.id, row);
  }
  return rows;
}

function selectedRows(
  state: SearchState,
  selectedIds: readonly string[] | undefined,
): ResultRow[] {
  const byId = rowsById(state);
  const ids =
    selectedIds ??
    ("selectedIds" in state ? state.selectedIds : undefined) ??
    [];
  const seen = new Set<string>();
  const selected: ResultRow[] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const row = byId.get(id);
    if (row !== undefined) selected.push(row);
  }
  return selected;
}

function listingsByIdentity(
  listings: readonly SourceListing[],
): Map<string, SourceListing[]> {
  const result = new Map<string, SourceListing[]>();
  for (const listing of listings) {
    const key = JSON.stringify([listing.source, listing.listingUrl]);
    const matches = result.get(key) ?? [];
    matches.push(listing);
    result.set(key, matches);
  }
  return result;
}

/** Compare versions for previously selected result identities, without loading or mutating selection. */
export function compareSelectionVersionRefresh(
  input: CompareSelectionVersionRefreshInput,
): SelectionVersionRefreshSummary {
  if (
    input.current.state === "loading" ||
    input.current.state === "error" ||
    input.current.state === "empty"
  ) {
    return {
      items: [],
      changed: [],
      unchanged: [],
      missingInformation: [],
      addedListings: [],
      unavailableSources: [],
      disappearedSources: [],
      selectionChanged: false,
      loadInvoked: false,
    };
  }

  const currentRows = rowsById(input.current);
  const skippedSources = new Set(
    "skipped" in input.current
      ? input.current.skipped.map((entry) => entry.source)
      : [],
  );
  const items: SelectionVersionRefreshItem[] = [];

  for (const previousRow of selectedRows(
    input.previous,
    input.previousSelectedIds,
  )) {
    const currentRow = currentRows.get(previousRow.id);
    const previousListings = listingsByIdentity(
      input.previousListings.get(previousRow.id) ?? [],
    );
    const currentListings = listingsByIdentity(
      input.currentListings.get(previousRow.id) ?? [],
    );
    const sources = [
      ...previousListings.keys(),
      ...[...currentListings.keys()].filter(
        (source) => !previousListings.has(source),
      ),
    ];
    for (const identity of sources) {
      const before = previousListings.get(identity) ?? [];
      const after = currentListings.get(identity) ?? [];
      const listingCount = Math.max(before.length, after.length);
      for (let index = 0; index < listingCount; index += 1) {
        const previousListing = before[index];
        const currentListing = after[index];
        const representative = currentListing ?? previousListing!;
        const source = representative.source;
        let status: SelectionVersionRefreshStatus;
        if (previousListing === undefined) status = "added-listing";
        else if (skippedSources.has(source)) status = "unavailable";
        else if (
          currentListing === undefined ||
          currentRow === undefined ||
          currentRow.kind !== previousRow.kind
        )
          status = "disappeared-source";
        else if (
          previousListing.sourceVersion === undefined ||
          currentListing.sourceVersion === undefined ||
          previousListing.sourceVersion === "" ||
          currentListing.sourceVersion === ""
        )
          status = "missing-information";
        else
          status =
            previousListing.sourceVersion === currentListing.sourceVersion
              ? "unchanged"
              : "changed";

        items.push({
          resultId: previousRow.id,
          resultName: previousRow.name,
          source,
          listingUrl: representative.listingUrl,
          provider: representative.provider ?? null,
          item: representative.name,
          previousVersion: previousListing?.sourceVersion ?? null,
          currentVersion: currentListing?.sourceVersion ?? null,
          status,
        });
      }
    }
  }

  const changed = items.filter((item) => item.status === "changed");
  const unchanged = items.filter((item) => item.status === "unchanged");
  const missingInformation = items.filter(
    (item) => item.status === "missing-information",
  );
  const addedListings = items.filter((item) => item.status === "added-listing");
  const unavailableSources = items.filter(
    (item) => item.status === "unavailable",
  );
  const disappearedSources = items.filter(
    (item) => item.status === "disappeared-source",
  );
  return {
    items,
    changed,
    unchanged,
    missingInformation,
    addedListings,
    unavailableSources,
    disappearedSources,
    selectionChanged: false,
    loadInvoked: false,
  };
}

function versionText(value: string | null): string {
  return value === null || value === "" ? "Version not supplied" : value;
}

/** Render a read-only summary for the return to score preview. */
export function pickerSelectionVersionRefreshView(
  input: CompareSelectionVersionRefreshInput,
): SelectionVersionRefreshView {
  const summary = compareSelectionVersionRefresh(input);
  if (summary.items.length === 0) return { summary, section: null };
  const entries = summary.items.map((item) => {
    const detail =
      item.status === "changed"
        ? `Version changed from ${versionText(item.previousVersion)} to ${versionText(item.currentVersion)}.`
        : item.status === "unchanged"
          ? `Version unchanged: ${versionText(item.currentVersion)}.`
          : item.status === "missing-information"
            ? `Version comparison unavailable: previous ${versionText(item.previousVersion)}; current ${versionText(item.currentVersion)}.`
            : item.status === "added-listing"
              ? `Listing added with current version ${versionText(item.currentVersion)}.`
              : item.status === "unavailable"
                ? `Source unavailable; previous version ${versionText(item.previousVersion)}.`
                : `Source listing disappeared; previous version ${versionText(item.previousVersion)}.`;
    return el(
      "li",
      {},
      `${item.resultName} — ${item.provider ?? "Provider not known"}, ${item.item} (${item.source}): ${detail}`,
    );
  });
  return {
    summary,
    section: el(
      "section",
      { "aria-label": "Selected result version changes" },
      el("h2", {}, "Selected result version changes"),
      el("ul", { id: "selection-version-refresh-items" }, ...entries),
    ),
  };
}
