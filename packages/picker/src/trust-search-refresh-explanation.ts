/** Read-only review of one search across caller-supplied settings snapshots. */

import {
  checkTrustState,
  type TrustState,
} from "../../core/src/trust-settings.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import {
  buildTrustOperationSearch,
  TRUST_SEARCH_CLEAR_ACTION,
  TRUST_SEARCH_OPERATIONS,
  TRUST_SEARCH_REFRESH_ACTION,
  TRUST_SEARCH_SELECT_ACTION,
  type TrustOperationFilter,
  type TrustOperationSearchModel,
  type TrustSearchEntry,
} from "./trust-settings-operation-search.ts";
import {
  diffTrustSnapshots,
  type TrustSettingsRefreshDiff,
} from "./trust-settings-refresh-diff.ts";

export type TrustSearchReview = {
  readonly snapshot: TrustState;
  readonly search: TrustOperationSearchModel;
  /** Includes a surviving selection temporarily hidden by the filter. */
  readonly selectedKey: string | null;
  readonly reviewedEntry: TrustSearchEntry | null;
  readonly view: PickerView;
};

function clean(text: string): string {
  return text.replace(
    /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu,
    "",
  );
}

function operations(entry: TrustSearchEntry): string {
  return entry.operations.join(", ") || "none";
}

function describe(entry: TrustSearchEntry, current = true): string {
  const { row } = entry;
  if (entry.kind === "organization-marking") {
    return clean(
      `${row.label} (organization membership ${row.membership}, no explicit operations)`,
    );
  }
  const parts = [`${row.label} (${entry.scope} ${row.scopeId})`];
  if (entry.itemId !== null && entry.itemId !== row.scopeId)
    parts.push(`item ${entry.itemId}`);
  if (row.setting !== null) parts.push(row.setting);
  if (entry.valid === false) parts.push("invalid");
  parts.push(`operations ${operations(entry)}`);
  if (row.version !== null)
    parts.push(`${current ? "current " : ""}version ${row.version}`);
  for (const { itemId, version } of entry.observedVersions) {
    parts.push(`observed ${itemId} ${version}`);
  }
  return clean(parts.join(" · "));
}

// Operations are part of the key. Only explain a one-to-one difference in
// operations when every other identity field agrees across the full lists.
// This comparison never supplies a selection or a review key.
function operationPeers(entries: readonly TrustSearchEntry[]) {
  const unique = new Map<string, TrustSearchEntry | null>();
  for (const entry of entries) {
    if (entry.kind !== "grant") continue;
    const { row } = entry;
    const base = JSON.stringify([
      entry.scope,
      entry.scope === "organization" ? row.scopeId.toLowerCase() : row.scopeId,
      entry.itemId,
      row.setting,
      entry.valid,
      row.version,
      entry.observedCount === null
        ? null
        : entry.observedVersions
            .map(({ itemId, version }) => JSON.stringify([itemId, version]))
            .sort(),
    ]);
    unique.set(base, unique.has(base) ? null : entry);
  }
  return unique;
}

function explainChanges(
  previous: TrustSearchReview,
  current: TrustOperationSearchModel,
  diff: TrustSettingsRefreshDiff,
): string[] {
  if (!diff.hasChanges) return ["No changes to saved settings."];
  const before = previous.search;
  // If the user cleared the filter, compare both complete lists.
  const oldEntries = current.filters.isFiltered
    ? before.matchingEntries
    : before.allEntries;
  const oldMatches = new Set(oldEntries.map((e) => e.row.key));
  const newMatches = new Set(current.matchingEntries.map((e) => e.row.key));
  const notes: string[] = [];
  if (diff.status === "cleared") notes.push(diff.summary);

  function changed(oldKey: string, newKey: string, text: string) {
    const wasVisible = oldMatches.has(oldKey);
    const visible = newMatches.has(newKey);
    if (!wasVisible && !visible && oldKey !== previous.selectedKey) return;
    if (oldKey === previous.selectedKey && newKey !== current.selectedKey)
      text = `Previously selected ${text}`;
    if (wasVisible && !visible) text += " It no longer matches the filter.";
    if (!wasVisible && visible) text += " It now matches the filter.";
    notes.push(clean(text));
  }

  for (const entry of diff.changed) {
    const fields = entry.changes.map(({ field, before, after }) => {
      const name =
        field === "savedAt"
          ? "save date"
          : field === "scopeId"
            ? "scope ID"
            : field;
      return `${name} changed from ${before ?? "none"} to ${after ?? "none"}`;
    });
    changed(
      entry.before.key,
      entry.after.key,
      `${entry.identity.displayText} — ${fields.join(", ")}.`,
    );
  }

  const removed = new Set(diff.removed.map((e) => e.row.key));
  const added = new Set(diff.added.map((e) => e.row.key));
  if (removed.size && added.size) {
    const peers = operationPeers(current.allEntries);
    for (const [base, old] of operationPeers(before.allEntries)) {
      const next = peers.get(base);
      if (
        !old ||
        !next ||
        !removed.has(old.row.key) ||
        !added.has(next.row.key) ||
        operations(old) === operations(next)
      )
        continue;
      removed.delete(old.row.key);
      added.delete(next.row.key);
      changed(
        old.row.key,
        next.row.key,
        `${describe(next)}. Operations changed from ${operations(old)} to ${operations(next)}.`,
      );
    }
  }

  for (const entry of before.allEntries) {
    const key = entry.row.key;
    if (
      removed.has(key) &&
      (oldMatches.has(key) || key === previous.selectedKey)
    ) {
      const prefix = key === previous.selectedKey ? "Previously selected " : "";
      notes.push(
        `${prefix}${describe(entry, false)} was removed from saved settings.`,
      );
    }
  }
  for (const entry of current.matchingEntries) {
    if (added.has(entry.row.key))
      notes.push(`${describe(entry)} was added to saved settings.`);
  }
  return notes.length ? notes : ["Settings changed outside these results."];
}

function makeReview(
  snapshot: TrustState,
  search: TrustOperationSearchModel,
  selectedKey: string | null,
  notes: readonly string[],
  reviewedEntry: TrustSearchEntry | null = null,
): TrustSearchReview {
  const { counts, filters, selectedEntry } = search;
  const filtersText = [
    filters.operation === "all"
      ? "all operations and markings"
      : `operation ${filters.operation}`,
    ...(filters.query ? [`text “${filters.query}”`] : []),
  ].join(", ");
  const messages = [
    `Showing ${counts.matching} of ${counts.total} saved ${counts.total === 1 ? "entry" : "entries"} for ${filtersText}.`,
    ...notes,
  ];
  if (selectedEntry) {
    messages.push(
      `${reviewedEntry ? "Reviewing" : "Selected"} ${describe(selectedEntry)}.`,
    );
  } else if (selectedKey !== null) {
    messages.push(
      "The selected entry is still saved. Show all settings to see it.",
    );
  }
  const body: ViewNode[] = [
    el("p", {}, "This review is read-only. It does not change permissions."),
    ...messages.map((message) => el("p", {}, message)),
  ];
  if (reviewedEntry && reviewedEntry.row.savedAt !== null) {
    body.push(
      el(
        "p",
        {},
        `Saved ${clean(reviewedEntry.row.savedAt)}. Matching saved records ${reviewedEntry.grantCount}.`,
      ),
    );
  }
  if (filters.isFiltered) {
    body.push(
      actionForm(
        TRUST_SEARCH_CLEAR_ACTION,
        {},
        el("button", { type: "submit" }, "Show all settings"),
      ),
    );
  }
  for (const group of search.groups) {
    if (!group.entries.length) continue;
    body.push(
      el("h2", {}, group.heading),
      el(
        "ul",
        {},
        ...group.entries.map((entry) => {
          const text = describe(entry);
          return el(
            "li",
            {},
            entry.row.key === selectedKey
              ? el("strong", {}, `Selected ${text}`)
              : text,
            actionForm(
              TRUST_SEARCH_SELECT_ACTION,
              { key: entry.row.key },
              el(
                "button",
                { type: "submit", "aria-label": `Review ${text}` },
                "Review",
              ),
            ),
          );
        }),
      ),
    );
  }
  body.push(
    actionForm(
      TRUST_SEARCH_REFRESH_ACTION,
      {},
      el("button", { type: "submit" }, "Refresh"),
    ),
  );
  return {
    snapshot,
    search,
    selectedKey,
    reviewedEntry,
    view: {
      title: "Review saved approvals and trust settings",
      body,
      announcement: messages.join(" "),
    },
  };
}

/** Start one independent view with the same filters and row keys as the search. */
export function startTrustSearchReview(
  state: TrustState,
  options: {
    readonly query?: string;
    readonly operation?: TrustOperationFilter;
    readonly selectedKey?: string | null;
  } = {},
): TrustSearchReview {
  if (
    options.operation !== undefined &&
    options.operation !== "all" &&
    !TRUST_SEARCH_OPERATIONS.some((op) => op === options.operation)
  )
    throw new TypeError("Unknown operation filter.");
  const snapshot = checkTrustState(state);
  const search = buildTrustOperationSearch(snapshot, options);
  return makeReview(snapshot, search, search.selectedKey, []);
}

function single(values: ActionValues, name: string): string | null {
  if (!values || typeof values !== "object" || Array.isArray(values))
    return null;
  const items = Object.hasOwn(values, name) ? values[name] : undefined;
  return Array.isArray(items) &&
    items.length === 1 &&
    typeof items[0] === "string"
    ? items[0]
    : null;
}

/** Reconcile before handling a form. An old request cannot review a replacement. */
export function refreshTrustSearchReview(
  previous: TrustSearchReview,
  state: TrustState,
  values: ActionValues = { action: [TRUST_SEARCH_REFRESH_ACTION] },
): TrustSearchReview {
  const snapshot = checkTrustState(state);
  const diff = diffTrustSnapshots(previous.snapshot, snapshot);
  const action = single(values, "action");
  const clear = action === TRUST_SEARCH_CLEAR_ACTION;
  const key =
    action === TRUST_SEARCH_SELECT_ACTION ? single(values, "key") : null;
  const canReview =
    key !== null &&
    previous.search.matchingEntries.some((e) => e.row.key === key) &&
    diff.unchanged.some((e) => e.row.key === key);

  // Only the full diff can link an old key to an unambiguous new version.
  // A review request must use the key already shown for the current version.
  const priorKey = previous.selectedKey;
  const updated = diff.changed.find((e) => e.before.key === priorKey);
  const survivingKey = diff.removed.some((e) => e.row.key === priorKey)
    ? null
    : (updated?.after.key ?? priorKey);
  const selectedKey = canReview ? key : survivingKey;
  const search = buildTrustOperationSearch(snapshot, {
    ...(clear ? {} : previous.search.filters),
    selectedKey,
  });
  const reviewedEntry = canReview ? search.selectedEntry : null;
  const notes =
    diff.hasChanges || action === TRUST_SEARCH_REFRESH_ACTION
      ? explainChanges(previous, search, diff)
      : [];
  if (priorKey !== null && selectedKey === null)
    notes.push("Selection cleared.");
  if (!clear && action !== TRUST_SEARCH_REFRESH_ACTION && !reviewedEntry) {
    notes.push(
      "That review is unavailable. Check the current list and choose again.",
    );
  }
  return makeReview(snapshot, search, selectedKey, notes, reviewedEntry);
}
