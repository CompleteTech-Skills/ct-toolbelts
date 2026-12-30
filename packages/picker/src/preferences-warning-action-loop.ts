import type {
  ScorePreferencesInput,
  ScorePreferencesState,
} from "./score-preferences-flow.ts";
import { createScorePreferencesFlow } from "./score-preferences-flow.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
} from "./picker-view.ts";
import {
  createWarningConfirmationReview,
  type WarningReviewProposal,
  type WarningReviewSnapshot,
} from "./warning-confirmation-review.ts";

export const RETURN_TO_WARNING_REVIEW_ACTION = "return-to-warning-review";

export type PreferencesWarningActionLoopInput = {
  readonly preferences: ScorePreferencesInput;
  readonly proposal: WarningReviewProposal;
};

export type PreferencesWarningActionState =
  | {
      readonly stage: "preferences";
      readonly preferences: ScorePreferencesState;
      readonly view: PickerView;
    }
  | {
      readonly stage: "warning-review";
      readonly preferences: ScorePreferencesState;
      readonly snapshot: WarningReviewSnapshot;
      readonly view: PickerView;
    };

export type PreferencesWarningActionLoop = {
  open(): Promise<PreferencesWarningActionState>;
  handle(values: ActionValues): Promise<PreferencesWarningActionState>;
};

function singleAction(values: ActionValues): string | null {
  const actions = Object.hasOwn(values, "action") ? values.action : undefined;
  return Array.isArray(actions) && actions.length === 1 ? actions[0] : null;
}

export function createPreferencesWarningActionLoop(
  input: PreferencesWarningActionLoopInput,
): PreferencesWarningActionLoop {
  const preferences = createScorePreferencesFlow(input.preferences);
  let currentPreferences: ScorePreferencesState | undefined;

  const editorState = (
    state: ScorePreferencesState,
  ): PreferencesWarningActionState => ({
    stage: "preferences",
    preferences: state,
    view: {
      ...state.view,
      body: [
        ...state.view.body,
        actionForm(
          RETURN_TO_WARNING_REVIEW_ACTION,
          {},
          el("button", { type: "submit" }, "Return to load score review"),
        ),
      ],
    },
  });

  const reviewState = (
    state: ScorePreferencesState,
  ): PreferencesWarningActionState => {
    const snapshot = createWarningConfirmationReview({
      proposal: input.proposal,
      score: state.score,
      options: {
        estimate: input.preferences.estimate,
        personPresent: input.preferences.personPresent,
      },
    });
    return {
      stage: "warning-review",
      preferences: state,
      snapshot,
      view: snapshot.view,
    };
  };

  return {
    async open(): Promise<PreferencesWarningActionState> {
      currentPreferences = await preferences.open();
      return editorState(currentPreferences);
    },

    async handle(values: ActionValues): Promise<PreferencesWarningActionState> {
      const action = singleAction(values);
      if (action === RETURN_TO_WARNING_REVIEW_ACTION) {
        if (currentPreferences === undefined) {
          currentPreferences = await preferences.open();
        }
        return reviewState(currentPreferences);
      }

      const state = await preferences.handle(values);
      currentPreferences = state;
      if (
        (action === "save-levels" || action === "reset-levels") &&
        state.problems.length === 0
      ) {
        return reviewState(state);
      }
      return editorState(state);
    },
  };
}
