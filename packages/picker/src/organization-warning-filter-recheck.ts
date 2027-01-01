/**
 * Read-only picker flow that keeps a reader oriented when membership evidence
 * changes while browsing and filtering unchecked organizations.
 *
 * Composes organization-warning-navigation, organization-list-membership-filter,
 * and organization-review-status-diff using supplied facts only.
 */

import {
  noOrganizations,
  type OwnOrganization,
} from "../../core/src/own-organization.ts";
import {
  handleOrganizationListMembershipFilter,
  startOrganizationListMembershipFilter,
  type OrganizationListMembershipFilter,
  type OrganizationListMembershipFilterState,
} from "./organization-list-membership-filter.ts";
import {
  diffOrganizationReviewStatus,
  organizationReviewStatusDiffSection,
  type OrganizationReviewStatusDiff,
} from "./organization-review-status-diff.ts";
import {
  handleOrganizationWarningNavigation,
  startOrganizationWarningNavigation,
  type OrganizationWarningFilter,
  type OrganizationWarningNavigationState,
} from "./organization-warning-navigation.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewElement,
} from "./picker-view.ts";

export const ORGANIZATION_WARNING_FILTER_RECHECK_SEARCH_ACTION =
  "organization-warning-filter-recheck-search";
export const ORGANIZATION_WARNING_FILTER_RECHECK_CLEAR_SEARCH_ACTION =
  "organization-warning-filter-recheck-clear-search";
export const ORGANIZATION_WARNING_FILTER_RECHECK_FILTER_ACTION =
  "organization-warning-filter-recheck-filter";
export const ORGANIZATION_WARNING_FILTER_RECHECK_SELECT_ACTION =
  "organization-warning-filter-recheck-select";
export const ORGANIZATION_WARNING_FILTER_RECHECK_REFRESH_ACTION =
  "organization-warning-filter-recheck-refresh";

const LIST_SEARCH_ACTION = "organization-list-search";
const LIST_FILTER_ACTION = "organization-list-filter";
const LIST_CLEAR_SEARCH_ACTION = "organization-list-clear-search";
const NAV_MODE_ACTION = "organization-warning-mode";
const NAV_SELECT_ACTION = "organization-warning-select";

const DEFAULT_READ_ERROR = "Could not read updated organization evidence.";
const MAX_QUERY_LENGTH = 200;
const MAX_TEXT_LENGTH = 200;

export type OrganizationEvidenceRead =
  | {
      readonly status: "ok";
      readonly organizations: readonly OwnOrganization[];
      readonly observedAt?: string | null;
    }
  | {
      readonly status: "error";
      readonly reason?: string | null;
    };

export type OrganizationSelectionDeparture = {
  readonly kind: "confirmed" | "removed" | "filtered-out";
  readonly login: string;
  readonly message: string;
};

export type OrganizationWarningFilterRecheckOptions = {
  readonly filter?: OrganizationListMembershipFilter;
  readonly query?: string;
  readonly selectedLogin?: string | null;
  readonly observedAt?: string | null;
};

export type OrganizationWarningFilterRecheckState = {
  readonly organizations: readonly OwnOrganization[];
  readonly previousOrganizations: readonly OwnOrganization[];
  readonly query: string;
  readonly filter: OrganizationListMembershipFilter;
  readonly visibleOrganizations: readonly OwnOrganization[];
  readonly selectedLogin: string | null;
  readonly departure: OrganizationSelectionDeparture | null;
  readonly remainingUnchecked: readonly string[];
  readonly diff: OrganizationReviewStatusDiff;
  readonly listFilter: OrganizationListMembershipFilterState;
  readonly navigation: OrganizationWarningNavigationState;
  readonly stale: boolean;
  readonly evidenceObservedAt: string | null;
  readonly lastError: string | null;
  readonly granted: false;
  readonly ephemeral: true;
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

function normalizedQuery(query: string): string {
  return query.trim().toLocaleLowerCase("en-US");
}

function cleanOptionalText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().slice(0, MAX_TEXT_LENGTH);
  return trimmed.length > 0 ? trimmed : null;
}

function isListFilter(
  value: unknown,
): value is OrganizationListMembershipFilter {
  return value === "all" || value === "confirmed" || value === "unchecked";
}

function freezeSnapshot(
  organizations: readonly OwnOrganization[],
): readonly OwnOrganization[] {
  return Object.freeze(
    organizations
      .filter((organization) => normalizedLogin(organization.login) !== null)
      .map((organization) =>
        Object.freeze({
          login: organization.login,
          membership: organization.membership,
        }),
      ),
  );
}

function matchQuery(
  organizations: readonly OwnOrganization[],
  query: string,
): OwnOrganization[] {
  const needle = normalizedQuery(query);
  if (needle === "") return organizations.map((row) => ({ ...row }));
  return organizations
    .filter((organization) =>
      organization.login.toLocaleLowerCase("en-US").includes(needle),
    )
    .map((row) => ({ ...row }));
}

function filterVisible(
  organizations: readonly OwnOrganization[],
  query: string,
  filter: OrganizationListMembershipFilter,
): readonly OwnOrganization[] {
  const matched = matchQuery(organizations, query);
  const filtered =
    filter === "all"
      ? matched
      : matched.filter((organization) => organization.membership === filter);
  return Object.freeze(
    filtered.map((organization) =>
      Object.freeze({
        login: organization.login,
        membership: organization.membership,
      }),
    ),
  );
}

function toNavigationFilter(
  filter: OrganizationListMembershipFilter,
): OrganizationWarningFilter {
  return filter === "unchecked" ? "unchecked" : "all";
}

function findByLogin(
  organizations: readonly OwnOrganization[],
  login: string,
): OwnOrganization | undefined {
  return organizations.find(
    (organization) => normalizedLogin(organization.login) === login,
  );
}

function collectRemainingUnchecked(
  organizations: readonly OwnOrganization[],
): readonly string[] {
  const seen = new Set<string>();
  const remaining: string[] = [];
  for (const organization of organizations) {
    if (organization.membership !== "unchecked") continue;
    const login = normalizedLogin(organization.login);
    if (login === null || seen.has(login)) continue;
    seen.add(login);
    remaining.push(login);
  }
  return Object.freeze(remaining);
}

function explainDeparture(
  previousLogin: string | null,
  previousFilter: OrganizationListMembershipFilter,
  currentFilter: OrganizationListMembershipFilter,
  query: string,
  snapshot: readonly OwnOrganization[],
  visible: readonly OwnOrganization[],
): OrganizationSelectionDeparture | null {
  if (previousLogin === null) return null;
  const stillVisible = findByLogin(visible, previousLogin) !== undefined;
  if (stillVisible) return null;

  const entryInSnapshot = findByLogin(snapshot, previousLogin);
  if (entryInSnapshot === undefined) {
    return Object.freeze({
      kind: "removed",
      login: previousLogin,
      message: `${previousLogin} left the list because it was removed from the supplied snapshot, not because membership became known.`,
    });
  }

  if (
    previousFilter === "unchecked" &&
    currentFilter === "unchecked" &&
    entryInSnapshot.membership === "confirmed"
  ) {
    return Object.freeze({
      kind: "confirmed",
      login: previousLogin,
      message: `${previousLogin} left the unchecked list because GitHub membership became known (confirmed) in the supplied snapshot.`,
    });
  }

  if (currentFilter !== "all" && entryInSnapshot.membership !== currentFilter) {
    return Object.freeze({
      kind: "filtered-out",
      login: previousLogin,
      message: `${previousLogin} is still in the supplied snapshot (${entryInSnapshot.membership}), but is hidden by the active ${currentFilter} filter.`,
    });
  }

  const queryDetail = query.trim() === "" ? "" : ` matching "${query.trim()}"`;
  return Object.freeze({
    kind: "filtered-out",
    login: previousLogin,
    message: `${previousLogin} is still in the supplied snapshot, but is hidden by the active search${queryDetail}.`,
  });
}

function countText(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function staleSummary(
  evidenceObservedAt: string | null,
  lastError: string | null,
): string {
  const errorText = lastError ?? DEFAULT_READ_ERROR;
  const dated =
    evidenceObservedAt !== null
      ? `Last known evidence from ${evidenceObservedAt}`
      : "Last known evidence (date not supplied)";
  return `Refresh failed: ${errorText} Showing stale data. ${dated} is retained until a refresh succeeds.`;
}

function remainingWarningsSummary(
  remainingUnchecked: readonly string[],
): string {
  if (remainingUnchecked.length === 0) {
    return "No unchecked organization warnings remain in the supplied snapshot.";
  }
  return `${countText(remainingUnchecked.length, "unchecked warning")} remain: ${remainingUnchecked.join(", ")}.`;
}

function buildView(args: {
  readonly organizations: readonly OwnOrganization[];
  readonly previousOrganizations: readonly OwnOrganization[];
  readonly query: string;
  readonly filter: OrganizationListMembershipFilter;
  readonly visible: readonly OwnOrganization[];
  readonly selectedLogin: string | null;
  readonly departure: OrganizationSelectionDeparture | null;
  readonly remainingUnchecked: readonly string[];
  readonly diff: OrganizationReviewStatusDiff;
  readonly stale: boolean;
  readonly evidenceObservedAt: string | null;
  readonly lastError: string | null;
}): PickerView {
  const {
    organizations,
    previousOrganizations,
    query,
    filter,
    visible,
    selectedLogin,
    departure,
    remainingUnchecked,
    diff,
    stale,
    evidenceObservedAt,
    lastError,
  } = args;

  const hiddenCount = organizations.length - visible.length;
  const counts = {
    all: organizations.length,
    confirmed: organizations.filter((row) => row.membership === "confirmed")
      .length,
    unchecked: organizations.filter((row) => row.membership === "unchecked")
      .length,
  };

  const body: ViewElement[] = [
    el(
      "p",
      {},
      "Read-only view using supplied facts only. No GitHub account checks, trust changes, or settings writes are performed.",
    ),
  ];

  if (stale) {
    body.push(
      el(
        "div",
        { role: "status", "aria-label": "Stale evidence warning" },
        el(
          "p",
          { class: "error" },
          staleSummary(evidenceObservedAt, lastError),
        ),
      ),
    );
  } else if (evidenceObservedAt !== null) {
    body.push(el("p", {}, `Evidence snapshot dated ${evidenceObservedAt}.`));
  }

  body.push(
    actionForm(
      ORGANIZATION_WARNING_FILTER_RECHECK_SEARCH_ACTION,
      {},
      el(
        "label",
        { for: "warning-filter-recheck-search" },
        "Search organization logins",
      ),
      el("input", {
        id: "warning-filter-recheck-search",
        type: "search",
        name: "query",
        value: query,
        maxlength: String(MAX_QUERY_LENGTH),
      }),
      el("button", { type: "submit" }, "Search"),
    ),
    actionForm(
      ORGANIZATION_WARNING_FILTER_RECHECK_CLEAR_SEARCH_ACTION,
      {},
      el(
        "button",
        {
          type: "submit",
          id: "warning-filter-recheck-clear-search",
        },
        "Clear search",
      ),
    ),
    el(
      "div",
      { "aria-label": "Organization membership filters" },
      ...(["all", "confirmed", "unchecked"] as const).map((option) => {
        const label =
          option === "all"
            ? "All"
            : option === "confirmed"
              ? "Confirmed"
              : "Unchecked";
        return actionForm(
          ORGANIZATION_WARNING_FILTER_RECHECK_FILTER_ACTION,
          { filter: option },
          el(
            "button",
            {
              type: "submit",
              id: `warning-filter-recheck-mode-${option}`,
              ...(filter === option ? { "aria-current": "true" } : {}),
            },
            `${label} (${counts[option]})`,
          ),
        );
      }),
    ),
    actionForm(
      ORGANIZATION_WARNING_FILTER_RECHECK_REFRESH_ACTION,
      {},
      el("button", { type: "submit" }, "Refresh supplied evidence"),
    ),
  );

  if (departure !== null) {
    const movedText =
      selectedLogin !== null && selectedLogin !== departure.login
        ? ` Selection moved to ${selectedLogin}.`
        : " No organization is currently selected.";
    body.push(
      el(
        "p",
        { role: "status", "aria-label": "Selection change notice" },
        `${departure.message}${movedText}`,
      ),
    );
  }

  if (organizations.length === 0) {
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
        `No organizations match the ${filter} filter${query.trim() === "" ? "" : ` and search "${query.trim()}"`}. Switch to All (${counts.all}) or clear the search to view the full list.`,
      ),
    );
  } else {
    body.push(
      el(
        "ul",
        { "aria-label": "Matching organizations" },
        ...visible.map((organization) => {
          const login = normalizedLogin(organization.login)!;
          const isSelected = login === selectedLogin;
          return el(
            "li",
            {},
            actionForm(
              ORGANIZATION_WARNING_FILTER_RECHECK_SELECT_ACTION,
              { organization: login },
              el(
                "button",
                {
                  type: "submit",
                  id: `warning-filter-recheck-select-${login}`,
                  ...(isSelected ? { "aria-current": "true" } : {}),
                },
                isSelected
                  ? `Current: ${organization.login}`
                  : organization.login,
              ),
            ),
            organization.membership === "confirmed"
              ? " — GitHub membership confirmed."
              : " — GitHub membership could not be checked (unchecked).",
          );
        }),
      ),
    );
  }

  if (hiddenCount > 0) {
    body.push(el("p", {}, `${countText(hiddenCount, "organization")} hidden.`));
  }

  body.push(
    el(
      "section",
      { "aria-label": "Remaining unchecked warnings" },
      el("h2", {}, "Remaining unchecked warnings"),
      el("p", {}, remainingWarningsSummary(remainingUnchecked)),
      ...(remainingUnchecked.length > 0
        ? [
            el(
              "ul",
              {},
              ...remainingUnchecked.map((login) =>
                el(
                  "li",
                  {},
                  el("strong", {}, login),
                  " — GitHub membership could not be checked (unchecked).",
                ),
              ),
            ),
          ]
        : []),
    ),
  );

  if (
    !stale &&
    (diff.hasChanges ||
      previousOrganizations.length > 0 ||
      organizations.length > 0)
  ) {
    body.push(
      organizationReviewStatusDiffSection(previousOrganizations, organizations),
    );
  }

  const announcementParts: string[] = [
    `${countText(visible.length, "organization")} shown; ${countText(hiddenCount, "organization")} hidden. Filter: ${filter}.`,
  ];
  if (query.trim() !== "") {
    announcementParts.push(`Search: ${query.trim()}.`);
  }
  if (stale) {
    announcementParts.push(staleSummary(evidenceObservedAt, lastError));
  }
  if (departure !== null) {
    announcementParts.push(departure.message);
    if (selectedLogin !== null && selectedLogin !== departure.login) {
      announcementParts.push(`Selection moved to ${selectedLogin}.`);
    }
  }
  announcementParts.push(remainingWarningsSummary(remainingUnchecked));

  return {
    title: "Organization warning filter recheck",
    body,
    announcement: announcementParts.join(" "),
  };
}

function normalizeRead(
  read: readonly OwnOrganization[] | OrganizationEvidenceRead,
  fallbackObservedAt?: string | null,
): OrganizationEvidenceRead {
  if (Array.isArray(read)) {
    return {
      status: "ok",
      organizations: read,
      observedAt: fallbackObservedAt ?? null,
    };
  }
  const entry = read as OrganizationEvidenceRead;
  if (entry.status === "error") {
    return {
      status: "error",
      reason: cleanOptionalText(entry.reason) ?? DEFAULT_READ_ERROR,
    };
  }
  return {
    status: "ok",
    organizations: entry.organizations,
    observedAt:
      entry.observedAt !== undefined
        ? cleanOptionalText(entry.observedAt)
        : cleanOptionalText(fallbackObservedAt),
  };
}

function makeListFilterState(
  snapshot: readonly OwnOrganization[],
  query: string,
  filter: OrganizationListMembershipFilter,
  previous?: OrganizationListMembershipFilterState,
): OrganizationListMembershipFilterState {
  const base = previous ?? startOrganizationListMembershipFilter(snapshot);
  const withQuery = handleOrganizationListMembershipFilter(
    query === ""
      ? { action: [LIST_CLEAR_SEARCH_ACTION] }
      : { action: [LIST_SEARCH_ACTION], query: [query] },
    snapshot,
    base,
  );
  return handleOrganizationListMembershipFilter(
    { action: [LIST_FILTER_ACTION], filter: [filter] },
    snapshot,
    withQuery,
  );
}

function makeNavigationState(
  snapshot: readonly OwnOrganization[],
  query: string,
  filter: OrganizationListMembershipFilter,
  selectedLogin: string | null,
  previous?: OrganizationWarningNavigationState,
): OrganizationWarningNavigationState {
  const queryMatched = matchQuery(snapshot, query);
  const navRows =
    filter === "confirmed"
      ? queryMatched.filter((row) => row.membership === "confirmed")
      : queryMatched;
  const navFilter = toNavigationFilter(filter);

  if (previous === undefined) {
    return startOrganizationWarningNavigation(navRows, {
      filter: navFilter,
      selectedLogin,
    });
  }

  const withMode = handleOrganizationWarningNavigation(
    { action: [NAV_MODE_ACTION], filter: [navFilter] },
    navRows,
    previous,
  );
  if (selectedLogin !== null) {
    return handleOrganizationWarningNavigation(
      { action: [NAV_SELECT_ACTION], organization: [selectedLogin] },
      navRows,
      withMode,
    );
  }
  return withMode;
}

function assembleState(args: {
  readonly snapshot: readonly OwnOrganization[];
  readonly previousOrganizations: readonly OwnOrganization[];
  readonly query: string;
  readonly filter: OrganizationListMembershipFilter;
  readonly requestedLogin: string | null;
  readonly previousLogin: string | null;
  readonly previousFilter: OrganizationListMembershipFilter;
  readonly previousListFilter?: OrganizationListMembershipFilterState;
  readonly previousNavigation?: OrganizationWarningNavigationState;
  readonly stale: boolean;
  readonly evidenceObservedAt: string | null;
  readonly lastError: string | null;
}): OrganizationWarningFilterRecheckState {
  const {
    snapshot,
    previousOrganizations,
    query,
    filter,
    requestedLogin,
    previousLogin,
    previousFilter,
    previousListFilter,
    previousNavigation,
    stale,
    evidenceObservedAt,
    lastError,
  } = args;

  const listFilter = makeListFilterState(
    snapshot,
    query,
    filter,
    previousListFilter,
  );
  const visible = filterVisible(snapshot, query, filter);

  const navigationTargetLogin =
    requestedLogin !== null &&
    findByLogin(visible, requestedLogin) !== undefined
      ? requestedLogin
      : previousLogin !== null &&
          findByLogin(visible, previousLogin) !== undefined
        ? previousLogin
        : null;

  const navigation = makeNavigationState(
    snapshot,
    query,
    filter,
    navigationTargetLogin,
    previousNavigation,
  );
  const selectedLogin =
    navigationTargetLogin !== null
      ? navigationTargetLogin
      : navigation.selectedLogin;

  const departure = explainDeparture(
    previousLogin,
    previousFilter,
    filter,
    query,
    snapshot,
    visible,
  );
  const remainingUnchecked = collectRemainingUnchecked(snapshot);
  const diff = diffOrganizationReviewStatus(previousOrganizations, snapshot);

  const view = buildView({
    organizations: snapshot,
    previousOrganizations,
    query,
    filter,
    visible,
    selectedLogin,
    departure,
    remainingUnchecked,
    diff,
    stale,
    evidenceObservedAt,
    lastError,
  });

  return Object.freeze({
    organizations: snapshot,
    previousOrganizations,
    query,
    filter,
    visibleOrganizations: visible,
    selectedLogin,
    departure,
    remainingUnchecked,
    diff,
    listFilter,
    navigation,
    stale,
    evidenceObservedAt,
    lastError,
    granted: false as const,
    ephemeral: true as const,
    view,
  });
}

/** Start a read-only organization warning filter and recheck picker flow. */
export function startOrganizationWarningFilterRecheck(
  organizations: readonly OwnOrganization[] = noOrganizations,
  options: OrganizationWarningFilterRecheckOptions = {},
): OrganizationWarningFilterRecheckState {
  const snapshot = freezeSnapshot(organizations);
  const filter = isListFilter(options.filter) ? options.filter : "unchecked";
  const query =
    typeof options.query === "string"
      ? options.query.slice(0, MAX_QUERY_LENGTH)
      : "";
  const requestedLogin = normalizedLogin(options.selectedLogin);
  const evidenceObservedAt = cleanOptionalText(options.observedAt);

  return assembleState({
    snapshot,
    previousOrganizations: snapshot,
    query,
    filter,
    requestedLogin,
    previousLogin: null,
    previousFilter: filter,
    stale: false,
    evidenceObservedAt,
    lastError: null,
  });
}

/**
 * Apply a search, filter, selection, or refresh action to supplied organization
 * evidence without mutating inputs, contacting GitHub, or writing settings.
 *
 * When a read fails (`status: "error"`), the last known evidence is retained
 * and marked stale so the reader stays oriented until a later read succeeds.
 */
export function handleOrganizationWarningFilterRecheck(
  values: ActionValues,
  read: readonly OwnOrganization[] | OrganizationEvidenceRead,
  previous: OrganizationWarningFilterRecheckState,
  options: { readonly observedAt?: string | null } = {},
): OrganizationWarningFilterRecheckState {
  const action = singleValue(values, "action");
  let query = previous.query;
  let filter = previous.filter;
  let requestedLogin: string | null = null;

  if (
    action === ORGANIZATION_WARNING_FILTER_RECHECK_SEARCH_ACTION ||
    action === LIST_SEARCH_ACTION
  ) {
    const submitted = singleValue(values, "query");
    query = submitted === null ? "" : submitted.slice(0, MAX_QUERY_LENGTH);
  } else if (
    action === ORGANIZATION_WARNING_FILTER_RECHECK_CLEAR_SEARCH_ACTION ||
    action === LIST_CLEAR_SEARCH_ACTION
  ) {
    query = "";
  } else if (
    action === ORGANIZATION_WARNING_FILTER_RECHECK_FILTER_ACTION ||
    action === LIST_FILTER_ACTION ||
    action === NAV_MODE_ACTION
  ) {
    const requestedFilter = singleValue(values, "filter");
    if (isListFilter(requestedFilter)) {
      filter = requestedFilter;
    }
  } else if (
    action === ORGANIZATION_WARNING_FILTER_RECHECK_SELECT_ACTION ||
    action === NAV_SELECT_ACTION
  ) {
    requestedLogin = normalizedLogin(singleValue(values, "organization"));
  }

  const normalizedRead = normalizeRead(read, options.observedAt);
  if (normalizedRead.status === "error") {
    return assembleState({
      snapshot: previous.organizations,
      previousOrganizations: previous.previousOrganizations,
      query,
      filter,
      requestedLogin,
      previousLogin: previous.selectedLogin,
      previousFilter: previous.filter,
      previousListFilter: previous.listFilter,
      previousNavigation: previous.navigation,
      stale: true,
      evidenceObservedAt: previous.evidenceObservedAt,
      lastError: normalizedRead.reason ?? DEFAULT_READ_ERROR,
    });
  }

  const snapshot = freezeSnapshot(normalizedRead.organizations);
  return assembleState({
    snapshot,
    previousOrganizations: previous.organizations,
    query,
    filter,
    requestedLogin,
    previousLogin: previous.selectedLogin,
    previousFilter: previous.filter,
    previousListFilter: previous.listFilter,
    previousNavigation: previous.navigation,
    stale: false,
    evidenceObservedAt:
      normalizedRead.observedAt !== undefined
        ? (normalizedRead.observedAt ?? null)
        : null,
    lastError: null,
  });
}
