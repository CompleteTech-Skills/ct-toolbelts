/** Read-only navigation over the warnings left after a partial retry. */

import {
  noOrganizations,
  type OwnOrganization,
} from "../../core/src/own-organization.ts";
import {
  reviewOrganizationCheckRetries,
  type OrganizationCheckRetryEntry,
  type OrganizationCheckRetryOutcome,
  type OrganizationCheckRetryReview,
} from "./organization-check-retry-review.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
} from "./picker-view.ts";

export type OrganizationRetryFilter = "all" | "needs-check";

export type OrganizationRetryFilterContinuityState = {
  readonly filter: OrganizationRetryFilter;
  readonly review: OrganizationCheckRetryReview;
  readonly visible: readonly OrganizationCheckRetryEntry[];
  readonly selectedLogin: string | null;
  readonly explanation: string | null;
  readonly view: PickerView;
};

const MODE_ACTION = "organization-retry-mode";
const SELECT_ACTION = "organization-retry-select";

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

function visibleEntries(
  review: OrganizationCheckRetryReview,
  filter: OrganizationRetryFilter,
): readonly OrganizationCheckRetryEntry[] {
  return filter === "needs-check" ? review.stillNeedsCheck : review.entries;
}

function statusReason(entry: OrganizationCheckRetryEntry): string {
  if (entry.status === "confirmed") {
    return "the supplied retry confirmed membership";
  }
  if (entry.status === "not-member") {
    return "the supplied retry reported that the user is not a member";
  }
  return "it no longer needs a membership check";
}

function buildView(
  review: OrganizationCheckRetryReview,
  filter: OrganizationRetryFilter,
  visible: readonly OrganizationCheckRetryEntry[],
  selectedLogin: string | null,
  explanation: string | null,
): PickerView {
  const body = [
    el(
      "p",
      {},
      "This read-only picker uses only the supplied membership retry outcomes. It does not call GitHub, collect credentials, change markings, or grant permission.",
    ),
    el(
      "div",
      { "aria-label": "Organization retry review filter" },
      actionForm(
        MODE_ACTION,
        { filter: "needs-check" },
        el(
          "button",
          {
            type: "submit",
            id: "retry-mode-needs-check",
            ...(filter === "needs-check" ? { "aria-current": "true" } : {}),
          },
          `Needs check (${review.stillNeedsCheck.length})`,
        ),
      ),
      actionForm(
        MODE_ACTION,
        { filter: "all" },
        el(
          "button",
          {
            type: "submit",
            id: "retry-mode-all",
            ...(filter === "all" ? { "aria-current": "true" } : {}),
          },
          `All entries (${review.entries.length})`,
        ),
      ),
    ),
  ];

  if (explanation !== null) body.push(el("p", { role: "status" }, explanation));

  if (review.entries.length === 0) {
    body.push(
      el(
        "p",
        {},
        "No organizations are marked as yours. No provider is automatically considered your own.",
      ),
    );
  } else if (visible.length === 0) {
    body.push(
      el(
        "p",
        {},
        filter === "needs-check"
          ? "No organizations still need a membership check. All entries remains available."
          : "No organization entries are available.",
      ),
    );
  } else {
    body.push(
      el(
        "ul",
        {},
        ...visible.map((entry) =>
          el(
            "li",
            {},
            actionForm(
              SELECT_ACTION,
              { organization: entry.login },
              el(
                "button",
                {
                  type: "submit",
                  id: `retry-select-${entry.login}`,
                  ...(entry.login === selectedLogin
                    ? { "aria-current": "true" }
                    : {}),
                },
                entry.login === selectedLogin
                  ? `Current: ${entry.login}`
                  : entry.login,
              ),
            ),
            ` — ${entry.message}`,
          ),
        ),
      ),
    );
  }

  return Object.freeze({
    title: "Organization membership retry review",
    body: Object.freeze(body),
    announcement:
      filter === "needs-check"
        ? `${visible.length} organizations still need a membership check.${visible.length === 0 ? " No organizations still need a membership check; All entries remains available." : ""}`
        : `Showing all ${visible.length} organization retry entries.`,
  });
}

function makeState(
  organizations: readonly OwnOrganization[],
  outcomes: readonly OrganizationCheckRetryOutcome[],
  filter: OrganizationRetryFilter,
  requestedLogin: unknown,
  previous?: OrganizationRetryFilterContinuityState,
): OrganizationRetryFilterContinuityState {
  const review = reviewOrganizationCheckRetries(organizations, outcomes);
  const visible = visibleEntries(review, filter);
  const requested = normalizedLogin(requestedLogin);
  const selectedLogin =
    requested !== null && visible.some((entry) => entry.login === requested)
      ? requested
      : null;
  let explanation: string | null = null;
  if (
    filter === "needs-check" &&
    previous?.filter === "needs-check" &&
    previous.selectedLogin !== null &&
    selectedLogin === null
  ) {
    const resolved = review.entries.find(
      (entry) => entry.login === previous.selectedLogin,
    );
    if (resolved !== undefined && !resolved.stillNeedsCheck) {
      explanation = `${resolved.login} left the needs-check view because ${statusReason(resolved)}. Remaining warnings are listed below without selecting one.`;
    }
  }
  return Object.freeze({
    filter,
    review,
    visible,
    selectedLogin,
    explanation,
    view: buildView(review, filter, visible, selectedLogin, explanation),
  });
}

/** Start with the unresolved warnings visible and no implicit selection. */
export function startOrganizationRetryFilterContinuity(
  organizations: readonly OwnOrganization[] = noOrganizations,
  outcomes: readonly OrganizationCheckRetryOutcome[] = [],
): OrganizationRetryFilterContinuityState {
  return makeState(organizations, outcomes, "needs-check", null);
}

/** Apply a read-only filter, selection, or refresh action to supplied data. */
export function handleOrganizationRetryFilterContinuity(
  values: ActionValues,
  organizations: readonly OwnOrganization[] = noOrganizations,
  outcomes: readonly OrganizationCheckRetryOutcome[] = [],
  previous?: OrganizationRetryFilterContinuityState,
): OrganizationRetryFilterContinuityState {
  const action = singleValue(values, "action");
  if (action === MODE_ACTION) {
    const filter = singleValue(values, "filter");
    if (filter === "all" || filter === "needs-check") {
      return makeState(
        organizations,
        outcomes,
        filter,
        previous?.selectedLogin,
        previous,
      );
    }
  }
  if (action === SELECT_ACTION && previous !== undefined) {
    return makeState(
      organizations,
      outcomes,
      previous.filter,
      singleValue(values, "organization"),
      previous,
    );
  }
  return makeState(
    organizations,
    outcomes,
    previous?.filter ?? "needs-check",
    previous?.selectedLogin,
    previous,
  );
}
