import type { PutResult } from "../../../core/src/belt-library.ts";
import type { ItemRef } from "../../../core/src/session-events.ts";
import type {
  SaveAnswerResult,
  SaveQuestion,
} from "../../../core/src/save-question.ts";
import { submitSaveQuestion } from "../../../picker/src/save-belt-screen.ts";
import { SAVE_QUESTION_ACTION } from "../../../picker/src/save-belt-screen.ts";
import {
  createScreen,
  type ScreenEvent,
  type ScreenRow,
  type ScreenView,
} from "./screen.ts";

export type PiSaveQuestionKeyboardOutcome =
  { type: "result"; result: SaveAnswerResult } | { type: "close" };

export type PiSaveQuestionKeyboard = {
  render(width: number): string[];
  handleInput(data: string): void;
  view(): ScreenView;
};

const ACTIONS = [
  { id: "save", label: "Save", enabled: true, confirm: false },
  { id: "not-now", label: "Not now", enabled: true, confirm: false },
  {
    id: "never-in-project",
    label: "Don’t ask in this project",
    enabled: true,
    confirm: false,
  },
] as const;

function refKey(ref: ItemRef): string {
  return `${ref.kind}\0${ref.id}`;
}

function rowId(ref: ItemRef): string {
  return `save-item:${encodeURIComponent(ref.kind)}:${encodeURIComponent(ref.id)}`;
}

function makeRows(
  question: SaveQuestion,
  selected: ReadonlySet<string>,
): ScreenRow[] {
  return question.items.map((item) => ({
    id: rowId(item.ref),
    text: item.label,
    detail: `${item.ref.kind}: ${item.ref.id}`,
    selected: selected.has(refKey(item.ref)),
  }));
}

/** Connect Pi's keyboard screen to the shared save question and validation model. */
export function createPiSaveQuestionKeyboard(
  question: SaveQuestion,
  put: (text: string, origin: "saved") => Promise<PutResult>,
  emit: (outcome: PiSaveQuestionKeyboardOutcome) => void,
): PiSaveQuestionKeyboard {
  let name = question.suggestedName;
  let message: string | undefined;
  let selected = new Set(
    question.items
      .filter((item) => item.checked)
      .map((item) => refKey(item.ref)),
  );
  let submitting = false;

  const makeView = (): ScreenView => ({
    title: "Save a belt",
    query: name,
    notices: message === undefined ? [] : [message],
    rows: makeRows(question, selected),
    actions: [...ACTIONS],
  });

  let screen: ReturnType<typeof createScreen>;

  async function submit(choice: (typeof ACTIONS)[number]["id"]): Promise<void> {
    if (submitting) return;
    submitting = true;
    const values = {
      action: [SAVE_QUESTION_ACTION],
      choice: [choice],
      name: [screen.query()],
      selected: question.items.flatMap((item, index) =>
        selected.has(refKey(item.ref)) ? [String(index)] : [],
      ),
    };
    const submission = await submitSaveQuestion(question, values, put);
    submitting = false;
    if (choice === "save" && submission.result.status !== "saved") {
      message = submission.view.announcement ?? undefined;
      screen.update(makeView());
      return;
    }
    emit({ type: "result", result: submission.result });
  }

  function onEvent(event: ScreenEvent): void {
    if (event.type === "close") {
      if (submitting) return;
      emit({ type: "close" });
      return;
    }
    if (event.type === "query") {
      name = event.text;
      message = undefined;
      screen.update(makeView());
      return;
    }
    if (event.type === "toggle") {
      const item = question.items.find(
        (candidate) => rowId(candidate.ref) === event.rowId,
      );
      if (item === undefined) return;
      const key = refKey(item.ref);
      selected = new Set(selected);
      if (selected.has(key)) selected.delete(key);
      else selected.add(key);
      message = undefined;
      screen.update(makeView());
      return;
    }
    if (event.type === "action") {
      const choice = ACTIONS.find((action) => action.id === event.actionId);
      if (choice !== undefined) void submit(choice.id);
    }
  }

  screen = createScreen(makeView(), onEvent);
  return {
    render: (width) => screen.render(width),
    handleInput: (data) => screen.handleInput(data),
    view: makeView,
  };
}
