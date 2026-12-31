/** Read-only operation filtering for the saved-date trust review. */

import type { TrustState } from "../../core/src/trust-settings.ts";
import {
  buildTrustSavedDateReview,
  type TrustReviewEntry,
  type TrustReviewMode,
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

export const TRUST_DATE_REVIEW_OPERATIONS = [
  "search",
  "download",
  "load",
  "unload",
] as const;
export type TrustDateReviewOperation =
  (typeof TRUST_DATE_REVIEW_OPERATIONS)[number];
export type TrustDateReviewOperationFilter = "all" | TrustDateReviewOperation;

export type TrustDateOperationFilterModel = {
  readonly mode: TrustReviewMode;
  readonly operation: TrustDateReviewOperationFilter;
  readonly entries: readonly TrustReviewEntry[];
  readonly membershipEntries: readonly TrustReviewEntry[];
  readonly selectedKey: string | null;
  readonly selectedEntry: TrustReviewEntry | null;
  readonly selectedIndex: number;
};

export type TrustDateReviewStateReader = {
  read(): TrustState | Promise<TrustState>;
};

export const TRUST_DATE_OPERATION_APPLY_ACTION = "trust-date-operation-apply";
export const TRUST_DATE_OPERATION_SELECT_ACTION = "trust-date-operation-select";
export const TRUST_DATE_OPERATION_REFRESH_ACTION =
  "trust-date-operation-refresh";
export const TRUST_DATE_OPERATION_CANCEL_ACTION = "trust-date-operation-cancel";

function singleValue(values: ActionValues, key: string): string | null {
  if (values === null || typeof values !== "object" || Array.isArray(values))
    return null;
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

/** Filter the dated review rows without changing or rebuilding their source identities. */
export function buildTrustReviewDateOperationFilter(
  state: TrustState,
  options: {
    readonly operation?: TrustDateReviewOperationFilter;
    readonly mode?: TrustReviewMode;
    readonly selectedKey?: string | null;
  } = {},
): TrustDateOperationFilterModel {
  const operation = options.operation ?? "all";
  const base = buildTrustSavedDateReview(state, {
    mode: options.mode ?? "oldest-first",
  });
  const chronological = [...base.dated, ...base.undated];
  const entries = chronological.filter(
    (entry) => operation === "all" || entry.operations.includes(operation),
  );
  const membershipEntries = base.missingOrganizations;
  const selectableEntries = [...entries, ...membershipEntries];
  const requestedKey = options.selectedKey ?? null;
  const selectedIndex =
    requestedKey === null
      ? -1
      : selectableEntries.findIndex((entry) => entry.row.key === requestedKey);
  const selectedEntry =
    selectedIndex < 0 ? null : (selectableEntries[selectedIndex] ?? null);
  return {
    mode: options.mode ?? "oldest-first",
    operation,
    entries,
    membershipEntries,
    selectedKey: selectedEntry?.row.key ?? null,
    selectedEntry,
    selectedIndex,
  };
}

function describe(entry: TrustReviewEntry): string {
  const row = entry.row;
  const date =
    entry.parsed.status === "dated"
      ? `saved: ${entry.parsed.raw}`
      : entry.parsed.raw === null
        ? "undated"
        : `unrecognized saved date: ${entry.parsed.raw} (left undated)`;
  const scope =
    entry.scope === null ? row.scopeId : `${entry.scope} (${row.scopeId})`;
  const operations =
    entry.operations.length === 0
      ? "no explicit operations"
      : entry.operations.join(", ");
  return `${row.label} — scope: ${scope} · operations: ${operations} · ${date} · key: ${row.key}`;
}

function entryNode(
  entry: TrustReviewEntry,
  selectedKey: string | null,
): ViewNode {
  const text = describe(entry);
  return el(
    "li",
    {},
    actionForm(
      TRUST_DATE_OPERATION_SELECT_ACTION,
      { key: entry.row.key },
      el(
        "span",
        {},
        entry.row.key === selectedKey ? `[Selected] ${text}` : text,
      ),
      " ",
      el(
        "button",
        { type: "submit", "aria-label": `Inspect ${text}` },
        entry.row.key === selectedKey ? "Selected" : "Inspect",
      ),
    ),
  );
}

/** Render the operation-filtered chronological review. */
export function renderTrustReviewDateOperationFilter(
  model: TrustDateOperationFilterModel,
): PickerView {
  const body: ViewNode[] = [
    el(
      "p",
      {},
      "Read-only filter for saved approvals and trust settings. Filtering does not change settings.",
    ),
    el("p", {}, `Active operation filter: ${model.operation}.`),
    actionForm(
      TRUST_DATE_OPERATION_APPLY_ACTION,
      { operation: "all" },
      el("button", { type: "submit" }, "Show all operations"),
    ),
    ...TRUST_DATE_REVIEW_OPERATIONS.map((operation) =>
      actionForm(
        TRUST_DATE_OPERATION_APPLY_ACTION,
        { operation },
        el("button", { type: "submit" }, `Show ${operation}`),
      ),
    ),
  ];
  if (model.selectedEntry !== null) {
    body.push(
      el(
        "section",
        { "aria-label": "Selected record" },
        el("h2", {}, "Selected record"),
        el(
          "p",
          {},
          `Position ${model.selectedIndex + 1} of ${model.entries.length + model.membershipEntries.length}`,
        ),
        el("p", {}, describe(model.selectedEntry)),
      ),
    );
  }
  body.push(
    el(
      "section",
      { "aria-label": "Chronological saved-date results" },
      el("h2", {}, "Chronological saved-date results"),
      model.entries.length === 0
        ? el("p", {}, "No saved entries match this operation.")
        : el(
            "ul",
            {},
            ...model.entries.map((entry) =>
              entryNode(entry, model.selectedKey),
            ),
          ),
    ),
  );
  body.push(
    el(
      "section",
      { "aria-label": "Membership records without dates" },
      el("h2", {}, "Membership records without dates"),
      el(
        "p",
        {},
        "Organization membership records have no saved approval date, so they cannot be ordered with dated approvals. They have no operation to match in this filter.",
      ),
      model.membershipEntries.length === 0
        ? el("p", {}, "No organization membership records.")
        : el(
            "ul",
            {},
            ...model.membershipEntries.map((entry) =>
              entryNode(entry, model.selectedKey),
            ),
          ),
    ),
  );
  body.push(
    actionForm(
      TRUST_DATE_OPERATION_REFRESH_ACTION,
      {},
      el("button", { type: "submit" }, "Refresh"),
    ),
  );
  body.push(
    actionForm(
      TRUST_DATE_OPERATION_CANCEL_ACTION,
      {},
      el("button", { type: "submit" }, "Close"),
    ),
  );
  return {
    title: "Review saved settings by date and operation",
    body,
    announcement: null,
  };
}

/** Create a read-only screen; refresh deliberately clears the active filter. */
export function createTrustReviewDateOperationFilterScreen(
  reader: TrustDateReviewStateReader,
): PickerHandlers {
  if (
    reader === null ||
    typeof reader !== "object" ||
    typeof reader.read !== "function"
  ) {
    throw new TypeError("Trust state reader must provide read");
  }
  let operation: TrustDateReviewOperationFilter = "all";
  let selectedKey: string | null = null;
  let snapshot: TrustState | null = null;

  async function read(): Promise<TrustState | null> {
    try {
      snapshot = await reader.read();
      return snapshot;
    } catch {
      snapshot = null;
      return null;
    }
  }
  function render(state: TrustState): PickerView {
    const model = buildTrustReviewDateOperationFilter(state, {
      operation,
      selectedKey,
    });
    selectedKey = model.selectedKey;
    return renderTrustReviewDateOperationFilter(model);
  }
  function unavailable(): PickerView {
    return {
      title: "Review saved settings by date and operation",
      body: [
        el(
          "p",
          { class: "error" },
          "Current settings could not be read. Refresh to try again.",
        ),
        actionForm(
          TRUST_DATE_OPERATION_REFRESH_ACTION,
          {},
          el("button", { type: "submit" }, "Refresh"),
        ),
        actionForm(
          TRUST_DATE_OPERATION_CANCEL_ACTION,
          {},
          el("button", { type: "submit" }, "Close"),
        ),
      ],
      announcement: "Current settings could not be read. Refresh to try again.",
    };
  }

  return {
    page: async () => {
      const state = await read();
      return state === null
        ? renderPage(unavailable())
        : renderPage(render(state));
    },
    script: PICKER_SCRIPT,
    style: PICKER_STYLE,
    actions: {
      [TRUST_DATE_OPERATION_APPLY_ACTION]: async (values) => {
        const state = snapshot ?? (await read());
        if (state === null) return renderUpdate(unavailable());
        const requested = singleValue(values, "operation");
        if (!isOperation(requested)) return renderUpdate(render(state));
        operation = requested;
        return renderUpdate(render(state));
      },
      [TRUST_DATE_OPERATION_SELECT_ACTION]: async (values) => {
        const state = snapshot ?? (await read());
        if (state === null) return renderUpdate(unavailable());
        const key = singleValue(values, "key");
        const model = buildTrustReviewDateOperationFilter(state, { operation });
        const entry = [...model.entries, ...model.membershipEntries].find(
          (candidate) => candidate.row.key === key,
        );
        if (entry !== undefined) selectedKey = entry.row.key;
        return renderUpdate(render(state));
      },
      [TRUST_DATE_OPERATION_REFRESH_ACTION]: async () => {
        const state = await read();
        if (state === null) return renderUpdate(unavailable());
        operation = "all";
        return renderUpdate(render(state));
      },
      [TRUST_DATE_OPERATION_CANCEL_ACTION]: async () => ({
        title: "Review saved settings by date and operation",
        main: "No changes made.",
        announcement: "No changes made.",
      }),
    },
  };
}
