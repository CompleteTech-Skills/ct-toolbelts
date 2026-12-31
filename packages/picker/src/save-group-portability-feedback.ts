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
import { summarizeSaveSelectionServerOrigins } from "./save-selection-server-conflict-origin.ts";

export type SaveGroupPortabilityState = SaveQuestionViewState & {
  /** A refreshed question may give the same selection different server origins. */
  readonly feedbackFor?: {
    readonly question: SaveQuestion;
    readonly selected: SaveQuestionViewState["selected"];
    readonly snapshot: string;
    readonly announcement: string;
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
  conflicts: readonly string[],
): string {
  if (selectedCount === 0) return "Select at least one item to save.";
  const names = impact.addresslessServers.map(({ server }) => server);
  const missing = names.length ? ` No address for ${names.join(", ")}.` : "";
  if (conflicts.length)
    return `Origin conflict for ${conflicts.join(", ")}. Choose one origin per server.${missing}`;
  return impact.hasAddresslessTools
    ? `Local only.${missing}`
    : "The selection is portable.";
}

function summarizeDraft(question: SaveQuestion, state: SaveQuestionViewState) {
  const counts = summarizeSaveSelectionMixedGroups(question, state);
  const impact = summarizeSaveSelectionPortabilityImpact(
    question,
    state.selected,
  );
  const conflicts = summarizeSaveSelectionServerOrigins(
    question,
    state.selected,
  )
    .filter(({ hasOriginConflict }) => hasOriginConflict)
    .map(({ server }) => server);
  const status = portabilityText(counts.selectedCount, impact, conflicts);
  // The detailed impact view promises the selection can be saved locally.
  const hasCompatibleSelection =
    counts.selectedCount > 0 && conflicts.length === 0;
  // Capture group counts too. The question can change in place without changing the total.
  const snapshot = JSON.stringify([counts, status]);
  return { counts, impact, status, snapshot, hasCompatibleSelection };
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

  const { impact, status, snapshot, hasCompatibleSelection } = summarizeDraft(
    question,
    change.state,
  );
  const portabilityRestored =
    hasCompatibleSelection &&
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
      message: state.message,
      feedbackFor: {
        question,
        selected: change.state.selected,
        snapshot,
        announcement,
      },
    },
  };
}

/** Keep the group controls and the detailed server review on the same draft. */
export function saveGroupPortabilityFeedbackView(
  question: SaveQuestion,
  state: SaveGroupPortabilityState = {},
): PickerView {
  const { feedbackFor } = state;
  const { counts, status, snapshot, hasCompatibleSelection } = summarizeDraft(
    question,
    state,
  );
  const groupMessage =
    feedbackFor?.question === question &&
    feedbackFor.selected === state.selected &&
    feedbackFor.snapshot === snapshot
      ? feedbackFor.announcement
      : undefined;
  const feedback =
    groupMessage ??
    `${counts.selectedCount} of ${counts.totalCount} items selected overall. ${status}`;
  const view = saveSelectionMixedGroupStateView(question, state);
  const announcement = [view.announcement, feedback].filter(Boolean).join(" ");
  const body = [el("p", {}, feedback), ...view.body];
  if (hasCompatibleSelection)
    body.push(saveSelectionPortabilityImpact(question, state.selected));
  return { ...view, body, announcement };
}
