/** Read-only settings search over listTrust and saved grants before removal review. */

import {
  listTrust,
  type SavedGrant,
  type TrustRow,
  type TrustState,
} from "../../core/src/trust-settings.ts";
import type { ApprovalEvidence } from "../../core/src/approval-decisions.ts";
import {
  actionForm,
  el,
  renderPage,
  renderUpdate,
  PICKER_SCRIPT,
  PICKER_STYLE,
  type ActionValues,
  type PickerUpdate,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import type { PickerHandlers } from "./picker-server.ts";

export type TrustStateReader = {
  read(): TrustState | Promise<TrustState>;
};

export const TRUST_SEARCH_OPERATIONS = [
  "search",
  "download",
  "load",
  "unload",
] as const;

export type TrustOperation = (typeof TRUST_SEARCH_OPERATIONS)[number];
export type TrustOperationFilter = "all" | TrustOperation;
export type TrustSearchEntryKind = "grant" | "organization-marking";

export type TrustRemovalNavigator = (
  selectedKey: string | null,
) => PickerUpdate | Promise<PickerUpdate>;

export type TrustSearchEntry = {
  readonly row: TrustRow;
  readonly kind: TrustSearchEntryKind;
  readonly scope: ApprovalEvidence["scope"] | "organization" | null;
  readonly itemId: string | null;
  readonly valid: boolean | null;
  readonly operations: readonly string[];
  readonly observedCount: number | null;
  readonly observedVersions: readonly {
    readonly itemId: string;
    readonly version: string;
  }[];
  readonly grantCount: number;
};

export type TrustOperationSearchFilters = {
  readonly query: string;
  readonly operation: TrustOperationFilter;
  readonly isFiltered: boolean;
};

export type TrustOperationSearchCounts = {
  readonly total: number;
  readonly matching: number;
  readonly grants: number;
  readonly organizationMarkings: number;
  readonly totalGrants: number;
  readonly totalOrganizationMarkings: number;
};

export type TrustOperationSearchGroup = {
  readonly group: TrustRow["group"];
  readonly heading: string;
  readonly emptyText: string;
  readonly totalCount: number;
  readonly entries: readonly TrustSearchEntry[];
};

export type TrustOperationSearchModel = {
  readonly filters: TrustOperationSearchFilters;
  readonly counts: TrustOperationSearchCounts;
  readonly groups: readonly TrustOperationSearchGroup[];
  readonly allEntries: readonly TrustSearchEntry[];
  readonly matchingEntries: readonly TrustSearchEntry[];
  readonly selectedKey: string | null;
  readonly selectedEntry: TrustSearchEntry | null;
  readonly selectedIndex: number;
  readonly message: string | null;
  readonly isError: boolean;
};

export const TRUST_SEARCH_APPLY_ACTION = "trust-search-apply";
export const TRUST_SEARCH_CLEAR_ACTION = "trust-search-clear";
export const TRUST_SEARCH_SELECT_ACTION = "trust-search-select";
export const TRUST_SEARCH_STEP_ACTION = "trust-search-step";
export const TRUST_SEARCH_OPEN_REMOVAL_ACTION = "trust-search-open-removal";
export const TRUST_SEARCH_REFRESH_ACTION = "trust-search-refresh";
export const TRUST_SEARCH_CANCEL_ACTION = "trust-search-cancel";

const GROUP_ORDER: readonly {
  readonly group: TrustRow["group"];
  readonly heading: string;
  readonly emptyText: string;
}[] = [
  {
    group: "approval",
    heading: "Saved approvals",
    emptyText: "No saved approvals.",
  },
  {
    group: "provider",
    heading: "Trusted providers",
    emptyText: "No trusted providers.",
  },
  {
    group: "source",
    heading: "Trusted sources",
    emptyText: "No trusted sources.",
  },
  {
    group: "organization",
    heading: "Marked organizations",
    emptyText: "No marked organizations.",
  },
];

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizeQuery(value: string | undefined): string {
  if (typeof value !== "string") return "";
  return cleanText(value).trim();
}

function isOperationFilter(
  value: string | null,
): value is TrustOperationFilter {
  if (value === "all") return true;
  return (TRUST_SEARCH_OPERATIONS as readonly string[]).includes(value ?? "");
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

function grantKey(grant: ApprovalEvidence): string {
  return JSON.stringify([
    grant.scope,
    grant.scope === "organization"
      ? grant.scopeId.toLowerCase()
      : grant.scopeId,
    grant.itemId ?? null,
    grant.setting,
    grant.valid,
    grant.approvedVersion ?? null,
    [...grant.operations].sort(),
    grant.observedVersions === undefined
      ? null
      : [...grant.observedVersions]
          .map(({ itemId, version }) => [itemId, version])
          .sort(
            ([aItem, aVersion], [bItem, bVersion]) =>
              compareText(aItem, bItem) || compareText(aVersion, bVersion),
          ),
  ]);
}

function indexGrantsByKey(
  grants: readonly SavedGrant[],
): Map<string, SavedGrant[]> {
  const index = new Map<string, SavedGrant[]>();
  for (const saved of grants) {
    const key = grantKey(saved.grant);
    const existing = index.get(key);
    if (existing !== undefined) {
      existing.push(saved);
    } else {
      index.set(key, [saved]);
    }
  }
  return index;
}

function isMembershipKey(key: string): boolean {
  try {
    const parsed: unknown = JSON.parse(key);
    return (
      Array.isArray(parsed) &&
      parsed.length === 3 &&
      parsed[0] === "organization" &&
      parsed[2] === "membership"
    );
  } catch {
    return false;
  }
}

/** Pair one TrustRow with its matching saved grants and exact identity fields. */
export function classifyTrustSearchEntry(
  row: TrustRow,
  matchedGrants: readonly SavedGrant[] = [],
): TrustSearchEntry {
  if (row.group === "organization" && isMembershipKey(row.key)) {
    return {
      row,
      kind: "organization-marking",
      scope: "organization",
      itemId: null,
      valid: null,
      operations: [],
      observedCount: null,
      observedVersions: [],
      grantCount: 0,
    };
  }

  const firstGrant = matchedGrants[0]?.grant;
  if (firstGrant !== undefined) {
    const uniqueOperations = [...new Set(firstGrant.operations)].sort(
      compareText,
    );
    const observedVersions = firstGrant.observedVersions ?? [];
    return {
      row,
      kind: "grant",
      scope: firstGrant.scope,
      itemId: firstGrant.itemId ?? null,
      valid: firstGrant.valid,
      operations: uniqueOperations,
      observedCount:
        firstGrant.observedVersions === undefined
          ? null
          : observedVersions.length,
      observedVersions,
      grantCount: matchedGrants.length,
    };
  }

  // Fallback parse from the canonical row key when no saved grant matched directly.
  let scope: ApprovalEvidence["scope"] | null = null;
  let itemId: string | null = null;
  let valid: boolean | null = null;
  let operations: readonly string[] = [];
  let observedCount: number | null = null;
  let observedVersions: { itemId: string; version: string }[] = [];
  try {
    const parsed: unknown = JSON.parse(row.key);
    if (Array.isArray(parsed) && parsed.length === 8) {
      if (
        parsed[0] === "skill" ||
        parsed[0] === "belt" ||
        parsed[0] === "provider" ||
        parsed[0] === "source" ||
        parsed[0] === "organization"
      ) {
        scope = parsed[0];
      }
      if (typeof parsed[2] === "string") itemId = parsed[2];
      if (typeof parsed[4] === "boolean") valid = parsed[4];
      if (Array.isArray(parsed[6])) {
        operations = [
          ...new Set(
            parsed[6].filter(
              (item): item is string => typeof item === "string",
            ),
          ),
        ].sort(compareText);
      }
      if (Array.isArray(parsed[7])) {
        observedCount = parsed[7].length;
        observedVersions = parsed[7]
          .filter(
            (entry): entry is [string, string] =>
              Array.isArray(entry) &&
              entry.length === 2 &&
              typeof entry[0] === "string" &&
              typeof entry[1] === "string",
          )
          .map(([obsItem, obsVersion]) => ({
            itemId: obsItem,
            version: obsVersion,
          }));
      }
    }
  } catch {
    // Leave fallback fields empty when the key is opaque.
  }

  return {
    row,
    kind: "grant",
    scope,
    itemId,
    valid,
    operations,
    observedCount,
    observedVersions,
    grantCount: 0,
  };
}

function matchesQuery(entry: TrustSearchEntry, needle: string): boolean {
  if (needle === "") return true;
  const haystacks: string[] = [
    entry.row.label,
    entry.row.group,
    entry.row.scopeId,
    entry.row.key,
    entry.kind,
  ];
  if (entry.scope !== null) haystacks.push(entry.scope);
  if (entry.itemId !== null) haystacks.push(entry.itemId);
  if (entry.row.version !== null) haystacks.push(entry.row.version);
  if (entry.row.setting !== null) haystacks.push(entry.row.setting);
  if (entry.row.membership !== null) haystacks.push(entry.row.membership);
  for (const observed of entry.observedVersions) {
    haystacks.push(observed.itemId, observed.version);
  }
  return haystacks.some((value) =>
    cleanText(value).toLowerCase().includes(needle),
  );
}

function matchesOperation(
  entry: TrustSearchEntry,
  operation: TrustOperationFilter,
): boolean {
  if (operation === "all") return true;
  if (entry.kind === "organization-marking") return false;
  return entry.operations.includes(operation);
}

/** Build a read-only search and navigation model over listTrust and saved grants. */
export function buildTrustOperationSearch(
  state: TrustState,
  options: {
    readonly query?: string;
    readonly operation?: TrustOperationFilter;
    readonly selectedKey?: string | null;
    readonly message?: string | null;
    readonly isError?: boolean;
  } = {},
): TrustOperationSearchModel {
  const query = normalizeQuery(options.query);
  const operation: TrustOperationFilter = options.operation ?? "all";
  const isFiltered = query !== "" || operation !== "all";
  const needle = query.toLowerCase();

  const grantsByKey = indexGrantsByKey(state.grants);
  const allEntries = listTrust(state).map((row) =>
    classifyTrustSearchEntry(row, grantsByKey.get(row.key) ?? []),
  );
  const matchingEntries = allEntries.filter(
    (entry) =>
      matchesQuery(entry, needle) && matchesOperation(entry, operation),
  );

  const groups: TrustOperationSearchGroup[] = GROUP_ORDER.map((section) => {
    const totalCount = allEntries.filter(
      (entry) => entry.row.group === section.group,
    ).length;
    const entries = matchingEntries.filter(
      (entry) => entry.row.group === section.group,
    );
    return {
      ...section,
      totalCount,
      entries,
    };
  });

  const orderedEntries = groups.flatMap((section) => section.entries);
  const requestedKey = options.selectedKey ?? null;
  const selectedIndex =
    requestedKey === null
      ? -1
      : orderedEntries.findIndex((entry) => entry.row.key === requestedKey);
  const selectedEntry =
    selectedIndex >= 0 ? (orderedEntries[selectedIndex] ?? null) : null;

  const totalGrants = allEntries.filter((e) => e.kind === "grant").length;
  const totalOrganizationMarkings = allEntries.filter(
    (e) => e.kind === "organization-marking",
  ).length;
  const grants = matchingEntries.filter((e) => e.kind === "grant").length;
  const organizationMarkings = matchingEntries.filter(
    (e) => e.kind === "organization-marking",
  ).length;

  return {
    filters: {
      query,
      operation,
      isFiltered,
    },
    counts: {
      total: allEntries.length,
      matching: matchingEntries.length,
      grants,
      organizationMarkings,
      totalGrants,
      totalOrganizationMarkings,
    },
    groups,
    allEntries,
    matchingEntries: orderedEntries,
    selectedKey: selectedEntry === null ? null : selectedEntry.row.key,
    selectedEntry,
    selectedIndex,
    message: options.message ?? null,
    isError: options.isError ?? false,
  };
}

function activeFiltersSummary(filters: TrustOperationSearchFilters): string {
  if (!filters.isFiltered) {
    return "Active filters: none (showing all settings).";
  }
  const parts: string[] = [];
  if (filters.query !== "") {
    parts.push(`item or scope text "${cleanText(filters.query)}"`);
  }
  if (filters.operation !== "all") {
    parts.push(`operation "${cleanText(filters.operation)}"`);
  }
  return `Active filters: ${parts.join(", ")}.`;
}

function entrySummary(entry: TrustSearchEntry): string {
  const { row } = entry;
  const parts: string[] = [];
  parts.push(`group: ${cleanText(row.group)}`);
  if (entry.kind === "organization-marking") {
    parts.push(
      `organization marking (${cleanText(row.membership ?? "unchecked")})`,
      "no explicit operations",
      `scope: organization (${cleanText(row.scopeId)})`,
    );
  } else {
    parts.push("saved grant");
    if (entry.scope !== null) {
      parts.push(
        `scope: ${cleanText(entry.scope)} (${cleanText(row.scopeId)})`,
      );
    } else {
      parts.push(`scopeId: ${cleanText(row.scopeId)}`);
    }
    if (row.setting !== null) parts.push(`setting: ${cleanText(row.setting)}`);
    if (row.version !== null) parts.push(`version: ${cleanText(row.version)}`);
    parts.push(
      entry.operations.length > 0
        ? `operations: ${entry.operations.map(cleanText).join(", ")}`
        : "operations: none",
    );
    if (entry.itemId !== null && entry.itemId !== row.scopeId) {
      parts.push(`item: ${cleanText(entry.itemId)}`);
    }
    if (entry.observedCount !== null && entry.observedCount > 0) {
      parts.push(`observed versions: ${entry.observedCount}`);
    }
    if (entry.valid === false) parts.push("invalid");
    if (row.savedAt !== null) parts.push(`saved: ${cleanText(row.savedAt)}`);
  }
  parts.push(`key: ${cleanText(row.key)}`);
  return parts.join(" · ");
}

function entryDescription(entry: TrustSearchEntry): string {
  return `${cleanText(entry.row.label)} — ${entrySummary(entry)}`;
}

function renderEntryRow(
  entry: TrustSearchEntry,
  isSelected: boolean,
): ViewNode {
  const description = entryDescription(entry);
  return el(
    "li",
    {},
    actionForm(
      TRUST_SEARCH_SELECT_ACTION,
      { key: entry.row.key },
      el("span", {}, isSelected ? `[Selected] ${description}` : description),
      " ",
      el(
        "button",
        {
          type: "submit",
          "aria-label": `Inspect ${description}`,
        },
        isSelected ? "Selected" : "Inspect",
      ),
    ),
  );
}

/** Render the read-only search and review view from a built model. */
export function renderTrustOperationSearch(
  model: TrustOperationSearchModel,
): PickerView {
  const { counts, filters } = model;
  const body: ViewNode[] = [
    el(
      "p",
      {},
      "Search saved approvals, trusted providers, trusted sources, and marked organizations by item or scope text and by operation before opening the existing removal screen. No settings are changed here.",
    ),
    actionForm(
      TRUST_SEARCH_APPLY_ACTION,
      {},
      el(
        "label",
        { for: "trust-search-query" },
        "Item or scope text ",
        el("input", {
          id: "trust-search-query",
          name: "query",
          type: "text",
          value: filters.query,
        }),
      ),
      " ",
      el(
        "label",
        { for: "trust-search-operation" },
        "Operation ",
        el(
          "select",
          {
            id: "trust-search-operation",
            name: "operation",
          },
          el(
            "option",
            {
              value: "all",
              ...(filters.operation === "all" ? { selected: true } : {}),
            },
            "All operations and markings",
          ),
          ...TRUST_SEARCH_OPERATIONS.map((operation) =>
            el(
              "option",
              {
                value: operation,
                ...(filters.operation === operation ? { selected: true } : {}),
              },
              operation,
            ),
          ),
        ),
      ),
      " ",
      el("button", { type: "submit" }, "Filter"),
    ),
    el(
      "div",
      {},
      actionForm(
        TRUST_SEARCH_CLEAR_ACTION,
        {},
        el("button", { type: "submit" }, "Show all settings"),
      ),
      actionForm(
        TRUST_SEARCH_STEP_ACTION,
        { direction: "previous" },
        el("button", { type: "submit" }, "Previous match"),
      ),
      actionForm(
        TRUST_SEARCH_STEP_ACTION,
        { direction: "next" },
        el("button", { type: "submit" }, "Next match"),
      ),
    ),
    el("p", {}, activeFiltersSummary(filters)),
    el(
      "p",
      {},
      `Showing ${counts.matching} of ${counts.total} saved entries (${counts.grants} of ${counts.totalGrants} grants, ${counts.organizationMarkings} of ${counts.totalOrganizationMarkings} organization markings).`,
    ),
  ];

  if (model.message !== null) {
    body.push(el("p", model.isError ? { class: "error" } : {}, model.message));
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
          `Match ${model.selectedIndex + 1} of ${model.matchingEntries.length}`,
        ),
        el("p", {}, entryDescription(model.selectedEntry)),
        actionForm(
          TRUST_SEARCH_OPEN_REMOVAL_ACTION,
          { key: model.selectedEntry.row.key },
          el("button", { type: "submit" }, "Open removal screen"),
        ),
      ),
    );
  } else {
    body.push(
      actionForm(
        TRUST_SEARCH_OPEN_REMOVAL_ACTION,
        {},
        el("button", { type: "submit" }, "Open removal screen"),
      ),
    );
  }

  for (const section of model.groups) {
    const heading = `${section.heading} (${section.entries.length} of ${section.totalCount})`;
    const emptyText = filters.isFiltered
      ? `No matching entries in ${section.heading.toLowerCase()}.`
      : section.emptyText;
    body.push(
      el(
        "section",
        { "aria-label": heading },
        el("h2", {}, heading),
        section.entries.length === 0
          ? el("p", {}, emptyText)
          : el(
              "ul",
              {},
              ...section.entries.map((entry) =>
                renderEntryRow(entry, entry.row.key === model.selectedKey),
              ),
            ),
      ),
    );
  }

  body.push(
    el(
      "div",
      {},
      actionForm(
        TRUST_SEARCH_REFRESH_ACTION,
        {},
        el("button", { type: "submit" }, "Refresh"),
      ),
      actionForm(
        TRUST_SEARCH_CANCEL_ACTION,
        {},
        el("button", { type: "submit" }, "Close"),
      ),
    ),
  );

  return {
    title: "Search approvals and trust settings",
    body,
    announcement: model.message,
  };
}

function unreadableView(message: string | null = null): PickerView {
  return {
    title: "Search approvals and trust settings",
    body: [
      ...(message === null ? [] : [el("p", { class: "error" }, message)]),
      el(
        "p",
        { class: "error" },
        "Current settings could not be read. Refresh to try again.",
      ),
      el(
        "div",
        {},
        actionForm(
          TRUST_SEARCH_REFRESH_ACTION,
          {},
          el("button", { type: "submit" }, "Refresh"),
        ),
        actionForm(
          TRUST_SEARCH_CANCEL_ACTION,
          {},
          el("button", { type: "submit" }, "Close"),
        ),
      ),
    ],
    announcement:
      message ?? "Current settings could not be read. Refresh to try again.",
  };
}

/** Build a read-only picker screen for searching trust entries before removal review. */
export function createTrustOperationSearchScreen(
  reader: TrustStateReader,
  options: { readonly onOpenRemoval?: TrustRemovalNavigator } = {},
): PickerHandlers {
  if (
    reader === null ||
    typeof reader !== "object" ||
    typeof reader.read !== "function"
  ) {
    throw new TypeError("Trust state reader must provide read");
  }
  if (
    options.onOpenRemoval !== undefined &&
    typeof options.onOpenRemoval !== "function"
  ) {
    throw new TypeError("onOpenRemoval must be a function");
  }

  let query = "";
  let operation: TrustOperationFilter = "all";
  let selectedKey: string | null = null;
  let lastSnapshot: TrustState | null = null;

  async function safeRead(): Promise<TrustState | null> {
    try {
      const state = await reader.read();
      lastSnapshot = state;
      return state;
    } catch {
      lastSnapshot = null;
      return null;
    }
  }

  function renderFromState(
    state: TrustState,
    message: string | null = null,
    isError = false,
  ) {
    const model = buildTrustOperationSearch(state, {
      query,
      operation,
      selectedKey,
      message,
      isError,
    });
    selectedKey = model.selectedKey;
    return renderTrustOperationSearch(model);
  }

  return {
    page: async () => {
      const state = await safeRead();
      if (state === null) return renderPage(unreadableView());
      return renderPage(renderFromState(state));
    },
    script: PICKER_SCRIPT,
    style: PICKER_STYLE,
    actions: {
      [TRUST_SEARCH_APPLY_ACTION]: async (values) => {
        const state = lastSnapshot ?? (await safeRead());
        if (state === null) return renderUpdate(unreadableView());
        const rawOperation = singleValue(values, "operation");
        const nextOperation = rawOperation ?? "all";
        if (!isOperationFilter(nextOperation)) {
          return renderUpdate(
            renderFromState(
              state,
              "Choose all operations or one of search, download, load, unload.",
              true,
            ),
          );
        }
        const rawQuery = singleValue(values, "query");
        query = normalizeQuery(rawQuery ?? "");
        operation = nextOperation;
        const model = buildTrustOperationSearch(state, {
          query,
          operation,
          selectedKey,
        });
        selectedKey = model.selectedKey;
        const announcement = model.filters.isFiltered
          ? `Showing ${model.counts.matching} of ${model.counts.total} saved entries.`
          : `Showing all ${model.counts.total} saved entries.`;
        return renderUpdate(renderFromState(state, announcement));
      },
      [TRUST_SEARCH_CLEAR_ACTION]: async () => {
        const state = lastSnapshot ?? (await safeRead());
        if (state === null) return renderUpdate(unreadableView());
        query = "";
        operation = "all";
        const model = buildTrustOperationSearch(state, {
          query,
          operation,
          selectedKey,
        });
        selectedKey = model.selectedKey;
        return renderUpdate(
          renderFromState(
            state,
            `Cleared filters. Showing all ${model.counts.total} saved entries.`,
          ),
        );
      },
      [TRUST_SEARCH_SELECT_ACTION]: async (values) => {
        const key = singleValue(values, "key");
        const state = lastSnapshot ?? (await safeRead());
        if (state === null) return renderUpdate(unreadableView());
        if (key === null) {
          return renderUpdate(
            renderFromState(state, "Choose one saved entry to inspect.", true),
          );
        }
        const model = buildTrustOperationSearch(state, {
          query,
          operation,
          selectedKey,
        });
        const target = model.matchingEntries.find(
          (entry) => entry.row.key === key,
        );
        if (!target) {
          return renderUpdate(
            renderFromState(
              state,
              "That record is not in the current results. Clear filters or refresh.",
              true,
            ),
          );
        }
        selectedKey = target.row.key;
        return renderUpdate(
          renderFromState(state, `Inspecting ${cleanText(target.row.label)}.`),
        );
      },
      [TRUST_SEARCH_STEP_ACTION]: async (values) => {
        const direction = singleValue(values, "direction");
        const state = lastSnapshot ?? (await safeRead());
        if (state === null) return renderUpdate(unreadableView());
        if (direction !== "previous" && direction !== "next") {
          return renderUpdate(
            renderFromState(state, "Choose previous or next match.", true),
          );
        }
        const model = buildTrustOperationSearch(state, {
          query,
          operation,
          selectedKey,
        });
        if (model.matchingEntries.length === 0) {
          return renderUpdate(
            renderFromState(state, "No matching records to navigate.", true),
          );
        }
        if (model.selectedIndex === -1) {
          const entry =
            direction === "next"
              ? model.matchingEntries[0]!
              : model.matchingEntries[model.matchingEntries.length - 1]!;
          selectedKey = entry.row.key;
          return renderUpdate(
            renderFromState(state, `Inspecting ${cleanText(entry.row.label)}.`),
          );
        }
        const nextIndex =
          direction === "next"
            ? model.selectedIndex + 1
            : model.selectedIndex - 1;
        if (nextIndex < 0) {
          return renderUpdate(
            renderFromState(state, "Already at the first match."),
          );
        }
        if (nextIndex >= model.matchingEntries.length) {
          return renderUpdate(
            renderFromState(state, "Already at the last match."),
          );
        }
        const entry = model.matchingEntries[nextIndex]!;
        selectedKey = entry.row.key;
        return renderUpdate(
          renderFromState(
            state,
            `Inspecting ${cleanText(entry.row.label)} (${nextIndex + 1} of ${model.matchingEntries.length}).`,
          ),
        );
      },
      [TRUST_SEARCH_OPEN_REMOVAL_ACTION]: async (values) => {
        const state = lastSnapshot ?? (await safeRead());
        if (state === null) return renderUpdate(unreadableView());
        const requestedKey = singleValue(values, "key");
        const effectiveKey = requestedKey ?? selectedKey;
        if (
          effectiveKey !== null &&
          !listTrust(state).some((row) => row.key === effectiveKey)
        ) {
          return renderUpdate(
            renderFromState(
              state,
              "That record is no longer present. Refresh to update the list.",
              true,
            ),
          );
        }
        if (options.onOpenRemoval !== undefined) {
          return options.onOpenRemoval(effectiveKey);
        }
        return renderUpdate(
          renderFromState(
            state,
            "Open the existing removal screen to make changes. No changes were made here.",
          ),
        );
      },
      [TRUST_SEARCH_REFRESH_ACTION]: async () => {
        const previousKey = selectedKey;
        const state = await safeRead();
        if (state === null) return renderUpdate(unreadableView());
        if (
          previousKey !== null &&
          !listTrust(state).some((row) => row.key === previousKey)
        ) {
          selectedKey = null;
          return renderUpdate(
            renderFromState(
              state,
              "That record is no longer present. List refreshed.",
            ),
          );
        }
        return renderUpdate(renderFromState(state, "List refreshed."));
      },
      [TRUST_SEARCH_CANCEL_ACTION]: async () => ({
        title: "Search approvals and trust settings",
        main: "No changes made.",
        announcement: "No changes made.",
      }),
    },
  };
}
