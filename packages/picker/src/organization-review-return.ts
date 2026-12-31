/** Join a read-only membership warning refresh to the current organization list. */

import {
  noOrganizations,
  type OwnOrganization,
} from "../../core/src/own-organization.ts";
import { organizationListView } from "./organization-list-view.ts";
import {
  refreshOrganizationReview,
  type OrganizationMembershipFact,
  type OrganizationReviewRefreshResult,
} from "./organization-review-refresh.ts";
import type { OrganizationWarningReview } from "./organization-warning-view.ts";
import { el, type ActionValues, type PickerView } from "./picker-view.ts";

export type OrganizationReviewReturnResult = {
  readonly status: OrganizationReviewRefreshResult["status"];
  readonly reviewResult: OrganizationReviewRefreshResult;
  readonly view: PickerView;
};

function savedChoice(
  organizations: readonly OwnOrganization[],
  proposedLogin: string | null,
): string {
  if (proposedLogin === null) return "No valid proposed organization.";
  const saved = organizations.find(
    (entry) => entry.login.toLowerCase() === proposedLogin.toLowerCase(),
  );
  if (saved === undefined) return "Not marked.";
  return saved.membership === "confirmed"
    ? "Marked (confirmed)."
    : "Marked (unchecked).";
}

function proposalView(
  result: OrganizationReviewRefreshResult,
  organizations: readonly OwnOrganization[],
): PickerView {
  const proposedLogin = "organization" in result ? result.organization : null;
  const proposed = proposedLogin ?? "none";
  const saved = savedChoice(organizations, proposedLogin);
  return Object.freeze({
    title: result.view.title,
    body: Object.freeze([
      el(
        "section",
        {},
        el("h2", {}, "Proposed organization"),
        el("p", {}, `${proposed}.`),
        el("h2", {}, "Saved organization choice"),
        el("p", {}, saved),
      ),
      ...result.view.body,
      el(
        "p",
        {},
        proposedLogin !== null &&
          (result.status === "still-unavailable" ||
            result.status === "now-confirmed" ||
            result.status === "needs-choice")
          ? `Marking ${proposedLogin} would let new downloads and updates follow your organization approval choice. This review does not record that choice, change saved organizations, or grant permissions.`
          : "Nothing was marked and no permissions changed.",
      ),
    ]),
    announcement: result.view.announcement,
  });
}

/**
 * Refresh a proposed organization using only caller supplied membership facts.
 * The saved list is treated as read-only input; cancellation renders the
 * latest list passed to this call so intervening list changes are preserved.
 */
export function organizationReviewReturn(
  values: ActionValues,
  review: OrganizationWarningReview,
  currentLogin: string,
  facts: readonly OrganizationMembershipFact[],
  organizations: readonly OwnOrganization[] = noOrganizations,
): OrganizationReviewReturnResult {
  const reviewResult = refreshOrganizationReview(
    values,
    review,
    currentLogin,
    facts,
    {
      organizations,
    },
  );
  const view =
    reviewResult.status === "cancelled"
      ? organizationListView(organizations)
      : proposalView(reviewResult, organizations);
  return Object.freeze({
    status: reviewResult.status,
    reviewResult,
    view,
  });
}
