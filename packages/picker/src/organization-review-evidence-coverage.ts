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

const SAW_NOT_MEMBER = 1;
const SAW_MEMBER = 2;
const SAW_UNAVAILABLE = 4;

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

  const observed = new Map<string, number>();
  if (organizations.length > 0) {
    for (const fact of facts) {
      const login = normalizedLogin(fact.login);
      if (login === null) continue;
      let flags = observed.get(login) ?? 0;
      if (fact.membership === "not-member") flags |= SAW_NOT_MEMBER;
      else if (fact.membership === "member") flags |= SAW_MEMBER;
      else flags |= SAW_UNAVAILABLE;
      observed.set(login, flags);
    }
  }

  for (const organization of organizations) {
    const login = normalizedLogin(organization.login);
    const flags = login === null ? undefined : observed.get(login);
    if (flags === undefined) {
      notObserved.push(organization.login);
      continue;
    }

    const sawNotMember = (flags & SAW_NOT_MEMBER) !== 0;
    const sawMember = (flags & SAW_MEMBER) !== 0;
    const sawUnavailable = (flags & SAW_UNAVAILABLE) !== 0;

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
