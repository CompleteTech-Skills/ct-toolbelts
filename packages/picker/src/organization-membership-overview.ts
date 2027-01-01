/** Read-only, paginated comparison of saved organizations with supplied facts. */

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
export const ORGANIZATION_MEMBERSHIP_PREVIOUS_PAGE_ACTION =
  "organization-membership-previous-page";
export const ORGANIZATION_MEMBERSHIP_NEXT_PAGE_ACTION =
  "organization-membership-next-page";
export const ORGANIZATION_MEMBERSHIP_PAGE_SIZE = 5;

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
  )
    return null;
  return value.toLowerCase();
}

function singleValue(values: ActionValues, key: string): string | null {
  const entry = Object.hasOwn(values, key) ? values[key] : undefined;
  return Array.isArray(entry) && entry.length === 1 ? entry[0] : null;
}

function requestedPage(values: ActionValues): number {
  const raw = singleValue(values, "page");
  if (raw === null || !/^(0|[1-9][0-9]*)$/.test(raw)) return 0;
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : 0;
}

function pageCount(count: number): number {
  return Math.max(1, Math.ceil(count / ORGANIZATION_MEMBERSHIP_PAGE_SIZE));
}

function boundedPage(page: number, count: number): number {
  return Math.min(Math.max(page, 0), pageCount(count) - 1);
}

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
  page: number,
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
        `Recorded status: ${recorded}. Latest supplied check: ${membership}.`,
      ),
      ...review.view.body,
      actionForm(
        "cancel",
        { returnOrganization: login, page: String(page) },
        el("button", { type: "submit" }, "Cancel and return to organizations"),
      ),
    ],
  };
  return { ...review, view };
}

/** Display one page while keeping saved status separate from supplied evidence. */
export function organizationMembershipOverview(
  organizations: readonly OwnOrganization[] = noOrganizations,
  facts: readonly OrganizationMembershipFact[] = [],
  page = 0,
): PickerView {
  const currentPage = boundedPage(page, organizations.length);
  const start = currentPage * ORGANIZATION_MEMBERSHIP_PAGE_SIZE;
  const end = Math.min(
    start + ORGANIZATION_MEMBERSHIP_PAGE_SIZE,
    organizations.length,
  );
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
    el(
      "p",
      {},
      `Showing ${start + 1}-${end} of ${organizations.length} organizations.`,
    ),
  );
  for (const organization of organizations.slice(start, end)) {
    const login = normalizedLogin(organization.login);
    const latest =
      login === null ? "unavailable" : latestMembership(facts, login);
    const notes = [
      el(
        "p",
        {},
        `Recorded: ${organization.membership}. Latest check: ${latest}.`,
      ),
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
        { organization: organization.login, page: String(currentPage) },
        el("button", { type: "submit" }, `Review ${organization.login}`),
      ),
    );
    body.push(el("section", {}, el("h2", {}, organization.login), ...notes));
  }
  if (currentPage > 0) {
    body.push(
      actionForm(
        ORGANIZATION_MEMBERSHIP_PREVIOUS_PAGE_ACTION,
        { page: String(currentPage) },
        el("button", { type: "submit" }, "Previous organizations"),
      ),
    );
  }
  if (currentPage < pageCount(organizations.length) - 1) {
    body.push(
      actionForm(
        ORGANIZATION_MEMBERSHIP_NEXT_PAGE_ACTION,
        { page: String(currentPage) },
        el("button", { type: "submit" }, "Next organizations"),
      ),
    );
  }
  return {
    title: "Organization membership overview",
    body,
    announcement: `Showing organizations ${start + 1} through ${end} of ${organizations.length}; ${organizations.length} organizations total.`,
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

/** Navigate pages or open a review using only the supplied saved list and facts. */
export function readOrganizationMembershipOverview(
  values: ActionValues,
  organizations: readonly OwnOrganization[] = noOrganizations,
  facts: readonly OrganizationMembershipFact[] = [],
): OrganizationMembershipOverviewResponse {
  const action = singleValue(values, "action");
  const requested = requestedPage(values);
  if (action === "cancel" || singleValue(values, "cancel") === "yes") {
    const returnLogin = normalizedLogin(
      singleValue(values, "returnOrganization"),
    );
    if (returnLogin === null) {
      return { status: "cancelled", view: organizationListView(organizations) };
    }
    const index =
      returnLogin === null
        ? -1
        : organizations.findIndex(
            (entry) => normalizedLogin(entry.login) === returnLogin,
          );
    const target =
      index >= 0
        ? Math.floor(index / ORGANIZATION_MEMBERSHIP_PAGE_SIZE)
        : boundedPage(requested, organizations.length);
    const view = organizationMembershipOverview(organizations, facts, target);
    if (returnLogin !== null && index < 0) {
      return {
        status: "cancelled",
        view: {
          ...view,
          announcement:
            `${returnLogin} was removed. ${view.announcement ?? ""}`.trim(),
        },
      };
    }
    return { status: "cancelled", view };
  }
  if (
    action === ORGANIZATION_MEMBERSHIP_PREVIOUS_PAGE_ACTION ||
    action === ORGANIZATION_MEMBERSHIP_NEXT_PAGE_ACTION
  ) {
    const direction =
      action === ORGANIZATION_MEMBERSHIP_NEXT_PAGE_ACTION ? 1 : -1;
    const target = boundedPage(requested + direction, organizations.length);
    return {
      status: "list",
      view: organizationMembershipOverview(organizations, facts, target),
    };
  }
  const login = normalizedLogin(singleValue(values, "organization"));
  if (action !== ORGANIZATION_MEMBERSHIP_OVERVIEW_ACTION || login === null) {
    return {
      status: "list",
      view: organizationMembershipOverview(
        organizations,
        facts,
        boundedPage(requested, organizations.length),
      ),
    };
  }
  const organization = organizations.find(
    (entry) => normalizedLogin(entry.login) === login,
  );
  if (organization === undefined) {
    return {
      status: "list",
      view: organizationMembershipOverview(
        organizations,
        facts,
        boundedPage(requested, organizations.length),
      ),
    };
  }
  const review = reviewFor(
    login,
    latestMembership(facts, login),
    organizations,
    organization.membership,
    boundedPage(requested, organizations.length),
  );
  return { status: "review", organization: login, review, view: review.view };
}
