/** Read-only contiguous unchecked row ranges for reviewing a long SaveQuestion. */

import type { SaveQuestion } from "../../core/src/save-question.ts";
import type { ItemRef } from "../../core/src/session-events.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";
import {
  summarizeSaveSelection,
  type SaveSelectionReviewSummary,
} from "./save-selection-review-summary.ts";

export type UncheckedRowRange = {
  readonly startRow: number;
  readonly endRow: number;
  readonly startIndex: number;
  readonly endIndex: number;
  readonly rowCount: number;
  readonly startLabel: string;
  readonly endLabel: string;
  readonly startRef: ItemRef;
  readonly endRef: ItemRef;
  readonly usedLeftOutCount: number;
  readonly unusedCount: number;
};

export type SaveChoiceRangeReconciliation = {
  readonly matchesReview: boolean;
  readonly reviewSelectedCount: number;
  readonly reviewUncheckedCount: number;
  readonly reviewUsedLeftOutCount: number;
  readonly rangeUncheckedCount: number;
  readonly rangeUsedLeftOutCount: number;
};

export type SaveChoiceRangeRecovery = {
  readonly suggestedName: string;
  readonly totalRows: number;
  readonly selectedCount: number;
  readonly initialCheckedCount: number;
  readonly runCount: number;
  readonly totalUncheckedRows: number;
  readonly totalUsedLeftOutCount: number;
  readonly runs: readonly UncheckedRowRange[];
  readonly reconciliation: SaveChoiceRangeReconciliation;
  readonly review: SaveSelectionReviewSummary;
};

function refKey(ref: ItemRef): string {
  return `${ref.kind}\0${ref.id}`;
}

function freezeRef(ref: ItemRef): ItemRef {
  return Object.freeze({ kind: ref.kind, id: ref.id });
}

function formatCount(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function resolveSelectedKeys(
  question: SaveQuestion,
  selected: readonly ItemRef[] | undefined,
): Set<string> {
  const knownKeys = new Set(question.items.map((entry) => refKey(entry.ref)));
  const selectedKeys = new Set<string>();
  const source =
    selected ??
    question.items.filter((entry) => entry.checked).map((entry) => entry.ref);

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
  return selectedKeys;
}

/**
 * Project contiguous runs of unchecked rows in original display order for the
 * given `question` and optional explicit `selected` references.
 *
 * Matches strictly by typed `ItemRef` (`kind` and `id`), ignores malformed or
 * unknown references, never mutates `question` or `selected`, and reconciles
 * all counts against `summarizeSaveSelection`.
 */
export function buildSaveChoiceRangeRecovery(
  question: SaveQuestion,
  selected?: readonly ItemRef[],
): SaveChoiceRangeRecovery {
  const review = summarizeSaveSelection(question, selected);
  const selectedKeys = resolveSelectedKeys(question, selected);
  const runs: UncheckedRowRange[] = [];

  let openStartIndex = -1;
  let openUsedLeftOutCount = 0;

  const closeRun = (endIndex: number): void => {
    const startItem = question.items[openStartIndex];
    const endItem = question.items[endIndex];
    if (!startItem || !endItem) return;
    const rowCount = endIndex - openStartIndex + 1;
    runs.push(
      Object.freeze({
        startRow: openStartIndex + 1,
        endRow: endIndex + 1,
        startIndex: openStartIndex,
        endIndex,
        rowCount,
        startLabel: startItem.label,
        endLabel: endItem.label,
        startRef: freezeRef(startItem.ref),
        endRef: freezeRef(endItem.ref),
        usedLeftOutCount: openUsedLeftOutCount,
        unusedCount: rowCount - openUsedLeftOutCount,
      }),
    );
    openStartIndex = -1;
    openUsedLeftOutCount = 0;
  };

  for (let index = 0; index < question.items.length; index++) {
    const entry = question.items[index];
    if (!entry) continue;
    const isChecked = selectedKeys.has(refKey(entry.ref));
    if (!isChecked) {
      if (openStartIndex === -1) {
        openStartIndex = index;
        openUsedLeftOutCount = 0;
      }
      if (entry.checked) {
        openUsedLeftOutCount++;
      }
    } else if (openStartIndex !== -1) {
      closeRun(index - 1);
    }
  }

  if (openStartIndex !== -1) {
    closeRun(question.items.length - 1);
  }

  let totalUncheckedRows = 0;
  let totalUsedLeftOutCount = 0;
  for (const run of runs) {
    totalUncheckedRows += run.rowCount;
    totalUsedLeftOutCount += run.usedLeftOutCount;
  }

  const reviewUncheckedCount = review.totalCount - review.selectedCount;
  const reviewUsedLeftOutCount = review.leftOut.length;
  const reconciliation: SaveChoiceRangeReconciliation = Object.freeze({
    matchesReview:
      totalUncheckedRows === reviewUncheckedCount &&
      totalUsedLeftOutCount === reviewUsedLeftOutCount,
    reviewSelectedCount: review.selectedCount,
    reviewUncheckedCount,
    reviewUsedLeftOutCount,
    rangeUncheckedCount: totalUncheckedRows,
    rangeUsedLeftOutCount: totalUsedLeftOutCount,
  });

  return Object.freeze({
    suggestedName: question.suggestedName,
    totalRows: question.items.length,
    selectedCount: review.selectedCount,
    initialCheckedCount: review.initialCheckedCount,
    runCount: runs.length,
    totalUncheckedRows,
    totalUsedLeftOutCount,
    runs: Object.freeze(runs),
    reconciliation,
    review,
  });
}

function formatRunLine(run: UncheckedRowRange): string {
  const usedText = `${formatCount(run.usedLeftOutCount, "used item", "used items")} left out`;
  if (run.rowCount === 1) {
    return `Row ${run.startRow}: ${run.startLabel} — ${usedText}`;
  }
  return `Rows ${run.startRow}–${run.endRow}: ${run.startLabel} to ${run.endLabel} (${formatCount(run.rowCount, "row", "rows")}) — ${usedText}`;
}

function formatSummaryLine(recovery: SaveChoiceRangeRecovery): string {
  if (recovery.totalRows === 0) {
    return `No items in save question "${recovery.suggestedName}" (0 of 0 checked).`;
  }
  if (recovery.runCount === 0) {
    return `All ${formatCount(recovery.totalRows, "row", "rows")} checked for "${recovery.suggestedName}" (0 unchecked, 0 used items left out).`;
  }
  if (recovery.totalUncheckedRows === recovery.totalRows) {
    return `No rows checked for "${recovery.suggestedName}" (${formatCount(recovery.totalUncheckedRows, "row", "rows")} unchecked in ${formatCount(recovery.runCount, "range", "ranges")}, ${formatCount(recovery.totalUsedLeftOutCount, "used item", "used items")} left out).`;
  }
  return `${recovery.totalUncheckedRows} of ${recovery.totalRows} rows unchecked in ${formatCount(recovery.runCount, "range", "ranges")} for "${recovery.suggestedName}" (${formatCount(recovery.totalUsedLeftOutCount, "used item", "used items")} left out).`;
}

function formatReconciliationLine(
  reconciliation: SaveChoiceRangeReconciliation,
): string {
  const status = reconciliation.matchesReview
    ? "Matches save review"
    : "Does not match save review";
  return `${status}: ${reconciliation.reviewSelectedCount} checked, ${reconciliation.rangeUncheckedCount} unchecked, ${reconciliation.rangeUsedLeftOutCount} used left out.`;
}

/**
 * Render a read-only plain-text picker section listing contiguous runs of
 * unchecked rows in original display order. Contains no forms, inputs, or
 * submit buttons.
 */
export function saveChoiceRangeRecoveryView(
  question: SaveQuestion,
  selected?: readonly ItemRef[],
): ViewElement {
  const recovery = buildSaveChoiceRangeRecovery(question, selected);
  const children: ViewNode[] = [
    el("h3", {}, "Unchecked row ranges"),
    el("p", {}, formatSummaryLine(recovery)),
  ];

  if (recovery.runs.length > 0) {
    children.push(
      el(
        "ul",
        {},
        ...recovery.runs.map((run) => el("li", {}, formatRunLine(run))),
      ),
    );
  }

  children.push(el("p", {}, formatReconciliationLine(recovery.reconciliation)));

  return el("section", { "aria-label": "Unchecked row ranges" }, ...children);
}
