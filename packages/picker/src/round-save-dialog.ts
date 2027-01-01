/**
 * Wire the round save coordinator's presenter and answer callbacks to the
 * existing save screen and an injected belt library.
 */

import {
  answerSaveQuestion,
  type SaveAnswerResult,
  type SaveQuestion,
} from "../../core/src/save-question.ts";
import type { PutResult } from "../../core/src/belt-library.ts";
import type {
  SaveAnswerHandler,
  SaveQuestionPresenter,
} from "../../core/src/round-save-coordinator.ts";
import type { ItemRef } from "../../core/src/session-events.ts";
import type { ActionValues, PickerView } from "./picker-view.ts";
import {
  saveQuestionAnswer,
  saveQuestionView,
  submitSaveQuestion,
  type SaveQuestionSubmission,
} from "./save-belt-screen.ts";

export type RoundSaveLibrary = {
  put: (text: string, origin: "saved") => Promise<PutResult>;
};

export type RoundSavePrompt = (
  view: PickerView,
  question: SaveQuestion,
  eligibleItems: readonly ItemRef[],
  // A page that must respond to the submission can await the dialog's write
  // and present corrections before releasing its place in the picker queue.
  submit?: (values: ActionValues) => Promise<SaveQuestionSubmission>,
) => ActionValues | null | undefined | Promise<ActionValues | null | undefined>;

export type RoundSaveDialogOptions = {
  library: RoundSaveLibrary;
  prompt: RoundSavePrompt;
};

export type RoundSaveDialog = {
  present: SaveQuestionPresenter;
  onAnswer: SaveAnswerHandler;
};

/**
 * Create presenter and answer callbacks for `createRoundSaveCoordinator`.
 *
 * Validation and name-collision errors stay inside the same `present` call so
 * the coordinator's already-asked record never strands the person. A question
 * settled during `present` is skipped in `onAnswer` so successful saves are
 * never written twice.
 */
export function createRoundSaveDialog(
  options: RoundSaveDialogOptions,
): RoundSaveDialog {
  if (
    !options ||
    typeof options !== "object" ||
    !options.library ||
    typeof options.library.put !== "function"
  ) {
    throw new TypeError("library.put must be a function");
  }
  if (typeof options.prompt !== "function") {
    throw new TypeError("prompt must be a function");
  }

  const settled = new WeakMap<SaveQuestion, SaveAnswerResult>();

  const put = (text: string, origin: "saved"): Promise<PutResult> =>
    options.library.put(text, origin);

  const present: SaveQuestionPresenter = async (question, eligibleItems) => {
    let view = saveQuestionView(question);

    while (true) {
      // Reuse the page's final submission. Plain prompts just return values
      // and leave validation and persistence to the dialog as before.
      let submitted: Promise<SaveQuestionSubmission> | undefined;
      const submit = (values: ActionValues) => {
        submitted = submitSaveQuestion(question, values, put);
        return submitted;
      };
      const values = await options.prompt(
        view,
        question,
        eligibleItems,
        submit,
      );
      if (values === null || values === undefined) {
        settled.set(question, { status: "not-saved" });
        return { choice: "not-now" };
      }

      const submission = await (submitted ?? submit(values));
      const { result } = submission;

      if (result.status === "name-taken" || result.status === "invalid") {
        view = submission.view;
        continue;
      }

      settled.set(question, result);
      if (result.status === "opt-out") {
        return { choice: "never-in-project" };
      }
      if (result.status === "not-saved") {
        return { choice: "not-now" };
      }
      return saveQuestionAnswer(question, values);
    }
  };

  const onAnswer: SaveAnswerHandler = async (question, answer) => {
    if (settled.has(question)) {
      return;
    }

    const result = await answerSaveQuestion(question, answer, put);
    if (
      result.status === "saved" ||
      result.status === "not-saved" ||
      result.status === "opt-out"
    ) {
      settled.set(question, result);
    }
  };

  return { present, onAnswer };
}
