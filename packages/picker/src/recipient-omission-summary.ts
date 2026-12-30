/** Plain text explanation of items a recipient chose to leave out. */

import type { LoadableItem } from "../../core/src/unavailable-items.ts";
import type {
  RecipientChoiceActionResult,
  RecipientChoiceReview,
  RecipientChoiceScreenOptions,
} from "./recipient-choice-screen.ts";

function countLabel(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

/**
 * Summarize the omissions only when load-rest succeeded against this exact
 * review. Returns null for cancellation, stale or other results, and no
 * omitted items.
 */
export function recipientOmissionSummary<T extends LoadableItem>(
  review: RecipientChoiceReview<T>,
  result: RecipientChoiceActionResult<T>,
  options?: Pick<RecipientChoiceScreenOptions, "reviewId">,
): string | null {
  const expectedReviewId =
    options?.reviewId !== undefined && options.reviewId.trim().length > 0
      ? options.reviewId
      : review.reviewId;
  if (
    result.status !== "continue" ||
    result.choice !== "load-rest" ||
    result.reviewId !== expectedReviewId ||
    review.availability.unavailable.length === 0
  ) {
    return null;
  }

  const unavailable = review.availability.unavailable;
  const omittedSkills = unavailable.filter(
    (entry) => entry.item.kind === "skill",
  );
  const omittedServers = unavailable.filter(
    (entry) => entry.item.kind === "tool",
  );
  const toolCount = omittedServers.reduce(
    (total, entry) => total + entry.tools.length,
    0,
  );
  const lines = [
    `Left out ${countLabel(omittedSkills.length, "skill", "skills")} and ${countLabel(toolCount, "tool", "tools")}.`,
  ];

  if (omittedSkills.length > 0) {
    lines.push("Skills:");
    for (const entry of omittedSkills) {
      if (entry.item.kind !== "skill") continue;
      lines.push(`- ${entry.item.repo} — ${entry.item.path}`);
    }
  }

  if (omittedServers.length > 0) {
    lines.push("Servers:");
    for (const entry of omittedServers) {
      if (entry.item.kind !== "tool") continue;
      const affectedTools =
        entry.tools.length > 0 ? entry.tools.join(", ") : "no affected tools";
      lines.push(
        `- ${entry.item.server} — ${affectedTools} — ${entry.message}`,
      );
    }
  }

  return lines.join("\n");
}
