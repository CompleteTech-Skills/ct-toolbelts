/** Connects unchecked row range recovery with the SaveQuestion restore-used flow. */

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
import { SAVE_QUESTION_ACTION } from "./save-belt-screen.ts";
import {
  buildSaveChoiceRangeRecovery,
  type SaveChoiceRangeRecovery,
  type UncheckedRowRange,
} from "./save-choice-range-recovery.ts";
import {
  PREVIEW_USED_CHOICE,
  RESTORE_USED_CHOICE,
  saveQuestionWithRestoreUsedView,
  submitSaveQuestionWithRestoreUsed,
  summarizeRestoreUsed,
  type RestoreUsedSummary,
} from "./save-question-restore-used.ts";

/** Prefix for non-saving submit buttons that route back to a specific unchecked range. */
export const REVIEW_RANGE_CHOICE_PREFIX = "review-range:";
/** Distinct non-saving submit choice to cancel a restore preview without changing checks. */
export const CANCEL_RESTORE_PREVIEW_CHOICE = "cancel-restore-preview";

const ANCHOR_ROW_FIELD = "range-anchor-row";

export type RestoreRangeItemRef = {
  readonly index: number;
  readonly row: number;
  readonly ref: ItemRef;
  readonly label: string;
};

export type ReviewedUncheckedRange = UncheckedRowRange & {
  readonly rangeIndex: number;
  readonly anchorId: string;
  readonly targetRowId: string;
  readonly wouldChangeOnRestore: boolean;
  readonly reCheckItems: readonly RestoreRangeItemRef[];
  readonly routeLabel: string;
};

export type SaveRangeRestoreReview = {
  readonly recovery: SaveChoiceRangeRecovery;
  readonly restoreSummary: RestoreUsedSummary;
  readonly ranges: readonly ReviewedUncheckedRange[];
  readonly changedRangeCount: number;
  readonly unchangedRangeCount: number;
  readonly focusedRangeIndex: number | null;
  readonly nearestRemainingRangeIndex: number | null;
};

export type SaveRangeRestoreViewState = {
  name?: string;
  selected?: readonly ItemRef[];
  message?: string;
  focusedRangeIndex?: number | null;
  anchorRow?: number | null;
  previewActive?: boolean;
};

export type SaveRangeRestoreSubmission = {
  readonly action:
    "focused" | "previewed" | "restored" | "cancelled" | "answered";
  readonly restored: boolean;
  readonly result: SaveAnswerResult | null;
  readonly review: SaveRangeRestoreReview;
  readonly focusedRangeIndex: number | null;
  readonly nearestRemainingRangeIndex: number | null;
  readonly view: PickerView;
};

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

function isViewElement(node: ViewNode): node is ViewElement {
  return typeof node !== "string";
}

function parseReviewRangeChoice(choice: string | null): number | null {
  if (choice === null || !choice.startsWith(REVIEW_RANGE_CHOICE_PREFIX)) {
    return null;
  }
  const suffix = choice.slice(REVIEW_RANGE_CHOICE_PREFIX.length);
  if (!/^(0|[1-9][0-9]*)$/.test(suffix)) return null;
  return Number(suffix);
}

function parseAnchorRow(values: ActionValues): number | null {
  const raw = one(values, ANCHOR_ROW_FIELD);
  if (raw === null || !/^[1-9][0-9]*$/.test(raw)) return null;
  return Number(raw);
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

function rangeSpanText(
  run: Pick<UncheckedRowRange, "startRow" | "endRow">,
): string {
  return run.startRow === run.endRow
    ? `Row ${run.startRow}`
    : `Rows ${run.startRow}–${run.endRow}`;
}

/**
 * Find the index of the remaining unchecked range closest to `anchorRow`.
 * Returns `null` when no unchecked ranges remain.
 */
export function findNearestRemainingRangeIndex(
  runs: readonly UncheckedRowRange[],
  anchorRow: number | null | undefined,
): number | null {
  if (runs.length === 0) return null;
  if (
    anchorRow === null ||
    anchorRow === undefined ||
    !Number.isFinite(anchorRow)
  ) {
    return 0;
  }
  let bestIndex = 0;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i];
    if (!run) continue;
    const distance =
      anchorRow >= run.startRow && anchorRow <= run.endRow
        ? 0
        : Math.min(
            Math.abs(anchorRow - run.startRow),
            Math.abs(anchorRow - run.endRow),
          );
    if (distance < bestDistance) {
      bestDistance = distance;
      bestIndex = i;
    }
  }
  return bestIndex;
}

/**
 * Build a read-only view model combining contiguous unchecked ranges with the
 * items that restoring original used checks would re-check in each range.
 */
export function buildSaveRangeRestoreReview(
  question: SaveQuestion,
  selected?: readonly ItemRef[],
  options: {
    focusedRangeIndex?: number | null;
    anchorRow?: number | null;
  } = {},
): SaveRangeRestoreReview {
  const recovery = buildSaveChoiceRangeRecovery(question, selected);
  const restoreSummary = summarizeRestoreUsed(question, selected);

  const ranges: ReviewedUncheckedRange[] = recovery.runs.map(
    (run, rangeIndex) => {
      const reCheckItems: RestoreRangeItemRef[] = [];
      for (let index = run.startIndex; index <= run.endIndex; index++) {
        const entry = question.items[index];
        if (!entry || !entry.checked) continue;
        reCheckItems.push(
          Object.freeze({
            index,
            row: index + 1,
            ref: freezeRef(entry.ref),
            label: entry.label,
          }),
        );
      }
      const wouldChangeOnRestore = reCheckItems.length > 0;
      const span = rangeSpanText(run);
      const routeLabel =
        run.startRow === run.endRow
          ? `Go to ${span}: ${run.startLabel} (${run.startRef.kind}: ${run.startRef.id})`
          : `Go to ${span}: ${run.startLabel} to ${run.endLabel} (${run.startRef.kind}: ${run.startRef.id} to ${run.endRef.kind}: ${run.endRef.id})`;
      return Object.freeze({
        ...run,
        rangeIndex,
        anchorId: `save-range-entry-${rangeIndex}`,
        targetRowId: `save-range-row-${run.startIndex}`,
        wouldChangeOnRestore,
        reCheckItems: Object.freeze(reCheckItems),
        routeLabel,
      });
    },
  );

  let changedRangeCount = 0;
  for (const range of ranges) {
    if (range.wouldChangeOnRestore) changedRangeCount++;
  }

  const rawFocused = options.focusedRangeIndex ?? null;
  const focusedRangeIndex =
    rawFocused !== null && rawFocused >= 0 && rawFocused < ranges.length
      ? rawFocused
      : null;

  const anchorRow =
    options.anchorRow ??
    (focusedRangeIndex !== null ? ranges[focusedRangeIndex]?.startRow : null);
  const nearestRemainingRangeIndex = findNearestRemainingRangeIndex(
    recovery.runs,
    anchorRow,
  );

  return Object.freeze({
    recovery,
    restoreSummary,
    ranges: Object.freeze(ranges),
    changedRangeCount,
    unchangedRangeCount: ranges.length - changedRangeCount,
    focusedRangeIndex,
    nearestRemainingRangeIndex,
  });
}

function formatRangeDescription(range: ReviewedUncheckedRange): string {
  const span = rangeSpanText(range);
  const rowsPart =
    range.rowCount === 1
      ? `${span}: ${range.startLabel} (${range.startRef.kind}: ${range.startRef.id})`
      : `${span}: ${range.startLabel} to ${range.endLabel} (${formatCount(range.rowCount, "row", "rows")}; ${range.startRef.kind}: ${range.startRef.id} to ${range.endRef.kind}: ${range.endRef.id})`;
  if (range.wouldChangeOnRestore) {
    const names = range.reCheckItems
      .map((item) => `${item.label} (${item.ref.kind}: ${item.ref.id})`)
      .join(", ");
    return `${rowsPart} — Restore would re-check ${formatCount(range.reCheckItems.length, "used item", "used items")}: ${names}.`;
  }
  return `${rowsPart} — No change on restore (all rows here were unused).`;
}

function formatReviewSummary(review: SaveRangeRestoreReview): string {
  if (review.recovery.totalRows === 0) {
    return "No items in this save question.";
  }
  if (review.ranges.length === 0) {
    return "All rows are checked. No unchecked ranges remain.";
  }
  const rangePart = `${formatCount(review.ranges.length, "unchecked range", "unchecked ranges")}`;
  const changePart = `${formatCount(review.changedRangeCount, "range", "ranges")} would change if you restore original used items`;
  return `${rangePart} (${formatCount(review.recovery.totalUncheckedRows, "row", "rows")} unchecked); ${changePart}.`;
}

function rangeReviewSection(
  review: SaveRangeRestoreReview,
  previewActive: boolean,
): ViewElement {
  const summaryId = "save-range-restore-summary";
  const activeRangeIndex =
    review.focusedRangeIndex ?? review.nearestRemainingRangeIndex;
  const activeRange =
    activeRangeIndex !== null ? review.ranges[activeRangeIndex] : undefined;
  const hiddenAnchor: ViewNode[] =
    activeRange !== undefined
      ? [
          el("input", {
            type: "hidden",
            name: ANCHOR_ROW_FIELD,
            value: String(activeRange.startRow),
          }),
        ]
      : [];

  const children: ViewNode[] = [
    el("h3", {}, "Unchecked ranges and restore impact"),
    ...hiddenAnchor,
    el("p", { id: summaryId, role: "note" }, formatReviewSummary(review)),
  ];

  if (review.ranges.length > 0) {
    children.push(
      el(
        "ul",
        { "aria-label": "Unchecked range routes" },
        ...review.ranges.map((range) => {
          const isCurrent = activeRangeIndex === range.rangeIndex;
          return el(
            "li",
            {
              id: range.anchorId,
              tabindex: "-1",
              ...(isCurrent ? { "aria-current": "location" } : {}),
              "data-range-would-change": range.wouldChangeOnRestore
                ? "true"
                : "false",
              ...(isCurrent ? { "data-range-current": "true" } : {}),
            },
            el("p", {}, formatRangeDescription(range)),
            el(
              "button",
              {
                type: "submit",
                name: "choice",
                value: `${REVIEW_RANGE_CHOICE_PREFIX}${range.rangeIndex}`,
                formnovalidate: true,
                "aria-describedby": summaryId,
                "aria-controls": range.targetRowId,
              },
              range.routeLabel,
            ),
          );
        }),
      ),
    );
  }

  if (previewActive) {
    children.push(
      el(
        "button",
        {
          type: "submit",
          name: "choice",
          value: CANCEL_RESTORE_PREVIEW_CHOICE,
          formnovalidate: true,
          "aria-describedby": summaryId,
        },
        "Cancel preview",
      ),
    );
  }

  return el(
    "section",
    {
      "aria-label": "Unchecked ranges and restore impact",
      "aria-describedby": summaryId,
      ...(activeRange !== undefined
        ? { "data-nearest-range-index": String(activeRange.rangeIndex) }
        : {}),
    },
    ...children,
  );
}

function annotateSelectionRows(
  fieldset: ViewElement,
  activeRange: ReviewedUncheckedRange | undefined,
): ViewElement {
  let rowIndex = 0;
  const children = fieldset.children.map((child) => {
    if (!isViewElement(child) || child.tag !== "div") return child;
    const currentRow = rowIndex++;
    const inActiveRange =
      activeRange !== undefined &&
      currentRow >= activeRange.startIndex &&
      currentRow <= activeRange.endIndex;
    const isRangeStart =
      activeRange !== undefined && currentRow === activeRange.startIndex;
    return {
      ...child,
      attrs: {
        ...child.attrs,
        id: `save-range-row-${currentRow}`,
        tabindex: "-1",
        ...(inActiveRange ? { "data-range-highlight": "true" } : {}),
        ...(isRangeStart
          ? { "data-range-focus": "true", "aria-current": "location" }
          : {}),
      },
    };
  });
  return { ...fieldset, children };
}

/**
 * Render the SaveQuestion form with restore-used controls and an accessible
 * unchecked-range review panel that routes back to each range while keeping
 * the typed belt name and current selection intact.
 */
export function saveQuestionWithRangeRestoreView(
  question: SaveQuestion,
  state: SaveRangeRestoreViewState = {},
): PickerView {
  const review = buildSaveRangeRestoreReview(question, state.selected, {
    focusedRangeIndex: state.focusedRangeIndex,
    anchorRow: state.anchorRow,
  });
  const base = saveQuestionWithRestoreUsedView(question, {
    name: state.name,
    selected: state.selected,
    message: state.message,
  });
  const activeRangeIndex =
    review.focusedRangeIndex ?? review.nearestRemainingRangeIndex;
  const activeRange =
    activeRangeIndex !== null ? review.ranges[activeRangeIndex] : undefined;
  const section = rangeReviewSection(review, state.previewActive === true);

  const body = base.body.map((node) => {
    if (!isViewElement(node) || node.tag !== "form") return node;
    const children = node.children.map((child) => {
      if (isViewElement(child) && child.tag === "fieldset") {
        return annotateSelectionRows(child, activeRange);
      }
      return child;
    });
    return {
      ...node,
      children: [...children, section],
    };
  });

  return {
    ...base,
    body,
  };
}

/**
 * Handle range navigation, preview cancellation, preview updates, restore-used
 * resets, and explicit Save/decline/opt-out actions. Inspecting, previewing,
 * cancelling, or restoring never calls `put`; only an explicit save does.
 */
export async function submitSaveQuestionWithRangeRestore(
  question: SaveQuestion,
  values: ActionValues,
  put: (text: string, origin: "saved") => Promise<PutResult>,
): Promise<SaveRangeRestoreSubmission> {
  const action = one(values, "action");
  const choice = one(values, "choice");
  const name = one(values, "name") ?? question.suggestedName;
  const anchorRow = parseAnchorRow(values);

  const focusedRangeChoice = parseReviewRangeChoice(choice);
  if (action === SAVE_QUESTION_ACTION && focusedRangeChoice !== null) {
    const selected = selectedRefsFromValues(question, values);
    const review = buildSaveRangeRestoreReview(question, selected, {
      focusedRangeIndex: focusedRangeChoice,
      anchorRow,
    });
    const target =
      review.focusedRangeIndex !== null
        ? review.ranges[review.focusedRangeIndex]
        : undefined;
    const message = target
      ? `Viewing unchecked ${rangeSpanText(target).toLowerCase()} (${target.startLabel}). Your belt name was kept. Nothing was saved.`
      : "No matching unchecked range remains. Your belt name was kept. Nothing was saved.";
    return {
      action: "focused",
      restored: false,
      result: null,
      review,
      focusedRangeIndex: review.focusedRangeIndex,
      nearestRemainingRangeIndex: review.nearestRemainingRangeIndex,
      view: saveQuestionWithRangeRestoreView(question, {
        name,
        selected,
        message,
        focusedRangeIndex: review.focusedRangeIndex,
        anchorRow: target?.startRow ?? anchorRow,
      }),
    };
  }

  if (
    action === SAVE_QUESTION_ACTION &&
    choice === CANCEL_RESTORE_PREVIEW_CHOICE
  ) {
    const selected = selectedRefsFromValues(question, values);
    const review = buildSaveRangeRestoreReview(question, selected, {
      anchorRow,
    });
    const message =
      "Cancelled restore preview. Your checks and belt name were kept. Nothing was saved.";
    return {
      action: "cancelled",
      restored: false,
      result: null,
      review,
      focusedRangeIndex: null,
      nearestRemainingRangeIndex: review.nearestRemainingRangeIndex,
      view: saveQuestionWithRangeRestoreView(question, {
        name,
        selected,
        message,
        anchorRow,
        previewActive: false,
      }),
    };
  }

  const submitted = await submitSaveQuestionWithRestoreUsed(
    question,
    values,
    put,
  );

  if (submitted.action === "previewed") {
    const selected = selectedRefsFromValues(question, values);
    const review = buildSaveRangeRestoreReview(question, selected, {
      anchorRow,
    });
    const message = `${submitted.view.announcement ?? "Preview updated. Nothing was saved."} ${formatReviewSummary(review)}`;
    return {
      action: "previewed",
      restored: false,
      result: null,
      review,
      focusedRangeIndex: review.focusedRangeIndex,
      nearestRemainingRangeIndex: review.nearestRemainingRangeIndex,
      view: saveQuestionWithRangeRestoreView(question, {
        name,
        selected,
        message,
        anchorRow,
        previewActive: true,
      }),
    };
  }

  if (submitted.action === "restored") {
    const restoredRefs = question.items
      .filter((item) => item.checked)
      .map((item) => item.ref);
    const review = buildSaveRangeRestoreReview(question, restoredRefs, {
      anchorRow,
    });
    const nearest =
      review.nearestRemainingRangeIndex !== null
        ? review.ranges[review.nearestRemainingRangeIndex]
        : undefined;
    const rangeMessage = nearest
      ? `Nearest remaining unchecked section: ${rangeSpanText(nearest)} (${nearest.startLabel}).`
      : "No unchecked ranges remain.";
    const message = `${submitted.view.announcement ?? "Restored original selection of used items."} ${rangeMessage}`;
    return {
      action: "restored",
      restored: true,
      result: null,
      review,
      focusedRangeIndex: review.nearestRemainingRangeIndex,
      nearestRemainingRangeIndex: review.nearestRemainingRangeIndex,
      view: saveQuestionWithRangeRestoreView(question, {
        name,
        selected: restoredRefs,
        message,
        focusedRangeIndex: review.nearestRemainingRangeIndex,
        anchorRow: nearest?.startRow ?? null,
        previewActive: false,
      }),
    };
  }

  const shouldKeepForm =
    choice === "save" && submitted.result?.status !== "saved";
  const selected = shouldKeepForm
    ? selectedRefsFromValues(question, values)
    : undefined;
  const review = buildSaveRangeRestoreReview(question, selected, {
    anchorRow,
  });
  return {
    action: "answered",
    restored: false,
    result: submitted.result,
    review,
    focusedRangeIndex: review.focusedRangeIndex,
    nearestRemainingRangeIndex: review.nearestRemainingRangeIndex,
    view: saveQuestionWithRangeRestoreView(question, {
      name,
      selected,
      message: submitted.view.announcement ?? undefined,
      anchorRow,
      previewActive: false,
    }),
  };
}
