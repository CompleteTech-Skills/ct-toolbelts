import {
  libraryNoticeOverview,
  readLibraryNoticeOverviewAction,
  type LibraryNoticeOverviewInput,
  type LibraryNoticeRow,
  type LibraryNoticeScreen,
} from "./library-notice-overview.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export type WithdrawalAffectedCopyRow = {
  readonly id: string;
  readonly source: LibraryNoticeRow["source"];
  readonly beltName: string;
  readonly version: string;
  readonly affected: boolean;
  readonly requiresSeparateCheck: boolean;
  readonly noticeRow: LibraryNoticeRow;
};

export type WithdrawalAffectedCopyNavigation =
  | {
      readonly stage: "copies";
      readonly selectedId: string;
      readonly scope: "whole-belt" | "version";
      readonly rows: readonly WithdrawalAffectedCopyRow[];
      readonly view: PickerView;
      readonly body: readonly ViewNode[];
    }
  | {
      readonly stage: "unavailable";
      readonly view: PickerView;
      readonly body: readonly ViewNode[];
    };

export type WithdrawalAffectedCopyActionResult =
  | LibraryNoticeScreen
  | WithdrawalAffectedCopyNavigation
  | {
      readonly stage: "copies-unavailable";
      readonly view: PickerView;
      readonly body: readonly ViewNode[];
    };

const OPEN_COPY_ACTION = "open-affected-copy-review";
const BACK_ACTION = "back-to-affected-copies";

function one(values: ActionValues, name: string): string | null {
  const value = Object.hasOwn(values, name) ? values[name] : undefined;
  return Array.isArray(value) && value.length === 1 ? value[0] : null;
}

function safe(value: string): string {
  return value.replace(
    /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu,
    " ",
  );
}

function unavailable(message: string): WithdrawalAffectedCopyNavigation {
  const body = [el("p", {}, message)];
  const view = {
    title: "Affected belt copies unavailable",
    body,
    announcement: message,
  };
  return { stage: "unavailable", view, body };
}

function copyLabel(row: WithdrawalAffectedCopyRow): string {
  return `Review ${row.source} ${safe(row.beltName)} version ${safe(row.version)}, library ID ${safe(row.id)}`;
}

function renderRow(row: WithdrawalAffectedCopyRow): ViewNode {
  const { noticeCheck } = row.noticeRow;
  const details: ViewNode[] = [
    el("strong", {}, `${safe(row.beltName)} (${safe(row.version)})`),
    ` — ${row.source === "saved" ? "Saved" : "Imported"} — `,
    row.affected ? "Affected by this warning" : "Requires a separate check",
  ];
  if (noticeCheck.notice !== null) {
    details.push(
      el(
        "p",
        {},
        `Notice issued: ${safe(noticeCheck.notice.at)}. `,
        noticeCheck.notice.version === null
          ? "Applies to all versions."
          : `Applies to version ${safe(noticeCheck.notice.version)}.`,
      ),
    );
  }
  details.push(
    el(
      "p",
      {},
      noticeCheck.lastChecked === null
        ? "Last checked: never (no saved notice data)."
        : `Last checked: ${safe(noticeCheck.lastChecked)}${noticeCheck.stale ? " (saved notice data is stale)" : ""}.`,
    ),
  );
  if (noticeCheck.needsPerson) {
    details.push(
      actionForm(
        OPEN_COPY_ACTION,
        { entry: row.id },
        el(
          "button",
          { type: "submit", "aria-label": copyLabel(row) },
          "Open this copy's review",
        ),
      ),
    );
  }
  return el("li", {}, ...details);
}

/** Show copies affected by one offline warning and identify copies needing their own check. */
export function withdrawalAffectedCopyNavigation(
  input: LibraryNoticeOverviewInput,
  selectedId: string,
): WithdrawalAffectedCopyNavigation {
  const overview = libraryNoticeOverview(input);
  const selected = overview.rows.find((row) => row.id === selectedId);
  if (selected === undefined || !selected.noticeCheck.needsPerson) {
    return unavailable(
      overview.snapshotStatus === "missing"
        ? "No saved notice snapshot is available. A warning cannot be selected for offline review."
        : "The selected library copy has no current warning to review.",
    );
  }
  const notice = selected.noticeCheck.notice;
  if (notice === null) {
    return unavailable(
      "The selected library copy has no warning details to review.",
    );
  }
  const scope = notice.version === null ? "whole-belt" : "version";
  const rows = overview.rows.map((noticeRow): WithdrawalAffectedCopyRow => {
    const affected =
      noticeRow.beltName === selected.beltName &&
      (scope === "whole-belt" || noticeRow.version === selected.version);
    return {
      id: noticeRow.id,
      source: noticeRow.source,
      beltName: noticeRow.beltName,
      version: noticeRow.version,
      affected,
      requiresSeparateCheck: !affected,
      noticeRow,
    };
  });
  const scopeText =
    scope === "whole-belt"
      ? `The warning for ${safe(selected.beltName)} applies to all versions.`
      : `The warning for ${safe(selected.beltName)} applies to version ${safe(selected.version)}.`;
  const body: ViewNode[] = [
    el(
      "section",
      { "aria-label": "Offline notice snapshot" },
      el(
        "p",
        {},
        overview.lastChecked === null
          ? "Last checked: never. No saved notice data is available."
          : `Last checked: ${safe(overview.lastChecked)}${overview.stale ? " (saved notice data is stale)" : ""}.`,
      ),
      el("p", {}, scopeText),
      el(
        "p",
        {},
        "Each copy is reviewed by its own library ID. A review decision never carries to another copy.",
      ),
    ),
    el("ul", {}, ...rows.map(renderRow)),
  ];
  const view = {
    title: "Copies affected by this withdrawal",
    body,
    announcement: `${rows.filter((row) => row.affected).length} copies share this warning; ${rows.filter((row) => row.requiresSeparateCheck).length} require a separate check.`,
  };
  return { stage: "copies", selectedId, scope, rows, view, body };
}

/** Rebuild the copy list from current library data, then reopen only the requested copy's review. */
export function readWithdrawalAffectedCopyNavigationAction(
  values: ActionValues,
  input: LibraryNoticeOverviewInput,
  selectedId: string,
): WithdrawalAffectedCopyActionResult {
  const navigation = withdrawalAffectedCopyNavigation(input, selectedId);
  if (navigation.stage !== "copies") {
    if (!input.entries.some((entry) => entry.id === selectedId)) {
      const body = [
        el(
          "p",
          {},
          "The selected copy is no longer in the library. Reopen the notice overview to choose a current copy.",
        ),
      ];
      const view = {
        title: "Selected copy unavailable",
        body,
        announcement: "The selected copy is no longer in the library.",
      };
      return { stage: "copies-unavailable", view, body };
    }
    return navigation;
  }
  if (one(values, "action") === BACK_ACTION) return navigation;
  if (one(values, "action") !== OPEN_COPY_ACTION) return navigation;
  const entryId = one(values, "entry");
  if (entryId === null) return navigation;
  const target = navigation.rows.find((row) => row.id === entryId);
  if (target === undefined || !target.noticeRow.noticeCheck.needsPerson) {
    return navigation;
  }
  return readLibraryNoticeOverviewAction(
    { action: ["open-notice-review"], entry: [entryId] },
    input,
  );
}
