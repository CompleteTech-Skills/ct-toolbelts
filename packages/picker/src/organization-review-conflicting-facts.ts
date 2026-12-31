/** Read-only explanation of supplied organization membership observations. */

import type {
  Membership,
  OwnOrganization,
} from "../../core/src/own-organization.ts";
import { noOrganizations } from "../../core/src/own-organization.ts";
import { el, type PickerView } from "./picker-view.ts";

export type OrganizationMembershipObservation = {
  readonly login: string;
  readonly membership: Membership;
};

const UNAVAILABLE_WARNING =
  "GitHub membership could not be checked. Confirm to mark this organization without confirmed membership.";
const NOT_MEMBER_REASON =
  "GitHub reports that the user is not a member of this organization.";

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

type Resolution = {
  readonly membership: Membership;
  readonly observations: readonly Membership[];
  readonly explanation: string;
};

/** Keep the refresh resolver's exact-login, fail-closed membership behavior. */
function resolve(
  facts: readonly OrganizationMembershipObservation[],
  login: string,
): Resolution {
  const observations: Membership[] = [];
  let sawMember = false;
  let sawUnavailable = false;
  let sawNotMember = false;
  for (const fact of facts) {
    if (normalizedLogin(fact.login) !== login) continue;
    const membership: unknown = fact.membership;
    if (membership === "not-member") {
      observations.push("not-member");
      sawNotMember = true;
      continue;
    }
    if (membership === "member") {
      observations.push("member");
      sawMember = true;
    } else {
      observations.push("unavailable");
      sawUnavailable = true;
    }
  }
  if (observations.length === 0) {
    return {
      membership: "unavailable",
      observations,
      explanation: "No membership observations were supplied for this login.",
    };
  }
  if (sawNotMember) {
    return {
      membership: "not-member",
      observations,
      explanation: NOT_MEMBER_REASON,
    };
  }
  if (sawMember && !sawUnavailable) {
    return {
      membership: "member",
      observations,
      explanation: "The supplied membership observations agree: member.",
    };
  }
  if (sawMember && sawUnavailable) {
    return {
      membership: "unavailable",
      observations,
      explanation: `${UNAVAILABLE_WARNING} Supplied observations disagree: some report member and others report unavailable.`,
    };
  }
  return {
    membership: "unavailable",
    observations,
    explanation: UNAVAILABLE_WARNING,
  };
}

/** Build a descriptive detail section without changing saved organization state. */
export function organizationReviewConflictingFacts(
  organizations: readonly OwnOrganization[] = noOrganizations,
  facts: readonly OrganizationMembershipObservation[] = [],
): PickerView {
  const body = [
    el(
      "p",
      {},
      "This read-only detail compares stored organization status with the latest supplied membership observations. It does not check GitHub or change the stored status.",
    ),
  ];

  if (organizations.length === 0) {
    const empty =
      "No organizations are marked as yours. No provider, including CompleteTech-Skills, receives special treatment.";
    body.push(el("p", {}, empty));
    return {
      title: "Organization membership facts",
      body,
      announcement: empty,
    };
  }

  for (const organization of organizations) {
    const login = normalizedLogin(organization.login);
    const resolution =
      login === null
        ? {
            membership: "unavailable" as const,
            observations: [] as readonly Membership[],
            explanation:
              "No membership observations were supplied for this login.",
          }
        : resolve(facts, login);
    const recorded =
      organization.membership === "confirmed" ? "confirmed" : "unchecked";
    const observations =
      resolution.observations.length === 0
        ? "none"
        : resolution.observations.join(", ");
    body.push(
      el(
        "section",
        {},
        el("h2", {}, organization.login),
        el("p", {}, `Stored status: ${recorded}.`),
        el("p", {}, `Latest resolved membership: ${resolution.membership}.`),
        el("p", {}, `Supplied observations: ${observations}.`),
        el("p", {}, resolution.explanation),
      ),
    );
  }

  return {
    title: "Organization membership facts",
    body,
    announcement: `Showing supplied membership observations for ${organizations.length} ${organizations.length === 1 ? "organization" : "organizations"}. Stored status is shown separately.`,
  };
}
