import {
  noOrganizations,
  type OwnOrganization,
} from "../../core/src/own-organization.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
} from "./picker-view.ts";

export type OrganizationListMembershipFilter =
  "all" | "confirmed" | "unchecked";

export type OrganizationListMembershipFilterState = {
  readonly organizations: readonly OwnOrganization[];
  readonly query: string;
  readonly filter: OrganizationListMembershipFilter;
  readonly selectedCount: number;
  readonly hiddenCount: number;
  readonly view: PickerView;
};

const SEARCH_ACTION = "organization-list-search";
const FILTER_ACTION = "organization-list-filter";
const CLEAR_SEARCH_ACTION = "organization-list-clear-search";

function singleValue(values: ActionValues, key: string): string | null {
  const entry = Object.hasOwn(values, key) ? values[key] : undefined;
  return Array.isArray(entry) && entry.length === 1 ? entry[0] : null;
}

function snapshotOrganizations(
  organizations: readonly OwnOrganization[],
): OwnOrganization[] {
  return organizations.map((organization) => ({ ...organization }));
}

function normalizedQuery(query: string): string {
  return query.trim().toLocaleLowerCase("en-US");
}

function visibleOrganizations(
  organizations: readonly OwnOrganization[],
  query: string,
  filter: OrganizationListMembershipFilter,
): OwnOrganization[] {
  const normalized = normalizedQuery(query);
  return organizations.filter((organization) => {
    const membershipMatches =
      filter === "all" || organization.membership === filter;
    return (
      membershipMatches &&
      organization.login.toLocaleLowerCase("en-US").includes(normalized)
    );
  });
}

function countText(
  count: number,
  singular: string,
  plural = `${singular}s`,
): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function buildView(
  organizations: readonly OwnOrganization[],
  query: string,
  filter: OrganizationListMembershipFilter,
  visible: readonly OwnOrganization[],
): PickerView {
  const hiddenCount = organizations.length - visible.length;
  const body = [
    el(
      "p",
      {},
      "Find an organization already marked as yours by login and membership status.",
    ),
    actionForm(
      SEARCH_ACTION,
      {},
      el(
        "label",
        { for: "organization-login-search" },
        "Search organization logins",
      ),
      el("input", {
        id: "organization-login-search",
        type: "search",
        name: "query",
        value: query,
        maxlength: "200",
      }),
      el("button", { type: "submit" }, "Search"),
    ),
    actionForm(
      CLEAR_SEARCH_ACTION,
      {},
      el(
        "button",
        {
          type: "submit",
          id: "organization-clear-search",
          accesskey: "x",
        },
        "Clear search (Alt+X)",
      ),
    ),
    el(
      "div",
      { "aria-label": "Organization membership filters" },
      ...(["all", "confirmed", "unchecked"] as const).map((option) => {
        const count =
          option === "all"
            ? organizations.length
            : organizations.filter(
                (organization) => organization.membership === option,
              ).length;
        const label =
          option === "all"
            ? "All"
            : option === "confirmed"
              ? "Confirmed"
              : "Unchecked";
        return actionForm(
          FILTER_ACTION,
          { filter: option },
          el(
            "button",
            {
              type: "submit",
              id: `organization-filter-${option}`,
              ...(filter === option ? { "aria-current": "true" } : {}),
            },
            `${label} (${count})`,
          ),
        );
      }),
    ),
  ];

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
      el("p", {}, "No organizations match this search and membership filter."),
    );
  } else {
    body.push(
      el(
        "ul",
        { "aria-label": "Marked organizations" },
        ...visible.map((organization) =>
          el(
            "li",
            {},
            el("strong", {}, organization.login),
            organization.membership === "confirmed"
              ? " — GitHub membership confirmed."
              : " — GitHub membership could not be checked (unchecked).",
          ),
        ),
      ),
    );
  }

  if (hiddenCount > 0) {
    body.push(el("p", {}, `${countText(hiddenCount, "organization")} hidden.`));
  }

  return {
    title: "Your organizations",
    body,
    announcement: `${countText(visible.length, "organization")} shown; ${countText(hiddenCount, "organization")} hidden. Filter: ${filter}.${query === "" ? "" : ` Search: ${query}.`}`,
  };
}

function makeState(
  organizations: readonly OwnOrganization[],
  query: string,
  filter: OrganizationListMembershipFilter,
): OrganizationListMembershipFilterState {
  const snapshot = snapshotOrganizations(organizations);
  const visible = visibleOrganizations(snapshot, query, filter);
  return {
    organizations: snapshot,
    query,
    filter,
    selectedCount: visible.length,
    hiddenCount: snapshot.length - visible.length,
    view: buildView(snapshot, query, filter, visible),
  };
}

/** Build a read-only searchable view of supplied organization records. */
export function startOrganizationListMembershipFilter(
  organizations: readonly OwnOrganization[] = noOrganizations,
): OrganizationListMembershipFilterState {
  return makeState(organizations, "", "all");
}

/** Apply a search, membership filter, clear, or refresh to a fresh record snapshot. */
export function handleOrganizationListMembershipFilter(
  values: ActionValues,
  organizations: readonly OwnOrganization[] = noOrganizations,
  previous?: OrganizationListMembershipFilterState,
): OrganizationListMembershipFilterState {
  const action = singleValue(values, "action");
  let query = previous?.query ?? "";
  let filter = previous?.filter ?? "all";
  if (action === SEARCH_ACTION) {
    const submitted = singleValue(values, "query");
    query = submitted === null ? "" : submitted.slice(0, 200);
  } else if (action === FILTER_ACTION) {
    const selected = singleValue(values, "filter");
    if (
      selected === "all" ||
      selected === "confirmed" ||
      selected === "unchecked"
    ) {
      filter = selected;
    }
  } else if (action === CLEAR_SEARCH_ACTION) {
    query = "";
  }
  return makeState(organizations, query, filter);
}
