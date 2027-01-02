/** Read-only operation examples attached to one current approval recap draft. */

import type {
  ApprovalScope,
  ApprovalSetting,
} from "../../core/src/approval-decisions.ts";
import {
  approvalChoiceRecapSection,
  type ApprovalChoiceRecapEntry,
} from "./approval-choice-recap.ts";
import type { ApprovalChoiceExampleTarget } from "./approval-choice-examples.ts";
import { choiceDownloadVersusUseView } from "./choice-download-versus-use.ts";
import {
  choiceScenarioReadingView,
  type ApprovalScenarioName,
} from "./choice-scenario-reading-view.ts";
import {
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export type ChoiceRecapOperation = "download" | "load";

export type ChoiceRecapOperationEntry = {
  readonly reviewId: string;
  readonly scope: ApprovalScope;
  readonly subjectId: string;
  readonly subjectName: string;
  readonly operation: ChoiceRecapOperation;
  /** The live proposed choice. Null means this row is currently unanswered. */
  readonly draft: ApprovalSetting | null;
  readonly target?: Omit<
    ApprovalChoiceExampleTarget,
    "reviewId" | "scope" | "subjectId" | "subjectName"
  >;
};

export type ChoiceRecapOperationSelection = {
  readonly key: string;
  readonly entry: ChoiceRecapOperationEntry;
};

export type ChoiceRecapOperationAction =
  | { readonly ok: true; readonly selection: ChoiceRecapOperationSelection }
  | { readonly ok: false; readonly message: string };

export const CHOICE_RECAP_OPERATION_ACTION = "read-recap-operation-example";

/** Identify one recap row, including the operation and its exact current draft. */
export function choiceRecapOperationRowKey(
  entry: ChoiceRecapOperationEntry,
): string {
  return JSON.stringify([
    entry.reviewId,
    entry.scope,
    entry.subjectId,
    entry.operation,
    entry.draft,
  ]);
}

function validateEntries(
  entries: readonly ChoiceRecapOperationEntry[],
): readonly ChoiceRecapOperationEntry[] {
  if (!Array.isArray(entries)) {
    throw new TypeError("Choice recap operation entries must be an array");
  }
  const keys = new Set<string>();
  for (const entry of entries) {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      throw new TypeError("Choice recap operation entry must be an object");
    }
    for (const [field, value] of [
      ["reviewId", entry.reviewId],
      ["subjectId", entry.subjectId],
      ["subjectName", entry.subjectName],
    ] as const) {
      if (typeof value !== "string" || value.trim() === "") {
        throw new TypeError(
          `Choice recap operation ${field} must be non-empty`,
        );
      }
    }
    if (entry.operation !== "download" && entry.operation !== "load") {
      throw new TypeError("Choice recap operation must be download or load");
    }
    if (entry.draft !== null) {
      const available = ["one-time", "one-time-plus-updates", "never-ask"];
      if (
        !available.includes(entry.draft) ||
        (entry.scope === "skill" && entry.draft === "never-ask")
      ) {
        throw new TypeError(
          "Choice recap operation draft is unavailable for its scope",
        );
      }
    }
    const key = choiceRecapOperationRowKey(entry);
    if (keys.has(key))
      throw new TypeError("Duplicate choice recap operation row");
    keys.add(key);
  }
  return entries;
}

function selectionFor(
  entries: readonly ChoiceRecapOperationEntry[],
  key: string,
): ChoiceRecapOperationSelection | undefined {
  const entry = entries.find(
    (candidate) => choiceRecapOperationRowKey(candidate) === key,
  );
  return entry ? { key, entry } : undefined;
}

function recapEntry(
  entry: ChoiceRecapOperationEntry,
): ApprovalChoiceRecapEntry {
  return {
    scope: entry.scope,
    scopeLabel: `${entry.scope} — ${entry.operation}`,
    subjectName: `${entry.subjectName} (${entry.subjectId})`,
    setting: entry.draft,
  };
}

function rowPicker(
  entries: readonly ChoiceRecapOperationEntry[],
  selectedKey: string,
): ViewNode {
  return el(
    "form",
    {},
    el("input", {
      type: "hidden",
      name: "action",
      value: CHOICE_RECAP_OPERATION_ACTION,
    }),
    el(
      "label",
      { for: "choice-recap-operation-row" },
      "Draft choice and operation",
    ),
    el(
      "select",
      { id: "choice-recap-operation-row", name: "row", required: true },
      ...entries.map((entry) => {
        const key = choiceRecapOperationRowKey(entry);
        return el(
          "option",
          { value: key, ...(key === selectedKey ? { selected: true } : {}) },
          `${entry.subjectName} (${entry.scope}, ${entry.operation}; ${entry.draft ?? "unanswered"})`,
        );
      }),
    ),
    el("button", { type: "submit" }, "Read this example"),
  );
}

/** Render a recap row and its matching next-use and download/load examples. */
export function choiceRecapOperationExamplesView(
  inputEntries: readonly ChoiceRecapOperationEntry[],
  selectedKey: string,
  scenario: ApprovalScenarioName = "same-version",
): PickerView {
  const entries = validateEntries(inputEntries);
  const selected = selectionFor(entries, selectedKey);
  if (!selected)
    throw new TypeError("Choice recap operation row is stale or unavailable");
  const { entry } = selected;
  const target: ApprovalChoiceExampleTarget = {
    ...entry.target,
    reviewId: entry.reviewId,
    scope: entry.scope,
    subjectId: entry.subjectId,
    subjectName: entry.subjectName,
  };
  const recap = approvalChoiceRecapSection([recapEntry(entry)], {
    heading: "Current draft choice",
    idPrefix: "operation-example",
  });
  const reader = choiceScenarioReadingView(
    [target],
    JSON.stringify([entry.reviewId, entry.scope, entry.subjectId]),
    scenario,
  );
  const downloadUse = choiceDownloadVersusUseView({
    scope: entry.scope,
    scopeId: entry.subjectId,
    subjectName: entry.subjectName,
    downloadSetting: entry.draft,
    loadSetting: entry.draft,
  });
  return {
    title: "Approval draft operation example",
    body: [
      el("h2", {}, "Read this draft choice in context"),
      rowPicker(entries, selected.key),
      recap,
      ...reader.body.slice(2),
      downloadUse,
      el(
        "p",
        {},
        "This is an explanatory, memory-only view. It does not save a choice or approve an operation. Never ask is not selected by default.",
      ),
    ],
    announcement: `Showing ${entry.operation} example for ${entry.subjectName}; current draft is ${entry.draft ?? "unanswered"}.`,
  };
}

/** Resolve only an exact current row; changed drafts and removed rows are rejected. */
export function readChoiceRecapOperationAction(
  values: ActionValues,
  currentEntries: readonly ChoiceRecapOperationEntry[],
): ChoiceRecapOperationAction {
  const entries = validateEntries(currentEntries);
  const one = (name: string): string | null => {
    const value = values[name];
    return Array.isArray(value) && value.length === 1 && value[0]!.trim() !== ""
      ? value[0]!
      : null;
  };
  if (one("action") !== CHOICE_RECAP_OPERATION_ACTION) {
    return { ok: false, message: "Choose a draft operation example." };
  }
  const key = one("row");
  const selection = key === null ? undefined : selectionFor(entries, key);
  return selection
    ? { ok: true, selection }
    : {
        ok: false,
        message:
          "That draft operation row changed or was removed. Reopen the current recap.",
      };
}
