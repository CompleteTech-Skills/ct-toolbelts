/** Read-only settings view over listTrust for reviewing records by saved date. */

import {
  listTrust,
  type TrustRow,
  type TrustState,
} from "../../core/src/trust-settings.ts";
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

export type TrustStateReader = {
  read(): TrustState | Promise<TrustState>;
};

export type TrustReviewMode = "oldest-first" | "newest-first" | "groups";

export type ParsedSavedAt =
  | {
      readonly status: "dated";
      readonly raw: string;
      readonly epochMs: number;
      readonly fractionNanos: number;
    }
  | {
      readonly status: "undated";
      readonly raw: string | null;
    };

export type TrustReviewDateStatus =
  "dated" | "undated" | "missing-organization";

export type TrustReviewEntry = {
  readonly row: TrustRow;
  readonly parsed: ParsedSavedAt;
  readonly dateStatus: TrustReviewDateStatus;
  readonly isMembership: boolean;
  readonly scope: string | null;
  readonly itemId: string | null;
  readonly valid: boolean | null;
  readonly operations: readonly string[];
  readonly observedCount: number | null;
};

export type TrustSavedDateReviewModel = {
  readonly mode: TrustReviewMode;
  readonly dated: readonly TrustReviewEntry[];
  readonly undated: readonly TrustReviewEntry[];
  readonly missingOrganizations: readonly TrustReviewEntry[];
  readonly groups: readonly {
    readonly group: TrustRow["group"];
    readonly heading: string;
    readonly emptyText: string;
    readonly entries: readonly TrustReviewEntry[];
  }[];
  readonly orderedEntries: readonly TrustReviewEntry[];
  readonly selectedKey: string | null;
  readonly selectedEntry: TrustReviewEntry | null;
  readonly selectedIndex: number;
  readonly message: string | null;
  readonly isError: boolean;
};

export const TRUST_REVIEW_MODE_ACTION = "trust-review-mode";
export const TRUST_REVIEW_SELECT_ACTION = "trust-review-select";
export const TRUST_REVIEW_STEP_ACTION = "trust-review-step";
export const TRUST_REVIEW_REFRESH_ACTION = "trust-review-refresh";
export const TRUST_REVIEW_CANCEL_ACTION = "trust-review-cancel";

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

const isoTimestampPattern =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|z|([+-])(\d{2}):(\d{2}))$/;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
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

function isMode(value: string | null): value is TrustReviewMode {
  return (
    value === "oldest-first" || value === "newest-first" || value === "groups"
  );
}

/** Parse only strict ISO-8601 timestamps with an explicit timezone offset. */
export function parseSavedAt(savedAt: string | null): ParsedSavedAt {
  if (typeof savedAt !== "string") {
    return { status: "undated", raw: null };
  }
  const match = isoTimestampPattern.exec(savedAt);
  if (match === null) {
    return { status: "undated", raw: savedAt };
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] === undefined ? 0 : Number(match[6]);
  const fracRaw = match[7] ?? "";
  const fractionNanos = Number(fracRaw.padEnd(9, "0"));
  const millis = Number(fracRaw.slice(0, 3).padEnd(3, "0"));

  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    return { status: "undated", raw: savedAt };
  }

  // Reject impossible calendar dates such as 2026-02-30.
  const calendarCheck = new Date(
    Date.UTC(year, month - 1, day, hour, minute, second, millis),
  );
  if (
    calendarCheck.getUTCFullYear() !== year ||
    calendarCheck.getUTCMonth() !== month - 1 ||
    calendarCheck.getUTCDate() !== day ||
    calendarCheck.getUTCHours() !== hour ||
    calendarCheck.getUTCMinutes() !== minute ||
    calendarCheck.getUTCSeconds() !== second
  ) {
    return { status: "undated", raw: savedAt };
  }

  let offsetMs = 0;
  const zone = match[8];
  if (zone !== "Z" && zone !== "z") {
    const sign = match[9] === "+" ? 1 : -1;
    const offsetHour = Number(match[10]);
    const offsetMinute = Number(match[11]);
    if (offsetHour > 23 || offsetMinute > 59) {
      return { status: "undated", raw: savedAt };
    }
    offsetMs = sign * (offsetHour * 60 + offsetMinute) * 60 * 1000;
  }

  const epochMs = calendarCheck.getTime() - offsetMs;
  if (!Number.isFinite(epochMs)) {
    return { status: "undated", raw: savedAt };
  }

  return {
    status: "dated",
    raw: savedAt,
    epochMs,
    fractionNanos,
  };
}

type RowDetails = {
  readonly isMembership: boolean;
  readonly scope: string | null;
  readonly itemId: string | null;
  readonly valid: boolean | null;
  readonly operations: readonly string[];
  readonly observedCount: number | null;
};

function readRowDetails(key: string): RowDetails {
  let parsed: unknown;
  try {
    parsed = JSON.parse(key);
  } catch {
    return {
      isMembership: false,
      scope: null,
      itemId: null,
      valid: null,
      operations: [],
      observedCount: null,
    };
  }
  if (!Array.isArray(parsed)) {
    return {
      isMembership: false,
      scope: null,
      itemId: null,
      valid: null,
      operations: [],
      observedCount: null,
    };
  }
  if (parsed.length === 3 && parsed[2] === "membership") {
    return {
      isMembership: true,
      scope: "organization",
      itemId: null,
      valid: null,
      operations: [],
      observedCount: null,
    };
  }
  if (parsed.length === 8) {
    const scope = typeof parsed[0] === "string" ? parsed[0] : null;
    const itemId = typeof parsed[2] === "string" ? parsed[2] : null;
    const valid = typeof parsed[4] === "boolean" ? parsed[4] : null;
    const operations = Array.isArray(parsed[6])
      ? parsed[6].filter((item): item is string => typeof item === "string")
      : [];
    const observedCount = Array.isArray(parsed[7]) ? parsed[7].length : null;
    return {
      isMembership: false,
      scope,
      itemId,
      valid,
      operations,
      observedCount,
    };
  }
  return {
    isMembership: false,
    scope: null,
    itemId: null,
    valid: null,
    operations: [],
    observedCount: null,
  };
}

/** Enrich one TrustRow with parsed saved date and exact identity details. */
export function classifyTrustReviewEntry(row: TrustRow): TrustReviewEntry {
  const details = readRowDetails(row.key);
  const parsed = parseSavedAt(row.savedAt);
  const dateStatus: TrustReviewDateStatus =
    parsed.status === "dated"
      ? "dated"
      : row.group === "organization" && row.savedAt === null
        ? "missing-organization"
        : "undated";
  return {
    row,
    parsed,
    dateStatus,
    isMembership: details.isMembership,
    scope: details.scope,
    itemId: details.itemId,
    valid: details.valid,
    operations: details.operations,
    observedCount: details.observedCount,
  };
}

function compareIdentity(a: TrustReviewEntry, b: TrustReviewEntry): number {
  return (
    compareText(a.row.label, b.row.label) ||
    compareText(a.row.group, b.row.group) ||
    compareText(a.scope ?? "", b.scope ?? "") ||
    compareText(a.row.scopeId, b.row.scopeId) ||
    compareText(a.row.version ?? "", b.row.version ?? "") ||
    compareText(a.row.key, b.row.key)
  );
}

function compareChronological(
  a: TrustReviewEntry,
  b: TrustReviewEntry,
  direction: "oldest-first" | "newest-first",
): number {
  if (a.parsed.status === "dated" && b.parsed.status === "dated") {
    const sign = direction === "oldest-first" ? 1 : -1;
    const msDiff = a.parsed.epochMs - b.parsed.epochMs;
    if (msDiff !== 0) return msDiff * sign;
    const fracDiff = a.parsed.fractionNanos - b.parsed.fractionNanos;
    if (fracDiff !== 0) return fracDiff * sign;
  }
  return compareIdentity(a, b);
}

/** Build a read-only chronological and grouped review model over listTrust. */
export function buildTrustSavedDateReview(
  state: TrustState,
  options: {
    readonly mode?: TrustReviewMode;
    readonly selectedKey?: string | null;
    readonly message?: string | null;
    readonly isError?: boolean;
  } = {},
): TrustSavedDateReviewModel {
  const mode: TrustReviewMode = options.mode ?? "oldest-first";
  const entries = listTrust(state).map(classifyTrustReviewEntry);

  const sortDirection: "oldest-first" | "newest-first" =
    mode === "newest-first" ? "newest-first" : "oldest-first";
  const dated = entries
    .filter((entry) => entry.dateStatus === "dated")
    .sort((a, b) => compareChronological(a, b, sortDirection));
  const undated = entries
    .filter((entry) => entry.dateStatus === "undated")
    .sort(compareIdentity);
  const missingOrganizations = entries
    .filter((entry) => entry.dateStatus === "missing-organization")
    .sort(compareIdentity);

  const groups = GROUP_ORDER.map((section) => ({
    ...section,
    entries: entries.filter((entry) => entry.row.group === section.group),
  }));

  const orderedEntries =
    mode === "groups"
      ? groups.flatMap((section) => section.entries)
      : [...dated, ...undated, ...missingOrganizations];

  const requestedKey = options.selectedKey ?? null;
  const selectedIndex =
    requestedKey === null
      ? -1
      : orderedEntries.findIndex((entry) => entry.row.key === requestedKey);
  const selectedEntry =
    selectedIndex >= 0 ? (orderedEntries[selectedIndex] ?? null) : null;

  return {
    mode,
    dated,
    undated,
    missingOrganizations,
    groups,
    orderedEntries,
    selectedKey: selectedEntry === null ? null : selectedEntry.row.key,
    selectedEntry,
    selectedIndex,
    message: options.message ?? null,
    isError: options.isError ?? false,
  };
}

function entryDateText(entry: TrustReviewEntry): string {
  if (entry.dateStatus === "missing-organization") {
    return "no saved date (marked organization)";
  }
  if (entry.parsed.status === "dated") {
    return `saved: ${cleanText(entry.parsed.raw)}`;
  }
  if (entry.parsed.raw !== null) {
    return `unrecognized saved date: ${cleanText(entry.parsed.raw)} (left undated)`;
  }
  return "undated";
}

function entrySummary(entry: TrustReviewEntry): string {
  const { row } = entry;
  const parts: string[] = [];
  parts.push(`group: ${cleanText(row.group)}`);
  if (entry.isMembership) {
    parts.push(
      `scope: organization (${cleanText(row.scopeId)})`,
      `membership: ${cleanText(row.membership ?? "unchecked")}`,
    );
  } else {
    if (entry.scope !== null) {
      parts.push(
        `scope: ${cleanText(entry.scope)} (${cleanText(row.scopeId)})`,
      );
    } else {
      parts.push(`scopeId: ${cleanText(row.scopeId)}`);
    }
    if (row.setting !== null) parts.push(`setting: ${cleanText(row.setting)}`);
    if (row.version !== null) parts.push(`version: ${cleanText(row.version)}`);
    if (entry.operations.length > 0) {
      parts.push(`operations: ${entry.operations.map(cleanText).join(", ")}`);
    }
    if (entry.itemId !== null && entry.itemId !== row.scopeId) {
      parts.push(`item: ${cleanText(entry.itemId)}`);
    }
    if (entry.observedCount !== null && entry.observedCount > 0) {
      parts.push(`observed versions: ${entry.observedCount}`);
    }
    if (entry.valid === false) parts.push("invalid");
  }
  parts.push(entryDateText(entry));
  parts.push(`key: ${cleanText(row.key)}`);
  return parts.join(" · ");
}

function entryDescription(entry: TrustReviewEntry): string {
  return `${cleanText(entry.row.label)} — ${entrySummary(entry)}`;
}

function renderEntryRow(
  entry: TrustReviewEntry,
  isSelected: boolean,
): ViewNode {
  const description = entryDescription(entry);
  return el(
    "li",
    {},
    actionForm(
      TRUST_REVIEW_SELECT_ACTION,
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

function renderSection(
  heading: string,
  emptyText: string,
  entries: readonly TrustReviewEntry[],
  selectedKey: string | null,
): ViewNode {
  return el(
    "section",
    { "aria-label": heading },
    el("h2", {}, heading),
    entries.length === 0
      ? el("p", {}, emptyText)
      : el(
          "ul",
          {},
          ...entries.map((entry) =>
            renderEntryRow(entry, entry.row.key === selectedKey),
          ),
        ),
  );
}

/** Render the read-only saved-date review view from a built model. */
export function renderTrustSavedDateReview(
  model: TrustSavedDateReviewModel,
): PickerView {
  const modeLabel =
    model.mode === "oldest-first"
      ? "Oldest first"
      : model.mode === "newest-first"
        ? "Newest first"
        : "Existing groups";

  const body: ViewNode[] = [
    el(
      "p",
      {},
      "Read-only review of saved approvals, trusted providers, trusted sources, and marked organizations. No settings are changed and no approvals expire here.",
    ),
    el("p", {}, `Current order: ${modeLabel}.`),
    el(
      "div",
      {},
      actionForm(
        TRUST_REVIEW_MODE_ACTION,
        { mode: "oldest-first" },
        el("button", { type: "submit" }, "By saved date (oldest-first)"),
      ),
      actionForm(
        TRUST_REVIEW_MODE_ACTION,
        { mode: "newest-first" },
        el("button", { type: "submit" }, "By saved date (newest-first)"),
      ),
      actionForm(
        TRUST_REVIEW_MODE_ACTION,
        { mode: "groups" },
        el("button", { type: "submit" }, "Return to existing groups"),
      ),
    ),
    el(
      "div",
      {},
      actionForm(
        TRUST_REVIEW_STEP_ACTION,
        { direction: "previous" },
        el("button", { type: "submit" }, "Previous record"),
      ),
      actionForm(
        TRUST_REVIEW_STEP_ACTION,
        { direction: "next" },
        el("button", { type: "submit" }, "Next record"),
      ),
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
          `Position ${model.selectedIndex + 1} of ${model.orderedEntries.length}`,
        ),
        el("p", {}, entryDescription(model.selectedEntry)),
      ),
    );
  }

  if (model.mode === "groups") {
    for (const section of model.groups) {
      body.push(
        renderSection(
          section.heading,
          section.emptyText,
          section.entries,
          model.selectedKey,
        ),
      );
    }
  } else {
    body.push(
      renderSection(
        model.mode === "oldest-first"
          ? "By saved date (oldest-first)"
          : "By saved date (newest-first)",
        "No dated saved entries.",
        model.dated,
        model.selectedKey,
      ),
      renderSection(
        "Undated records",
        "No undated records.",
        model.undated,
        model.selectedKey,
      ),
      renderSection(
        "Organizations without a saved date",
        "No marked organizations without a saved date.",
        model.missingOrganizations,
        model.selectedKey,
      ),
    );
  }

  body.push(
    el(
      "div",
      {},
      actionForm(
        TRUST_REVIEW_REFRESH_ACTION,
        {},
        el("button", { type: "submit" }, "Refresh"),
      ),
      actionForm(
        TRUST_REVIEW_CANCEL_ACTION,
        {},
        el("button", { type: "submit" }, "Close"),
      ),
    ),
  );

  return {
    title: "Review approvals by saved date",
    body,
    announcement: model.message,
  };
}

function unreadableView(message: string | null = null): PickerView {
  return {
    title: "Review approvals by saved date",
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
          TRUST_REVIEW_REFRESH_ACTION,
          {},
          el("button", { type: "submit" }, "Refresh"),
        ),
        actionForm(
          TRUST_REVIEW_CANCEL_ACTION,
          {},
          el("button", { type: "submit" }, "Close"),
        ),
      ),
    ],
    announcement:
      message ?? "Current settings could not be read. Refresh to try again.",
  };
}

/** Build a read-only picker screen over listTrust with saved-date navigation. */
export function createTrustSavedDateReviewScreen(
  reader: TrustStateReader,
): PickerHandlers {
  if (
    reader === null ||
    typeof reader !== "object" ||
    typeof reader.read !== "function"
  ) {
    throw new TypeError("Trust state reader must provide read");
  }

  let mode: TrustReviewMode = "oldest-first";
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
    const model = buildTrustSavedDateReview(state, {
      mode,
      selectedKey,
      message,
      isError,
    });
    selectedKey = model.selectedKey;
    return renderTrustSavedDateReview(model);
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
      [TRUST_REVIEW_MODE_ACTION]: async (values) => {
        const nextMode = singleValue(values, "mode");
        const state = lastSnapshot ?? (await safeRead());
        if (state === null) return renderUpdate(unreadableView());
        if (!isMode(nextMode)) {
          return renderUpdate(
            renderFromState(
              state,
              "Choose oldest-first, newest-first, or existing groups.",
              true,
            ),
          );
        }
        mode = nextMode;
        const announcement =
          mode === "groups"
            ? "Showing existing groups."
            : `Showing records by saved date (${mode}).`;
        return renderUpdate(renderFromState(state, announcement));
      },
      [TRUST_REVIEW_SELECT_ACTION]: async (values) => {
        const key = singleValue(values, "key");
        const state = lastSnapshot ?? (await safeRead());
        if (state === null) return renderUpdate(unreadableView());
        if (key === null) {
          return renderUpdate(
            renderFromState(state, "Choose one saved entry to inspect.", true),
          );
        }
        const model = buildTrustSavedDateReview(state, { mode, selectedKey });
        const target = model.orderedEntries.find(
          (entry) => entry.row.key === key,
        );
        if (!target) {
          return renderUpdate(
            renderFromState(
              state,
              "That record is no longer present. Refresh to update the list.",
              true,
            ),
          );
        }
        selectedKey = target.row.key;
        return renderUpdate(
          renderFromState(state, `Inspecting ${cleanText(target.row.label)}.`),
        );
      },
      [TRUST_REVIEW_STEP_ACTION]: async (values) => {
        const direction = singleValue(values, "direction");
        const state = lastSnapshot ?? (await safeRead());
        if (state === null) return renderUpdate(unreadableView());
        if (direction !== "previous" && direction !== "next") {
          return renderUpdate(
            renderFromState(state, "Choose previous or next record.", true),
          );
        }
        const model = buildTrustSavedDateReview(state, { mode, selectedKey });
        if (model.orderedEntries.length === 0) {
          return renderUpdate(
            renderFromState(state, "No records to navigate.", true),
          );
        }
        if (model.selectedIndex === -1) {
          const entry =
            direction === "next"
              ? model.orderedEntries[0]!
              : model.orderedEntries[model.orderedEntries.length - 1]!;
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
            renderFromState(state, "Already at the first record."),
          );
        }
        if (nextIndex >= model.orderedEntries.length) {
          return renderUpdate(
            renderFromState(state, "Already at the last record."),
          );
        }
        const entry = model.orderedEntries[nextIndex]!;
        selectedKey = entry.row.key;
        return renderUpdate(
          renderFromState(
            state,
            `Inspecting ${cleanText(entry.row.label)} (${nextIndex + 1} of ${model.orderedEntries.length}).`,
          ),
        );
      },
      [TRUST_REVIEW_REFRESH_ACTION]: async () => {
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
              "The selected record is no longer present after refresh. List updated.",
              true,
            ),
          );
        }
        return renderUpdate(renderFromState(state, "List refreshed."));
      },
      [TRUST_REVIEW_CANCEL_ACTION]: async () => ({
        title: "Review approvals by saved date",
        main: "No changes made.",
        announcement: "No changes made.",
      }),
    },
  };
}
