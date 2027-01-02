/** Read-only directory of saved trust rows by exact scope and subject. */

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
  type PickerUpdate,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import type { PickerHandlers } from "./picker-server.ts";

export type TrustSettingsScopeReader = {
  read(): TrustState | Promise<TrustState>;
};

export type TrustSettingsRemovalNavigator = (
  selectedKey: string,
) => PickerUpdate | Promise<PickerUpdate>;

export type TrustSettingsScopeRecord = {
  readonly row: TrustRow;
  readonly operations: readonly string[];
};

export type TrustSettingsScopeSubject = {
  readonly group: TrustRow["group"];
  readonly scope: string;
  readonly subjectId: string;
  readonly label: string;
  readonly count: number;
  readonly records: readonly TrustSettingsScopeRecord[];
};

export type TrustSettingsScopeDirectoryModel = {
  readonly subjects: readonly TrustSettingsScopeSubject[];
  readonly totalRecords: number;
  readonly message: string | null;
  readonly isError: boolean;
};

export const TRUST_SCOPE_DIRECTORY_OPEN_ACTION = "trust-scope-directory-open";
export const TRUST_SCOPE_DIRECTORY_REFRESH_ACTION =
  "trust-scope-directory-refresh";

const groupOrder: Readonly<Record<TrustRow["group"], number>> = {
  approval: 0,
  provider: 1,
  source: 2,
  organization: 3,
};

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function rowScope(row: TrustRow): string {
  if (row.group === "organization") return "organization";
  try {
    const key: unknown = JSON.parse(row.key);
    if (Array.isArray(key) && typeof key[0] === "string") return key[0];
  } catch {
    // listTrust owns row keys; keep malformed data visible under the group name.
  }
  return row.group;
}

function rowOperations(row: TrustRow): readonly string[] {
  try {
    const key: unknown = JSON.parse(row.key);
    if (Array.isArray(key) && key.length === 8 && Array.isArray(key[6])) {
      return key[6]
        .filter(
          (operation): operation is string => typeof operation === "string",
        )
        .sort(compareText);
    }
  } catch {
    // The row remains reachable even if optional display details are unavailable.
  }
  return [];
}

/** Build subjects using exact scope plus subject ID, counting each listTrust row once. */
export function buildTrustSettingsScopeDirectory(
  state: TrustState,
  options: {
    readonly message?: string | null;
    readonly isError?: boolean;
  } = {},
): TrustSettingsScopeDirectoryModel {
  const grouped = new Map<
    string,
    {
      group: TrustRow["group"];
      scope: string;
      subjectId: string;
      label: string;
      records: TrustSettingsScopeRecord[];
    }
  >();
  const rows = listTrust(state);
  for (const row of rows) {
    const scope = rowScope(row);
    const subjectId = row.scopeId;
    const key = JSON.stringify([scope, subjectId]);
    let subject = grouped.get(key);
    if (subject === undefined) {
      subject = {
        group: row.group,
        scope,
        subjectId,
        label: row.label,
        records: [],
      };
      grouped.set(key, subject);
    }
    subject.records.push({ row, operations: rowOperations(row) });
  }
  const subjects = [...grouped.values()]
    .map((subject) => ({ ...subject, count: subject.records.length }))
    .sort(
      (a, b) =>
        groupOrder[a.group] - groupOrder[b.group] ||
        compareText(a.scope, b.scope) ||
        compareText(a.subjectId, b.subjectId) ||
        compareText(a.label, b.label),
    );
  return {
    subjects,
    totalRecords: rows.length,
    message: options.message ?? null,
    isError: options.isError ?? false,
  };
}

function singleValue(values: ActionValues, key: string): string | null {
  if (values === null || typeof values !== "object" || Array.isArray(values))
    return null;
  if (!Object.hasOwn(values, key)) return null;
  const entry = values[key];
  return Array.isArray(entry) &&
    entry.length === 1 &&
    typeof entry[0] === "string"
    ? entry[0]
    : null;
}

function recordDescription(record: TrustSettingsScopeRecord): string {
  const { row, operations } = record;
  const parts = [
    `scope: ${cleanText(rowScope(row))} (${cleanText(row.scopeId)})`,
  ];
  if (row.setting !== null) parts.push(`setting: ${cleanText(row.setting)}`);
  if (row.version !== null) parts.push(`version: ${cleanText(row.version)}`);
  if (row.membership !== null)
    parts.push(
      `organization marking (${cleanText(row.membership ?? "unchecked")})`,
    );
  else
    parts.push(
      operations.length > 0
        ? `operations: ${operations.map(cleanText).join(", ")}`
        : "no explicit operations",
    );
  return parts.join(" · ");
}

/** Render a keyboard-readable directory with one route per existing removal row. */
export function renderTrustSettingsScopeDirectory(
  model: TrustSettingsScopeDirectoryModel,
): PickerView {
  const body: ViewNode[] = [
    el(
      "p",
      {},
      "Saved entries grouped by exact scope and subject. Open a record to review it in the existing removal screen.",
    ),
  ];
  if (model.message !== null)
    body.push(el("p", model.isError ? { class: "error" } : {}, model.message));
  if (model.subjects.length === 0) {
    body.push(el("p", {}, "No saved entries."));
  } else {
    body.push(
      el(
        "p",
        {},
        `${model.totalRecords} separate records across ${model.subjects.length} subjects.`,
      ),
    );
    for (const subject of model.subjects) {
      body.push(
        el(
          "section",
          {
            "aria-label": `${cleanText(subject.scope)} ${cleanText(subject.subjectId)}`,
          },
          el(
            "h2",
            {},
            `${cleanText(subject.label)} — ${cleanText(subject.scope)}: ${cleanText(subject.subjectId)} (${subject.count} separate ${subject.count === 1 ? "record" : "records"})`,
          ),
          el(
            "ul",
            {},
            ...subject.records.map((record) =>
              el(
                "li",
                {},
                actionForm(
                  TRUST_SCOPE_DIRECTORY_OPEN_ACTION,
                  { key: record.row.key },
                  el(
                    "button",
                    {
                      type: "submit",
                      "aria-label": `Review ${cleanText(subject.label)}: ${recordDescription(record)}`,
                    },
                    recordDescription(record),
                  ),
                ),
              ),
            ),
          ),
        ),
      );
    }
  }
  body.push(
    actionForm(
      TRUST_SCOPE_DIRECTORY_REFRESH_ACTION,
      {},
      el("button", { type: "submit" }, "Refresh"),
    ),
  );
  return {
    title: "Trust settings directory",
    body,
    announcement: model.message,
  };
}

function unreadableView(): PickerView {
  return {
    title: "Trust settings directory",
    body: [
      el(
        "p",
        { class: "error" },
        "Current settings could not be read. Refresh to try again.",
      ),
      actionForm(
        TRUST_SCOPE_DIRECTORY_REFRESH_ACTION,
        {},
        el("button", { type: "submit" }, "Refresh"),
      ),
    ],
    announcement: "Current settings could not be read. Refresh to try again.",
  };
}

/** Build a read-only directory that opens individual rows in the existing removal review. */
export function createTrustSettingsScopeDirectoryScreen(
  reader: TrustSettingsScopeReader,
  options: { readonly onOpenRemoval?: TrustSettingsRemovalNavigator } = {},
): PickerHandlers {
  if (
    reader === null ||
    typeof reader !== "object" ||
    typeof reader.read !== "function"
  )
    throw new TypeError("Trust state reader must provide read");
  if (
    options.onOpenRemoval !== undefined &&
    typeof options.onOpenRemoval !== "function"
  )
    throw new TypeError("onOpenRemoval must be a function");
  let snapshot: TrustState | null = null;

  async function safeRead(): Promise<TrustState | null> {
    try {
      snapshot = await reader.read();
      return snapshot;
    } catch {
      snapshot = null;
      return null;
    }
  }

  return {
    page: async () => {
      const state = await safeRead();
      return renderPage(
        state === null
          ? unreadableView()
          : renderTrustSettingsScopeDirectory(
              buildTrustSettingsScopeDirectory(state),
            ),
      );
    },
    script: PICKER_SCRIPT,
    style: PICKER_STYLE,
    actions: {
      [TRUST_SCOPE_DIRECTORY_OPEN_ACTION]: async (values) => {
        const key = singleValue(values, "key");
        const state = snapshot ?? (await safeRead());
        if (state === null) return renderUpdate(unreadableView());
        if (key === null || !listTrust(state).some((row) => row.key === key)) {
          return renderUpdate(
            renderTrustSettingsScopeDirectory(
              buildTrustSettingsScopeDirectory(state, {
                message: "Choose one current record to review.",
                isError: true,
              }),
            ),
          );
        }
        if (options.onOpenRemoval !== undefined)
          return options.onOpenRemoval(key);
        return renderUpdate(
          renderTrustSettingsScopeDirectory(
            buildTrustSettingsScopeDirectory(state, {
              message:
                "Open the existing removal review to make changes. No changes were made here.",
            }),
          ),
        );
      },
      [TRUST_SCOPE_DIRECTORY_REFRESH_ACTION]: async () => {
        const state = await safeRead();
        if (state === null) return renderUpdate(unreadableView());
        return renderUpdate(
          renderTrustSettingsScopeDirectory(
            buildTrustSettingsScopeDirectory(state, {
              message: "List refreshed.",
            }),
          ),
        );
      },
    },
  };
}
