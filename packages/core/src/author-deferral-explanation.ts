import {
  chooseAuthorFromHistory,
  type AuthorHistoryCommand,
  type AuthorSkillMetadata,
} from "./author-load-history.ts";
import type { OwnOrganization } from "./own-organization.ts";
import { sayNotNow, type AuthorChoice } from "./star-author.ts";

export type AuthorDeferralExplanationInput = {
  readonly history: readonly AuthorHistoryCommand[];
  readonly metadata: readonly AuthorSkillMetadata[];
  readonly starred: readonly string[];
  readonly notNow: readonly string[];
  readonly ownOrganizations: readonly OwnOrganization[];
};

export type AuthorDeferralComparison = {
  readonly selected: AuthorChoice;
  readonly withoutDeferrals: AuthorChoice;
  readonly changedWinner: boolean;
  readonly allEligibleDeferred: boolean;
  readonly next: AuthorChoice | null;
};

function isDeferredRepo(
  notNow: readonly string[],
  targetRepo: string,
): boolean {
  for (const entry of notNow) {
    try {
      const [normalized] = sayNotNow([], entry);
      if (normalized === targetRepo) {
        return true;
      }
    } catch {
      // Match chooseAuthor: ignore invalid entries in notNow.
    }
  }
  return false;
}

function formatLoads(loads: number): string {
  return `${loads} load${loads === 1 ? "" : "s"}`;
}

/**
 * Compare the current author choice against the choice from the same history
 * without deferrals, using the existing selector and supplied metadata.
 *
 * Returns null when no eligible repository exists. Only eligible choices
 * returned by the selector are included, so private, excluded, own-org,
 * flagged, overridden, and starred repository names never appear.
 */
export function compareAuthorDeferralFromHistory(
  o: AuthorDeferralExplanationInput,
): AuthorDeferralComparison | null {
  const selected = chooseAuthorFromHistory(o);
  if (selected === null) {
    return null;
  }

  const withoutDeferrals = chooseAuthorFromHistory({ ...o, notNow: [] });
  if (withoutDeferrals === null) {
    throw new Error(
      "Author deferral comparison could not resolve winner without deferrals.",
    );
  }

  const changedWinner = selected.repo !== withoutDeferrals.repo;
  const allEligibleDeferred = isDeferredRepo(o.notNow, selected.repo);

  const afterDeferringSelected = chooseAuthorFromHistory({
    ...o,
    notNow: sayNotNow(o.notNow, selected.repo),
  });
  const next =
    afterDeferringSelected !== null &&
    afterDeferringSelected.repo !== selected.repo
      ? afterDeferringSelected
      : null;

  return {
    selected,
    withoutDeferrals,
    changedWinner,
    allEligibleDeferred,
    next,
  };
}

/**
 * Explain why the current author repository was selected with the active
 * deferrals compared to the same history without deferrals.
 *
 * Returns an empty string when no eligible repository exists.
 */
export function explainAuthorDeferralFromHistory(
  o: AuthorDeferralExplanationInput,
): string {
  const comparison = compareAuthorDeferralFromHistory(o);
  if (comparison === null) {
    return "";
  }

  const selectedSentence = `Next author: ${comparison.selected.repo} (${formatLoads(comparison.selected.loads)}).`;

  const changeSentence = comparison.changedWinner
    ? comparison.selected.loads === comparison.withoutDeferrals.loads
      ? `Deferral changed the winner from ${comparison.withoutDeferrals.repo} (${formatLoads(comparison.withoutDeferrals.loads)}, tied).`
      : `Deferral changed the winner from ${comparison.withoutDeferrals.repo} (${formatLoads(comparison.withoutDeferrals.loads)}).`
    : "Deferral did not change the winner.";

  const deferredSentence = comparison.allEligibleDeferred
    ? "Every eligible repository was deferred."
    : "Not every eligible repository was deferred.";

  const nextSentence =
    comparison.next !== null
      ? `Next eligible repository after Not now: ${comparison.next.repo} (${formatLoads(comparison.next.loads)}).`
      : "No other eligible repository is next.";

  return `${selectedSentence} ${changeSentence} ${deferredSentence} ${nextSentence}`;
}
