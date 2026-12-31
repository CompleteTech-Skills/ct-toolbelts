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
  /** The readonly selection to which the group message applies. */
  readonly feedbackFor?: SaveQuestionViewState["selected"];
};

export type SaveGroupPortabilityChange = SaveSelectionGroupChange & {
  readonly state: SaveGroupPortabilityState;
  readonly impact: SaveSelectionPortabilityImpact;
  readonly portabilityRestored: boolean;
};

function portabilityText(impact: SaveSelectionPortabilityImpact): string {
  if (!impact.hasAddresslessTools) return "The selection is portable.";
  const names = impact.addresslessServers.map(({ server }) => server);
  return `Local only. No address for ${names.join(", ")}.`;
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

  const impact = summarizeSaveSelectionPortabilityImpact(
    question,
    change.state.selected,
  );
  const portabilityRestored =
    !impact.hasAddresslessTools &&
    summarizeSaveSelectionPortabilityImpact(
      question,
      selectionBeforeEdit(question, values, state),
    ).hasAddresslessTools;
  const status = portabilityRestored
    ? "Portability restored."
    : portabilityText(impact);
  const announcement = `${change.announcement} ${status}`;
  return {
    ...change,
    impact,
    portabilityRestored,
    announcement,
    state: {
      ...change.state,
      message: announcement,
      feedbackFor: change.state.selected,
    },
  };
}

/** Keep the group controls and the detailed server review on the same draft. */
export function saveGroupPortabilityFeedbackView(
  question: SaveQuestion,
  state: SaveGroupPortabilityState = {},
): PickerView {
  const { feedbackFor, message, ...draft } = state;
  // A manual checkbox edit replaces the selection, even if its size stays the same.
  const groupMessage =
    feedbackFor && feedbackFor === draft.selected ? message : undefined;
  const view = saveSelectionMixedGroupStateView(
    question,
    feedbackFor ? draft : state,
  );
  const { selectedCount, totalCount } = summarizeSaveSelectionMixedGroups(
    question,
    draft,
  );
  const feedback =
    groupMessage ??
    `${selectedCount} of ${totalCount} items selected overall. ${portabilityText(summarizeSaveSelectionPortabilityImpact(question, draft.selected))}`;
  const announcement = [view.announcement, feedback].filter(Boolean).join(" ");
  const body = [el("p", {}, feedback), ...view.body];
  if (selectedCount > 0)
    body.push(saveSelectionPortabilityImpact(question, draft.selected));
  return { ...view, body, announcement };
}
