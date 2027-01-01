/** Compose a read-only selection difference review onto the save question view. */

import type { SaveQuestion } from "../../core/src/save-question.ts";
import type { ItemRef } from "../../core/src/session-events.ts";
import {
  saveQuestionView,
  type SaveQuestionViewState,
} from "./save-belt-screen.ts";
import {
  saveSelectionReviewSummary,
  summarizeSaveSelection,
} from "./save-selection-review-summary.ts";

/**
 * Keep the normal save form intact and show the current selection's differences
 * after an edit or a validation message. The review itself has no actions.
 */
export function saveChoiceReviewDifferencesView(
  question: SaveQuestion,
  state: SaveQuestionViewState = {},
) {
  const view = saveQuestionView(question, state);
  const currentSelection =
    state.selected ??
    question.items.filter((item) => item.checked).map((item) => item.ref);
  const hasReview =
    summarizeSaveSelection(question, currentSelection).hasChanges ||
    (state.message !== undefined && state.message.length > 0);

  if (!hasReview) return view;

  const reviewSelection: readonly ItemRef[] = currentSelection;
  return {
    ...view,
    body: [...view.body, saveSelectionReviewSummary(question, reviewSelection)],
  };
}
