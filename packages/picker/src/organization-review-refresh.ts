/**
 * Compare review intent from readOrganizationWarning against current synthetic
 * membership facts for the exact organization and return a read-only review
 * state. Never looks up accounts, signs in, writes settings, marks
 * organizations, changes approval rules, or interprets review intent as a grant.
 */

import type {
  Membership,
  OwnOrganization,
} from "../../core/src/own-organization.ts";
import { noOrganizations } from "../../core/src/own-organization.ts";
import {
  organizationWarningView,
  readOrganizationWarning,
  type OrganizationWarningReview,
} from "./organization-warning-view.ts";
import { el, type ActionValues, type PickerView } from "./picker-view.ts";

export type OrganizationMembershipFact = {
  readonly login: string;
  readonly membership: Membership;
};

export type OrganizationReviewRefreshOptions = {
  readonly organizations?: readonly OwnOrganization[];
  readonly cancelled?: boolean;
};

export type OrganizationReviewRefreshStatus =
  | "still-unavailable"
  | "now-confirmed"
  | "not-member"
  | "changed-organization"
  | "cancelled"
  | "needs-choice"
  | "refused";

export type OrganizationReviewRefreshResult =
  | {
      readonly status: "still-unavailable";
      readonly organization: string;
      readonly membership: "unavailable";
      readonly isMarked: boolean;
      readonly granted: false;
      readonly warning: string;
      readonly message: string;
      readonly review: OrganizationWarningReview;
      readonly view: PickerView;
    }
  | {
      readonly status: "now-confirmed";
      readonly organization: string;
      readonly membership: "member";
      readonly isMarked: boolean;
      readonly granted: false;
      readonly warning: null;
      readonly message: string;
      readonly view: PickerView;
    }
  | {
      readonly status: "not-member";
      readonly organization: string;
      readonly membership: "not-member";
      readonly isMarked: boolean;
      readonly granted: false;
      readonly warning: null;
      readonly message: string;
      readonly review: OrganizationWarningReview;
      readonly view: PickerView;
    }
  | {
      readonly status: "changed-organization";
      readonly previousOrganization: string;
      readonly organization: string | null;
      readonly membership: null;
      readonly isMarked: boolean;
      readonly granted: false;
      readonly warning: null;
      readonly message: string;
      readonly view: PickerView;
    }
  | {
      readonly status: "cancelled";
      readonly organization: string | null;
      readonly membership: null;
      readonly granted: false;
      readonly warning: null;
      readonly message: string;
      readonly view: PickerView;
    }
  | {
      readonly status: "needs-choice";
      readonly organization: string;
      readonly membership: null;
      readonly granted: false;
      readonly warning: null;
      readonly message: string;
      readonly view: PickerView;
    }
  | {
      readonly status: "refused";
      readonly organization: string | null;
      readonly membership: null;
      readonly granted: false;
      readonly warning: null;
      readonly message: string;
      readonly view: PickerView;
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

function singleValue(values: ActionValues, key: string): string | null {
  const entry = Object.hasOwn(values, key) ? values[key] : undefined;
  return Array.isArray(entry) && entry.length === 1 ? entry[0] : null;
}

function isCancelled(
  values: ActionValues,
  options?: OrganizationReviewRefreshOptions,
): boolean {
  return (
    options?.cancelled === true ||
    singleValue(values, "action") === "cancel" ||
    singleValue(values, "cancel") === "yes"
  );
}

function hasOrganization(
  list: readonly OwnOrganization[],
  normalized: string | null,
): boolean {
  if (normalized === null) return false;
  return list.some((entry) => normalizedLogin(entry.login) === normalized);
}

/**
 * Resolve membership for the exact normalized organization login.
 * Fails closed when facts are missing, invalid, or conflicting:
 * - any "not-member" fact wins over other entries for the same login;
 * - mixed "member" and "unavailable" resolves to "unavailable".
 */
function lookupMembership(
  facts: readonly OrganizationMembershipFact[],
  normalized: string,
): Membership {
  let sawMember = false;
  let sawUnavailable = false;
  for (const fact of facts) {
    if (normalizedLogin(fact.login) !== normalized) continue;
    const state: unknown = fact.membership;
    if (state === "not-member") return "not-member";
    if (state === "member") {
      sawMember = true;
    } else {
      sawUnavailable = true;
    }
  }
  if (sawMember && !sawUnavailable) return "member";
  return "unavailable";
}

function confirmedView(
  login: string,
  isMarked: boolean,
): {
  readonly message: string;
  readonly view: PickerView;
} {
  const markNote = isMarked
    ? `${login} is already in the supplied organization list.`
    : `${login} is not marked in the supplied organization list.`;
  const message = `GitHub membership for ${login} was confirmed in the supplied facts. New downloads and updates from ${login} can follow your organization approval choice. ${markNote} This review state is read-only. It does not mark ${login}, save settings, or grant permissions.`;
  const view: PickerView = Object.freeze({
    title: "Organization membership review",
    body: Object.freeze([
      el("p", {}, message),
      el(
        "p",
        {},
        "Review intent is never a grant. No settings were saved and no permissions were granted.",
      ),
    ]),
    announcement: message,
  });
  return { message, view };
}

function cancelledView(login: string | null): {
  readonly message: string;
  readonly view: PickerView;
} {
  const subject = login === null ? "this organization" : login;
  const message = `Organization membership review for ${subject} was cancelled. No organization was marked, no settings were saved, and no permissions were granted.`;
  const view: PickerView = Object.freeze({
    title: "Organization membership review",
    body: Object.freeze([el("p", {}, message)]),
    announcement: message,
  });
  return { message, view };
}

function changedView(
  previousOrganization: string,
  currentOrganization: string | null,
  detail: string,
): {
  readonly message: string;
  readonly view: PickerView;
} {
  const currentLabel =
    currentOrganization === null
      ? "an invalid organization"
      : currentOrganization;
  const message = `${detail} Previous review was for ${previousOrganization}; current organization is ${currentLabel}. Start a new membership review. No organization was marked and no permissions were granted.`;
  const view: PickerView = Object.freeze({
    title: "Organization membership review",
    body: Object.freeze([el("p", {}, message)]),
    announcement: message,
  });
  return { message, view };
}

/**
 * Validate review intent with readOrganizationWarning, then compare that intent
 * against current synthetic membership facts for the exact organization.
 * Returns a frozen, read-only review state and never mutates input lists.
 */
export function refreshOrganizationReview(
  values: ActionValues,
  review: OrganizationWarningReview,
  currentLogin: string,
  facts: readonly OrganizationMembershipFact[],
  options?: OrganizationReviewRefreshOptions,
): OrganizationReviewRefreshResult {
  const organizations = options?.organizations ?? noOrganizations;

  if (isCancelled(values, options)) {
    const { message, view } = cancelledView(review.organization);
    return Object.freeze({
      status: "cancelled",
      organization: review.organization,
      membership: null,
      granted: false,
      warning: null,
      message,
      view,
    });
  }

  const response = readOrganizationWarning(values, review, currentLogin);

  if (response.status === "refused") {
    return Object.freeze({
      status: "refused",
      organization: review.organization,
      membership: null,
      granted: false,
      warning: null,
      message: response.message,
      view: review.view,
    });
  }

  if (response.status === "needs-choice") {
    return Object.freeze({
      status: "needs-choice",
      organization: review.organization ?? "",
      membership: null,
      granted: false,
      warning: null,
      message: response.message,
      view: review.view,
    });
  }

  if (response.status === "refreshed") {
    const previousOrganization = review.organization ?? "";
    const currentOrganization = normalizedLogin(currentLogin);
    const { message, view } = changedView(
      previousOrganization,
      currentOrganization,
      response.message,
    );
    return Object.freeze({
      status: "changed-organization",
      previousOrganization,
      organization: currentOrganization,
      membership: null,
      isMarked: hasOrganization(organizations, currentOrganization),
      granted: false,
      warning: null,
      message,
      view,
    });
  }

  const login = response.organization;
  const isMarked = hasOrganization(organizations, login);
  const membership = lookupMembership(facts, login);

  if (membership === "not-member") {
    const nextReview = organizationWarningView(login, {
      status: "refused",
      reason: NOT_MEMBER_REASON,
    });
    return Object.freeze({
      status: "not-member",
      organization: login,
      membership: "not-member",
      isMarked,
      granted: false,
      warning: null,
      message: NOT_MEMBER_REASON,
      review: nextReview,
      view: nextReview.view,
    });
  }

  if (membership === "member") {
    const { message, view } = confirmedView(login, isMarked);
    return Object.freeze({
      status: "now-confirmed",
      organization: login,
      membership: "member",
      isMarked,
      granted: false,
      warning: null,
      message,
      view,
    });
  }

  const nextReview = organizationWarningView(login, {
    status: "needs-confirmation",
    warning: UNAVAILABLE_WARNING,
  });
  return Object.freeze({
    status: "still-unavailable",
    organization: login,
    membership: "unavailable",
    isMarked,
    granted: false,
    warning: UNAVAILABLE_WARNING,
    message: nextReview.view.announcement ?? UNAVAILABLE_WARNING,
    review: nextReview,
    view: nextReview.view,
  });
}
