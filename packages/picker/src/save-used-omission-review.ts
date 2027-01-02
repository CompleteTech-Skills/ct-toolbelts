/** Review panel listing explicitly unchecked used items in first-use order with non-submitting keyboard return actions. */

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
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";
import {
  INVALID_SELECTION_MESSAGE,
  MULTIPLE_NAMES_MESSAGE,
  SAVE_QUESTION_ACTION,
  saveQuestionAnswer,
  type SaveQuestionViewState,
} from "./save-belt-screen.ts";
import { describeSaveQuestionFirstUse } from "./save-question-first-use-context.ts";

/** Prefix for non-submitting submit-button choices that focus an omitted used item. */
export const RETURN_TO_OMITTED_PREFIX = "return-to-omitted:";

const SAVE_WRITE_FAILURE_MESSAGE =
  "The belt could not be saved because writing to the library failed. Nothing was saved. Please try again.";

export type OmittedUsedItemEntry = {
  readonly ref: ItemRef;
  readonly label: string;
  readonly index: number;
  readonly firstUseRound: number | null;
  readonly roundEvidence: "recorded" | "missing";
  readonly tiedInRound: boolean;
  readonly focusTargetId: string;
  readonly returnChoice: string;
  readonly description: string;
};

export type UnusedSuggestionEntry = {
  readonly ref: ItemRef;
  readonly label: string;
  readonly index: number;
  readonly selected: boolean;
  readonly status: "unused-selected" | "unused-unselected";
  readonly focusTargetId: string;
  readonly description: string;
};

export type SaveUsedOmissionReview = {
  readonly suggestedName: string;
  readonly omittedUsed: readonly OmittedUsedItemEntry[];
  readonly unusedSuggestions: readonly UnusedSuggestionEntry[];
};

export type SaveUsedOmissionViewState = SaveQuestionViewState & {
  readonly focusTargetId?: string | null;
};

export type SaveUsedOmissionSubmission = {
  readonly action: "returned" | "invalid-return" | "answered";
  readonly saved: boolean;
  readonly result: SaveAnswerResult | null;
  readonly focusTargetId: string | null;
  readonly review: SaveUsedOmissionReview;
  readonly view: PickerView;
};

type FirstUseOrder = {
  round: number;
  eventIndex: number;
};

function refKey(ref: ItemRef): string {
  return `${ref.kind}\0${ref.id}`;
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

function isNonNegativeIndex(value: string): boolean {
  return /^(0|[1-9][0-9]*)$/.test(value);
}

function one(values: ActionValues, key: string): string | null {
  const entries = values[key];
  return entries?.length === 1 ? (entries[0] ?? null) : null;
}

/** Stable DOM id for each item checkbox in the save review form. */
export function saveItemCheckboxId(index: number): string {
  return `save-item-checkbox-${index}`;
}

/** Form choice value for returning keyboard focus to an omitted used item. */
export function returnToOmittedChoice(index: number): string {
  return `${RETURN_TO_OMITTED_PREFIX}${index}`;
}

function collectFirstUseOrder(
  events: readonly SessionEvent[],
): Map<string, FirstUseOrder> {
  const orderByKey = new Map<string, FirstUseOrder>();
  for (let eventIndex = 0; eventIndex < events.length; eventIndex++) {
    const event = events[eventIndex];
    if (!event || typeof event !== "object" || event.type !== "use") {
      continue;
    }
    if (!isItemRef(event.item) || !isValidRound(event.round)) {
      continue;
    }
    const key = refKey(event.item);
    const existing = orderByKey.get(key);
    if (existing === undefined || event.round < existing.round) {
      orderByKey.set(key, { round: event.round, eventIndex });
    }
  }
  return orderByKey;
}

function describeOmittedEntry(
  firstUseRound: number | null,
  tiedInRound: boolean,
): string {
  if (firstUseRound === null) {
    return "First-use round unavailable — deselected";
  }
  const tieSuffix = tiedInRound ? " (tied in the same round)" : "";
  return `First used in round ${firstUseRound}${tieSuffix} — deselected`;
}

/**
 * Derive the omission review model from `describeSaveQuestionFirstUse`.
 *
 * Explicitly unchecked used items are ordered by earliest recorded round,
 * then by first valid use event index within that round, then by question
 * row index. Items with missing round evidence appear after recorded rounds.
 * Unused suggestions are kept in a separate list regardless of manual checks.
 */
export function buildSaveUsedOmissionReview(
  question: SaveQuestion,
  events: readonly SessionEvent[],
  state: SaveQuestionViewState = {},
): SaveUsedOmissionReview {
  const context = describeSaveQuestionFirstUse(question, events, state);
  const firstUseOrderByKey = collectFirstUseOrder(events);

  const rawOmitted: Array<{
    index: number;
    eventIndex: number | null;
    ref: ItemRef;
    label: string;
    firstUseRound: number | null;
  }> = [];
  const unusedSuggestions: UnusedSuggestionEntry[] = [];

  for (let index = 0; index < context.items.length; index++) {
    const item = context.items[index];
    const focusTargetId = saveItemCheckboxId(index);
    if (item.status === "used-deselected") {
      const order = firstUseOrderByKey.get(refKey(item.ref));
      rawOmitted.push({
        index,
        eventIndex: order ? order.eventIndex : null,
        ref: item.ref,
        label: item.label,
        firstUseRound: item.firstUseRound,
      });
    } else if (
      item.status === "unused-unselected" ||
      item.status === "unused-selected"
    ) {
      unusedSuggestions.push(
        Object.freeze({
          ref: item.ref,
          label: item.label,
          index,
          selected: item.selected,
          status: item.status,
          focusTargetId,
          description: item.description,
        }),
      );
    }
  }

  rawOmitted.sort((a, b) => {
    const aRound = a.firstUseRound ?? Number.POSITIVE_INFINITY;
    const bRound = b.firstUseRound ?? Number.POSITIVE_INFINITY;
    if (aRound !== bRound) return aRound - bRound;

    const aEvent = a.eventIndex ?? Number.POSITIVE_INFINITY;
    const bEvent = b.eventIndex ?? Number.POSITIVE_INFINITY;
    if (aEvent !== bEvent) return aEvent - bEvent;

    return a.index - b.index;
  });

  const roundCounts = new Map<number, number>();
  for (const item of rawOmitted) {
    if (item.firstUseRound !== null) {
      roundCounts.set(
        item.firstUseRound,
        (roundCounts.get(item.firstUseRound) ?? 0) + 1,
      );
    }
  }

  const omittedUsed: OmittedUsedItemEntry[] = rawOmitted.map((item) => {
    const tiedInRound =
      item.firstUseRound !== null &&
      (roundCounts.get(item.firstUseRound) ?? 0) > 1;
    const roundEvidence = item.firstUseRound === null ? "missing" : "recorded";
    return Object.freeze({
      ref: item.ref,
      label: item.label,
      index: item.index,
      firstUseRound: item.firstUseRound,
      roundEvidence,
      tiedInRound,
      focusTargetId: saveItemCheckboxId(item.index),
      returnChoice: returnToOmittedChoice(item.index),
      description: describeOmittedEntry(item.firstUseRound, tiedInRound),
    });
  });

  return Object.freeze({
    suggestedName: context.suggestedName,
    omittedUsed: Object.freeze(omittedUsed),
    unusedSuggestions: Object.freeze(unusedSuggestions),
  });
}

function renderOmittedSection(review: SaveUsedOmissionReview): ViewElement {
  if (review.omittedUsed.length === 0) {
    return el(
      "section",
      { "aria-label": "Omitted used items" },
      el("h3", {}, "Omitted used items"),
      el("p", {}, "All used items are currently selected."),
    );
  }

  return el(
    "section",
    { "aria-label": "Omitted used items" },
    el("h3", {}, "Omitted used items"),
    el(
      "p",
      {},
      "Used items you unchecked, in order of first use. Returning to an item moves focus to its checkbox without saving or re-checking it.",
    ),
    el(
      "ol",
      {},
      ...review.omittedUsed.map((entry) =>
        el(
          "li",
          {},
          el("strong", {}, entry.label),
          el("small", {}, ` (${entry.ref.kind}: ${entry.ref.id})`),
          " — ",
          entry.description,
          " ",
          el(
            "button",
            {
              type: "submit",
              name: "choice",
              value: entry.returnChoice,
              formnovalidate: true,
              "data-focus-target": entry.focusTargetId,
            },
            `Return to ${entry.label} (${entry.ref.kind}: ${entry.ref.id})`,
          ),
        ),
      ),
    ),
  );
}

function renderUnusedSection(review: SaveUsedOmissionReview): ViewElement {
  if (review.unusedSuggestions.length === 0) {
    return el(
      "section",
      { "aria-label": "Unused suggestions" },
      el("h3", {}, "Unused suggestions"),
      el("p", {}, "No unused suggestions were loaded."),
    );
  }

  return el(
    "section",
    { "aria-label": "Unused suggestions" },
    el("h3", {}, "Unused suggestions"),
    el(
      "ul",
      {},
      ...review.unusedSuggestions.map((entry) =>
        el(
          "li",
          {},
          entry.label,
          el("small", {}, ` (${entry.ref.kind}: ${entry.ref.id})`),
          " — ",
          entry.description,
        ),
      ),
    ),
  );
}

/**
 * Render the save draft form alongside the ordered omitted-used-items review
 * and a separate unused-suggestions section.
 */
export function saveUsedOmissionReviewView(
  question: SaveQuestion,
  events: readonly SessionEvent[],
  state: SaveUsedOmissionViewState = {},
): PickerView {
  const context = describeSaveQuestionFirstUse(question, events, state);
  const review = buildSaveUsedOmissionReview(question, events, state);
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
        const checkboxId = saveItemCheckboxId(index);
        return el(
          "div",
          {},
          el(
            "label",
            {},
            el("input", {
              id: checkboxId,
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
    renderOmittedSection(review),
    renderUnusedSection(review),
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

function decodeSelectedIndexes(
  question: SaveQuestion,
  entries: readonly string[],
): { selected: ItemRef[]; hasInvalid: boolean } {
  const selected: ItemRef[] = [];
  let hasInvalid = false;
  for (const entry of entries) {
    if (!isNonNegativeIndex(entry)) {
      hasInvalid = true;
      continue;
    }
    const item = question.items[Number(entry)];
    if (item === undefined) {
      hasInvalid = true;
      continue;
    }
    selected.push(item.ref);
  }
  return { selected, hasInvalid };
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

/**
 * Handle return-to-omitted keyboard actions and normal save question actions.
 *
 * Returning to an omitted item never calls `put`, never submits the save, and
 * never silently re-checks the item. The draft name and all manual choices
 * remain intact across return actions and validation errors.
 */
export async function submitSaveUsedOmissionReview(
  question: SaveQuestion,
  events: readonly SessionEvent[],
  values: ActionValues,
  put: (text: string, origin: "saved") => Promise<PutResult>,
): Promise<SaveUsedOmissionSubmission> {
  const shownQuestion = structuredClone(question);
  const action = [...(values.action ?? [])];
  const isValidAction = one({ action }, "action") === SAVE_QUESTION_ACTION;
  const choiceEntries = [...(values.choice ?? [])];
  const choice = one({ choice: choiceEntries }, "choice");
  const nameEntries = [...(values.name ?? [])];
  const hasMultipleNames =
    isValidAction && choice === "save" && nameEntries.length > 1;
  const submittedName =
    nameEntries.length === 1 ? (nameEntries[0] ?? null) : null;
  const name = hasMultipleNames
    ? ""
    : (submittedName ?? shownQuestion.suggestedName);
  const selectedEntries = [...(values.selected ?? [])];
  const { selected, hasInvalid: hasInvalidSelection } = decodeSelectedIndexes(
    shownQuestion,
    selectedEntries,
  );

  if (isValidAction && choice?.startsWith(RETURN_TO_OMITTED_PREFIX)) {
    const rawIndex = choice.slice(RETURN_TO_OMITTED_PREFIX.length);
    const review = buildSaveUsedOmissionReview(shownQuestion, events, {
      name,
      selected,
    });
    const target = isNonNegativeIndex(rawIndex)
      ? review.omittedUsed.find((entry) => entry.index === Number(rawIndex))
      : undefined;

    if (target === undefined) {
      const message =
        "That item is not in the omitted used items list. Your draft was kept and nothing was saved.";
      return {
        action: "invalid-return",
        saved: false,
        result: null,
        focusTargetId: null,
        review,
        view: saveUsedOmissionReviewView(shownQuestion, events, {
          name,
          selected,
          message,
          focusTargetId: null,
        }),
      };
    }

    const message = `Returned to ${target.label} (${target.ref.kind}: ${target.ref.id}). It remains unchecked and nothing was saved.`;
    return {
      action: "returned",
      saved: false,
      result: null,
      focusTargetId: target.focusTargetId,
      review,
      view: saveUsedOmissionReviewView(shownQuestion, events, {
        name,
        selected,
        message,
        focusTargetId: target.focusTargetId,
      }),
    };
  }

  let result: SaveAnswerResult;
  if (isValidAction && choice === "save" && hasInvalidSelection) {
    const problems = hasMultipleNames
      ? [MULTIPLE_NAMES_MESSAGE, INVALID_SELECTION_MESSAGE]
      : [INVALID_SELECTION_MESSAGE];
    result = { status: "invalid", problems };
  } else {
    const answer = saveQuestionAnswer(shownQuestion, {
      action,
      choice: choice === null ? [] : [choice],
      name: nameEntries,
      selected: selectedEntries,
    });
    try {
      result = await answerSaveQuestion(shownQuestion, answer, put);
    } catch {
      result = {
        status: "invalid",
        problems: [SAVE_WRITE_FAILURE_MESSAGE],
      };
    }
    if (hasMultipleNames && result.status === "invalid") {
      result = {
        status: "invalid",
        problems: [
          MULTIPLE_NAMES_MESSAGE,
          ...result.problems.filter(
            (problem) => problem !== "Invalid belt name.",
          ),
        ],
      };
    }
  }

  const shouldKeepForm = choice === "save" && result.status !== "saved";
  const viewState: SaveUsedOmissionViewState = {
    name,
    selected: shouldKeepForm ? selected : undefined,
    message: messageFor(result),
    focusTargetId: null,
  };
  const review = buildSaveUsedOmissionReview(shownQuestion, events, viewState);

  return {
    action: "answered",
    saved: result.status === "saved",
    result,
    focusTargetId: null,
    review,
    view: saveUsedOmissionReviewView(shownQuestion, events, viewState),
  };
}
