import type { SuggestItem } from "../../core/src/belt-item-suggestion.ts";
import {
  selectOmittedBeltItem,
  type LaterSelection,
  type SingleItemLoadProposal,
  type SuggestionChoice,
} from "../../core/src/subset-later-selection.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export type SubsetLaterChoiceInput = {
  choice: SuggestionChoice;
  originalBeltRevision: string;
  currentBeltRevision: string;
  currentMembership: readonly string[];
};

export type SubsetLaterChoiceSubmission =
  | { status: "proposal"; proposal: SingleItemLoadProposal }
  | { status: "cancelled" }
  | { status: "fresh-selection-required"; message: string }
  | { status: "unavailable"; message: string }
  | { status: "needs-choice"; message: string };

const VIEW_TITLE = "Choose an omitted belt item";
const FRESH_SELECTION_MESSAGE =
  "The belt changed since this selection was made. Start a new selection before adding an omitted item.";
const UNAVAILABLE_CHOICE_MESSAGE =
  "No earlier belt selection is available for adding omitted items. Start a new selection first.";
const FULL_BELT_ADDED_MESSAGE =
  "The full belt was selected. Everything has already been added, so no omitted items remain.";
const ALL_ADDED_MESSAGE =
  "Everything from this belt has already been added. No omitted items remain.";
const ITEM_UNAVAILABLE_MESSAGE =
  "That item is no longer waiting to be added. Review the remaining items and choose again.";
const NEEDS_CHOICE_MESSAGE = "Choose one remaining omitted item or cancel.";

function singleValue(values: ActionValues, key: string): string | undefined {
  const value = Object.hasOwn(values, key) ? values[key] : undefined;
  if (!Array.isArray(value) || value.length !== 1) return undefined;
  return typeof value[0] === "string" ? value[0] : undefined;
}

function itemLabels(
  choice: SuggestionChoice,
  remaining: readonly SuggestItem[],
): Map<string, string> {
  const source = choice.status === "load" ? choice.canLoadLater : remaining;
  const counts = new Map<string, number>();
  for (const item of source) {
    counts.set(item.name, (counts.get(item.name) ?? 0) + 1);
  }
  const labels = new Map<string, string>();
  for (const item of remaining) {
    const duplicate = (counts.get(item.name) ?? 0) > 1;
    labels.set(
      item.id,
      duplicate
        ? `${item.kind}: ${item.name} (${item.id})`
        : `${item.kind}: ${item.name}`,
    );
  }
  return labels;
}

function cancelForm(): ViewNode {
  return actionForm(
    "choose-later-item",
    { choice: "cancel" },
    el(
      "fieldset",
      {},
      el(
        "legend",
        {},
        "Cancel choosing an omitted item. No item will be loaded.",
      ),
      el("button", { type: "submit" }, "Cancel"),
    ),
  );
}

function emptyMessage(choice: SuggestionChoice): string {
  if (choice.status === "load" && choice.canLoadLater.length === 0) {
    return FULL_BELT_ADDED_MESSAGE;
  }
  return ALL_ADDED_MESSAGE;
}

function unavailableMessage(
  choice: SuggestionChoice,
  remaining: readonly SuggestItem[],
): string {
  if (choice.status !== "load") return UNAVAILABLE_CHOICE_MESSAGE;
  if (remaining.length === 0) return emptyMessage(choice);
  return ITEM_UNAVAILABLE_MESSAGE;
}

/** Build the picker view for choosing one previously omitted belt member. */
export function subsetLaterChoiceView(
  input: SubsetLaterChoiceInput,
): PickerView {
  const selection = selectOmittedBeltItem({
    choice: input.choice,
    originalBeltRevision: input.originalBeltRevision,
    currentBeltRevision: input.currentBeltRevision,
    currentMembership: input.currentMembership,
  });

  if (selection.status === "fresh-selection-required") {
    return {
      title: VIEW_TITLE,
      body: [el("p", {}, FRESH_SELECTION_MESSAGE), cancelForm()],
      announcement: FRESH_SELECTION_MESSAGE,
    };
  }

  if (selection.status === "unavailable") {
    return {
      title: VIEW_TITLE,
      body: [el("p", {}, UNAVAILABLE_CHOICE_MESSAGE), cancelForm()],
      announcement: UNAVAILABLE_CHOICE_MESSAGE,
    };
  }

  if (selection.remaining.length === 0) {
    const message = emptyMessage(input.choice);
    return {
      title: VIEW_TITLE,
      body: [el("p", {}, message), cancelForm()],
      announcement: message,
    };
  }

  const labels = itemLabels(input.choice, selection.remaining);
  const count = selection.remaining.length;
  const announcement = `${count} omitted ${count === 1 ? "item" : "items"} available to load.`;

  return {
    title: VIEW_TITLE,
    body: [
      el(
        "p",
        {},
        "Choose one omitted item to propose loading into this session.",
      ),
      el(
        "ul",
        {},
        ...selection.remaining.map((item) => {
          const label = labels.get(item.id) ?? `${item.kind}: ${item.name}`;
          return el(
            "li",
            {},
            actionForm(
              "choose-later-item",
              {
                choice: "load",
                beltRevision: input.originalBeltRevision,
                selectedId: item.id,
              },
              el(
                "fieldset",
                {},
                el("legend", {}, label),
                el("p", {}, item.description),
                el("p", {}, `about ${item.tokens} tokens (estimate)`),
                el("button", { type: "submit" }, `Load ${label}`),
              ),
            ),
          );
        }),
      ),
      cancelForm(),
    ],
    announcement,
  };
}

/** Validate an explicit later-item submission and return the helper proposal. */
export function readLaterChoice(
  values: ActionValues,
  input: SubsetLaterChoiceInput,
): SubsetLaterChoiceSubmission {
  const action = singleValue(values, "choice");
  if (action === "cancel") {
    return { status: "cancelled" };
  }
  if (action !== "load") {
    return { status: "needs-choice", message: NEEDS_CHOICE_MESSAGE };
  }

  const submittedRevision = singleValue(values, "beltRevision");
  if (submittedRevision === undefined) {
    return { status: "needs-choice", message: NEEDS_CHOICE_MESSAGE };
  }
  if (
    submittedRevision !== input.originalBeltRevision ||
    submittedRevision !== input.currentBeltRevision
  ) {
    return {
      status: "fresh-selection-required",
      message: FRESH_SELECTION_MESSAGE,
    };
  }

  const selectedId = singleValue(values, "selectedId");
  if (selectedId === undefined || selectedId === "") {
    return { status: "needs-choice", message: NEEDS_CHOICE_MESSAGE };
  }

  const selection: LaterSelection = selectOmittedBeltItem({
    choice: input.choice,
    originalBeltRevision: input.originalBeltRevision,
    currentBeltRevision: input.currentBeltRevision,
    currentMembership: input.currentMembership,
    selectedId,
  });

  if (selection.status === "fresh-selection-required") {
    return {
      status: "fresh-selection-required",
      message: FRESH_SELECTION_MESSAGE,
    };
  }

  if (selection.status === "unavailable") {
    return {
      status: "unavailable",
      message: unavailableMessage(input.choice, selection.remaining),
    };
  }

  if (selection.proposal === null) {
    return { status: "needs-choice", message: NEEDS_CHOICE_MESSAGE };
  }

  return { status: "proposal", proposal: selection.proposal };
}
