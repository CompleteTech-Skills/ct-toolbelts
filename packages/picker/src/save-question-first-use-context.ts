/** Picker view adding first-recorded-round use context beside each save question item. */

import type { PutResult } from "../../core/src/belt-library.ts";
import {
  answerSaveQuestion,
  type SaveAnswerResult,
  type SaveQuestion,
} from "../../core/src/save-question.ts";
import type { ItemRef, SessionEvent } from "../../core/src/session-events.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import {
  SAVE_QUESTION_ACTION,
  saveQuestionAnswer,
  type SaveQuestionSubmission,
  type SaveQuestionViewState,
} from "./save-belt-screen.ts";

export type SaveQuestionItemSelectionStatus =
  "used-selected" | "used-deselected" | "unused-selected" | "unused-unselected";

export type SaveQuestionFirstUseItemContext = {
  readonly ref: ItemRef;
  readonly label: string;
  readonly initiallyChecked: boolean;
  readonly selected: boolean;
  readonly status: SaveQuestionItemSelectionStatus;
  readonly firstUseRound: number | null;
  readonly description: string;
};

export type SaveQuestionFirstUseContext = {
  readonly suggestedName: string;
  readonly items: readonly SaveQuestionFirstUseItemContext[];
};

function refKey(ref: ItemRef): string {
  return `${ref.kind}\0${ref.id}`;
}

function freezeRef(ref: ItemRef): ItemRef {
  return Object.freeze({ kind: ref.kind, id: ref.id });
}

function isItemRef(value: unknown): value is ItemRef {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return typeof record.kind === "string" && typeof record.id === "string";
}

function isValidRound(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

function collectFirstUseRounds(
  events: readonly SessionEvent[],
): Map<string, number> {
  const firstUseByKey = new Map<string, number>();
  for (const event of events) {
    if (!event || typeof event !== "object" || event.type !== "use") {
      continue;
    }
    if (!isItemRef(event.item) || !isValidRound(event.round)) {
      continue;
    }
    const key = refKey(event.item);
    const existing = firstUseByKey.get(key);
    if (existing === undefined || event.round < existing) {
      firstUseByKey.set(key, event.round);
    }
  }
  return firstUseByKey;
}

function describeItemStatus(
  initiallyChecked: boolean,
  selected: boolean,
  firstUseRound: number | null,
): { status: SaveQuestionItemSelectionStatus; description: string } {
  if (initiallyChecked) {
    const roundSuffix =
      firstUseRound === null ? "" : ` (first used in round ${firstUseRound})`;
    if (selected) {
      return {
        status: "used-selected",
        description: `Used in this session${roundSuffix}`,
      };
    }
    return {
      status: "used-deselected",
      description: `Used in this session${roundSuffix} — deselected`,
    };
  }
  if (selected) {
    return {
      status: "unused-selected",
      description: "Unused in this session — manually checked",
    };
  }
  return {
    status: "unused-unselected",
    description: "Unused in this session",
  };
}

/**
 * Derive read-only first-use context for every item in a save question using
 * the question's original defaults and matching session events.
 *
 * Matches strictly by typed `ItemRef` (`kind` and `id`). Never mutates
 * `question`, `events`, or `state`.
 */
export function describeSaveQuestionFirstUse(
  question: SaveQuestion,
  events: readonly SessionEvent[],
  state: SaveQuestionViewState = {},
): SaveQuestionFirstUseContext {
  const firstUseByKey = collectFirstUseRounds(events);
  const selectedKeys = new Set<string>();
  const sourceSelection =
    state.selected ??
    question.items.filter((item) => item.checked).map((item) => item.ref);

  for (const ref of sourceSelection) {
    if (isItemRef(ref)) {
      selectedKeys.add(refKey(ref));
    }
  }

  const items: SaveQuestionFirstUseItemContext[] = question.items.map(
    (entry) => {
      const key = refKey(entry.ref);
      const initiallyChecked = entry.checked;
      const selected = selectedKeys.has(key);
      // Only attach a first-use round for items that were initially checked in
      // the question defaults so later arrivals cannot rewrite prompt history.
      const firstUseRound = initiallyChecked
        ? (firstUseByKey.get(key) ?? null)
        : null;
      const { status, description } = describeItemStatus(
        initiallyChecked,
        selected,
        firstUseRound,
      );
      return Object.freeze({
        ref: freezeRef(entry.ref),
        label: entry.label,
        initiallyChecked,
        selected,
        status,
        firstUseRound,
        description,
      });
    },
  );

  return Object.freeze({
    suggestedName: question.suggestedName,
    items: Object.freeze(items),
  });
}

/**
 * Render the save question form with first-recorded-round use context beside
 * each item label while preserving the draft name and current checkboxes.
 */
export function saveQuestionFirstUseContextView(
  question: SaveQuestion,
  events: readonly SessionEvent[],
  state: SaveQuestionViewState = {},
): PickerView {
  const context = describeSaveQuestionFirstUse(question, events, state);
  const name = state.name ?? question.suggestedName;
  const children: ViewNode[] = [el("h2", {}, "Save a belt?")];

  if (state.message !== undefined && state.message.length > 0) {
    children.push(el("p", { class: "error", role: "status" }, state.message));
  }

  children.push(
    el(
      "label",
      {},
      "Belt name",
      el("input", {
        type: "text",
        name: "name",
        value: name,
        maxlength: "64",
        required: true,
      }),
    ),
    el(
      "fieldset",
      {},
      el("legend", {}, "Items to include"),
      ...context.items.map((item, index) => {
        const statusId = `save-item-status-${index}`;
        return el(
          "div",
          {},
          el(
            "label",
            {},
            el("input", {
              type: "checkbox",
              name: "selected",
              value: String(index),
              ...(item.selected ? { checked: true } : {}),
              "aria-describedby": statusId,
            }),
            item.label,
            el("small", {}, ` (${item.ref.kind}: ${item.ref.id})`),
          ),
          " ",
          el("small", { id: statusId }, item.description),
        );
      }),
    ),
    el("button", { type: "submit", name: "choice", value: "save" }, "Save"),
    el(
      "button",
      {
        type: "submit",
        name: "choice",
        value: "not-now",
        formnovalidate: true,
      },
      "Not now",
    ),
    el(
      "button",
      {
        type: "submit",
        name: "choice",
        value: "never-in-project",
        formnovalidate: true,
      },
      "Don’t ask in this project",
    ),
  );

  return {
    title: "Save a belt",
    body: [actionForm(SAVE_QUESTION_ACTION, {}, ...children)],
    announcement: state.message ?? null,
  };
}

function one(values: ActionValues, key: string): string | null {
  const entries = values[key];
  return entries?.length === 1 ? (entries[0] ?? null) : null;
}

function problemText(problem: unknown): string {
  if (typeof problem === "string") return problem;
  if (problem && typeof problem === "object") {
    const record = problem as Record<string, unknown>;
    const message = typeof record.message === "string" ? record.message : "";
    const fix = typeof record.fix === "string" ? record.fix : "";
    return [message, fix].filter(Boolean).join(" ");
  }
  return String(problem);
}

function messageFor(result: SaveAnswerResult): string {
  if (result.status === "name-taken") return "That belt name is already taken.";
  if (result.status === "invalid") {
    return (
      result.problems.map(problemText).join(" ") ||
      "The belt could not be saved."
    );
  }
  if (result.status === "saved") return "Belt saved.";
  if (result.status === "opt-out")
    return "I won’t ask to save a belt again in this project.";
  return "Nothing was saved.";
}

const SAVE_WRITE_FAILURE_MESSAGE =
  "The belt could not be saved because writing to the library failed. Nothing was saved. Please try again.";

/**
 * Submit a picker action through the existing core answer handler and keep
 * first-use context, draft name, and checkbox edits on retry views.
 */
export async function submitSaveQuestionWithFirstUseContext(
  question: SaveQuestion,
  events: readonly SessionEvent[],
  values: ActionValues,
  put: (text: string, origin: "saved") => Promise<PutResult>,
): Promise<SaveQuestionSubmission> {
  const answer = saveQuestionAnswer(question, values);
  let result: SaveAnswerResult;
  try {
    result = await answerSaveQuestion(question, answer, put);
  } catch {
    result = {
      status: "invalid",
      problems: [SAVE_WRITE_FAILURE_MESSAGE],
    };
  }
  const choice = one(values, "choice");
  const shouldKeepForm = choice === "save" && result.status !== "saved";
  return {
    result,
    view: saveQuestionFirstUseContextView(question, events, {
      name: one(values, "name") ?? question.suggestedName,
      selected: shouldKeepForm
        ? (values.selected ?? []).flatMap((entry) => {
            if (!/^(0|[1-9][0-9]*)$/.test(entry)) return [];
            const item = question.items[Number(entry)];
            return item === undefined ? [] : [item.ref];
          })
        : undefined,
      message: messageFor(result),
    }),
  };
}
