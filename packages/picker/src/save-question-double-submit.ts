/** Per-dialog guard for save-question actions while the first answer is writing. */

import type { SaveQuestion } from "../../core/src/save-question.ts";
import type { PutResult } from "../../core/src/belt-library.ts";
import type { ItemRef } from "../../core/src/session-events.ts";
import type { ActionValues, PickerView, ViewNode } from "./picker-view.ts";
import {
  SAVE_QUESTION_ACTION,
  saveQuestionView,
  submitSaveQuestion,
  type SaveQuestionSubmission,
} from "./save-belt-screen.ts";

export type SaveQuestionDoubleSubmitAttempt = {
  accepted: boolean;
  view: PickerView;
  completion: Promise<SaveQuestionSubmission | null>;
};

const PENDING_MESSAGE = "Saving this belt. Please wait for the result.";

function refKey(ref: ItemRef): string {
  return `${ref.kind}\0${ref.id}`;
}

function snapshot(values: ActionValues): ActionValues {
  return Object.freeze(
    Object.fromEntries(
      Object.entries(values).map(([key, entries]) => [
        key,
        Object.freeze([...entries]),
      ]),
    ),
  );
}

function submittedState(question: SaveQuestion, values: ActionValues) {
  const name = values.name?.length === 1 ? values.name[0] : undefined;
  const selected = (values.selected ?? []).flatMap((entry) => {
    if (!/^(0|[1-9][0-9]*)$/.test(entry)) return [];
    const item = question.items[Number(entry)];
    return item === undefined ? [] : [item.ref];
  });
  return { name: name ?? question.suggestedName, selected };
}

function disable(node: ViewNode): ViewNode {
  if (typeof node === "string") return node;
  const attrs = { ...node.attrs };
  if (node.tag === "form") attrs["aria-busy"] = "true";
  if (node.tag === "input" || node.tag === "button") attrs.disabled = true;
  return {
    ...node,
    attrs,
    children: node.children.map(disable),
  };
}

function pendingView(question: SaveQuestion, values: ActionValues): PickerView {
  const state = submittedState(question, values);
  const view = saveQuestionView(question, {
    ...state,
    message: PENDING_MESSAGE,
  });
  return {
    ...view,
    body: view.body.map(disable),
    announcement: PENDING_MESSAGE,
  };
}

/** Create an isolated submission guard for one open save-question dialog. */
export function createSaveQuestionDoubleSubmitController(
  question: SaveQuestion,
  put: (text: string, origin: "saved") => Promise<PutResult>,
) {
  let inFlight: SaveQuestionDoubleSubmitAttempt | null = null;
  let terminal: SaveQuestionDoubleSubmitAttempt | null = null;

  return {
    submit(values: ActionValues): SaveQuestionDoubleSubmitAttempt {
      if (inFlight) return { ...inFlight, accepted: false };
      if (terminal) return { ...terminal, accepted: false };
      const captured = snapshot(values);
      const action = captured.action?.length === 1 ? captured.action[0] : null;
      const choice = captured.choice?.length === 1 ? captured.choice[0] : null;
      if (action !== SAVE_QUESTION_ACTION || choice === null) {
        const completion = submitSaveQuestion(question, captured, put);
        const attempt = {
          accepted: true,
          view: pendingView(question, captured),
          completion,
        };
        inFlight = attempt;
        void completion.then((result) => {
          inFlight = null;
          if (result.result.status !== "invalid")
            terminal = { ...attempt, view: result.view, completion };
        });
        return attempt;
      }

      const completion = submitSaveQuestion(question, captured, put);
      const attempt: SaveQuestionDoubleSubmitAttempt = {
        accepted: true,
        view: pendingView(question, captured),
        completion,
      };
      inFlight = attempt;
      void completion.then((result) => {
        inFlight = null;
        if (
          result.result.status !== "invalid" &&
          result.result.status !== "name-taken"
        ) {
          terminal = { ...attempt, view: result.view, completion };
        }
      });
      return attempt;
    },
  };
}
