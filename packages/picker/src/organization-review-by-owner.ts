/** Read-only drill-down from marked organizations to supplied membership facts. */

import {
  noOrganizations,
  type OwnOrganization,
} from "../../core/src/own-organization.ts";
import {
  ORGANIZATION_MEMBERSHIP_OVERVIEW_ACTION,
  organizationMembershipOverview,
  readOrganizationMembershipOverview,
  type OrganizationMembershipFact,
} from "./organization-membership-overview.ts";
import { organizationListView } from "./organization-list-view.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
} from "./picker-view.ts";

export const ORGANIZATION_REVIEW_BY_OWNER_ACTION =
  "organization-review-by-owner";
export const ORGANIZATION_REVIEW_RETURN_ACTION = "organization-review-return";

export type OrganizationReviewByOwnerResponse =
  | {
      readonly status: "list";
      readonly position: null;
      readonly view: PickerView;
    }
  | {
      readonly status: "detail";
      readonly organization: string;
      readonly position: number;
      readonly view: PickerView;
    }
  | {
      readonly status: "returned";
      readonly organization: string;
      readonly position: number;
      readonly view: PickerView;
    }
  | {
      readonly status: "missing";
      readonly organization: string;
      readonly position: number;
      readonly view: PickerView;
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

function singleValue(values: ActionValues, key: string): string | null {
  const entry = Object.hasOwn(values, key) ? values[key] : undefined;
  return Array.isArray(entry) && entry.length === 1 ? entry[0] : null;
}

function positionValue(values: ActionValues, maximum: number): number {
  const value = singleValue(values, "position");
  if (value === null || !/^(0|[1-9]\d*)$/.test(value)) return 0;
  const position = Number(value);
  return Number.isSafeInteger(position) ? Math.min(position, maximum) : 0;
}

function ownerIndex(
  organizations: readonly OwnOrganization[],
  login: string,
): number {
  return organizations.findIndex(
    (organization) => normalizedLogin(organization.login) === login,
  );
}

/** Render each owner as a keyboard-operable submit action in current list order. */
export function organizationReviewByOwner(
  organizations: readonly OwnOrganization[] = noOrganizations,
  facts: readonly OrganizationMembershipFact[] = [],
): PickerView {
  if (organizations.length === 0) return organizationListView(organizations);
  const body = [
    el(
      "p",
      {},
      "Choose a marked organization to inspect its recorded membership and the latest supplied check. This review is read-only.",
    ),
  ];
  organizations.forEach((organization, position) => {
    body.push(
      el(
        "section",
        {},
        el("h2", {}, organization.login),
        actionForm(
          ORGANIZATION_REVIEW_BY_OWNER_ACTION,
          { organization: organization.login, position: String(position) },
          el("button", { type: "submit" }, `Review ${organization.login}`),
        ),
      ),
    );
  });
  const overview = organizationMembershipOverview(organizations, facts);
  return {
    title: "Organization membership review",
    body,
    announcement: overview.announcement,
  };
}

/** Resolve selection by exact normalized owner, refresh from supplied facts, and return to the list. */
export function readOrganizationReviewByOwner(
  values: ActionValues,
  organizations: readonly OwnOrganization[] = noOrganizations,
  facts: readonly OrganizationMembershipFact[] = [],
): OrganizationReviewByOwnerResponse {
  const action = singleValue(values, "action");
  const login = normalizedLogin(singleValue(values, "organization"));
  const requestedPosition = positionValue(
    values,
    Math.max(0, organizations.length - 1),
  );
  if (
    (action !== ORGANIZATION_REVIEW_BY_OWNER_ACTION &&
      action !== ORGANIZATION_REVIEW_RETURN_ACTION) ||
    login === null
  ) {
    return {
      status: "list",
      position: null,
      view: organizationReviewByOwner(organizations, facts),
    };
  }

  const currentPosition = ownerIndex(organizations, login);
  if (currentPosition < 0) {
    const view = organizationReviewByOwner(organizations, facts);
    return {
      status: "missing",
      organization: login,
      position: requestedPosition,
      view: {
        ...view,
        body: [
          el(
            "p",
            {},
            `${login} is no longer in the marked organization list. The current list is shown below.`,
          ),
          ...view.body,
        ],
        announcement: `${login} is no longer in the marked organization list. Showing the current list.`,
      },
    };
  }

  if (action === ORGANIZATION_REVIEW_RETURN_ACTION) {
    const view = organizationReviewByOwner(organizations, facts);
    const position = currentPosition;
    const message = `Returned to organization ${position + 1} of ${organizations.length}: ${organizations[position].login}.`;
    return {
      status: "returned",
      organization: login,
      position,
      view: {
        ...view,
        body: [el("p", {}, message), ...view.body],
        announcement: message,
      },
    };
  }

  const selected = readOrganizationMembershipOverview(
    {
      action: [ORGANIZATION_MEMBERSHIP_OVERVIEW_ACTION],
      organization: [organizations[currentPosition].login],
    },
    organizations,
    facts,
  );
  if (selected.status !== "review") {
    return {
      status: "list",
      position: null,
      view: organizationReviewByOwner(organizations, facts),
    };
  }
  const view = selected.view;
  return {
    status: "detail",
    organization: login,
    position: currentPosition,
    view: {
      ...view,
      body: [
        el(
          "p",
          {},
          `Organization ${currentPosition + 1} of ${organizations.length}.`,
        ),
        ...view.body,
        actionForm(
          ORGANIZATION_REVIEW_RETURN_ACTION,
          { organization: login, position: String(requestedPosition) },
          el("button", { type: "submit" }, "Return to organizations"),
        ),
      ],
    },
  };
}
