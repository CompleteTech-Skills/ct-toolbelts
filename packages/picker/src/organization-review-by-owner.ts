/** Read-only drill-down from marked organizations to supplied membership facts. */

import {
  noOrganizations,
  type OwnOrganization,
} from "../../core/src/own-organization.ts";
import {
  ORGANIZATION_MEMBERSHIP_OVERVIEW_ACTION,
  ORGANIZATION_MEMBERSHIP_NEXT_PAGE_ACTION,
  ORGANIZATION_MEMBERSHIP_PAGE_SIZE,
  ORGANIZATION_MEMBERSHIP_PREVIOUS_PAGE_ACTION,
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

function pageValue(values: ActionValues, maximum: number): number {
  const value = singleValue(values, "page");
  if (value === null || !/^(0|[1-9]\d*)$/.test(value)) return 0;
  const page = Number(value);
  return Number.isSafeInteger(page) ? Math.min(page, maximum) : 0;
}

function ownerPage(
  organizations: readonly OwnOrganization[],
  page: number,
): number {
  return Math.min(
    Math.max(page, 0),
    Math.max(
      0,
      Math.ceil(organizations.length / ORGANIZATION_MEMBERSHIP_PAGE_SIZE) - 1,
    ),
  );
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
  page = 0,
): PickerView {
  if (organizations.length === 0) return organizationListView(organizations);
  const body = [
    el(
      "p",
      {},
      "Choose a marked organization to inspect its recorded membership and the latest supplied check. This review is read-only.",
    ),
  ];
  const currentPage = ownerPage(organizations, page);
  const start = currentPage * ORGANIZATION_MEMBERSHIP_PAGE_SIZE;
  const end = Math.min(
    start + ORGANIZATION_MEMBERSHIP_PAGE_SIZE,
    organizations.length,
  );
  body.push(
    el(
      "p",
      {},
      `Showing ${start + 1}-${end} of ${organizations.length} organizations.`,
    ),
  );
  organizations.slice(start, end).forEach((organization, offset) => {
    const position = start + offset;
    body.push(
      el(
        "section",
        {},
        el("h2", {}, organization.login),
        actionForm(
          ORGANIZATION_REVIEW_BY_OWNER_ACTION,
          {
            organization: organization.login,
            position: String(position),
            page: String(currentPage),
          },
          el("button", { type: "submit" }, `Review ${organization.login}`),
        ),
      ),
    );
  });
  if (currentPage > 0) {
    body.push(
      actionForm(
        ORGANIZATION_MEMBERSHIP_PREVIOUS_PAGE_ACTION,
        { page: String(currentPage) },
        el("button", { type: "submit" }, "Previous organizations"),
      ),
    );
  }
  if (
    currentPage <
    Math.ceil(organizations.length / ORGANIZATION_MEMBERSHIP_PAGE_SIZE) - 1
  ) {
    body.push(
      actionForm(
        ORGANIZATION_MEMBERSHIP_NEXT_PAGE_ACTION,
        { page: String(currentPage) },
        el("button", { type: "submit" }, "Next organizations"),
      ),
    );
  }
  const overview = organizationMembershipOverview(
    organizations,
    facts,
    currentPage,
  );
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
  const requestedPage = pageValue(
    values,
    Math.max(
      0,
      Math.ceil(organizations.length / ORGANIZATION_MEMBERSHIP_PAGE_SIZE) - 1,
    ),
  );
  if (
    action === ORGANIZATION_MEMBERSHIP_NEXT_PAGE_ACTION ||
    action === ORGANIZATION_MEMBERSHIP_PREVIOUS_PAGE_ACTION
  ) {
    const target = ownerPage(
      organizations,
      requestedPage +
        (action === ORGANIZATION_MEMBERSHIP_NEXT_PAGE_ACTION ? 1 : -1),
    );
    return {
      status: "list",
      position: null,
      view: organizationReviewByOwner(organizations, facts, target),
    };
  }
  if (action === "cancel") {
    const returnLogin = normalizedLogin(
      singleValue(values, "returnOrganization"),
    );
    const currentIndex =
      returnLogin === null ? -1 : ownerIndex(organizations, returnLogin);
    const target =
      currentIndex < 0
        ? requestedPage
        : Math.floor(currentIndex / ORGANIZATION_MEMBERSHIP_PAGE_SIZE);
    const view = organizationReviewByOwner(organizations, facts, target);
    return {
      status: "list",
      position: null,
      view:
        returnLogin !== null && currentIndex < 0
          ? {
              ...view,
              announcement:
                `${returnLogin} was removed. ${view.announcement ?? ""}`.trim(),
            }
          : view,
    };
  }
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
      view: organizationReviewByOwner(organizations, facts, requestedPage),
    };
  }

  const currentPosition = ownerIndex(organizations, login);
  if (currentPosition < 0) {
    const view = organizationReviewByOwner(organizations, facts, requestedPage);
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
    const view = organizationReviewByOwner(
      organizations,
      facts,
      Math.floor(currentPosition / ORGANIZATION_MEMBERSHIP_PAGE_SIZE),
    );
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
      page: [String(requestedPage)],
    },
    organizations,
    facts,
  );
  if (selected.status !== "review") {
    return {
      status: "list",
      position: null,
      view: organizationReviewByOwner(organizations, facts, requestedPage),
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
          {
            organization: login,
            position: String(requestedPosition),
            page: String(
              Math.floor(currentPosition / ORGANIZATION_MEMBERSHIP_PAGE_SIZE),
            ),
          },
          el("button", { type: "submit" }, "Return to organizations"),
        ),
      ],
    },
  };
}
