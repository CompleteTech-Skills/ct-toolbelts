/**
 * Build one read-only step through organizations whose membership is currently
 * unavailable. Every call takes fresh list and membership facts so a resumed
 * review reflects removals and updated evidence without changing settings.
 */

import type { OwnOrganization } from "../../core/src/own-organization.ts";
import { organizationListView } from "./organization-list-view.ts";
import {
  refreshOrganizationReview,
  type OrganizationMembershipFact,
  type OrganizationReviewRefreshResult,
} from "./organization-review-refresh.ts";
import {
  ORGANIZATION_WARNING_ACTION,
  organizationWarningView,
  type OrganizationWarningReview,
} from "./organization-warning-view.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
} from "./picker-view.ts";

export const ORGANIZATION_REVIEW_BATCH_RETURN_ACTION =
  "organization-review-batch-return";

export type OrganizationReviewBatchReturn =
  | { readonly status: "return-to-list"; readonly cursor: number }
  | { readonly status: "invalid" };

export type OrganizationReviewBatchStep = {
  readonly complete: boolean;
  /** Index to pass into the next call to resume after this step. */
  readonly nextCursor: number;
  readonly organization: string | null;
  readonly listView: PickerView;
  readonly review: OrganizationWarningReview | null;
  readonly result: OrganizationReviewRefreshResult | null;
};

const unavailableOutcome = {
  status: "needs-confirmation" as const,
  warning:
    "GitHub membership could not be checked. Confirm to mark this organization without confirmed membership.",
};

function singleValue(values: ActionValues, key: string): string | null {
  const value = Object.hasOwn(values, key) ? values[key] : undefined;
  return Array.isArray(value) && value.length === 1 ? value[0] : null;
}

export function readOrganizationReviewBatchReturn(
  values: ActionValues,
): OrganizationReviewBatchReturn {
  if (
    singleValue(values, "action") !== ORGANIZATION_REVIEW_BATCH_RETURN_ACTION
  ) {
    return { status: "invalid" };
  }
  const rawCursor = singleValue(values, "cursor");
  if (rawCursor === null || !/^(0|[1-9][0-9]*)$/.test(rawCursor)) {
    return { status: "invalid" };
  }
  const cursor = Number(rawCursor);
  return Number.isSafeInteger(cursor)
    ? { status: "return-to-list", cursor }
    : { status: "invalid" };
}

function refreshedListView(
  organizations: readonly OwnOrganization[],
  facts: readonly OrganizationMembershipFact[],
): PickerView {
  if (organizations.length === 0) return organizationListView(organizations);
  const rows = organizations.map((organization) => {
    const login = organization.login.toLowerCase();
    const matching = facts.filter(
      (fact) =>
        typeof fact.login === "string" && fact.login.toLowerCase() === login,
    );
    const membership = matching.some((fact) => fact.membership === "not-member")
      ? "not-member"
      : matching.length > 0 &&
          matching.every((fact) => fact.membership === "member")
        ? "member"
        : "unavailable";
    const status =
      membership === "member"
        ? " — GitHub membership confirmed."
        : membership === "not-member"
          ? " — GitHub membership was checked; the user is not a member."
          : " — GitHub membership could not be checked (unchecked).";
    return el("li", {}, el("strong", {}, organization.login), status);
  });
  return {
    title: "Your organizations",
    body: [
      el("p", {}, "This is the current list of organizations marked as yours."),
      el(
        "p",
        {},
        "For marked organizations, new downloads and updates can follow your organization approval choice.",
      ),
      el("ul", {}, ...rows),
    ],
    announcement: `Showing ${organizations.length} marked ${organizations.length === 1 ? "organization" : "organizations"}.`,
  };
}

/**
 * Return the next unavailable organization at or after `cursor`, along with a
 * freshly rendered list. The cursor counts list entries, not display labels,
 * so organizations with similar or repeated labels remain distinct.
 */
export function organizationReviewBatchStep(
  organizations: readonly OwnOrganization[],
  facts: readonly OrganizationMembershipFact[],
  cursor = 0,
): OrganizationReviewBatchStep {
  const start = Number.isSafeInteger(cursor)
    ? Math.max(0, Math.min(cursor, organizations.length))
    : 0;
  const listView = refreshedListView(organizations, facts);

  for (let index = start; index < organizations.length; index += 1) {
    const organization = organizations[index];
    const review = organizationWarningView(
      organization.login,
      unavailableOutcome,
    );
    const result = refreshOrganizationReview(
      {
        action: [ORGANIZATION_WARNING_ACTION],
        organization: [organization.login.toLowerCase()],
        confirm: ["yes"],
      },
      review,
      organization.login,
      facts,
      { organizations },
    );
    if (result.status === "still-unavailable") {
      const reviewView: PickerView = {
        ...result.review.view,
        body: [
          ...result.review.view.body,
          actionForm(
            ORGANIZATION_REVIEW_BATCH_RETURN_ACTION,
            { cursor: String(index + 1) },
            el("button", { type: "submit" }, "Return to organization list"),
          ),
        ],
      };
      return Object.freeze({
        complete: false,
        nextCursor: index + 1,
        organization: organization.login,
        listView,
        review: { ...result.review, view: reviewView },
        result,
      });
    }
  }

  return Object.freeze({
    complete: true,
    nextCursor: organizations.length,
    organization: null,
    listView,
    review: null,
    result: null,
  });
}
