import { chooseAuthorFromHistory } from "./author-load-history.ts";
import type { AuthorChoice } from "./star-author.ts";
import type { StarCommandResult } from "./star-command-state.ts";

export type AuthorMilestoneSelection =
  | {
      use: number;
      message: "ask-author" | "credit-author";
      author: AuthorChoice;
    }
  | { use: number; message: "ask-tool-belts" | "thank" | null; author: null };

/**
 * Pair one completed command's schedule result with its author, if needed.
 * The caller supplies history through that command, including its loads once.
 * The schedule already counts the entire command as at most one use.
 */
export function selectAuthorForMilestone(
  command: Readonly<StarCommandResult>,
  facts: Parameters<typeof chooseAuthorFromHistory>[0],
): AuthorMilestoneSelection {
  const use = command.state.uses;
  const message = command.counted ? command.message : null;
  if (message !== "ask-author" && message !== "credit-author") {
    return { use, message, author: null };
  }

  const author = chooseAuthorFromHistory(facts);
  return author === null
    ? { use, message: null, author: null }
    : { use, message, author };
}
