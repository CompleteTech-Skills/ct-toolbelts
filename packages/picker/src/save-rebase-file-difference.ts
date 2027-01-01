/** Compare the exact save files before and after a refreshed save question. */

import type { SaveQuestion } from "../../core/src/save-question.ts";
import type { ItemRef } from "../../core/src/session-events.ts";
import {
  previewSaveChoiceFile,
  type SaveChoiceFilePreview,
} from "./save-choice-file-preview.ts";
import type {
  SaveReviewDraft,
  SaveReviewSelectionRebase,
} from "./save-review-selection-rebase.ts";

export type SaveRebaseFileDifference = {
  readonly original: SaveChoiceFilePreview;
  readonly refreshed: SaveChoiceFilePreview;
  readonly fileChanged: boolean;
  readonly checkedMembersChanged: boolean | null;
  readonly uncheckedCandidateChanges: readonly ItemRef[];
  readonly newDefaultsFromFirstUse: readonly ItemRef[];
};

function refKey(ref: ItemRef): string {
  return `${ref.kind}\0${ref.id}`;
}

function parseItems(preview: SaveChoiceFilePreview): unknown[] | null {
  if (preview.text === null) return null;
  try {
    const value: unknown = JSON.parse(preview.text);
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return null;
    }
    const items = (value as Record<string, unknown>).items;
    return Array.isArray(items) ? items : null;
  } catch {
    return null;
  }
}

/**
 * Preview the original edit and its rebased refreshed version with the same
 * save reader used by the picker. This computes documents only; it never writes.
 */
export async function previewSaveRebaseFileDifference(
  previousQuestion: SaveQuestion,
  previousDraft: SaveReviewDraft,
  rebase: SaveReviewSelectionRebase,
): Promise<SaveRebaseFileDifference> {
  const original = await previewSaveChoiceFile(previousQuestion, {
    name: previousDraft.name ?? previousQuestion.suggestedName,
    selected: previousDraft.selected,
  });
  const refreshed = await previewSaveChoiceFile(rebase.question, {
    name: rebase.name,
    selected: rebase.selected,
  });
  const beforeItems = parseItems(original);
  const afterItems = parseItems(refreshed);
  const checkedMembersChanged =
    beforeItems === null || afterItems === null
      ? null
      : JSON.stringify(beforeItems) !== JSON.stringify(afterItems);
  const fileChanged =
    original.status !== refreshed.status ||
    original.name !== refreshed.name ||
    original.text !== refreshed.text;

  const oldSelected = new Set(previousDraft.selected.map(refKey));
  const newSelected = new Set(rebase.selected.map(refKey));
  const candidateChanges = [
    ...rebase.removed.map((item) => item.ref),
    ...rebase.changed.map((item) => item.ref),
    ...rebase.added.map((item) => item.ref),
  ];
  const uncheckedCandidateChanges = candidateChanges.filter(
    (ref) => !oldSelected.has(refKey(ref)) && !newSelected.has(refKey(ref)),
  );
  const newDefaultsFromFirstUse = [
    ...rebase.followedDefaults.filter((ref) => {
      const before = previousQuestion.items.find(
        (item) => refKey(item.ref) === refKey(ref),
      );
      const after = rebase.question.items.find(
        (item) => refKey(item.ref) === refKey(ref),
      );
      return before?.checked === false && after?.checked === true;
    }),
    ...rebase.added.filter((item) => item.selected).map((item) => item.ref),
  ];

  return Object.freeze({
    original,
    refreshed,
    fileChanged,
    checkedMembersChanged,
    uncheckedCandidateChanges: Object.freeze(uncheckedCandidateChanges),
    newDefaultsFromFirstUse: Object.freeze(newDefaultsFromFirstUse),
  });
}
