/** Links version lookup results to removal review and rebuilds lookup from current settings on return. */

import type {
  ApprovalEvidence,
  ApprovalOperation,
} from "../../core/src/approval-decisions.ts";
import {
  listTrust,
  removeTrust,
  type TrustRow,
  type TrustState,
} from "../../core/src/trust-settings.ts";
import {
  PICKER_SCRIPT,
  PICKER_STYLE,
  actionForm,
  el,
  renderPage,
  renderUpdate,
  type ActionValues,
  type PickerUpdate,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import type { PickerHandlers } from "./picker-server.ts";
import type { TrustSettingsStore } from "./trust-removal-screen.ts";
import {
  TRUST_VERSION_PERMISSION_NOTICE,
  lookupTrustByVersion,
  type TrustVersionMatch,
  type UnsearchableTrustEntry,
} from "./trust-settings-version-lookup.ts";

export const TRUST_RETURN_OPERATIONS = [
  "search",
  "download",
  "load",
  "unload",
] as const;

export type TrustOperation = (typeof TRUST_RETURN_OPERATIONS)[number];
export type TrustOperationFilter = "all" | TrustOperation;

export const TRUST_LOOKUP_ACTION = "trust-lookup";
export const TRUST_LOOKUP_OPEN_REVIEW_ACTION = "trust-lookup-open-review";
export const TRUST_LOOKUP_CONFIRM_REMOVE_ACTION = "trust-lookup-confirm-remove";
export const TRUST_LOOKUP_CANCEL_ACTION = "trust-lookup-cancel";
export const TRUST_LOOKUP_BACK_ACTION = "trust-lookup-back";
export const TRUST_LOOKUP_REFRESH_ACTION = "trust-lookup-refresh";

export type TrustLookupContext = {
  readonly version: string;
  readonly operation: TrustOperationFilter;
};

export type TrustRemovalReturnStatus =
  | "idle"
  | "reviewing"
  | "removed"
  | "cancelled"
  | "disappeared"
  | "refused"
  | "refresh-failed"
  | "save-failed"
  | "invalid";

export type TrustLookupEntry = {
  readonly rowKey: string;
  readonly group: TrustRow["group"];
  readonly label: string;
  readonly scope: ApprovalEvidence["scope"];
  readonly scopeId: string;
  readonly scopeRank: number;
  readonly itemId: string | null;
  readonly matchKind: TrustVersionMatch["matchKind"];
  readonly version: string;
  readonly setting: ApprovalEvidence["setting"] | null;
  readonly operations: readonly TrustOperation[];
  readonly grantValid: boolean;
  readonly savedAt: string | null;
  readonly duplicateLabel: boolean;
  readonly permissionInferred: false;
  readonly note: string;
};

export type TrustRebuiltVersionLookup = {
  readonly context: TrustLookupContext;
  readonly matches: readonly TrustLookupEntry[];
  readonly totalVersionMatches: number;
  readonly widerScopeMatches: readonly TrustLookupEntry[];
  readonly unsearchableMarks: readonly UnsearchableTrustEntry[];
  readonly permissionNotice: string;
  readonly explanation: string;
};

export type TrustRemovalReviewTarget = {
  readonly rowKey: string;
  readonly row: TrustRow;
  readonly scope: ApprovalEvidence["scope"];
  readonly scopeId: string;
  readonly scopeRank: number;
  readonly label: string;
  readonly duplicateLabel: boolean;
  readonly operations: readonly TrustOperation[];
  readonly affectedMatches: readonly TrustLookupEntry[];
  readonly allAffectedVersionMatches: readonly TrustLookupEntry[];
  readonly coversMultipleRecords: boolean;
};

export type TrustRemovedSummary = {
  readonly rowKey: string;
  readonly label: string;
  readonly scope: ApprovalEvidence["scope"];
  readonly scopeId: string;
  readonly scopeRank: number;
  readonly removedMatchCount: number;
  readonly remainingMatchCount: number;
  readonly widerRemainingCount: number;
};

export type TrustRemovalReturnState = {
  readonly status: TrustRemovalReturnStatus;
  readonly context: TrustLookupContext | null;
  readonly lookup: TrustRebuiltVersionLookup | null;
  readonly reviewTarget: TrustRemovalReviewTarget | null;
  readonly removed: TrustRemovedSummary | null;
  readonly removalCommitted: boolean;
  readonly hasRemainingMatches: boolean | null;
  readonly message: string | null;
  readonly isError: boolean;
  readonly announcement: string | null;
};

const SCOPE_RANK: Readonly<Record<ApprovalEvidence["scope"], number>> = {
  skill: 1,
  belt: 2,
  provider: 3,
  source: 4,
  organization: 5,
};

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function isOperation(value: unknown): value is TrustOperation {
  return (
    typeof value === "string" &&
    (TRUST_RETURN_OPERATIONS as readonly string[]).includes(value)
  );
}

function isOperationFilter(value: unknown): value is TrustOperationFilter {
  return value === "all" || isOperation(value);
}

function singleValue(values: ActionValues, key: string): string | null {
  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    return null;
  }
  if (!Object.hasOwn(values, key)) return null;
  const entry = values[key];
  return Array.isArray(entry) &&
    entry.length === 1 &&
    typeof entry[0] === "string"
    ? entry[0]
    : null;
}

function readContext(values: ActionValues): TrustLookupContext | null {
  const version = singleValue(values, "version");
  if (version === null || version.trim().length === 0) {
    return null;
  }
  const hasOperation =
    values !== null &&
    typeof values === "object" &&
    !Array.isArray(values) &&
    Object.hasOwn(values, "operation");
  if (!hasOperation) {
    return Object.freeze({ version, operation: "all" });
  }
  const rawOperation = singleValue(values, "operation");
  if (rawOperation === null || !isOperationFilter(rawOperation)) {
    return null;
  }
  return Object.freeze({ version, operation: rawOperation });
}

function parseOperationsFromRowKey(key: string): readonly TrustOperation[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(key);
  } catch {
    return Object.freeze([]);
  }
  if (!Array.isArray(parsed) || parsed.length !== 8) {
    return Object.freeze([]);
  }
  if (!Array.isArray(parsed[6])) {
    return Object.freeze([]);
  }
  const ops: ApprovalOperation[] = [];
  for (const item of parsed[6]) {
    if (isOperation(item)) {
      ops.push(item);
    }
  }
  return Object.freeze(ops);
}

function computeDuplicateLabels(rows: readonly TrustRow[]): Set<string> {
  const counts = new Map<string, number>();
  for (const row of rows) {
    counts.set(row.label, (counts.get(row.label) ?? 0) + 1);
  }
  const duplicates = new Set<string>();
  for (const [label, count] of counts) {
    if (count > 1) {
      duplicates.add(label);
    }
  }
  return duplicates;
}

function toLookupEntry(
  match: TrustVersionMatch,
  duplicateLabels: ReadonlySet<string>,
): TrustLookupEntry {
  return Object.freeze({
    rowKey: match.rowKey,
    group: match.group,
    label: match.label,
    scope: match.scope,
    scopeId: match.scopeId,
    scopeRank: SCOPE_RANK[match.scope],
    itemId: match.itemId,
    matchKind: match.matchKind,
    version: match.version,
    setting: match.setting,
    operations: parseOperationsFromRowKey(match.rowKey),
    grantValid: match.grantValid,
    savedAt: match.savedAt,
    duplicateLabel: duplicateLabels.has(match.label),
    permissionInferred: false,
    note: match.note,
  });
}

function matchesOperation(
  entry: TrustLookupEntry,
  operation: TrustOperationFilter,
): boolean {
  if (operation === "all") return true;
  return entry.operations.includes(operation);
}

function buildLookupExplanation(
  context: TrustLookupContext,
  matches: readonly TrustLookupEntry[],
  totalVersionMatches: number,
  widerScopeMatches: readonly TrustLookupEntry[],
  unsearchableMarks: readonly UnsearchableTrustEntry[],
): string {
  const safeVersion = cleanText(context.version);
  const opText =
    context.operation === "all"
      ? "all operations"
      : `operation ${context.operation}`;
  const parts: string[] = [];

  if (matches.length === 0) {
    if (totalVersionMatches > 0 && context.operation !== "all") {
      parts.push(
        `No saved grants matched version ${safeVersion} for ${opText} (${totalVersionMatches} matched other operations).`,
      );
    } else {
      parts.push(
        `No saved grants matched version ${safeVersion} for ${opText}.`,
      );
    }
  } else {
    const noun = matches.length === 1 ? "match" : "matches";
    parts.push(
      `Found ${matches.length} ${noun} for version ${safeVersion} (${opText}).`,
    );
  }

  if (widerScopeMatches.length > 0) {
    const scopes = [
      ...new Set(widerScopeMatches.map((entry) => entry.scope)),
    ].join(", ");
    parts.push(
      `${widerScopeMatches.length} wider-scope ${widerScopeMatches.length === 1 ? "match" : "matches"} still cover version ${safeVersion} (${scopes}).`,
    );
  }

  if (unsearchableMarks.length > 0) {
    const noun =
      unsearchableMarks.length === 1
        ? "1 entry without version history cannot"
        : `${unsearchableMarks.length} entries without version history cannot`;
    parts.push(`${noun} be found by version.`);
  }

  return parts.join(" ");
}

/**
 * Rebuild a contextual version lookup from a TrustState.
 * Filters matches by operation when specified and identifies wider scopes
 * still covering the same version relative to a removed scope.
 */
export function buildContextualVersionLookup(
  state: TrustState,
  context: TrustLookupContext,
  removedScope?: ApprovalEvidence["scope"],
): TrustRebuiltVersionLookup {
  const raw = lookupTrustByVersion(state, context.version);
  const rows = listTrust(state);
  const duplicateLabels = computeDuplicateLabels(rows);
  const allEntries = raw.matches.map((match) =>
    toLookupEntry(match, duplicateLabels),
  );
  const filtered = allEntries.filter((entry) =>
    matchesOperation(entry, context.operation),
  );
  const baselineRank =
    removedScope === undefined ? null : SCOPE_RANK[removedScope];
  const widerScopeMatches =
    baselineRank === null
      ? []
      : filtered.filter((entry) => entry.scopeRank > baselineRank);

  const frozenMatches = Object.freeze(filtered);
  const frozenWider = Object.freeze(widerScopeMatches);
  const frozenContext = Object.freeze({
    version: context.version,
    operation: context.operation,
  });

  return Object.freeze({
    context: frozenContext,
    matches: frozenMatches,
    totalVersionMatches: allEntries.length,
    widerScopeMatches: frozenWider,
    unsearchableMarks: raw.unsearchableMarks,
    permissionNotice: TRUST_VERSION_PERMISSION_NOTICE,
    explanation: buildLookupExplanation(
      frozenContext,
      frozenMatches,
      allEntries.length,
      frozenWider,
      raw.unsearchableMarks,
    ),
  });
}

function buildReviewTarget(
  state: TrustState,
  context: TrustLookupContext,
  rowKey: string,
): TrustRemovalReviewTarget | null {
  const rows = listTrust(state);
  const row = rows.find((entry) => entry.key === rowKey);
  if (!row) return null;

  const raw = lookupTrustByVersion(state, context.version);
  const duplicateLabels = computeDuplicateLabels(rows);
  const allEntries = raw.matches.map((match) =>
    toLookupEntry(match, duplicateLabels),
  );
  const allAffectedVersionMatches = allEntries.filter(
    (entry) => entry.rowKey === rowKey,
  );
  if (allAffectedVersionMatches.length === 0) {
    return null;
  }
  const affectedMatches = allAffectedVersionMatches.filter((entry) =>
    matchesOperation(entry, context.operation),
  );
  const first = allAffectedVersionMatches[0]!;
  return Object.freeze({
    rowKey,
    row,
    scope: first.scope,
    scopeId: first.scopeId,
    scopeRank: first.scopeRank,
    label: first.label,
    duplicateLabel: duplicateLabels.has(first.label),
    operations: parseOperationsFromRowKey(rowKey),
    affectedMatches: Object.freeze(affectedMatches),
    allAffectedVersionMatches: Object.freeze(allAffectedVersionMatches),
    coversMultipleRecords: allAffectedVersionMatches.length > 1,
  });
}

function describeEntry(entry: TrustLookupEntry): string {
  const parts: string[] = [
    cleanText(entry.label),
    `scope: ${cleanText(entry.scope)} (${cleanText(entry.scopeId)})`,
    `match: ${entry.matchKind}`,
  ];
  if (entry.setting !== null)
    parts.push(`setting: ${cleanText(entry.setting)}`);
  if (entry.operations.length > 0) {
    parts.push(`operations: ${entry.operations.join(", ")}`);
  }
  if (entry.itemId !== null) parts.push(`item: ${cleanText(entry.itemId)}`);
  if (!entry.grantValid) parts.push("invalid grant");
  if (entry.duplicateLabel) parts.push("shared label — check scope ID");
  return parts.join(" · ");
}

function renderOperationSelect(selected: TrustOperationFilter): ViewNode {
  const options: readonly {
    readonly value: TrustOperationFilter;
    readonly text: string;
  }[] = [
    { value: "all", text: "All operations" },
    { value: "search", text: "search" },
    { value: "download", text: "download" },
    { value: "load", text: "load" },
    { value: "unload", text: "unload" },
  ];
  return el(
    "label",
    {},
    "Operation: ",
    el(
      "select",
      { name: "operation" },
      ...options.map((option) =>
        el(
          "option",
          option.value === selected
            ? { value: option.value, selected: true }
            : { value: option.value },
          option.text,
        ),
      ),
    ),
  );
}

function renderMatchRow(
  entry: TrustLookupEntry,
  context: TrustLookupContext,
  widerKeys: ReadonlySet<string>,
): ViewNode {
  const summary = describeEntry(entry);
  const isWider = widerKeys.has(entry.rowKey);
  return el(
    "li",
    {},
    el("span", {}, isWider ? `[wider scope] ${summary}` : summary),
    el("p", {}, entry.note),
    el("small", {}, `Key: ${cleanText(entry.rowKey)}`),
    " ",
    actionForm(
      TRUST_LOOKUP_OPEN_REVIEW_ACTION,
      {
        key: entry.rowKey,
        version: context.version,
        operation: context.operation,
      },
      el(
        "button",
        {
          type: "submit",
          "aria-label": `Review removal for ${summary}`,
        },
        "Review removal",
      ),
    ),
  );
}

/** Render the version lookup and removal review view. */
export function renderTrustRemovalReturnView(
  state: TrustRemovalReturnState,
): PickerView {
  const body: ViewNode[] = [];
  const context = state.context;

  if (state.message !== null) {
    body.push(el("p", state.isError ? { class: "error" } : {}, state.message));
  }

  body.push(
    actionForm(
      TRUST_LOOKUP_ACTION,
      {},
      el(
        "label",
        {},
        "Version: ",
        el("input", {
          type: "text",
          name: "version",
          value: context?.version ?? "",
        }),
      ),
      " ",
      renderOperationSelect(context?.operation ?? "all"),
      " ",
      el("button", { type: "submit" }, "Look up version"),
    ),
  );

  if (
    state.status === "reviewing" &&
    state.reviewTarget !== null &&
    context !== null
  ) {
    const target = state.reviewTarget;
    const opsText =
      target.operations.length === 0 ? "none" : target.operations.join(", ");
    body.push(
      el(
        "section",
        { "aria-label": "Removal review" },
        el("h2", {}, "Removal review"),
        el(
          "p",
          {},
          `${cleanText(target.label)} — scope: ${cleanText(target.scope)} (${cleanText(target.scopeId)}) · operations: ${opsText}`,
        ),
        target.duplicateLabel
          ? el(
              "p",
              {},
              "Another entry shares this label. Removal targets only this exact record key.",
            )
          : "",
        el("small", {}, `Key: ${cleanText(target.rowKey)}`),
        target.coversMultipleRecords
          ? el(
              "p",
              {},
              `This single record covers ${target.allAffectedVersionMatches.length} matching records for version ${cleanText(context.version)}. Removing it removes all of them.`,
            )
          : "",
        el(
          "ul",
          {},
          ...target.allAffectedVersionMatches.map((match) =>
            el("li", {}, describeEntry(match)),
          ),
        ),
        el(
          "div",
          {},
          actionForm(
            TRUST_LOOKUP_CONFIRM_REMOVE_ACTION,
            {
              key: target.rowKey,
              version: context.version,
              operation: context.operation,
            },
            el(
              "button",
              {
                type: "submit",
                "aria-label": `Confirm remove ${cleanText(target.label)} (${cleanText(target.scopeId)})`,
              },
              "Confirm removal",
            ),
          ),
          actionForm(
            TRUST_LOOKUP_CANCEL_ACTION,
            {
              version: context.version,
              operation: context.operation,
            },
            el("button", { type: "submit" }, "Cancel"),
          ),
          actionForm(
            TRUST_LOOKUP_BACK_ACTION,
            {
              version: context.version,
              operation: context.operation,
            },
            el("button", { type: "submit" }, "Back to lookup"),
          ),
        ),
      ),
    );
  } else if (state.lookup !== null) {
    const lookup = state.lookup;
    const widerKeys = new Set(
      lookup.widerScopeMatches.map((entry) => entry.rowKey),
    );
    body.push(
      el(
        "section",
        { "aria-label": "Version lookup results" },
        el("h2", {}, "Version lookup results"),
        el("p", {}, lookup.explanation),
        el("p", {}, lookup.permissionNotice),
        lookup.matches.length === 0
          ? el(
              "p",
              {},
              `No remaining matches for version ${cleanText(lookup.context.version)}.`,
            )
          : el(
              "ul",
              {},
              ...lookup.matches.map((entry) =>
                renderMatchRow(entry, lookup.context, widerKeys),
              ),
            ),
        lookup.unsearchableMarks.length === 0
          ? ""
          : el(
              "section",
              { "aria-label": "Entries without version history" },
              el("h3", {}, "Entries without version history"),
              el(
                "ul",
                {},
                ...lookup.unsearchableMarks.map((mark) =>
                  el(
                    "li",
                    {},
                    `${cleanText(mark.label)} — scope: ${cleanText(mark.scope)} (${cleanText(mark.scopeId)}) — ${mark.reason}`,
                  ),
                ),
              ),
            ),
        actionForm(
          TRUST_LOOKUP_REFRESH_ACTION,
          {
            version: lookup.context.version,
            operation: lookup.context.operation,
          },
          el("button", { type: "submit" }, "Refresh"),
        ),
      ),
    );
  } else if (context !== null) {
    body.push(
      actionForm(
        TRUST_LOOKUP_REFRESH_ACTION,
        {
          version: context.version,
          operation: context.operation,
        },
        el("button", { type: "submit" }, "Refresh"),
      ),
    );
  }

  return {
    title:
      state.status === "reviewing"
        ? "Removal review"
        : "Version lookup and removal review",
    body,
    announcement: state.announcement,
  };
}

class MissingTrustRowError extends Error {
  constructor() {
    super("Trust row is no longer present.");
    this.name = "MissingTrustRowError";
  }
}

class RefusedTrustRemovalError extends Error {
  constructor() {
    super("Trust removal was refused.");
    this.name = "RefusedTrustRemovalError";
  }
}

function makeInitialState(): TrustRemovalReturnState {
  return Object.freeze({
    status: "idle",
    context: null,
    lookup: null,
    reviewTarget: null,
    removed: null,
    removalCommitted: false,
    hasRemainingMatches: null,
    message:
      "Enter a version to locate saved trust records and review removals without changing settings.",
    isError: false,
    announcement: null,
  });
}

/**
 * Create an offline screen handler linking version lookup results to removal
 * review and back. Uses only the supplied TrustSettingsStore and never infers
 * current permission or retargets a namesake when a record disappears.
 */
export function createTrustSettingsRemovalReturnScreen(
  store: TrustSettingsStore,
): PickerHandlers {
  if (
    store === null ||
    typeof store !== "object" ||
    typeof store.read !== "function" ||
    typeof store.update !== "function"
  ) {
    throw new TypeError("Trust settings store must provide read and update");
  }

  let latestState: TrustRemovalReturnState = makeInitialState();

  function commit(next: TrustRemovalReturnState): PickerUpdate {
    latestState = Object.freeze(next);
    return renderUpdate(renderTrustRemovalReturnView(latestState));
  }

  async function safeReadState(): Promise<TrustState | null> {
    try {
      return await store.read();
    } catch {
      return null;
    }
  }

  function invalidContext(message: string): PickerUpdate {
    return commit({
      status: "invalid",
      context: latestState.context,
      lookup: latestState.lookup,
      reviewTarget: null,
      removed: null,
      removalCommitted: false,
      hasRemainingMatches: latestState.hasRemainingMatches,
      message,
      isError: true,
      announcement: message,
    });
  }

  function refreshFailed(
    context: TrustLookupContext,
    message: string,
    removalCommitted = false,
  ): PickerUpdate {
    return commit({
      status: "refresh-failed",
      context,
      lookup: null,
      reviewTarget: null,
      removed: removalCommitted ? latestState.removed : null,
      removalCommitted,
      hasRemainingMatches: null,
      message,
      isError: true,
      announcement: message,
    });
  }

  function disappeared(
    context: TrustLookupContext,
    currentState: TrustState,
    message: string,
  ): PickerUpdate {
    const lookup = buildContextualVersionLookup(currentState, context);
    return commit({
      status: "disappeared",
      context,
      lookup,
      reviewTarget: null,
      removed: null,
      removalCommitted: false,
      hasRemainingMatches: lookup.matches.length > 0,
      message,
      isError: true,
      announcement: message,
    });
  }

  return {
    page: async () => renderPage(renderTrustRemovalReturnView(latestState)),
    script: PICKER_SCRIPT,
    style: PICKER_STYLE,
    actions: {
      [TRUST_LOOKUP_ACTION]: async (values) => {
        const context = readContext(values);
        if (context === null) {
          return invalidContext(
            "Enter a non-blank version and a valid operation filter.",
          );
        }
        const current = await safeReadState();
        if (current === null) {
          return refreshFailed(
            context,
            "Current settings could not be read. Refresh to try again.",
          );
        }
        const lookup = buildContextualVersionLookup(current, context);
        return commit({
          status: "idle",
          context,
          lookup,
          reviewTarget: null,
          removed: null,
          removalCommitted: false,
          hasRemainingMatches: lookup.matches.length > 0,
          message: lookup.explanation,
          isError: false,
          announcement: lookup.explanation,
        });
      },

      [TRUST_LOOKUP_OPEN_REVIEW_ACTION]: async (values) => {
        const context = readContext(values);
        const key = singleValue(values, "key");
        if (context === null || key === null) {
          return invalidContext(
            "Choose one saved match with a valid version and operation context.",
          );
        }
        const current = await safeReadState();
        if (current === null) {
          return refreshFailed(
            context,
            "Current settings could not be read before opening removal review. Refresh to try again.",
          );
        }
        const target = buildReviewTarget(current, context, key);
        if (target === null) {
          return disappeared(
            context,
            current,
            "That record is no longer present for this version. No namesake was selected; lookup was rebuilt from current settings.",
          );
        }
        const message = target.coversMultipleRecords
          ? `Reviewing ${cleanText(target.label)} (${cleanText(target.scopeId)}), which covers ${target.allAffectedVersionMatches.length} records for version ${cleanText(context.version)}.`
          : `Reviewing ${cleanText(target.label)} (${cleanText(target.scopeId)}) for removal.`;
        return commit({
          status: "reviewing",
          context,
          lookup: buildContextualVersionLookup(current, context),
          reviewTarget: target,
          removed: null,
          removalCommitted: false,
          hasRemainingMatches: true,
          message,
          isError: false,
          announcement: message,
        });
      },

      [TRUST_LOOKUP_CONFIRM_REMOVE_ACTION]: async (values) => {
        const context = readContext(values);
        const key = singleValue(values, "key");
        if (context === null || key === null) {
          return invalidContext(
            "Choose one saved record to remove with a valid version and operation context.",
          );
        }

        let targetBeforeRemoval: TrustRemovalReviewTarget | null = null;
        try {
          await store.update((current) => {
            const target = buildReviewTarget(current, context, key);
            if (target === null) {
              throw new MissingTrustRowError();
            }
            const result = removeTrust(current, key, "user");
            if (result.status === "not-found") {
              throw new MissingTrustRowError();
            }
            if (result.status === "refused") {
              throw new RefusedTrustRemovalError();
            }
            targetBeforeRemoval = target;
            return result.state;
          });
        } catch (error) {
          if (error instanceof MissingTrustRowError) {
            const current = await safeReadState();
            if (current === null) {
              return refreshFailed(
                context,
                "That record is no longer present, and current settings could not be read. Refresh to try again.",
              );
            }
            return disappeared(
              context,
              current,
              "That record disappeared before removal. No namesake was removed; lookup was rebuilt from current settings.",
            );
          }
          if (error instanceof RefusedTrustRemovalError) {
            const current = await safeReadState();
            if (current === null) {
              return refreshFailed(
                context,
                "Removal was refused, and current settings could not be read. Refresh to try again.",
              );
            }
            return commit({
              status: "refused",
              context,
              lookup: buildContextualVersionLookup(current, context),
              reviewTarget: null,
              removed: null,
              removalCommitted: false,
              hasRemainingMatches: null,
              message:
                "That record could not be removed. No changes were saved.",
              isError: true,
              announcement:
                "That record could not be removed. No changes were saved.",
            });
          }
          return commit({
            status: "save-failed",
            context,
            lookup: latestState.lookup,
            reviewTarget: latestState.reviewTarget,
            removed: null,
            removalCommitted: false,
            hasRemainingMatches: latestState.hasRemainingMatches,
            message: "Could not save the change. No changes were saved.",
            isError: true,
            announcement: "Could not save the change. No changes were saved.",
          });
        }

        const refreshed = await safeReadState();
        if (refreshed === null) {
          const removedLabel =
            targetBeforeRemoval === null
              ? "saved record"
              : `${cleanText((targetBeforeRemoval as TrustRemovalReviewTarget).label)} (${cleanText((targetBeforeRemoval as TrustRemovalReviewTarget).scopeId)})`;
          return refreshFailed(
            context,
            `Removed ${removedLabel}, but current settings could not be read to rebuild lookup. Refresh to try again.`,
            true,
          );
        }

        const targetInfo =
          targetBeforeRemoval as TrustRemovalReviewTarget | null;
        const lookup = buildContextualVersionLookup(
          refreshed,
          context,
          targetInfo?.scope,
        );
        const removedSummary: TrustRemovedSummary | null =
          targetInfo === null
            ? null
            : Object.freeze({
                rowKey: targetInfo.rowKey,
                label: targetInfo.label,
                scope: targetInfo.scope,
                scopeId: targetInfo.scopeId,
                scopeRank: targetInfo.scopeRank,
                removedMatchCount: targetInfo.allAffectedVersionMatches.length,
                remainingMatchCount: lookup.matches.length,
                widerRemainingCount: lookup.widerScopeMatches.length,
              });

        const parts: string[] = [];
        if (targetInfo === null) {
          parts.push("Removed saved record. Takes effect on the next load.");
        } else {
          parts.push(
            `Removed ${cleanText(targetInfo.label)} (${cleanText(targetInfo.scopeId)}). Takes effect on the next load.`,
          );
        }
        if (lookup.matches.length === 0) {
          parts.push(
            `No remaining matches for version ${cleanText(context.version)}.`,
          );
        } else if (lookup.widerScopeMatches.length > 0) {
          const scopes = [
            ...new Set(lookup.widerScopeMatches.map((entry) => entry.scope)),
          ].join(", ");
          parts.push(
            `${lookup.matches.length} remaining ${lookup.matches.length === 1 ? "match" : "matches"}, including ${lookup.widerScopeMatches.length} wider-scope ${lookup.widerScopeMatches.length === 1 ? "match" : "matches"} (${scopes}) covering version ${cleanText(context.version)}.`,
          );
        } else {
          parts.push(
            `${lookup.matches.length} remaining ${lookup.matches.length === 1 ? "match" : "matches"} for version ${cleanText(context.version)}.`,
          );
        }
        const message = parts.join(" ");

        return commit({
          status: "removed",
          context,
          lookup,
          reviewTarget: null,
          removed: removedSummary,
          removalCommitted: true,
          hasRemainingMatches: lookup.matches.length > 0,
          message,
          isError: false,
          announcement: message,
        });
      },

      [TRUST_LOOKUP_CANCEL_ACTION]: async (values) => {
        const context = readContext(values);
        if (context === null) {
          return invalidContext(
            "Cancel requires a valid version and operation context.",
          );
        }
        const current = await safeReadState();
        if (current === null) {
          return refreshFailed(
            context,
            "Removal cancelled. No changes were made, but current settings could not be read. Refresh to try again.",
          );
        }
        const lookup = buildContextualVersionLookup(current, context);
        const message = `Removal cancelled. No changes were made. Returned to lookup for version ${cleanText(context.version)}.`;
        return commit({
          status: "cancelled",
          context,
          lookup,
          reviewTarget: null,
          removed: null,
          removalCommitted: false,
          hasRemainingMatches: lookup.matches.length > 0,
          message,
          isError: false,
          announcement: message,
        });
      },

      [TRUST_LOOKUP_BACK_ACTION]: async (values) => {
        const context = readContext(values);
        if (context === null) {
          return invalidContext(
            "Returning to lookup requires a valid version and operation context.",
          );
        }
        const current = await safeReadState();
        if (current === null) {
          return refreshFailed(
            context,
            "Current settings could not be read while returning to lookup. Refresh to try again.",
          );
        }
        const lookup = buildContextualVersionLookup(current, context);
        const message = `Returned to lookup for version ${cleanText(context.version)}. ${lookup.explanation}`;
        return commit({
          status: "idle",
          context,
          lookup,
          reviewTarget: null,
          removed: null,
          removalCommitted: false,
          hasRemainingMatches: lookup.matches.length > 0,
          message,
          isError: false,
          announcement: message,
        });
      },

      [TRUST_LOOKUP_REFRESH_ACTION]: async (values) => {
        const context = readContext(values);
        if (context === null) {
          return invalidContext(
            "Refresh requires a valid version and operation context.",
          );
        }
        const current = await safeReadState();
        if (current === null) {
          return refreshFailed(
            context,
            "The lookup could not be refreshed because current settings could not be read. Refresh to try again.",
          );
        }
        const lookup = buildContextualVersionLookup(current, context);
        const message = `Lookup refreshed from current settings. ${lookup.explanation}`;
        return commit({
          status: "idle",
          context,
          lookup,
          reviewTarget: null,
          removed: null,
          removalCommitted: false,
          hasRemainingMatches: lookup.matches.length > 0,
          message,
          isError: false,
          announcement: message,
        });
      },
    },
  };
}
