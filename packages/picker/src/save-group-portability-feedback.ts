/** Portability feedback for keyboard edits to an unsaved belt. */

import type { SaveQuestion } from "../../core/src/save-question.ts";
import { el, type ActionValues, type PickerView } from "./picker-view.ts";
import {
  SAVE_QUESTION_ACTION,
  type SaveQuestionViewState,
} from "./save-belt-screen.ts";
import type { SaveSelectionGroupChange } from "./save-selection-keyboard-groups.ts";
import {
  applySaveSelectionMixedGroupState,
  saveSelectionMixedGroupStateView,
  summarizeSaveSelectionMixedGroups,
} from "./save-selection-mixed-group-state.ts";
import {
  saveSelectionPortabilityImpact,
  summarizeSaveSelectionPortabilityImpact,
  type SaveSelectionPortabilityImpact,
} from "./save-selection-portability-impact.ts";

export type SaveGroupPortabilityState = SaveQuestionViewState & {
  /** A refreshed question may give the same selection different server origins. */
  readonly feedbackFor?: {
    readonly question: SaveQuestion;
    readonly selected: SaveQuestionViewState["selected"];
    readonly snapshot: string;
  };
};

export type SaveGroupPortabilityChange = SaveSelectionGroupChange & {
  readonly state: SaveGroupPortabilityState;
  readonly impact: SaveSelectionPortabilityImpact;
  readonly portabilityRestored: boolean;
};

function portabilityText(
  selectedCount: number,
  impact: SaveSelectionPortabilityImpact,
): string {
  if (selectedCount === 0) return "Select at least one item to save.";
  if (!impact.hasAddresslessTools) return "The selection is portable.";
  const names = impact.addresslessServers.map(({ server }) => server);
  return `Local only. No address for ${names.join(", ")}.`;
}

function summarizeDraft(question: SaveQuestion, state: SaveQuestionViewState) {
  const counts = summarizeSaveSelectionMixedGroups(question, state);
  const impact = summarizeSaveSelectionPortabilityImpact(
    question,
    state.selected,
  );
  const status = portabilityText(counts.selectedCount, impact);
  // Capture group counts too. The question can change in place without changing the total.
  const snapshot = JSON.stringify([counts, status]);
  return { counts, impact, status, snapshot };
}

/** A posted name with no checkboxes means the user unchecked every item. */
function selectionBeforeEdit(
  question: SaveQuestion,
  values: ActionValues,
  state: SaveQuestionViewState,
) {
  if (!Object.hasOwn(values, "selected") && !Object.hasOwn(values, "name")) {
    return state.selected;
  }
  const indexes = new Set(values.selected);
  return question.items
    .filter((_, index) => indexes.has(String(index)))
    .map(({ ref }) => ref);
}

/** Apply only a group control. Save, cancellation and opt-out belong to the answer handler. */
export function applySaveGroupPortabilityFeedback(
  question: SaveQuestion,
  values: ActionValues,
  state: SaveQuestionViewState = {},
): SaveGroupPortabilityChange | null {
  if (
    values.choice !== undefined ||
    (values.action !== undefined &&
      (values.action.length !== 1 || values.action[0] !== SAVE_QUESTION_ACTION))
  )
    return null;
  const change = applySaveSelectionMixedGroupState(question, values, state);
  if (!change) return null;

  const { counts, impact, status, snapshot } = summarizeDraft(
    question,
    change.state,
  );
  const portabilityRestored =
    counts.selectedCount > 0 &&
    !impact.hasAddresslessTools &&
    summarizeSaveSelectionPortabilityImpact(
      question,
      selectionBeforeEdit(question, values, state),
    ).hasAddresslessTools;
  const announcement = `${change.announcement} ${portabilityRestored ? "Portability restored." : status}`;
  return {
    ...change,
    impact,
    portabilityRestored,
    announcement,
    state: {
      ...change.state,
      message: announcement,
      feedbackFor: { question, selected: change.state.selected, snapshot },
    },
  };
}

/** Keep the group controls and the detailed server review on the same draft. */
export function saveGroupPortabilityFeedbackView(
  question: SaveQuestion,
  state: SaveGroupPortabilityState = {},
): PickerView {
  const { feedbackFor, message, ...draft } = state;
  const { counts, status, snapshot } = summarizeDraft(question, draft);
  const groupMessage =
    feedbackFor?.question === question &&
    feedbackFor.selected === draft.selected &&
    feedbackFor.snapshot === snapshot
      ? message
      : undefined;
  const feedback =
    groupMessage ??
    `${counts.selectedCount} of ${counts.totalCount} items selected overall. ${status}`;
  const view = saveSelectionMixedGroupStateView(
    question,
    feedbackFor ? draft : state,
  );
  const announcement = [view.announcement, feedback].filter(Boolean).join(" ");
  const body = [el("p", {}, feedback), ...view.body];
  if (counts.selectedCount > 0)
    body.push(saveSelectionPortabilityImpact(question, draft.selected));
  return { ...view, body, announcement };
}
