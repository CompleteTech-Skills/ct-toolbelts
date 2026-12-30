import type { MarkResult } from "../../core/src/own-organization.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
} from "./picker-view.ts";

export const ORGANIZATION_WARNING_ACTION = "organization-warning";

export type OrganizationWarningReview = {
  organization: string | null;
  outcome: MarkResult;
  view: PickerView;
};

export type OrganizationWarningResponse =
  | { status: "review-intent"; organization: string }
  | { status: "needs-choice"; message: string }
  | { status: "refused"; message: string }
  | { status: "refreshed"; message: string; view: PickerView };

function normalizedLogin(value: unknown): string | null {
  if (
    typeof value !== "string" ||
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

function outcomeText(login: string | null, outcome: MarkResult): string {
  if (login === null) return "This organization login is invalid.";
  if (outcome.status === "refused") return outcome.reason;
  if (outcome.status === "needs-confirmation") {
    return `GitHub membership for ${login} could not be checked. No organization is marked by default. If you mark ${login} as your organization, new downloads and updates from it can follow your organization approval choice. This does not confirm that you are a member.`;
  }
  const organization = outcome.organizations.find(
    (entry) => entry.login.toLowerCase() === login,
  );
  if (organization === undefined) {
    return `No membership mark for ${login} was returned.`;
  }
  if (organization.membership === "confirmed") {
    return `GitHub membership for ${login} was confirmed. New downloads and updates from ${login} can follow your organization approval choice.`;
  }
  return `GitHub membership for ${login} could not be checked. ${login} is marked without confirmed membership. New downloads and updates from ${login} can follow your organization approval choice.`;
}

export function organizationWarningView(
  displayedLogin: string,
  outcome: MarkResult,
): OrganizationWarningReview {
  const login = normalizedLogin(displayedLogin);
  const safeOutcome = outcome;
  const body = [el("p", {}, outcomeText(login, safeOutcome))];

  if (login !== null && outcome.status === "needs-confirmation") {
    body.push(
      actionForm(
        ORGANIZATION_WARNING_ACTION,
        { organization: login },
        el(
          "fieldset",
          {},
          el(
            "legend",
            {},
            `Review whether to mark ${login} as your organization`,
          ),
          el(
            "p",
            {},
            "This choice records only your review intent. It does not sign in, save settings, mark an organization, or grant permissions.",
          ),
          el(
            "label",
            {},
            el("input", {
              type: "checkbox",
              name: "confirm",
              value: "yes",
            }),
            ` I want to review marking ${login} as my organization without confirmed membership.`,
          ),
          el("button", { type: "submit" }, "Continue to review"),
        ),
      ),
    );
  }

  const message = outcomeText(login, safeOutcome);
  return {
    organization: login,
    outcome: safeOutcome,
    view: {
      title: "Organization membership review",
      body,
      announcement: message,
    },
  };
}

export function readOrganizationWarning(
  values: ActionValues,
  review: OrganizationWarningReview,
  currentLogin: string,
): OrganizationWarningResponse {
  const login = review.organization;
  if (login === null || review.outcome.status === "refused") {
    return {
      status: "refused",
      message: outcomeText(login, review.outcome),
    };
  }
  if (
    review.outcome.status !== "needs-confirmation" ||
    normalizedLogin(currentLogin) !== login
  ) {
    const message =
      "The organization changed or cannot be reviewed. Start a new membership review.";
    return { status: "refreshed", message, view: review.view };
  }
  if (
    singleValue(values, "action") !== ORGANIZATION_WARNING_ACTION ||
    singleValue(values, "organization") !== login
  ) {
    const message = "This response does not match the displayed organization.";
    return { status: "refreshed", message, view: review.view };
  }
  if (singleValue(values, "confirm") !== "yes") {
    return {
      status: "needs-choice",
      message: "Choose whether to continue this organization review.",
    };
  }
  return { status: "review-intent", organization: login };
}
