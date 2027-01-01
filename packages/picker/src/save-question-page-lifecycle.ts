/** Expose one round save dialog as a standalone picker page. */

import type { SaveQuestion } from "../../core/src/save-question.ts";
import type { ItemRef } from "../../core/src/session-events.ts";
import type { SaveQuestionPresenter } from "../../core/src/round-save-coordinator.ts";
import type { PickerHandlers } from "./picker-server.ts";
import {
  PICKER_SCRIPT,
  PICKER_STYLE,
  renderPage,
  renderUpdate,
  type ActionValues,
  type PickerView,
} from "./picker-view.ts";
import {
  createRoundSaveDialog,
  type RoundSaveDialogOptions,
} from "./round-save-dialog.ts";
import { createRoundSavePromptBridge } from "./round-save-prompt-bridge.ts";
import { SAVE_QUESTION_ACTION } from "./save-belt-screen.ts";
import {
  SAVE_DIALOG_PREVIEW_ACTION,
  saveDialogPreviewView,
} from "./save-dialog-preview.ts";

export type SaveQuestionPageLifecycle = PickerHandlers & {
  present: SaveQuestionPresenter;
  onAnswer: ReturnType<typeof createRoundSaveDialog>["onAnswer"];
  close(): void;
};

const terminalView = (message: string): PickerView => ({
  title: "Save a belt",
  body: [{ tag: "p", attrs: {}, children: [message] }],
  announcement: message,
});

/** Connect a round save dialog to the page and action contract used by PickerHandlers. */
export function createSaveQuestionPageLifecycle(
  options: Omit<RoundSaveDialogOptions, "prompt">,
): SaveQuestionPageLifecycle {
  let currentView: PickerView = terminalView("Waiting for a save question.");
  let state: "idle" | "pending" | "complete" | "closed" = "idle";
  let actionInFlight: Promise<ReturnType<typeof renderUpdate>> | null = null;
  let transition: (() => void) | null = null;
  let pendingQuestion: SaveQuestion | null = null;

  const changed = (): void => {
    const notify = transition;
    transition = null;
    notify?.();
  };

  const bridge = createRoundSavePromptBridge({
    show(view) {
      currentView = view;
      state = "pending";
      changed();
    },
  });
  const dialog = createRoundSaveDialog({ ...options, prompt: bridge.prompt });

  const present: SaveQuestionPresenter = async (
    question: SaveQuestion,
    eligibleItems: readonly ItemRef[],
  ) => {
    if (state === "closed") return { choice: "not-now" };
    state = "pending";
    pendingQuestion = question;
    try {
      const answer = await dialog.present(question, eligibleItems);
      const choice =
        answer && typeof answer === "object" && "choice" in answer
          ? answer.choice
          : undefined;
      state = "complete";
      currentView = terminalView(
        choice === "save"
          ? "The belt was saved."
          : choice === "never-in-project"
            ? "Save questions are turned off for this project."
            : "Nothing was saved.",
      );
      changed();
      return answer;
    } catch (error) {
      state = "complete";
      currentView = terminalView("The save question could not be completed.");
      changed();
      throw error;
    }
  };

  const handlers: PickerHandlers = {
    page: async () => renderPage(currentView),
    script: PICKER_SCRIPT,
    style: PICKER_STYLE,
    actions: {
      [SAVE_DIALOG_PREVIEW_ACTION]: async (values) => {
        if (state !== "pending" || pendingQuestion === null) {
          return renderUpdate(currentView);
        }
        try {
          currentView = await saveDialogPreviewView(pendingQuestion, values);
        } catch {
          // A preview failure leaves the same question pending and answerable.
        }
        return renderUpdate(currentView);
      },
      [SAVE_QUESTION_ACTION]: async (values) => {
        if (state !== "pending") {
          return renderUpdate(currentView);
        }
        if (actionInFlight) return actionInFlight;

        const action = (async () => {
          if (!bridge.handleAction(values as ActionValues)) {
            return renderUpdate(currentView);
          }
          await new Promise<void>((resolve) => {
            transition = resolve;
          });
          return renderUpdate(currentView);
        })();
        actionInFlight = action;
        try {
          return await action;
        } finally {
          if (actionInFlight === action) actionInFlight = null;
        }
      },
    },
  };

  return {
    ...handlers,
    present,
    onAnswer: dialog.onAnswer,
    close() {
      if (state === "closed") return;
      state = "closed";
      bridge.close();
      currentView = terminalView("Nothing was saved.");
      changed();
    },
  };
}
