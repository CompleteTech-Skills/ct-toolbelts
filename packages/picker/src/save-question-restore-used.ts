/** Picker wrapper adding a non-submitting "Restore used items" control to the SaveQuestion form. */

import type { PutResult } from "../../core/src/belt-library.ts";
import type {
  SaveAnswerResult,
  SaveQuestion,
} from "../../core/src/save-question.ts";
import type { ItemRef } from "../../core/src/session-events.ts";
import {
  el,
  type ActionValues,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";
import {
  SAVE_QUESTION_ACTION,
  saveQuestionView,
  submitSaveQuestion,
  type SaveQuestionViewState,
} from "./save-belt-screen.ts";

/** Distinct submit choice used to restore the question's original used-item checks. */
export const RESTORE_USED_CHOICE = "restore-used";
/** Distinct non-saving submit choice used to refresh the preview after edits. */
export const PREVIEW_USED_CHOICE = "preview-used";

export type RestoreUsedItemChange = {
  readonly ref: ItemRef;
  readonly label: string;
};

export type RestoreUsedSummary = {
  readonly originalUsedRefs: readonly ItemRef[];
  readonly currentSelectedRefs: readonly ItemRef[];
  readonly willReCheck: readonly RestoreUsedItemChange[];
  readonly willUncheck: readonly RestoreUsedItemChange[];
  readonly hasChanges: boolean;
  readonly summaryText: string;
};

export type RestoreUsedSubmission = {
  readonly action: "previewed" | "restored" | "answered";
  readonly restored: boolean;
  readonly result: SaveAnswerResult | null;
  readonly summary: RestoreUsedSummary;
  readonly view: PickerView;
};

function refKey(ref: ItemRef): string {
  return `${ref.kind}\0${ref.id}`;
}

function freezeRef(ref: ItemRef): ItemRef {
  return Object.freeze({ kind: ref.kind, id: ref.id });
}

function one(values: ActionValues, key: string): string | null {
  const entries = values[key];
  return entries?.length === 1 ? (entries[0] ?? null) : null;
}

function formatCount(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function selectedRefsFromValues(
  question: SaveQuestion,
  values: ActionValues,
): ItemRef[] {
  return (values.selected ?? []).flatMap((entry) => {
    if (!/^(0|[1-9][0-9]*)$/.test(entry)) return [];
    const item = question.items[Number(entry)];
    return item === undefined ? [] : [item.ref];
  });
}

function isViewElement(node: ViewNode): node is ViewElement {
  return typeof node !== "string";
}

/**
 * Read the original checked references from the presented `SaveQuestion`
 * without mutating it.
 */
export function originalUsedItemRefs(
  question: SaveQuestion,
): readonly ItemRef[] {
  return Object.freeze(
    question.items
      .filter((item) => item.checked)
      .map((item) => freezeRef(item.ref)),
  );
}

/**
 * Summarize what restoring the original used-item checks would change relative
 * to `selected`. Matches strictly by typed `ItemRef` (`kind` and `id`).
 */
export function summarizeRestoreUsed(
  question: SaveQuestion,
  selected?: readonly ItemRef[],
): RestoreUsedSummary {
  const originalUsedRefs = originalUsedItemRefs(question);
  const knownKeys = new Set(question.items.map((item) => refKey(item.ref)));
  const selectedKeys = new Set<string>();
  const source = selected ?? originalUsedRefs;

  for (const ref of source) {
    if (
      ref &&
      typeof ref === "object" &&
      typeof ref.kind === "string" &&
      typeof ref.id === "string"
    ) {
      const key = refKey(ref);
      if (knownKeys.has(key)) {
        selectedKeys.add(key);
      }
    }
  }

  const currentSelectedRefs: ItemRef[] = [];
  const willReCheck: RestoreUsedItemChange[] = [];
  const willUncheck: RestoreUsedItemChange[] = [];

  for (const item of question.items) {
    const isSelected = selectedKeys.has(refKey(item.ref));
    if (isSelected) {
      currentSelectedRefs.push(freezeRef(item.ref));
    }
    if (item.checked && !isSelected) {
      willReCheck.push(
        Object.freeze({ ref: freezeRef(item.ref), label: item.label }),
      );
    } else if (!item.checked && isSelected) {
      willUncheck.push(
        Object.freeze({ ref: freezeRef(item.ref), label: item.label }),
      );
    }
  }

  const hasChanges = willReCheck.length > 0 || willUncheck.length > 0;
  let summaryText: string;
  if (originalUsedRefs.length === 0 && !hasChanges) {
    summaryText = "No used items were originally checked.";
  } else if (!hasChanges) {
    summaryText = "Selection already matches the original used items.";
  } else {
    const parts: string[] = [];
    if (willReCheck.length > 0) {
      parts.push(
        `re-check ${formatCount(willReCheck.length, "used item", "used items")}`,
      );
    }
    if (willUncheck.length > 0) {
      parts.push(
        `uncheck ${formatCount(willUncheck.length, "unused item", "unused items")}`,
      );
    }
    summaryText =
      originalUsedRefs.length === 0
        ? `Resetting would ${parts.join(" and ")} (no used items were originally checked).`
        : `Resetting would ${parts.join(" and ")}.`;
  }

  return Object.freeze({
    originalUsedRefs,
    currentSelectedRefs: Object.freeze(currentSelectedRefs),
    willReCheck: Object.freeze(willReCheck),
    willUncheck: Object.freeze(willUncheck),
    hasChanges,
    summaryText,
  });
}

function renderChangeList(
  heading: string,
  items: readonly RestoreUsedItemChange[],
): ViewNode[] {
  if (items.length === 0) return [];
  return [
    el("p", {}, heading),
    el(
      "ul",
      {},
      ...items.map((item) =>
        el(
          "li",
          {},
          item.label,
          el("small", {}, ` (${item.ref.kind}: ${item.ref.id})`),
        ),
      ),
    ),
  ];
}

function restoreUsedSection(summary: RestoreUsedSummary): ViewElement {
  const summaryId = "save-question-restore-summary";
  return el(
    "section",
    { "aria-label": "Restore original used items" },
    el("p", { id: summaryId, role: "note" }, summary.summaryText),
    ...renderChangeList("Would re-check:", summary.willReCheck),
    ...renderChangeList("Would uncheck:", summary.willUncheck),
    el(
      "button",
      {
        type: "submit",
        name: "choice",
        value: PREVIEW_USED_CHOICE,
        formnovalidate: true,
        "aria-describedby": summaryId,
      },
      "Preview current selection",
    ),
    el(
      "button",
      {
        type: "submit",
        name: "choice",
        value: RESTORE_USED_CHOICE,
        formnovalidate: true,
        "aria-describedby": summaryId,
      },
      "Restore used items",
    ),
  );
}

/**
 * Wrap the existing `saveQuestionView` form with a summary of what resetting
 * would change and a distinct `restore-used` button that preserves the edited
 * belt name and bypasses form validation.
 */
export function saveQuestionWithRestoreUsedView(
  question: SaveQuestion,
  state: SaveQuestionViewState = {},
): PickerView {
  const base = saveQuestionView(question, state);
  const summary = summarizeRestoreUsed(question, state.selected);
  const section = restoreUsedSection(summary);
  const body = base.body.map((node) => {
    if (isViewElement(node) && node.tag === "form") {
      return {
        ...node,
        children: [...node.children, section],
      };
    }
    return node;
  });
  return {
    ...base,
    body,
  };
}

/**
 * Handle the `restore-used` action without saving, declining, or opting out,
 * keeping the edited belt name verbatim. All other actions delegate to
 * `submitSaveQuestion` and preserve the restore control on the returned view.
 */
export async function submitSaveQuestionWithRestoreUsed(
  question: SaveQuestion,
  values: ActionValues,
  put: (text: string, origin: "saved") => Promise<PutResult>,
): Promise<RestoreUsedSubmission> {
  const action = one(values, "action");
  const choice = one(values, "choice");
  const name = one(values, "name") ?? question.suggestedName;

  if (action === SAVE_QUESTION_ACTION && choice === PREVIEW_USED_CHOICE) {
    const selected = selectedRefsFromValues(question, values);
    const summary = summarizeRestoreUsed(question, selected);
    return {
      action: "previewed",
      restored: false,
      result: null,
      summary,
      view: saveQuestionWithRestoreUsedView(question, {
        name,
        selected,
        message: "Preview updated. Nothing was saved.",
      }),
    };
  }

  if (action === SAVE_QUESTION_ACTION && choice === RESTORE_USED_CHOICE) {
    const currentSelected = selectedRefsFromValues(question, values);
    const before = summarizeRestoreUsed(question, currentSelected);
    // Preserve row identity for equal references with conflicting candidates.
    // The form renderer uses the exact references to keep those checkboxes apart.
    const restoredRefs = question.items
      .filter((item) => item.checked)
      .map((item) => item.ref);
    const message = !before.hasChanges
      ? before.originalUsedRefs.length === 0
        ? "No used items were originally checked. Your belt name was kept. Nothing was saved yet."
        : "Selection already matches the original used items. Your belt name was kept. Nothing was saved yet."
      : before.originalUsedRefs.length === 0
        ? "No used items were originally checked; cleared the selection. Your belt name was kept. Nothing was saved yet."
        : "Restored original selection of used items. Your belt name was kept. Nothing was saved yet.";

    return {
      action: "restored",
      restored: true,
      result: null,
      summary: summarizeRestoreUsed(question, restoredRefs),
      view: saveQuestionWithRestoreUsedView(question, {
        name,
        selected: restoredRefs,
        message,
      }),
    };
  }

  const submission = await submitSaveQuestion(question, values, put);
  const shouldKeepForm =
    choice === "save" && submission.result.status !== "saved";
  const viewState: SaveQuestionViewState = {
    name,
    selected: shouldKeepForm
      ? selectedRefsFromValues(question, values)
      : undefined,
    message: submission.view.announcement ?? undefined,
  };
  return {
    action: "answered",
    restored: false,
    result: submission.result,
    summary: summarizeRestoreUsed(question, viewState.selected),
    view: saveQuestionWithRestoreUsedView(question, viewState),
  };
}
