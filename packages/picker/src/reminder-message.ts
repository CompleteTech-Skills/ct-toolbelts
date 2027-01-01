// Adapts the star schedule to the picker reminder used for idle delivery.

import type { StarMessage } from "../../core/src/star-message.ts";
import { repoPage, type ReminderMessage } from "./star-reminder-view.ts";

export type EligibleStarAuthor = { repo: string };

export type StarReminderMessageInput = {
  message: StarMessage;
  use: number;
  author?: EligibleStarAuthor | null;
};

const projectRepo = "CompleteTech-Skills/ct-toolbelts";

const reminderText: Record<Exclude<StarMessage, null>, string> = {
  "ask-tool-belts":
    "If Tool Belts has been useful, please consider starring this project on GitHub.",
  "ask-author":
    "If an author's work has been useful, please consider starring their repository on GitHub.",
  thank:
    "Thanks for starring Tool Belts. You can also recognize an author's work with a GitHub star.",
  "credit-author":
    "Please consider starring this author's repository to recognize their work.",
};

/** Convert a scheduled message into the picker shape, without selecting an author. */
export function createStarReminderMessage(
  input: StarReminderMessageInput,
): ReminderMessage | null {
  const { message, use, author } = input;
  if (message === null) return null;
  if (!Number.isSafeInteger(use) || use < 1) {
    throw new TypeError("Star reminder use must be a positive safe integer");
  }

  const needsAuthor = message === "ask-author" || message === "credit-author";
  let repo = projectRepo;
  if (needsAuthor) {
    if (!author || typeof author.repo !== "string") return null;
    repo = author.repo;
  }

  try {
    repoPage(repo);
  } catch {
    return null;
  }

  return {
    id: `star-${use}-${message}`,
    text: reminderText[message],
    repo,
  };
}
