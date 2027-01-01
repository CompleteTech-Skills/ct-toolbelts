/** Settings page over listTrust and removeTrust for reviewing and removing permissions. */

import {
  listTrust,
  removeTrust,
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
import { previewTrustRemovalObservedVersionImpact } from "./trust-removal-observed-version-impact.ts";
import {
  trustRemovalDetailsView,
  TRUST_INSPECT_CANCEL_ACTION,
} from "./trust-removal-details.ts";
export { TRUST_INSPECT_CANCEL_ACTION } from "./trust-removal-details.ts";

export type TrustSettingsStore = {
  read(): Promise<TrustState>;
  update(change: (current: TrustState) => TrustState): Promise<TrustState>;
};

export const TRUST_REMOVE_ACTION = "trust-remove";
export const TRUST_INSPECT_ACTION = "trust-inspect";
export const TRUST_REFRESH_ACTION = "trust-refresh";
export const TRUST_CANCEL_ACTION = "trust-cancel";

const REFRESH_SUCCESS = "List refreshed.";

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

type RowDetails = {
  readonly isMembership: boolean;
  readonly scope: string | null;
  readonly itemId: string | null;
  readonly valid: boolean | null;
  readonly operations: readonly string[];
  readonly observedVersions:
    | readonly {
        readonly itemId: string;
        readonly version: string;
      }[]
    | null;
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
      observedVersions: null,
    };
  }
  if (!Array.isArray(parsed)) {
    return {
      isMembership: false,
      scope: null,
      itemId: null,
      valid: null,
      operations: [],
      observedVersions: null,
    };
  }
  if (parsed.length === 3 && parsed[2] === "membership") {
    return {
      isMembership: true,
      scope: "organization",
      itemId: null,
      valid: null,
      operations: [],
      observedVersions: null,
    };
  }
  if (parsed.length === 8) {
    const scope = typeof parsed[0] === "string" ? parsed[0] : null;
    const itemId = typeof parsed[2] === "string" ? parsed[2] : null;
    const valid = typeof parsed[4] === "boolean" ? parsed[4] : null;
    const operations = Array.isArray(parsed[6])
      ? parsed[6].filter((item): item is string => typeof item === "string")
      : [];
    const observedVersions = Array.isArray(parsed[7])
      ? parsed[7]
          .filter(
            (entry): entry is [string, string] =>
              Array.isArray(entry) &&
              entry.length === 2 &&
              typeof entry[0] === "string" &&
              typeof entry[1] === "string",
          )
          .map(([itemId, version]) => ({ itemId, version }))
      : null;
    return {
      isMembership: false,
      scope,
      itemId,
      valid,
      operations,
      observedVersions,
    };
  }
  return {
    isMembership: false,
    scope: null,
    itemId: null,
    valid: null,
    operations: [],
    observedVersions: null,
  };
}

function rowSummary(row: TrustRow): string {
  const details = readRowDetails(row.key);
  const parts: string[] = [];
  if (details.isMembership) {
    parts.push(
      `marked organization (${cleanText(row.membership ?? "unchecked")})`,
    );
    parts.push(
      "removing unmarks the organization and removes its saved grants",
    );
  } else {
    if (details.scope !== null)
      parts.push(
        `scope: ${cleanText(details.scope)} (${cleanText(row.scopeId)})`,
      );
    if (row.setting !== null) parts.push(`setting: ${cleanText(row.setting)}`);
    if (row.version !== null) parts.push(`version: ${cleanText(row.version)}`);
    if (details.operations.length > 0) {
      parts.push(`operations: ${details.operations.map(cleanText).join(", ")}`);
    }
    if (details.itemId !== null && details.itemId !== row.scopeId) {
      parts.push(`item: ${cleanText(details.itemId)}`);
    }
    if (details.observedVersions !== null) {
      parts.push(`observed versions: ${details.observedVersions.length}`);
    }
    if (details.valid === false) parts.push("invalid");
    if (row.savedAt !== null) parts.push(`saved: ${cleanText(row.savedAt)}`);
  }
  return parts.join(" · ");
}

function rowLabel(row: TrustRow): string {
  const summary = rowSummary(row);
  const label = cleanText(row.label);
  return summary === "" ? label : `${label} — ${summary}`;
}

function renderRow(row: TrustRow): ViewNode {
  const description = rowLabel(row);
  const observedVersions = readRowDetails(row.key).observedVersions;
  return el(
    "li",
    {},
    actionForm(
      TRUST_REMOVE_ACTION,
      { key: row.key },
      el("span", {}, description),
      observedVersions === null
        ? ""
        : el(
            "div",
            {
              role: "group",
              "aria-label": `Observed item versions (${observedVersions.length})`,
            },
            el("p", {}, `Observed item versions (${observedVersions.length}):`),
            observedVersions.length === 0
              ? el("p", {}, "No item versions were observed.")
              : el(
                  "ul",
                  {},
                  ...observedVersions.map(({ itemId, version }) =>
                    el(
                      "li",
                      {},
                      `${cleanText(itemId)} — version: ${cleanText(version)}`,
                    ),
                  ),
                ),
          ),
      " ",
      el(
        "button",
        {
          type: "submit",
          "aria-label": `Remove ${description}`,
        },
        "Remove",
      ),
      observedVersions === null
        ? ""
        : actionForm(
            TRUST_INSPECT_ACTION,
            { key: row.key },
            el(
              "button",
              {
                type: "submit",
                "aria-label": `Inspect version impact for ${description}`,
              },
              "Inspect version impact",
            ),
          ),
    ),
  );
}

export function trustRemovalView(
  rows: readonly TrustRow[] | null,
  message: string | null = null,
  isError = false,
): PickerView {
  const body: ViewNode[] = [
    el(
      "p",
      {},
      "Review saved approvals, trusted providers, trusted sources, and marked organizations. Removing an entry takes effect on the next load.",
    ),
  ];

  if (message !== null) {
    const pageMessage =
      message === REFRESH_SUCCESS && rows?.length === 0
        ? `${message} No saved entries.`
        : message;
    body.push(el("p", isError ? { class: "error" } : {}, pageMessage));
  }

  if (rows === null) {
    if (message === null) {
      body.push(
        el(
          "p",
          { class: "error" },
          "Current settings could not be read. Refresh to try again.",
        ),
      );
    }
  } else {
    for (const section of GROUP_ORDER) {
      const groupRows = rows.filter((row) => row.group === section.group);
      body.push(
        el(
          "section",
          { "aria-label": section.heading },
          el("h2", {}, section.heading),
          groupRows.length === 0
            ? el("p", {}, section.emptyText)
            : el("ul", {}, ...groupRows.map(renderRow)),
        ),
      );
    }
  }

  body.push(
    el(
      "div",
      {},
      actionForm(
        TRUST_REFRESH_ACTION,
        {},
        el("button", { type: "submit" }, "Refresh"),
      ),
      actionForm(
        TRUST_CANCEL_ACTION,
        {},
        el("button", { type: "submit" }, "Cancel"),
      ),
    ),
  );

  return {
    title: "Review approvals and trust",
    body,
    announcement: message,
  };
}

/**
 * Build a user-only settings screen over listTrust and removeTrust.
 * The live region announces "List refreshed." on every successful refresh.
 * When all groups are empty, only the page paragraph adds "No saved entries."
 */
export function createTrustRemovalScreen(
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

  async function safeReadRows(): Promise<TrustRow[] | null> {
    try {
      return listTrust(await store.read());
    } catch {
      return null;
    }
  }

  async function renderCurrent(
    message: string | null = null,
    isError = false,
    readFailureMessage?: string,
  ) {
    const rows = await safeReadRows();
    const visibleMessage =
      rows === null
        ? (readFailureMessage ??
          (message === null
            ? "Current settings could not be read. Refresh to try again."
            : `${message}\n\nCurrent settings could not be read. Refresh to try again.`))
        : message;
    return renderUpdate(
      trustRemovalView(rows, visibleMessage, rows === null || isError),
    );
  }

  return {
    page: async () => renderPage(trustRemovalView(await safeReadRows())),
    script: PICKER_SCRIPT,
    style: PICKER_STYLE,
    actions: {
      [TRUST_REMOVE_ACTION]: async (values) => {
        const key = singleValue(values, "key");
        if (key === null) {
          return renderCurrent("Choose one saved entry to remove.", true);
        }

        let removedRow: TrustRow | null = null;
        try {
          const nextState = await store.update((current) => {
            const target = listTrust(current).find(
              (entry) => entry.key === key,
            );
            if (!target) throw new MissingTrustRowError();
            const result = removeTrust(current, key, "user");
            if (result.status === "not-found") {
              throw new MissingTrustRowError();
            }
            if (result.status === "refused") {
              throw new RefusedTrustRemovalError();
            }
            removedRow = target;
            return result.state;
          });
          const message =
            removedRow === null
              ? "Removed saved entry. Takes effect on the next load."
              : `Removed ${rowLabel(removedRow)}. Takes effect on the next load.`;
          return renderUpdate(trustRemovalView(listTrust(nextState), message));
        } catch (error) {
          if (error instanceof MissingTrustRowError) {
            return renderCurrent(
              "That entry is no longer present. The list has been refreshed.",
              true,
              "That entry is no longer present, but current settings could not be read. Refresh to try again.",
            );
          }
          if (error instanceof RefusedTrustRemovalError) {
            return renderCurrent(
              "That entry could not be removed. No changes were saved.",
              true,
            );
          }
          return renderCurrent(
            "Could not save the change. No changes were saved.",
            true,
          );
        }
      },
      [TRUST_INSPECT_ACTION]: async (values) => {
        const key = singleValue(values, "key");
        if (key === null) {
          return renderCurrent("Choose one saved entry to inspect.", true);
        }
        try {
          const freshSnapshot = await store.read();
          const preview = previewTrustRemovalObservedVersionImpact(
            freshSnapshot,
            key,
          );
          if (preview.status === "stale") {
            return renderCurrent(
              "That entry is no longer present. The list has been refreshed.",
              true,
            );
          }
          return renderUpdate(trustRemovalDetailsView(preview, key));
        } catch {
          return renderCurrent(
            "Current settings could not be read. Refresh to try again.",
            true,
          );
        }
      },
      [TRUST_INSPECT_CANCEL_ACTION]: async () =>
        renderCurrent("No changes made."),
      [TRUST_REFRESH_ACTION]: async () =>
        renderCurrent(
          REFRESH_SUCCESS,
          false,
          "The list could not be refreshed because current settings could not be read. Refresh to try again.",
        ),
      [TRUST_CANCEL_ACTION]: async () => ({
        title: "Review approvals and trust",
        main: "No changes made.",
        announcement: "No changes made.",
      }),
    },
  };
}
