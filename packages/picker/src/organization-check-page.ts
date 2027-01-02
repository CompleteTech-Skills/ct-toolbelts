/** Read-only page for revisiting marked organizations after a local refresh. */

import type {
  Membership,
  OwnOrganization,
} from "../../core/src/own-organization.ts";
import { noOrganizations } from "../../core/src/own-organization.ts";
import type { LibraryEntry } from "../../core/src/belt-library.ts";
import {
  organizationAffectedCopies,
  type OrganizationAffectedCopiesInput,
} from "./organization-affected-copies.ts";
import {
  organizationMembershipOverview,
  ORGANIZATION_MEMBERSHIP_OVERVIEW_ACTION,
  type OrganizationMembershipFact,
} from "./organization-membership-overview.ts";
import {
  refreshOrganizationReview,
  type OrganizationReviewRefreshResult,
} from "./organization-review-refresh.ts";
import {
  organizationWarningView,
  ORGANIZATION_WARNING_ACTION,
} from "./organization-warning-view.ts";
import {
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export type OrganizationCheckSnapshot = {
  readonly organizations: readonly OwnOrganization[];
  readonly facts: readonly OrganizationMembershipFact[];
};

export type OrganizationCheckPageInput = {
  readonly previous: OrganizationCheckSnapshot;
  readonly current?: OrganizationCheckSnapshot;
  readonly reviewing?: string;
  readonly libraryEntries?: readonly LibraryEntry[];
  readonly ownerFacts?: OrganizationAffectedCopiesInput["ownerFacts"];
};

export type OrganizationCheckPageResult = {
  readonly view: PickerView;
  readonly refresh: OrganizationReviewRefreshResult | null;
  readonly reviewedOrganization: string | null;
};

const REVIEW_ACTION = "organization-check-page-review";
const UNAVAILABLE_WARNING =
  "GitHub membership could not be checked. Confirm to mark this organization without confirmed membership.";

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
  const entries = Object.hasOwn(values, key) ? values[key] : undefined;
  return Array.isArray(entries) && entries.length === 1 ? entries[0] : null;
}

function factsFor(
  facts: readonly OrganizationMembershipFact[],
  login: string,
): readonly string[] {
  return facts
    .filter((fact) => normalizedLogin(fact.login) === login)
    .map((fact) => `${normalizedLogin(fact.login)}:${fact.membership}`)
    .sort();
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

function pageView(
  previous: OrganizationCheckSnapshot,
  current: OrganizationCheckSnapshot,
  reviewing: string | null,
  refresh: OrganizationReviewRefreshResult | null,
  libraryEntries: readonly LibraryEntry[],
  ownerFacts: OrganizationAffectedCopiesInput["ownerFacts"],
): PickerView {
  const overview = organizationMembershipOverview(
    current.organizations,
    current.facts,
  );
  const body: ViewNode[] = [
    el(
      "p",
      {},
      "This read-only page uses only the supplied marked organization list and local membership snapshots. It does not sign in, look up membership, mark organizations, or change trust.",
    ),
    ...overview.body,
  ];
  const previousByLogin = new Map(
    previous.organizations.map((entry) => [
      normalizedLogin(entry.login),
      entry,
    ]),
  );
  const currentByLogin = new Map(
    current.organizations.map((entry) => [normalizedLogin(entry.login), entry]),
  );
  const unchecked = current.organizations.filter(
    (entry) =>
      entry.membership === "unchecked" &&
      latestMembership(current.facts, normalizedLogin(entry.login) ?? "") ===
        "unavailable",
  );

  if (unchecked.length > 0) {
    body.push(
      el(
        "section",
        {},
        el("h2", {}, "Unchecked organizations"),
        el(
          "p",
          {},
          "These marked entries still need membership evidence. Choose one to revisit after a local snapshot refresh.",
        ),
        ...unchecked.map((entry) =>
          el(
            "p",
            {},
            el("strong", {}, entry.login),
            " — membership evidence is still needed.",
            el(
              "form",
              {},
              el("input", {
                type: "hidden",
                name: "action",
                value: REVIEW_ACTION,
              }),
              el("input", {
                type: "hidden",
                name: "organization",
                value: entry.login,
              }),
              el("button", { type: "submit" }, `Review ${entry.login}`),
            ),
          ),
        ),
      ),
    );
  }

  const arrivals = current.organizations.filter(
    (entry) => !previousByLogin.has(normalizedLogin(entry.login)),
  );
  if (arrivals.length > 0) {
    body.push(
      el(
        "section",
        {},
        el("h2", {}, "Newly arriving marked entries"),
        el(
          "p",
          {},
          "These entries are in the fresh supplied list and are separate from the row under review.",
        ),
        el(
          "ul",
          {},
          ...arrivals.map((entry) =>
            el("li", {}, `${entry.login} — ${entry.membership}.`),
          ),
        ),
      ),
    );
  }

  if (reviewing !== null) {
    const before = previousByLogin.get(reviewing);
    const after = currentByLogin.get(reviewing);
    const changed =
      JSON.stringify(factsFor(previous.facts, reviewing)) !==
      JSON.stringify(factsFor(current.facts, reviewing));
    const presentMessage =
      after === undefined
        ? `${reviewing} is no longer present in the fresh marked organization list.`
        : `${reviewing} is still present in the fresh marked organization list.`;
    const evidenceMessage = changed
      ? `The supplied membership evidence for ${reviewing} changed since the previous snapshot.`
      : `The supplied membership evidence for ${reviewing} did not change since the previous snapshot.`;
    body.push(
      el(
        "section",
        {},
        el("h2", {}, `Reviewing ${after?.login ?? before?.login ?? reviewing}`),
        ...(before === undefined
          ? [el("p", {}, "No earlier snapshot contains this organization.")]
          : []),
        el("p", {}, presentMessage),
        el("p", {}, evidenceMessage),
        ...(refresh === null ? [] : refresh.view.body),
        organizationAffectedCopies({
          organization: reviewing,
          libraryEntries,
          ownerFacts,
          organizations: current.organizations,
        }),
      ),
    );
  }

  const isPresent = reviewing !== null && currentByLogin.has(reviewing);
  return {
    title: "Organization membership check",
    body,
    announcement:
      reviewing === null
        ? `Showing ${current.organizations.length} supplied marked organizations; ${unchecked.length} still need membership evidence.`
        : isPresent
          ? `Refreshed review for ${reviewing}.`
          : `${reviewing} is no longer present in the fresh marked organization list.`,
  };
}

/** Build the overview, unchecked navigation, and optional refreshed row review. */
export function organizationCheckPage(
  input: OrganizationCheckPageInput,
): OrganizationCheckPageResult {
  const current = input.current ?? input.previous;
  const reviewing = normalizedLogin(input.reviewing);
  const before =
    reviewing === null
      ? undefined
      : input.previous.organizations.find(
          (entry) => normalizedLogin(entry.login) === reviewing,
        );
  const after =
    reviewing === null
      ? undefined
      : current.organizations.find(
          (entry) => normalizedLogin(entry.login) === reviewing,
        );
  let refresh: OrganizationReviewRefreshResult | null = null;
  if (reviewing !== null && after !== undefined) {
    const review = organizationWarningView(reviewing, {
      status: "needs-confirmation",
      warning: UNAVAILABLE_WARNING,
    });
    refresh = refreshOrganizationReview(
      {
        action: ["organization-warning"],
        organization: [reviewing],
        confirm: ["yes"],
      },
      review,
      after.login,
      current.facts,
      { organizations: current.organizations },
    );
  }
  const view = pageView(
    input.previous,
    current,
    reviewing,
    refresh,
    input.libraryEntries ?? [],
    input.ownerFacts ?? [],
  );
  return Object.freeze({ view, refresh, reviewedOrganization: reviewing });
}

/** Handle a page navigation request against the supplied marked list. */
export function readOrganizationCheckPage(
  values: ActionValues,
  input: OrganizationCheckPageInput,
): OrganizationCheckPageResult {
  const action = singleValue(values, "action");
  if (
    action !== REVIEW_ACTION &&
    action !== ORGANIZATION_MEMBERSHIP_OVERVIEW_ACTION &&
    action !== ORGANIZATION_WARNING_ACTION
  )
    return organizationCheckPage(input);
  if (
    action === ORGANIZATION_WARNING_ACTION &&
    singleValue(values, "confirm") !== "yes"
  )
    return organizationCheckPage(input);
  const login = normalizedLogin(singleValue(values, "organization"));
  const current = input.current ?? input.previous;
  const inCurrent =
    login !== null &&
    current.organizations.some(
      (entry) => normalizedLogin(entry.login) === login,
    );
  const inPrevious =
    login !== null &&
    input.previous.organizations.some(
      (entry) => normalizedLogin(entry.login) === login,
    );
  const returningFromRemovedRow =
    action === REVIEW_ACTION &&
    login !== null &&
    !inCurrent &&
    normalizedLogin(input.reviewing) === login;
  const exists = inCurrent || (inPrevious && !returningFromRemovedRow);
  return organizationCheckPage({
    ...input,
    reviewing: exists ? login : undefined,
  });
}

/** Membership outcomes accepted by the page are local facts only. */
export type OrganizationCheckMembership = Membership;
export const noOrganizationCheckSnapshot: OrganizationCheckSnapshot = {
  organizations: noOrganizations,
  facts: [],
};
