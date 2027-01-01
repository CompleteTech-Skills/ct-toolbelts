/**
 * Build one read-only step through organizations whose membership is currently
 * unavailable. Every call takes fresh list and membership facts so a resumed
 * review reflects removals and updated evidence without changing settings.
 */

import type { OwnOrganization } from "../../core/src/own-organization.ts";
import { organizationListView } from "./organization-list-view.ts";
import {
  organizationReviewEvidenceCoverage,
  type OrganizationReviewEvidenceCoverage,
} from "./organization-review-evidence-coverage.ts";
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
  | { readonly status: "return-to-list"; readonly cursor: string | null }
  | { readonly status: "invalid" };

export type OrganizationReviewBatchStep = {
  readonly complete: boolean;
  /** Organization login to pass into the next call to resume after this step. */
  readonly nextCursor: string | null;
  readonly organization: string | null;
  readonly listView: PickerView;
  readonly review: OrganizationWarningReview | null;
  readonly result: OrganizationReviewRefreshResult | null;
};

type UnresolvedReason = "not-observed" | "unavailable-only" | "conflicted";

const UNRESOLVED_REASON_TEXT: Readonly<Record<UnresolvedReason, string>> = {
  "not-observed":
    "No membership observation was supplied for this organization in this batch.",
  "unavailable-only":
    "All supplied observations for this organization are explicitly unavailable.",
  conflicted:
    "Supplied observations conflict (member and unavailable), so membership remains unresolved.",
};

const unavailableOutcome = {
  status: "needs-confirmation" as const,
  warning:
    "GitHub membership could not be checked. Confirm to mark this organization without confirmed membership.",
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

function unresolvedReasonMap(
  coverage: OrganizationReviewEvidenceCoverage,
): Map<string, UnresolvedReason> {
  const reasons = new Map<string, UnresolvedReason>();
  for (const login of coverage.notObserved) {
    reasons.set(login.toLowerCase(), "not-observed");
  }
  for (const login of coverage.unavailableOnly) {
    reasons.set(login.toLowerCase(), "unavailable-only");
  }
  for (const login of coverage.conflicted) {
    reasons.set(login.toLowerCase(), "conflicted");
  }
  return reasons;
}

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
  const rawCursor = singleValue(values, "after");
  if (rawCursor === null) {
    return { status: "invalid" };
  }
  if (rawCursor === "") return { status: "return-to-list", cursor: null };
  return /^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/.test(rawCursor)
    ? { status: "return-to-list", cursor: rawCursor.toLowerCase() }
    : { status: "invalid" };
}

function refreshedListView(
  organizations: readonly OwnOrganization[],
  facts: readonly OrganizationMembershipFact[],
  coverage: OrganizationReviewEvidenceCoverage,
  unresolvedReasons: ReadonlyMap<string, UnresolvedReason>,
  reachedEnd: boolean,
): PickerView {
  if (organizations.length === 0) return organizationListView(organizations);
  const notMemberLogins = new Set<string>();
  for (const fact of facts) {
    if (fact.membership !== "not-member") continue;
    const login = normalizedLogin(fact.login);
    if (login !== null) notMemberLogins.add(login);
  }
  let confirmedCount = 0;
  let notMemberCount = 0;
  let unresolvedCount = 0;
  const rows = organizations.map((organization) => {
    const login = organization.login.toLowerCase();
    const reason = unresolvedReasons.get(login);
    let status: string;
    if (reason !== undefined) {
      unresolvedCount += 1;
      status = ` — GitHub membership could not be checked (unchecked). ${UNRESOLVED_REASON_TEXT[reason]}`;
    } else if (notMemberLogins.has(normalizedLogin(organization.login) ?? "")) {
      notMemberCount += 1;
      status = " — GitHub membership was checked; the user is not a member.";
    } else {
      confirmedCount += 1;
      status = " — GitHub membership confirmed.";
    }
    return el("li", {}, el("strong", {}, organization.login), status);
  });
  const countLabel = `Showing ${organizations.length} marked ${organizations.length === 1 ? "organization" : "organizations"}.`;
  const passSummary = reachedEnd
    ? unresolvedCount === 0 && notMemberCount === 0
      ? "End of review pass: GitHub membership confirmed for every organization."
      : `End of review pass; not every organization is confirmed (${confirmedCount} confirmed, ${notMemberCount} not a member, ${unresolvedCount} unresolved).`
    : null;
  const body = [
    el("p", {}, "This is the current list of organizations marked as yours."),
    el(
      "p",
      {},
      "For marked organizations, new downloads and updates can follow your organization approval choice.",
    ),
    ...(passSummary === null ? [] : [el("p", {}, passSummary)]),
    el("ul", {}, ...rows),
  ];
  const announcement =
    passSummary !== null
      ? `${countLabel} ${passSummary}`
      : `${countLabel} ${unresolvedCount} unresolved (${coverage.notObserved.length} not observed, ${coverage.unavailableOnly.length} unavailable only, ${coverage.conflicted.length} conflicted).`;
  return {
    title: "Your organizations",
    body,
    announcement,
  };
}

/**
 * Return the next unavailable organization after `cursor`, along with a
 * freshly rendered list. The cursor is a login, so list removals cannot shift
 * the resume position and repeated display labels remain distinct.
 */
export function organizationReviewBatchStep(
  organizations: readonly OwnOrganization[],
  facts: readonly OrganizationMembershipFact[],
  cursor: string | null = null,
): OrganizationReviewBatchStep {
  const anchor = typeof cursor === "string" ? cursor.toLowerCase() : null;
  const anchorIndex = anchor
    ? organizations.findIndex(
        (organization) => organization.login.toLowerCase() === anchor,
      )
    : -1;
  // If the anchor was removed, restart from the current list so no pending
  // organization is skipped. A previously reviewed entry may be shown again.
  const start = anchorIndex < 0 ? 0 : anchorIndex + 1;
  const coverage = organizationReviewEvidenceCoverage(organizations, facts);
  const unresolvedReasons = unresolvedReasonMap(coverage);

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
      const reason =
        unresolvedReasons.get(organization.login.toLowerCase()) ??
        "unavailable-only";
      const reasonText = UNRESOLVED_REASON_TEXT[reason];
      const existingAnnouncement = result.review.view.announcement;
      const reviewView: PickerView = {
        ...result.review.view,
        body: [
          ...result.review.view.body.slice(0, 1),
          el("p", {}, reasonText),
          ...result.review.view.body.slice(1),
          actionForm(
            ORGANIZATION_REVIEW_BATCH_RETURN_ACTION,
            { after: organization.login.toLowerCase() },
            el("button", { type: "submit" }, "Return to organization list"),
          ),
        ],
        announcement: existingAnnouncement
          ? `${existingAnnouncement} ${reasonText}`
          : reasonText,
      };
      return Object.freeze({
        complete: false,
        nextCursor: organization.login.toLowerCase(),
        organization: organization.login,
        listView: refreshedListView(
          organizations,
          facts,
          coverage,
          unresolvedReasons,
          false,
        ),
        review: { ...result.review, view: reviewView },
        result,
      });
    }
  }

  return Object.freeze({
    complete: true,
    nextCursor: cursor,
    organization: null,
    listView: refreshedListView(
      organizations,
      facts,
      coverage,
      unresolvedReasons,
      true,
    ),
    review: null,
    result: null,
  });
}
