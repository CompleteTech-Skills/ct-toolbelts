/** Read-only companion view composing operation-filtered date review with refresh diffs. */

import type { TrustRow, TrustState } from "../../core/src/trust-settings.ts";
import {
  buildTrustReviewDateOperationFilter,
  TRUST_DATE_REVIEW_OPERATIONS,
  type TrustDateOperationFilterModel,
  type TrustDateReviewOperationFilter,
  type TrustDateReviewStateReader,
} from "./trust-review-date-operation-filter.ts";
import {
  diffTrustSnapshots,
  renderTrustSettingsRefreshDiffView,
  type TrustFieldChange,
  type TrustSettingsRefreshDiff,
} from "./trust-settings-refresh-diff.ts";
import type {
  TrustReviewEntry,
  TrustReviewMode,
} from "./trust-settings-saved-date-review.ts";
import {
  actionForm,
  el,
  renderPage,
  renderUpdate,
  PICKER_SCRIPT,
  PICKER_STYLE,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import type { PickerHandlers } from "./picker-server.ts";

export const TRUST_FILTER_REMOVAL_APPLY_ACTION = "trust-filter-removal-apply";
export const TRUST_FILTER_REMOVAL_SELECT_ACTION = "trust-filter-removal-select";
export const TRUST_FILTER_REMOVAL_REFRESH_ACTION =
  "trust-filter-removal-refresh";
export const TRUST_FILTER_REMOVAL_CLOSE_ACTION = "trust-filter-removal-close";

export type TrustFilterRemovalActiveFilter = {
  readonly mode: TrustReviewMode;
  readonly operation: TrustDateReviewOperationFilter;
  readonly fromDate: string | null;
  readonly toDate: string | null;
};

export type TrustFilterRemovalOptions = {
  readonly mode?: TrustReviewMode;
  readonly operation?: TrustDateReviewOperationFilter;
  readonly fromDate?: string | null;
  readonly toDate?: string | null;
  readonly selectedKey?: string | null;
};

export type TrustFilterRemovalMismatchReason =
  "operation" | "date" | "operation-and-date" | "membership" | "changed";

export type TrustFilterRemovalFocusedOutcome =
  | {
      readonly status: "none";
      readonly requestedKey: null;
      readonly explanation: string;
    }
  | {
      readonly status: "unchanged-position";
      readonly requestedKey: string;
      readonly afterKey: string;
      readonly position: number;
      readonly total: number;
      readonly entry: TrustReviewEntry;
      readonly versionChanged: boolean;
      readonly changes: readonly TrustFieldChange[];
      readonly explanation: string;
    }
  | {
      readonly status: "moved";
      readonly requestedKey: string;
      readonly afterKey: string;
      readonly beforePosition: number;
      readonly afterPosition: number;
      readonly total: number;
      readonly entry: TrustReviewEntry;
      readonly versionChanged: boolean;
      readonly changes: readonly TrustFieldChange[];
      readonly explanation: string;
    }
  | {
      readonly status: "changed-no-longer-matches";
      readonly requestedKey: string;
      readonly afterKey: string;
      readonly match: "same-key" | "approval-version";
      readonly reason: TrustFilterRemovalMismatchReason;
      readonly beforeEntry: TrustReviewEntry;
      readonly afterEntry: TrustReviewEntry | null;
      readonly changes: readonly TrustFieldChange[];
      readonly explanation: string;
    }
  | {
      readonly status: "removed";
      readonly requestedKey: string;
      readonly beforeEntry: TrustReviewEntry;
      readonly explanation: string;
    }
  | {
      readonly status: "not-in-before";
      readonly requestedKey: string;
      readonly explanation: string;
    };

export type TrustFilterRemovalRefreshModel = {
  readonly status: "ok";
  readonly activeFilter: TrustFilterRemovalActiveFilter;
  readonly beforeModel: TrustDateOperationFilterModel;
  readonly afterModel: TrustDateOperationFilterModel;
  readonly diff: TrustSettingsRefreshDiff;
  readonly afterIsEmpty: boolean;
  readonly matchingIsEmpty: boolean;
  readonly finalMatchingRowDisappeared: boolean;
  readonly newlyVisibleKeys: readonly string[];
  readonly focusedOutcome: TrustFilterRemovalFocusedOutcome;
  readonly selectedKey: string | null;
  readonly selectedEntry: TrustReviewEntry | null;
  readonly selectedIndex: number;
  readonly explanation: string;
};

export type TrustFilterRemovalReadFailure = {
  readonly status: "read-failed";
  readonly activeFilter: TrustFilterRemovalActiveFilter;
  readonly errorMessage: string;
  readonly preservedSelectedKey: string | null;
  readonly lastGoodModel: TrustFilterRemovalRefreshModel | null;
};

const REVIEW_MODES: readonly TrustReviewMode[] = [
  "oldest-first",
  "newest-first",
  "groups",
];

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function singleValue(values: ActionValues, key: string): string | null {
  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    return null;
  }
  const entry = values[key];
  return Array.isArray(entry) &&
    entry.length === 1 &&
    typeof entry[0] === "string"
    ? entry[0]
    : null;
}

function isOperation(
  value: string | null,
): value is TrustDateReviewOperationFilter {
  return (
    value === "all" ||
    (TRUST_DATE_REVIEW_OPERATIONS as readonly string[]).includes(value ?? "")
  );
}

function isMode(value: string | null): value is TrustReviewMode {
  return value !== null && (REVIEW_MODES as readonly string[]).includes(value);
}

function normalizeDateBound(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const parsed = Date.parse(trimmed);
  return Number.isNaN(parsed) ? null : trimmed;
}

function parseBoundMs(
  value: string | null,
  edge: "start" | "end",
): number | null {
  if (value === null) return null;
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
  if (dateOnly) {
    const suffix = edge === "start" ? "T00:00:00.000Z" : "T23:59:59.999Z";
    const ms = Date.parse(`${value}${suffix}`);
    return Number.isNaN(ms) ? null : ms;
  }
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

function matchesDateBounds(
  entry: TrustReviewEntry,
  fromDate: string | null,
  toDate: string | null,
): boolean {
  if (fromDate === null && toDate === null) return true;
  if (entry.parsed.status !== "dated") return false;
  const fromMs = parseBoundMs(fromDate, "start");
  const toMs = parseBoundMs(toDate, "end");
  if (fromMs !== null && entry.parsed.epochMs < fromMs) return false;
  if (toMs !== null && entry.parsed.epochMs > toMs) return false;
  return true;
}

function matchesActiveOperation(
  entry: TrustReviewEntry,
  operation: TrustDateReviewOperationFilter,
): boolean {
  if (operation === "all") return true;
  return entry.operations.includes(operation);
}

function filterModelByDateBounds(
  model: TrustDateOperationFilterModel,
  fromDate: string | null,
  toDate: string | null,
): TrustDateOperationFilterModel {
  if (fromDate === null && toDate === null) return model;
  const entries = model.entries.filter((entry) =>
    matchesDateBounds(entry, fromDate, toDate),
  );
  const selectable = [...entries, ...model.membershipEntries];
  const selectedIndex =
    model.selectedKey === null
      ? -1
      : selectable.findIndex((entry) => entry.row.key === model.selectedKey);
  const selectedEntry =
    selectedIndex < 0 ? null : (selectable[selectedIndex] ?? null);
  return Object.freeze({
    ...model,
    entries: Object.freeze(entries),
    selectedKey: selectedEntry?.row.key ?? null,
    selectedEntry,
    selectedIndex,
  });
}

function selectableRows(
  model: TrustDateOperationFilterModel,
): readonly TrustReviewEntry[] {
  return [...model.entries, ...model.membershipEntries];
}

function describeRowIdentity(row: TrustRow): string {
  const label = cleanText(row.label);
  const scopeId = cleanText(row.scopeId);
  return `${label} [${row.group} · ${scopeId}]`;
}

function describeEntry(entry: TrustReviewEntry): string {
  const date =
    entry.parsed.status === "dated"
      ? `saved: ${cleanText(entry.parsed.raw)}`
      : entry.parsed.raw === null
        ? "undated"
        : `unrecognized saved date: ${cleanText(entry.parsed.raw)}`;
  const ops =
    entry.operations.length === 0
      ? "no explicit operations"
      : entry.operations.map(cleanText).join(", ");
  return `${describeRowIdentity(entry.row)} · operations: ${ops} · ${date} · key: ${cleanText(entry.row.key)}`;
}

function formatFilterSummary(filter: TrustFilterRemovalActiveFilter): string {
  const dateParts: string[] = [];
  if (filter.fromDate !== null)
    dateParts.push(`from ${cleanText(filter.fromDate)}`);
  if (filter.toDate !== null) dateParts.push(`to ${cleanText(filter.toDate)}`);
  const dateText = dateParts.length === 0 ? "all dates" : dateParts.join(" ");
  return `Operation: ${filter.operation} · Dates: ${dateText} · Order: ${filter.mode}`;
}

function computeMismatchReason(
  afterEntry: TrustReviewEntry | null,
  filter: TrustFilterRemovalActiveFilter,
): TrustFilterRemovalMismatchReason {
  if (afterEntry === null) return "changed";
  if (afterEntry.isMembership) return "membership";
  const opMatches = matchesActiveOperation(afterEntry, filter.operation);
  const dateMatches = matchesDateBounds(
    afterEntry,
    filter.fromDate,
    filter.toDate,
  );
  if (!opMatches && !dateMatches) return "operation-and-date";
  if (!opMatches) return "operation";
  if (!dateMatches) return "date";
  return "changed";
}

function buildFocusedOutcome(
  requestedKey: string | null,
  activeFilter: TrustFilterRemovalActiveFilter,
  beforeFull: TrustDateOperationFilterModel,
  beforeFiltered: TrustDateOperationFilterModel,
  afterFull: TrustDateOperationFilterModel,
  afterFiltered: TrustDateOperationFilterModel,
  diff: TrustSettingsRefreshDiff,
): TrustFilterRemovalFocusedOutcome {
  if (requestedKey === null) {
    return Object.freeze({
      status: "none" as const,
      requestedKey: null,
      explanation: "No record was focused before refresh.",
    });
  }

  const beforeFilteredSelectable = selectableRows(beforeFiltered);
  const beforeFullSelectable = selectableRows(beforeFull);
  const beforeFilteredIndex = beforeFilteredSelectable.findIndex(
    (entry) => entry.row.key === requestedKey,
  );
  const beforeEntry =
    (beforeFilteredIndex >= 0
      ? beforeFilteredSelectable[beforeFilteredIndex]
      : undefined) ??
    beforeFullSelectable.find((entry) => entry.row.key === requestedKey) ??
    null;

  if (beforeEntry === null) {
    return Object.freeze({
      status: "not-in-before" as const,
      requestedKey,
      explanation:
        "The previously selected key was not present before refresh. No newly visible record inherited the selection.",
    });
  }

  const afterFilteredSelectable = selectableRows(afterFiltered);
  const afterFullSelectable = selectableRows(afterFull);
  const afterExactIndex = afterFilteredSelectable.findIndex(
    (entry) => entry.row.key === requestedKey,
  );

  // Check if the exact key is still present in the filtered results.
  if (afterExactIndex >= 0) {
    const afterEntry = afterFilteredSelectable[afterExactIndex];
    const diffChanged = diff.changed.find(
      (entry) => entry.after.key === requestedKey,
    );
    const changes = diffChanged?.changes ?? Object.freeze([]);
    const total = afterFilteredSelectable.length;
    if (beforeFilteredIndex === afterExactIndex) {
      return Object.freeze({
        status: "unchanged-position" as const,
        requestedKey,
        afterKey: afterEntry.row.key,
        position: afterExactIndex + 1,
        total,
        entry: afterEntry,
        versionChanged: false,
        changes,
        explanation: `${describeRowIdentity(afterEntry.row)} is still present at position ${afterExactIndex + 1} of ${total}.`,
      });
    }
    const fromText =
      beforeFilteredIndex >= 0
        ? `position ${beforeFilteredIndex + 1}`
        : "outside the previous filtered list";
    return Object.freeze({
      status: "moved" as const,
      requestedKey,
      afterKey: afterEntry.row.key,
      beforePosition: beforeFilteredIndex >= 0 ? beforeFilteredIndex + 1 : -1,
      afterPosition: afterExactIndex + 1,
      total,
      entry: afterEntry,
      versionChanged: false,
      changes,
      explanation: `${describeRowIdentity(afterEntry.row)} is still present under a different position (${fromText} -> position ${afterExactIndex + 1} of ${total}).`,
    });
  }

  // Check if the record changed with the same key and no longer matches the active filter.
  const afterExactFull = afterFullSelectable.find(
    (entry) => entry.row.key === requestedKey,
  );
  if (afterExactFull !== undefined) {
    const diffChanged = diff.changed.find(
      (entry) => entry.after.key === requestedKey,
    );
    const reason = computeMismatchReason(afterExactFull, activeFilter);
    return Object.freeze({
      status: "changed-no-longer-matches" as const,
      requestedKey,
      afterKey: afterExactFull.row.key,
      match: "same-key" as const,
      reason,
      beforeEntry,
      afterEntry: afterExactFull,
      changes: diffChanged?.changes ?? Object.freeze([]),
      explanation: `${describeRowIdentity(beforeEntry.row)} changed so it no longer matches the active filter (${reason}).`,
    });
  }

  // Check if diffTrustSnapshots unambiguously paired an approval-version change.
  const versionMatch = diff.changed.find(
    (entry) =>
      entry.match === "approval-version" && entry.before.key === requestedKey,
  );
  if (versionMatch !== undefined) {
    const afterVersionIndex = afterFilteredSelectable.findIndex(
      (entry) => entry.row.key === versionMatch.after.key,
    );
    if (afterVersionIndex >= 0) {
      const afterEntry = afterFilteredSelectable[afterVersionIndex];
      const total = afterFilteredSelectable.length;
      if (beforeFilteredIndex === afterVersionIndex) {
        return Object.freeze({
          status: "unchanged-position" as const,
          requestedKey,
          afterKey: afterEntry.row.key,
          position: afterVersionIndex + 1,
          total,
          entry: afterEntry,
          versionChanged: true,
          changes: versionMatch.changes,
          explanation: `${describeRowIdentity(afterEntry.row)} updated its version and is still present at position ${afterVersionIndex + 1} of ${total}.`,
        });
      }
      const fromText =
        beforeFilteredIndex >= 0
          ? `position ${beforeFilteredIndex + 1}`
          : "outside the previous filtered list";
      return Object.freeze({
        status: "moved" as const,
        requestedKey,
        afterKey: afterEntry.row.key,
        beforePosition: beforeFilteredIndex >= 0 ? beforeFilteredIndex + 1 : -1,
        afterPosition: afterVersionIndex + 1,
        total,
        entry: afterEntry,
        versionChanged: true,
        changes: versionMatch.changes,
        explanation: `${describeRowIdentity(afterEntry.row)} updated its version and is still present under a different position (${fromText} -> position ${afterVersionIndex + 1} of ${total}).`,
      });
    }

    const afterVersionFull =
      afterFullSelectable.find(
        (entry) => entry.row.key === versionMatch.after.key,
      ) ?? null;
    const reason = computeMismatchReason(afterVersionFull, activeFilter);
    return Object.freeze({
      status: "changed-no-longer-matches" as const,
      requestedKey,
      afterKey: versionMatch.after.key,
      match: "approval-version" as const,
      reason,
      beforeEntry,
      afterEntry: afterVersionFull,
      changes: versionMatch.changes,
      explanation: `${describeRowIdentity(beforeEntry.row)} changed its version so it no longer matches the active filter (${reason}).`,
    });
  }

  // Otherwise the focused record was removed from the refreshed snapshot.
  return Object.freeze({
    status: "removed" as const,
    requestedKey,
    beforeEntry,
    explanation: `${describeRowIdentity(beforeEntry.row)} was removed from trust settings.`,
  });
}

/**
 * Compose trust-review-date-operation-filter with trust-settings-refresh-diff
 * without mutating either snapshot or transferring selection to newly visible rows.
 */
export function buildTrustFilterRemovalRefresh(
  before: TrustState,
  after: TrustState,
  options: TrustFilterRemovalOptions = {},
): TrustFilterRemovalRefreshModel {
  const mode: TrustReviewMode = options.mode ?? "oldest-first";
  const operation: TrustDateReviewOperationFilter = options.operation ?? "all";
  const fromDate = normalizeDateBound(options.fromDate);
  const toDate = normalizeDateBound(options.toDate);
  const requestedKey = options.selectedKey ?? null;

  const activeFilter: TrustFilterRemovalActiveFilter = Object.freeze({
    mode,
    operation,
    fromDate,
    toDate,
  });

  const diff = diffTrustSnapshots(before, after);

  const beforeFull = buildTrustReviewDateOperationFilter(before, {
    mode,
    operation: "all",
    selectedKey: null,
  });
  const afterFull = buildTrustReviewDateOperationFilter(after, {
    mode,
    operation: "all",
    selectedKey: null,
  });

  const beforeModel = filterModelByDateBounds(
    buildTrustReviewDateOperationFilter(before, {
      mode,
      operation,
      selectedKey: null,
    }),
    fromDate,
    toDate,
  );
  const rawAfterModel = filterModelByDateBounds(
    buildTrustReviewDateOperationFilter(after, {
      mode,
      operation,
      selectedKey: null,
    }),
    fromDate,
    toDate,
  );

  const focusedOutcome = buildFocusedOutcome(
    requestedKey,
    activeFilter,
    beforeFull,
    beforeModel,
    afterFull,
    rawAfterModel,
    diff,
  );

  // Only keep selection if the focused record itself is still present in the active filtered view.
  const resolvedKey =
    focusedOutcome.status === "unchanged-position" ||
    focusedOutcome.status === "moved"
      ? focusedOutcome.afterKey
      : null;

  const afterSelectable = selectableRows(rawAfterModel);
  const selectedIndex =
    resolvedKey === null
      ? -1
      : afterSelectable.findIndex((entry) => entry.row.key === resolvedKey);
  const selectedEntry =
    selectedIndex < 0 ? null : (afterSelectable[selectedIndex] ?? null);

  const afterModel: TrustDateOperationFilterModel = Object.freeze({
    ...rawAfterModel,
    selectedKey: selectedEntry?.row.key ?? null,
    selectedEntry,
    selectedIndex,
  });

  const beforeKeys = new Set(beforeModel.entries.map((entry) => entry.row.key));
  const newlyVisibleKeys = Object.freeze(
    afterModel.entries
      .map((entry) => entry.row.key)
      .filter((key) => !beforeKeys.has(key)),
  );

  const afterIsEmpty = diff.afterCount === 0;
  const matchingIsEmpty = afterModel.entries.length === 0;
  const finalMatchingRowDisappeared =
    beforeModel.entries.length > 0 && afterModel.entries.length === 0;

  const summaryParts: string[] = [focusedOutcome.explanation];
  if (afterIsEmpty) {
    summaryParts.push("Trust settings are genuinely empty after this reread.");
  } else if (finalMatchingRowDisappeared) {
    summaryParts.push(
      `The final matching row disappeared; ${diff.afterCount} non-matching entries remain in settings.`,
    );
  } else if (matchingIsEmpty) {
    summaryParts.push(
      `No entries match the active filter; ${diff.afterCount} non-matching entries remain in settings.`,
    );
  }
  if (newlyVisibleKeys.length > 0) {
    summaryParts.push(
      `${newlyVisibleKeys.length} newly visible ${newlyVisibleKeys.length === 1 ? "record" : "records"} did not inherit any earlier selection.`,
    );
  }

  return Object.freeze({
    status: "ok" as const,
    activeFilter,
    beforeModel,
    afterModel,
    diff,
    afterIsEmpty,
    matchingIsEmpty,
    finalMatchingRowDisappeared,
    newlyVisibleKeys,
    focusedOutcome,
    selectedKey: selectedEntry?.row.key ?? null,
    selectedEntry,
    selectedIndex,
    explanation: summaryParts.join(" "),
  });
}

function entryNode(
  entry: TrustReviewEntry,
  selectedKey: string | null,
  newlyVisible: ReadonlySet<string>,
): ViewNode {
  const isSelected = entry.row.key === selectedKey;
  const isNew = newlyVisible.has(entry.row.key);
  const prefix = isSelected ? "[Selected] " : isNew ? "[New] " : "";
  const text = `${prefix}${describeEntry(entry)}`;
  return el(
    "li",
    {},
    actionForm(
      TRUST_FILTER_REMOVAL_SELECT_ACTION,
      { key: entry.row.key },
      el("span", {}, text),
      " ",
      el(
        "button",
        { type: "submit", "aria-label": `Inspect ${describeEntry(entry)}` },
        isSelected ? "Selected" : "Inspect",
      ),
    ),
  );
}

function filterControls(filter: TrustFilterRemovalActiveFilter): ViewNode[] {
  return [
    el("p", {}, `Active filter: ${formatFilterSummary(filter)}.`),
    actionForm(
      TRUST_FILTER_REMOVAL_APPLY_ACTION,
      { operation: "all" },
      el("button", { type: "submit" }, "Show all operations"),
    ),
    ...TRUST_DATE_REVIEW_OPERATIONS.map((operation) =>
      actionForm(
        TRUST_FILTER_REMOVAL_APPLY_ACTION,
        { operation },
        el("button", { type: "submit" }, `Show ${operation}`),
      ),
    ),
    ...REVIEW_MODES.map((mode) =>
      actionForm(
        TRUST_FILTER_REMOVAL_APPLY_ACTION,
        { mode },
        el("button", { type: "submit" }, `Order: ${mode}`),
      ),
    ),
  ];
}

/** Render the read-only companion view for a successful refresh comparison. */
export function renderTrustFilterRemovalRefresh(
  model: TrustFilterRemovalRefreshModel,
): PickerView {
  const newlyVisible = new Set(model.newlyVisibleKeys);
  const diffView = renderTrustSettingsRefreshDiffView(model.diff);

  const body: ViewNode[] = [
    el(
      "p",
      {},
      "Read-only companion view comparing your filtered trust review across a refresh. No settings or approvals are written.",
    ),
    ...filterControls(model.activeFilter),
    el(
      "section",
      { "aria-label": "Focused record status" },
      el("h2", {}, "Focused record status"),
      el("p", {}, model.focusedOutcome.explanation),
    ),
  ];

  if (model.afterIsEmpty) {
    body.push(
      el(
        "section",
        { "aria-label": "Empty settings result" },
        el("h2", {}, "Empty settings result"),
        el(
          "p",
          {},
          "Trust settings are genuinely empty after this reread (not a read error).",
        ),
      ),
    );
  } else if (model.matchingIsEmpty) {
    body.push(
      el(
        "section",
        { "aria-label": "No matching entries" },
        el("h2", {}, "No matching entries"),
        el(
          "p",
          {},
          model.finalMatchingRowDisappeared
            ? `The final matching row disappeared. Settings are not empty (${model.diff.afterCount} other entries remain).`
            : `No saved entries match the active filter. Settings are not empty (${model.diff.afterCount} other entries remain).`,
        ),
      ),
    );
  }

  if (model.selectedEntry !== null) {
    body.push(
      el(
        "section",
        { "aria-label": "Selected record" },
        el("h2", {}, "Selected record"),
        el(
          "p",
          {},
          `Position ${model.selectedIndex + 1} of ${model.afterModel.entries.length + model.afterModel.membershipEntries.length}`,
        ),
        el("p", {}, describeEntry(model.selectedEntry)),
      ),
    );
  }

  body.push(
    el(
      "section",
      { "aria-label": "Filtered review results" },
      el("h2", {}, "Filtered review results"),
      model.afterModel.entries.length === 0
        ? el("p", {}, "No matching saved entries.")
        : el(
            "ul",
            {},
            ...model.afterModel.entries.map((entry) =>
              entryNode(entry, model.selectedKey, newlyVisible),
            ),
          ),
    ),
  );

  body.push(
    el(
      "section",
      { "aria-label": "Refresh diff summary" },
      el("h2", {}, "Refresh diff summary"),
      ...diffView.body,
    ),
  );

  body.push(
    actionForm(
      TRUST_FILTER_REMOVAL_REFRESH_ACTION,
      {},
      el("button", { type: "submit" }, "Refresh (keep filter)"),
    ),
  );
  body.push(
    actionForm(
      TRUST_FILTER_REMOVAL_CLOSE_ACTION,
      {},
      el("button", { type: "submit" }, "Close"),
    ),
  );

  return {
    title: "Trust filter refresh comparison",
    body,
    announcement: model.explanation,
  };
}

/** Render an explicit failed-reread state distinct from an empty settings result. */
export function renderTrustFilterRemovalRefreshError(
  failure: TrustFilterRemovalReadFailure,
): PickerView {
  const message =
    "Could not reread trust settings. This is a failed reread, not an empty result. Your active dates and operation were kept.";
  return {
    title: "Trust filter refresh comparison",
    body: [
      el("p", { class: "error" }, message),
      el("p", {}, `Details: ${cleanText(failure.errorMessage)}`),
      el(
        "p",
        {},
        `Active filter: ${formatFilterSummary(failure.activeFilter)}.`,
      ),
      actionForm(
        TRUST_FILTER_REMOVAL_REFRESH_ACTION,
        {},
        el("button", { type: "submit" }, "Retry refresh"),
      ),
      actionForm(
        TRUST_FILTER_REMOVAL_CLOSE_ACTION,
        {},
        el("button", { type: "submit" }, "Close"),
      ),
    ],
    announcement: message,
  };
}

/**
 * Create a read-only companion screen that keeps active dates and operation
 * across refreshes and distinguishes failed rereads from genuinely empty results.
 */
export function createTrustFilterRemovalRefreshScreen(
  reader: TrustDateReviewStateReader,
  initialOptions: TrustFilterRemovalOptions = {},
): PickerHandlers {
  if (
    reader === null ||
    typeof reader !== "object" ||
    typeof reader.read !== "function"
  ) {
    throw new TypeError("Trust state reader must provide read");
  }

  let mode: TrustReviewMode = initialOptions.mode ?? "oldest-first";
  let operation: TrustDateReviewOperationFilter =
    initialOptions.operation ?? "all";
  let fromDate: string | null = normalizeDateBound(initialOptions.fromDate);
  let toDate: string | null = normalizeDateBound(initialOptions.toDate);
  let selectedKey: string | null = initialOptions.selectedKey ?? null;
  let baselineSnapshot: TrustState | null = null;
  let currentSnapshot: TrustState | null = null;
  let lastGoodModel: TrustFilterRemovalRefreshModel | null = null;

  function activeFilter(): TrustFilterRemovalActiveFilter {
    return Object.freeze({ mode, operation, fromDate, toDate });
  }

  async function readNext(): Promise<
    { ok: true; state: TrustState } | { ok: false; errorMessage: string }
  > {
    try {
      const state = await reader.read();
      return { ok: true, state };
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Unknown read failure";
      return { ok: false, errorMessage: message };
    }
  }

  function renderCurrent(): PickerView {
    if (baselineSnapshot === null || currentSnapshot === null) {
      return renderTrustFilterRemovalRefreshError({
        status: "read-failed",
        activeFilter: activeFilter(),
        errorMessage: "No trust settings snapshot is available.",
        preservedSelectedKey: selectedKey,
        lastGoodModel,
      });
    }
    const model = buildTrustFilterRemovalRefresh(
      baselineSnapshot,
      currentSnapshot,
      {
        mode,
        operation,
        fromDate,
        toDate,
        selectedKey,
      },
    );
    lastGoodModel = model;
    selectedKey = model.selectedKey;
    return renderTrustFilterRemovalRefresh(model);
  }

  return {
    page: async () => {
      const result = await readNext();
      if (!result.ok) {
        return renderPage(
          renderTrustFilterRemovalRefreshError({
            status: "read-failed",
            activeFilter: activeFilter(),
            errorMessage: result.errorMessage,
            preservedSelectedKey: selectedKey,
            lastGoodModel,
          }),
        );
      }
      baselineSnapshot = result.state;
      currentSnapshot = result.state;
      return renderPage(renderCurrent());
    },
    script: PICKER_SCRIPT,
    style: PICKER_STYLE,
    actions: {
      [TRUST_FILTER_REMOVAL_APPLY_ACTION]: async (values) => {
        const nextOperation = singleValue(values, "operation");
        if (isOperation(nextOperation)) operation = nextOperation;
        const nextMode = singleValue(values, "mode");
        if (isMode(nextMode)) mode = nextMode;
        if (Object.hasOwn(values, "fromDate")) {
          fromDate = normalizeDateBound(singleValue(values, "fromDate"));
        }
        if (Object.hasOwn(values, "toDate")) {
          toDate = normalizeDateBound(singleValue(values, "toDate"));
        }
        if (currentSnapshot === null) {
          return renderUpdate(
            renderTrustFilterRemovalRefreshError({
              status: "read-failed",
              activeFilter: activeFilter(),
              errorMessage: "No trust settings snapshot is available.",
              preservedSelectedKey: selectedKey,
              lastGoodModel,
            }),
          );
        }
        return renderUpdate(renderCurrent());
      },
      [TRUST_FILTER_REMOVAL_SELECT_ACTION]: async (values) => {
        if (currentSnapshot === null) {
          return renderUpdate(
            renderTrustFilterRemovalRefreshError({
              status: "read-failed",
              activeFilter: activeFilter(),
              errorMessage: "No trust settings snapshot is available.",
              preservedSelectedKey: selectedKey,
              lastGoodModel,
            }),
          );
        }
        const key = singleValue(values, "key");
        const model = filterModelByDateBounds(
          buildTrustReviewDateOperationFilter(currentSnapshot, {
            mode,
            operation,
          }),
          fromDate,
          toDate,
        );
        const found = selectableRows(model).find(
          (candidate) => candidate.row.key === key,
        );
        if (found !== undefined) {
          selectedKey = found.row.key;
        }
        return renderUpdate(renderCurrent());
      },
      [TRUST_FILTER_REMOVAL_REFRESH_ACTION]: async () => {
        const previousKey = selectedKey;
        const result = await readNext();
        if (!result.ok) {
          return renderUpdate(
            renderTrustFilterRemovalRefreshError({
              status: "read-failed",
              activeFilter: activeFilter(),
              errorMessage: result.errorMessage,
              preservedSelectedKey: previousKey,
              lastGoodModel,
            }),
          );
        }
        if (currentSnapshot !== null) {
          baselineSnapshot = currentSnapshot;
        } else {
          baselineSnapshot = result.state;
        }
        currentSnapshot = result.state;
        selectedKey = previousKey;
        return renderUpdate(renderCurrent());
      },
      [TRUST_FILTER_REMOVAL_CLOSE_ACTION]: async () => ({
        title: "Trust filter refresh comparison",
        main: "No changes made.",
        announcement: "No changes made.",
      }),
    },
  };
}
