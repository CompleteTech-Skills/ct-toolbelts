/** Bind a save submission to the exact candidate rows shown for review. */

import type { PutResult } from "../../core/src/belt-library.ts";
import type { SaveQuestion } from "../../core/src/save-question.ts";
import type { ItemRef } from "../../core/src/session-events.ts";
import {
  SAVE_QUESTION_ACTION,
  saveQuestionAnswer,
  submitSaveQuestion,
  type SaveQuestionSubmission,
} from "./save-belt-screen.ts";
import {
  rebaseSaveReviewSelection,
  saveReviewSelectionRebaseView,
  snapshotSaveReviewAnswer,
  type SaveReviewSelectionRebase,
  type SaveReviewContext,
} from "./save-review-selection-rebase.ts";
import type { ActionValues, PickerView } from "./picker-view.ts";

export type SaveReviewVersionBindingResult =
  | {
      readonly status: "submitted";
      readonly submission: SaveQuestionSubmission;
    }
  | {
      readonly status: "review-required";
      readonly rebase: SaveReviewSelectionRebase;
      readonly view: PickerView;
    };

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      if (record[key] !== undefined) result[key] = canonicalValue(record[key]);
    }
    return result;
  }
  return value;
}

function sameCandidateSnapshot(
  left: SaveQuestion,
  right: SaveQuestion,
): boolean {
  return (
    JSON.stringify(canonicalValue(left.items)) ===
    JSON.stringify(canonicalValue(right.items))
  );
}

function one(values: ActionValues, key: string): string | null {
  const entries = values[key];
  return entries?.length === 1 ? (entries[0] ?? null) : null;
}

function answerDraft(
  question: SaveQuestion,
  values: ActionValues,
): SaveReviewContext & {
  name: string | undefined;
  selected: readonly ItemRef[];
} {
  const answer = saveQuestionAnswer(question, values);
  if (!answer || typeof answer !== "object") {
    return { name: undefined, selected: [] };
  }
  const record = answer as Record<string, unknown>;
  return {
    name: typeof record.name === "string" ? record.name : undefined,
    selected: Array.isArray(record.selected)
      ? (record.selected as ItemRef[])
      : [],
    ...snapshotSaveReviewAnswer(question, values.selected ?? []),
  };
}

/**
 * Check a save against the latest candidate snapshot before calling the existing
 * submitter. A stale form gets a replacement review and cannot write until its
 * fresh form is submitted through this function again.
 */
export async function submitSaveQuestionWithVersionReview(
  shownQuestion: SaveQuestion,
  values: ActionValues,
  latestQuestion: SaveQuestion,
  put: (text: string, origin: "saved") => Promise<PutResult>,
): Promise<SaveReviewVersionBindingResult> {
  const isSave =
    one(values, "action") === SAVE_QUESTION_ACTION &&
    one(values, "choice") === "save";

  if (isSave && !sameCandidateSnapshot(shownQuestion, latestQuestion)) {
    const draft = answerDraft(shownQuestion, values);
    const rebase = rebaseSaveReviewSelection(
      shownQuestion,
      draft,
      latestQuestion,
    );
    return {
      status: "review-required",
      rebase,
      view: saveReviewSelectionRebaseView(rebase),
    };
  }

  return {
    status: "submitted",
    submission: await submitSaveQuestion(shownQuestion, values, put),
  };
}
