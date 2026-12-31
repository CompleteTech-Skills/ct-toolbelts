import type { OwnOrganization } from "../../core/src/own-organization.ts";

export type OrganizationReviewEvidenceFact = {
  readonly login: string;
  readonly membership: "member" | "not-member" | "unavailable";
};

export type OrganizationReviewEvidenceCoverage = {
  /** Saved entries with no matching login in this supplied batch. */
  readonly notObserved: readonly string[];
  /** Matching entries whose observations are all explicitly unavailable. */
  readonly unavailableOnly: readonly string[];
  /** Entries whose existing review resolution is a definite result. */
  readonly definite: readonly string[];
  /** Entries with member and unavailable observations; refresh resolves these unavailable. */
  readonly conflicted: readonly string[];
};

function normalizedLogin(value: unknown): string | null {
  if (
    typeof value !== "string" ||
    value.length < 1 ||
    value.length > 39 ||
    !/^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/.test(value)
  ) {
    return null;
  }
  return value.toLowerCase();
}

/**
 * Summarize only the saved entries and facts supplied for this review batch.
 * Matching and conflict resolution follow the organization review refresh:
 * not-member wins, while member mixed with unavailable is unresolved.
 */
export function organizationReviewEvidenceCoverage(
  organizations: readonly OwnOrganization[] = [],
  facts: readonly OrganizationReviewEvidenceFact[] = [],
): OrganizationReviewEvidenceCoverage {
  const notObserved: string[] = [];
  const unavailableOnly: string[] = [];
  const definite: string[] = [];
  const conflicted: string[] = [];

  for (const organization of organizations) {
    const login = normalizedLogin(organization.login);
    const matching = facts.filter(
      (fact) => login !== null && normalizedLogin(fact.login) === login,
    );
    if (matching.length === 0) {
      notObserved.push(organization.login);
      continue;
    }

    let sawMember = false;
    let sawUnavailable = false;
    let sawNotMember = false;
    for (const fact of matching) {
      if (fact.membership === "not-member") sawNotMember = true;
      else if (fact.membership === "member") sawMember = true;
      else sawUnavailable = true;
    }

    if (sawNotMember || (sawMember && !sawUnavailable)) {
      definite.push(organization.login);
    } else if (sawMember && sawUnavailable) {
      conflicted.push(organization.login);
    } else {
      unavailableOnly.push(organization.login);
    }
  }

  return { notObserved, unavailableOnly, definite, conflicted };
}
