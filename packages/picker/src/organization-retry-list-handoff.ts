import type { OwnOrganization } from "../../core/src/own-organization.ts";
import {
  reviewOrganizationCheckRetries,
  type OrganizationCheckRetryEntry,
  type OrganizationCheckRetryOutcome,
  type OrganizationCheckRetryReview,
} from "./organization-check-retry-review.ts";
import {
  handleOrganizationListMembershipFilter,
  startOrganizationListMembershipFilter,
  type OrganizationListMembershipFilterState,
} from "./organization-list-membership-filter.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
} from "./picker-view.ts";

export type OrganizationRetryListHandoffState = {
  readonly granted: false;
  /** Filtered display only. The review retains the recorded membership. */
  readonly list: OrganizationListMembershipFilterState;
  readonly review: OrganizationCheckRetryReview;
  readonly visible: readonly OrganizationCheckRetryEntry[];
  readonly selectedLogin: string | null;
  readonly remainingCount: number;
  readonly explanation: string | null;
  readonly view: PickerView;
};

const INSPECT = "organization-retry-list-inspect";
const RETURN = "organization-retry-list-return";

function singleValue(values: ActionValues, name: string): string | null {
  const field = Object.hasOwn(values, name) ? values[name] : undefined;
  return Array.isArray(field) &&
    field.length === 1 &&
    typeof field[0] === "string"
    ? field[0]
    : null;
}

function requestedLogin(
  values: ActionValues,
  previous: OrganizationRetryListHandoffState,
): string | null {
  if (singleValue(values, "action") !== INSPECT) return null;
  const raw = singleValue(values, "organization");
  if (!raw || raw.length > 39 || !/^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/.test(raw))
    return null;
  const login = raw.toLowerCase();
  return previous.visible.some((entry) => entry.login === login) ? login : null;
}

// Only a positive retry can show a new confirmation. Keep negative answers
// visible for review, separate from the count of checks still outstanding.
function displayMembership(
  entry: OrganizationCheckRetryEntry,
): OwnOrganization["membership"] {
  if (entry.status === "not-retried") return entry.recorded;
  return entry.status === "confirmed" ? "confirmed" : "unchecked";
}

function departure(
  login: string,
  entry: OrganizationCheckRetryEntry | undefined,
  list: OrganizationListMembershipFilterState,
): string {
  if (!entry)
    return `${login} was removed from the supplied organization list.`;
  if (list.filter === "unchecked" && displayMembership(entry) === "confirmed") {
    const reason =
      entry.status === "confirmed"
        ? "the supplied retry confirmed membership"
        : "the current record shows confirmed membership";
    return `${login} left the unchecked filter because ${reason}.`;
  }
  if (list.filter === "confirmed" && displayMembership(entry) === "unchecked") {
    return `${login} left the confirmed filter. ${entry.warning}`;
  }
  return `${login} no longer matches the search.`;
}

function attentionSummary(
  review: OrganizationCheckRetryReview,
  visible: readonly OrganizationCheckRetryEntry[],
): string {
  const count = review.stillNeedsCheck.length;
  const negative = review.notMember.length;
  const shown = visible.filter((entry) => entry.stillNeedsCheck).length;
  let checks = `${count} ${count === 1 ? "organization still needs" : "organizations still need"} a membership check across all filters.`;
  if (shown < count) {
    checks += ` ${shown} of them ${shown === 1 ? "is" : "are"} shown in the filtered list.`;
  }
  return negative === 0
    ? checks
    : `${checks} Review ${negative} ${negative === 1 ? "report" : "reports"} of nonmembership separately.`;
}

function membershipText(entry: OrganizationCheckRetryEntry): string {
  if (entry.warning) return entry.warning;
  return entry.status === "confirmed"
    ? "The supplied retry confirmed membership."
    : "Membership was previously confirmed. No retry result was supplied.";
}

function reviewRow(entry: OrganizationCheckRetryEntry, selected: boolean) {
  return el(
    "li",
    {},
    actionForm(
      INSPECT,
      { organization: entry.login },
      el(
        "button",
        { type: "submit", ...(selected ? { "aria-current": "true" } : {}) },
        `Review ${entry.login}`,
      ),
    ),
    membershipText(entry),
  );
}

function inspectionView(
  entry: OrganizationCheckRetryEntry,
  title: string,
  summary: string,
): PickerView {
  return {
    title,
    body: [
      el("h2", {}, entry.login),
      el("p", {}, entry.message),
      ...(entry.warning ? [el("p", {}, entry.warning)] : []),
      el("p", {}, summary),
      actionForm(
        RETURN,
        {},
        el("button", { type: "submit" }, "Return to organizations"),
      ),
    ],
    announcement: [entry.message, entry.warning, summary]
      .filter(Boolean)
      .join(" "),
  };
}

function listView(
  list: OrganizationListMembershipFilterState,
  visible: readonly OrganizationCheckRetryEntry[],
  selected: OrganizationCheckRetryEntry | undefined,
  summary: string,
  explanation: string | null,
): PickerView {
  const selection = selected ? `${selected.login} selected.` : explanation;
  // Keep the list's search, filter controls, hidden count and empty states.
  const body = list.view.body.map((node) =>
    typeof node !== "string" && node.tag === "ul"
      ? {
          ...node,
          children: visible.map((entry) =>
            reviewRow(entry, entry === selected),
          ),
        }
      : node,
  );
  return {
    title: list.view.title,
    body: [
      el(
        "p",
        {},
        "This read-only list shows retry results where available and saved status for organizations that were not retried. No marks or trust settings change.",
      ),
      el("p", {}, summary),
      ...(selection ? [el("p", { role: "status" }, selection)] : []),
      ...body,
    ],
    announcement: [
      list.view.announcement,
      summary,
      selection,
      selected && membershipText(selected),
    ]
      .filter(Boolean)
      .join(" "),
  };
}

function buildHandoff(
  values: ActionValues,
  previousList: OrganizationListMembershipFilterState,
  review: OrganizationCheckRetryReview,
  login: string | null,
  inspect: boolean,
): OrganizationRetryListHandoffState {
  const list = handleOrganizationListMembershipFilter(
    values,
    review.entries.map((entry) => ({
      login: entry.login,
      membership: displayMembership(entry),
    })),
    previousList,
  );
  const query = list.query.trim().toLocaleLowerCase("en-US");
  const visible = Object.freeze(
    review.entries.filter(
      (entry) =>
        (list.filter === "all" || displayMembership(entry) === list.filter) &&
        entry.login.includes(query),
    ),
  );
  const selected = visible.find((entry) => entry.login === login);
  const explanation =
    login && !selected
      ? departure(
          login,
          review.entries.find((entry) => entry.login === login),
          list,
        )
      : null;
  const summary = attentionSummary(review, visible);
  const view =
    inspect && selected
      ? inspectionView(selected, review.view.title, summary)
      : listView(list, visible, selected, summary, explanation);
  return Object.freeze({
    granted: false,
    list,
    review,
    visible,
    selectedLogin: selected?.login ?? null,
    remainingCount: review.stillNeedsCheck.length,
    explanation,
    view,
  });
}

/** Enter the retry review from an existing search and membership filter. */
export function startOrganizationRetryListHandoff(
  list: OrganizationListMembershipFilterState = startOrganizationListMembershipFilter(),
  outcomes: readonly OrganizationCheckRetryOutcome[] = [],
): OrganizationRetryListHandoffState {
  return buildHandoff(
    {},
    list,
    reviewOrganizationCheckRetries(list.organizations, outcomes),
    null,
    false,
  );
}

/**
 * Supply the current saved records and synthetic outcomes on each action.
 * Returning or refreshing preserves the list controls, never a row position.
 */
export function handleOrganizationRetryListHandoff(
  values: ActionValues,
  organizations: readonly OwnOrganization[],
  outcomes: readonly OrganizationCheckRetryOutcome[],
  previous: OrganizationRetryListHandoffState,
): OrganizationRetryListHandoffState {
  const requested = requestedLogin(values, previous);
  return buildHandoff(
    values,
    previous.list,
    reviewOrganizationCheckRetries(organizations, outcomes),
    requested ?? previous.selectedLogin,
    requested !== null,
  );
}
