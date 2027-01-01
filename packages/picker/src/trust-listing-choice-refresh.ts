/** Refresh a proposal-only trust choice against the latest merged listing facts. */

import {
  trustTargetFromPublisher,
  type TrustTargetFromPublisherInput,
} from "./trust-target-from-publisher.ts";
import {
  readTrustScopeSelection,
  type TrustScopeReviewTarget,
  type TrustScopeSelectionResult,
} from "./trust-scope-review.ts";
import type { ActionValues } from "./picker-view.ts";

export type TrustListingChoiceRefresh = {
  readonly target: TrustScopeReviewTarget;
  readonly selection: TrustScopeSelectionResult;
  readonly message: string;
};

function sameRepository(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}

/** Rebuild the displayed choices and re-read the submitted choice using current evidence. */
export function refreshTrustListingChoice(
  previous: TrustScopeReviewTarget,
  currentInput: TrustTargetFromPublisherInput,
  values: ActionValues,
): TrustListingChoiceRefresh {
  const target =
    currentInput.listings.length === 0
      ? Object.freeze({
          reviewId: currentInput.reviewId,
          skillId: currentInput.skillId,
          skillName: currentInput.skillName,
          repo: previous.repo,
          path: previous.path,
          provider: { status: "unknown" as const },
          sources: Object.freeze([] as string[]),
        })
      : trustTargetFromPublisher(currentInput);
  const departedSources = previous.sources.filter(
    (source) => !target.sources.includes(source),
  );
  const sameFolder =
    sameRepository(previous.repo, target.repo) && previous.path === target.path;
  const providerChanged =
    previous.provider.status === "verified" &&
    (target.provider.status !== "verified" ||
      previous.provider.id !== target.provider.id);
  const notes: string[] = [];

  if (departedSources.length > 0) {
    notes.push(
      `${departedSources.join(", ")} left the current listing evidence.`,
    );
  }
  if (target.sources.length === 0) {
    notes.push(
      "No listing source has verified matching membership and revision evidence.",
    );
  }
  if (providerChanged && previous.provider.status === "verified") {
    notes.push(
      `Provider ${previous.provider.name} left the current publisher evidence; choose again for any replacement provider.`,
    );
  }
  if (!sameFolder) {
    notes.push(
      "The repository or folder changed; the previous trust proposal is no longer current.",
    );
  }

  const selection: TrustScopeSelectionResult = !sameFolder
    ? {
        status: "invalid",
        message:
          "This trust review changed folders; choose again from the current review.",
      }
    : providerChanged && values.scope?.[0] === "provider"
      ? {
          status: "invalid",
          message:
            "Publisher evidence changed; choose the provider again from the current review.",
        }
      : readTrustScopeSelection(values, target);

  return Object.freeze({
    target,
    selection,
    message:
      notes.length > 0
        ? notes.join(" ")
        : "Listing evidence is current; choices were rebuilt from the supplied facts.",
  });
}
