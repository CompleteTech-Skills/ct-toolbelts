/** Read-only comparison of saved organization records with supplied facts. */

import {
  noOrganizations,
  type MarkResult,
  type Membership,
  type OwnOrganization,
} from "../../core/src/own-organization.ts";
import {
  organizationWarningView,
  type OrganizationWarningReview,
} from "./organization-warning-view.ts";
import { organizationListView } from "./organization-list-view.ts";
import { organizationReviewEvidenceCoverage } from "./organization-review-evidence-coverage.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
} from "./picker-view.ts";

export type OrganizationMembershipFact = {
  readonly login: string;
  readonly membership: Membership;
};

export const ORGANIZATION_MEMBERSHIP_OVERVIEW_ACTION =
  "organization-membership-review";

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

function singleValue(values: ActionValues, key: string): string | null {
  const entry = Object.hasOwn(values, key) ? values[key] : undefined;
  return Array.isArray(entry) && entry.length === 1 ? entry[0] : null;
}

/** Same exact-login and conflict behavior as the membership review refresh. */
function latestMembership(
  facts: readonly OrganizationMembershipFact[],
  login: string,
): Membership {
  let sawMember = false;
  let sawUnavailable = false;
  for (const fact of facts) {
    if (normalizedLogin(fact.login) !== login) continue;
    if (fact.membership === "not-member") return "not-member";
    if (fact.membership === "member") sawMember = true;
    else sawUnavailable = true;
  }
  return sawMember && !sawUnavailable ? "member" : "unavailable";
}

function reviewFor(
  login: string,
  membership: Membership,
  organizations: readonly OwnOrganization[],
  recorded: OwnOrganization["membership"],
): OrganizationWarningReview {
  let outcome: MarkResult;
  if (membership === "not-member") {
    outcome = { status: "refused", reason: NOT_MEMBER_REASON };
  } else if (membership === "unavailable") {
    outcome = { status: "needs-confirmation", warning: UNAVAILABLE_WARNING };
  } else {
    outcome = {
      status: "marked",
      organizations: [{ login, membership: "confirmed" }],
      warning: null,
    };
  }
  const review = organizationWarningView(login, outcome);
  const view: PickerView = {
    ...review.view,
    body: [
      el(
        "p",
        {},
        `Recorded status: ${recordedText(recorded)}. Latest supplied check: ${membership}.`,
      ),
      ...review.view.body,
      actionForm(
        "cancel",
        {},
        el("button", { type: "submit" }, "Cancel and return to organizations"),
      ),
    ],
  };
  return { ...review, view };
}

function recordedText(membership: OwnOrganization["membership"]): string {
  return membership === "confirmed" ? "confirmed" : "unchecked";
}

/** Show saved status beside the latest supplied evidence, without writing either. */
export function organizationMembershipOverview(
  organizations: readonly OwnOrganization[] = noOrganizations,
  facts: readonly OrganizationMembershipFact[] = [],
): PickerView {
  const coverage = organizationReviewEvidenceCoverage(organizations, facts);
  const body = [
    el(
      "p",
      {},
      "This read-only overview compares each saved organization with the supplied membership facts.",
    ),
    el(
      "section",
      {},
      el("h2", {}, "Review batch coverage"),
      el(
        "p",
        {},
        `Not observed in this batch: ${coverage.notObserved.join(", ") || "none"}.`,
      ),
      el(
        "p",
        {},
        `Only unavailable observations: ${coverage.unavailableOnly.join(", ") || "none"}.`,
      ),
      el(
        "p",
        {},
        `Definite result observed: ${coverage.definite.join(", ") || "none"}.`,
      ),
      el(
        "p",
        {},
        `Conflicting observations resolved as unavailable: ${coverage.conflicted.join(", ") || "none"}.`,
      ),
      el(
        "p",
        {},
        "A missing observation does not confirm membership. Coverage describes only this supplied batch.",
      ),
    ),
  ];
  if (organizations.length === 0) {
    body.push(
      el(
        "p",
        {},
        "No organizations are marked as yours. No provider is automatically considered your own.",
      ),
    );
    return {
      title: "Organization membership overview",
      body,
      announcement:
        "No organizations are marked as yours. No provider is automatically considered your own.",
    };
  }

  body.push(
    el(
      "p",
      {},
      "The recorded status is your saved review. The latest check describes only the supplied facts; it does not change that record or grant permissions.",
    ),
  );
  for (const organization of organizations) {
    const login = normalizedLogin(organization.login);
    const latest =
      login === null ? "unavailable" : latestMembership(facts, login);
    const recorded = recordedText(organization.membership);
    const latestText =
      latest === "member"
        ? "member"
        : latest === "not-member"
          ? "not-member"
          : "unavailable";
    const notes = [
      el("p", {}, `Recorded: ${recorded}. Latest check: ${latestText}.`),
    ];
    if (organization.membership === "confirmed" && latest === "unavailable") {
      notes.push(
        el(
          "p",
          {},
          "This entry was previously confirmed; the latest evidence is unavailable, so the saved confirmed status remains recorded.",
        ),
      );
    }
    if (latest === "unavailable") {
      notes.push(
        el(
          "p",
          {},
          "New downloads and updates can follow your organization approval choice only when this organization is marked.",
        ),
      );
    }
    notes.push(
      actionForm(
        ORGANIZATION_MEMBERSHIP_OVERVIEW_ACTION,
        { organization: organization.login },
        el("button", { type: "submit" }, `Review ${organization.login}`),
      ),
    );
    body.push(el("section", {}, el("h2", {}, organization.login), ...notes));
  }
  return {
    title: "Organization membership overview",
    body,
    announcement: `Showing recorded status and latest membership evidence for ${organizations.length} ${organizations.length === 1 ? "organization" : "organizations"}.`,
  };
}

export type OrganizationMembershipOverviewResponse =
  | {
      readonly status: "review";
      readonly organization: string;
      readonly review: OrganizationWarningReview;
      readonly view: PickerView;
    }
  | { readonly status: "list" | "cancelled"; readonly view: PickerView };

/** Open only a review for an organization present in the supplied saved list. */
export function readOrganizationMembershipOverview(
  values: ActionValues,
  organizations: readonly OwnOrganization[] = noOrganizations,
  facts: readonly OrganizationMembershipFact[] = [],
): OrganizationMembershipOverviewResponse {
  const list = organizationMembershipOverview(organizations, facts);
  if (
    singleValue(values, "action") === "cancel" ||
    singleValue(values, "cancel") === "yes"
  ) {
    return { status: "cancelled", view: organizationListView(organizations) };
  }
  const login = normalizedLogin(singleValue(values, "organization"));
  if (
    singleValue(values, "action") !== ORGANIZATION_MEMBERSHIP_OVERVIEW_ACTION ||
    login === null
  ) {
    return { status: "list", view: list };
  }
  const organization = organizations.find(
    (entry) => normalizedLogin(entry.login) === login,
  );
  if (organization === undefined) return { status: "list", view: list };
  const review = reviewFor(
    login,
    latestMembership(facts, login),
    organizations,
    organization.membership,
  );
  return { status: "review", organization: login, review, view: review.view };
}
