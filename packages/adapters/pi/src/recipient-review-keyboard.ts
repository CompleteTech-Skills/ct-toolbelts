/** Keyboard view of a recipient availability review. This screen emits intents only. */

import { chooseItems } from "../../../core/src/unavailable-items.ts";
import type { LoadableItem } from "../../../core/src/unavailable-items.ts";
import type { RecipientChoiceReview } from "../../../picker/src/recipient-choice-screen.ts";
import {
  createScreen,
  type ScreenAction,
  type ScreenEvent,
  type ScreenRow,
  type ScreenView,
} from "./screen.ts";

const ROW_UNAVAILABLE = "unavailable:";
const ROW_AVAILABLE = "available:";
const ACTION_PREFIX = "recipient-choice:";

export type RecipientReviewKeyboardIntent<T extends LoadableItem> =
  | {
      type: "continue";
      reviewId: string;
      choice: "load-all" | "load-rest";
      items: T[];
    }
  | { type: "cancel"; reviewId: string };

export type RecipientReviewKeyboard<T extends LoadableItem> = {
  render(width: number): string[];
  handleInput(data: string): void;
  refresh(review: RecipientChoiceReview<T>, notice?: string): void;
  snapshot(): ScreenView;
};

function clean(value: string): string {
  return value
    .replace(/(?:\x1b\]|)[\s\S]*?(?:\x07|\x1b\\|)/gu, " ")
    .replace(/(?:\x1b\[|)[0-?]*[ -/]*[@-~]/gu, " ")
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

function reasonName(reason: string): string {
  switch (reason) {
    case "repo-no-access":
      return "Repository not accessible";
    case "repo-not-checked":
      return "Repository access could not be checked";
    case "server-without-address":
      return "Local server missing and has no address";
    case "server-presence-not-checked":
      return "Local server presence could not be checked";
    default:
      return "Unavailable";
  }
}

function choiceLabel(choice: string): string {
  switch (choice) {
    case "load-all":
      return "Load all items";
    case "load-rest":
      return "Load remaining items";
    case "cancel":
      return "Cancel import";
    default:
      return choice;
  }
}

function skillDetails(item: Extract<LoadableItem, { kind: "skill" }>): string {
  return `Repository: ${clean(item.repo)}; Path: ${clean(item.path)}; Commit: ${clean(item.commit)}`;
}

function makeView<T extends LoadableItem>(
  review: RecipientChoiceReview<T>,
  notice?: string,
): ScreenView {
  const rows: ScreenRow[] = [];
  const unavailable = review.availability.unavailable.length;
  review.availability.unavailable.forEach((entry, index) => {
    const { item } = entry;
    const itemName = item.kind === "skill" ? item.name : item.server;
    const position =
      item.kind === "skill" && unavailable > 1
        ? ` (${index + 1} of ${unavailable})`
        : "";
    const identity = item.kind === "skill" ? `${skillDetails(item)}; ` : "";
    const tools =
      entry.tools.length > 0
        ? `; affected tools: ${entry.tools.map(clean).join(", ")}`
        : "";
    rows.push({
      id: `${ROW_UNAVAILABLE}${index}`,
      text: `Unavailable: ${clean(entry.label || itemName)}${position}`,
      detail: `${identity}${reasonName(entry.reason)}; ${clean(entry.message)}${tools}`,
      selected: false,
    });
  });
  review.availability.available.forEach((item, index) => {
    const name = item.kind === "skill" ? item.name : item.server;
    const detail =
      item.kind === "tool"
        ? `available; tools: ${item.tools.map((tool) => clean(tool.name)).join(", ") || "none listed"}`
        : `available; ${skillDetails(item)}`;
    rows.push({
      id: `${ROW_AVAILABLE}${index}`,
      text: `Available: ${clean(name)}`,
      detail,
      selected: false,
    });
  });

  const choices = review.availability.choices;
  const actions: ScreenAction[] = choices.map((choice) => ({
    id: `${ACTION_PREFIX}${choice}`,
    label: choiceLabel(choice),
    enabled: true,
    confirm: choice !== "cancel",
  }));
  const available = review.availability.available.length;
  const notices = [
    `${unavailable} unavailable, ${available} available. Review ${clean(review.reviewId)}.`,
  ];
  if (notice !== undefined && clean(notice) !== "") notices.push(clean(notice));

  return {
    title: `Availability: ${clean(review.beltName)} (${clean(review.beltVersion)})`,
    query: "",
    notices,
    rows,
    actions,
  };
}

function resolve<T extends LoadableItem>(
  event: ScreenEvent,
  review: RecipientChoiceReview<T>,
): RecipientReviewKeyboardIntent<T> | null {
  if (event.type === "close") {
    return { type: "cancel", reviewId: review.reviewId };
  }
  if (event.type !== "action" || !event.actionId.startsWith(ACTION_PREFIX)) {
    return null;
  }
  const choice = event.actionId.slice(ACTION_PREFIX.length);
  if (
    !review.availability.choices.includes(
      choice as (typeof review.availability.choices)[number],
    )
  ) {
    return null;
  }
  const result = chooseItems(review.availability, choice);
  if (result.status === "cancelled") {
    return { type: "cancel", reviewId: review.reviewId };
  }
  if (
    result.status !== "continue" ||
    (choice !== "load-all" && choice !== "load-rest")
  ) {
    return null;
  }
  return {
    type: "continue",
    reviewId: review.reviewId,
    choice,
    items: result.items,
  };
}

/** Create a keyboard review screen; continuation is an emitted intent only. */
export function createRecipientReviewKeyboard<T extends LoadableItem>(
  initialReview: RecipientChoiceReview<T>,
  emit: (intent: RecipientReviewKeyboardIntent<T>) => void,
  notice?: string,
): RecipientReviewKeyboard<T> {
  let currentReview = initialReview;
  const screen = createScreen(makeView(currentReview, notice), (event) => {
    const intent = resolve(event, currentReview);
    if (intent !== null) emit(intent);
  });
  return {
    render(width) {
      return screen.render(width);
    },
    handleInput(data) {
      screen.handleInput(data);
    },
    refresh(nextReview, nextNotice) {
      currentReview = nextReview;
      screen.update(makeView(currentReview, nextNotice));
    },
    snapshot() {
      return makeView(currentReview, notice);
    },
  };
}
