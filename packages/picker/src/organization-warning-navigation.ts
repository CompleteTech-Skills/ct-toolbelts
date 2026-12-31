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

export type OrganizationWarningFilter = "all" | "unchecked";

export type OrganizationWarningNavigationState = {
  readonly filter: OrganizationWarningFilter;
  readonly organizations: readonly OwnOrganization[];
  readonly selectedLogin: string | null;
  readonly view: PickerView;
};

export type OrganizationWarningNavigationOptions = {
  readonly filter?: OrganizationWarningFilter;
  readonly selectedLogin?: string | null;
  readonly previous?: OrganizationWarningNavigationState;
};

const MODE_ACTION = "organization-warning-mode";
const SELECT_ACTION = "organization-warning-select";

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

function snapshotOrganizations(
  organizations: readonly OwnOrganization[],
): OwnOrganization[] {
  return organizations
    .filter((organization) => normalizedLogin(organization.login) !== null)
    .map((organization) => ({ ...organization }));
}

function filteredOrganizations(
  organizations: readonly OwnOrganization[],
  filter: OrganizationWarningFilter,
): OwnOrganization[] {
  return filter === "unchecked"
    ? organizations.filter(
        (organization) => organization.membership === "unchecked",
      )
    : [...organizations];
}

function countText(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function selectionChangeNotice(
  organizations: readonly OwnOrganization[],
  filter: OrganizationWarningFilter,
  selectedLogin: string | null,
  previous: OrganizationWarningNavigationState | undefined,
  requested: string | null,
): string | null {
  if (
    filter !== "unchecked" ||
    previous?.filter !== "unchecked" ||
    requested === null
  ) {
    return null;
  }
  const visible = filteredOrganizations(organizations, filter);
  if (
    visible.some(
      (organization) => normalizedLogin(organization.login) === requested,
    )
  ) {
    return null;
  }
  const confirmed = organizations.some(
    (organization) =>
      normalizedLogin(organization.login) === requested &&
      organization.membership === "confirmed",
  );
  const reason = confirmed
    ? `${requested} is no longer in the unchecked list because GitHub membership is confirmed in the supplied snapshot. Select All (${organizations.length}) to view ${requested}.`
    : `${requested} is no longer in the unchecked list because it was removed from the supplied snapshot.`;
  return selectedLogin === null
    ? reason
    : `${reason} Selection moved to ${selectedLogin}.`;
}

function buildView(
  organizations: readonly OwnOrganization[],
  filter: OrganizationWarningFilter,
  selectedLogin: string | null,
  notice: string | null,
): PickerView {
  const uncheckedCount = organizations.filter(
    (organization) => organization.membership === "unchecked",
  ).length;
  const visible = filteredOrganizations(organizations, filter);
  const countAnnouncement = `Showing ${countText(organizations.length, "organization")} total; ${countText(uncheckedCount, "unchecked organization")}.`;
  const body = [
    el(
      "p",
      {},
      "GitHub membership confirmed means membership was confirmed. GitHub membership could not be checked means the organization is marked without confirmed membership.",
    ),
    el("p", {}, countAnnouncement),
    el(
      "div",
      { "aria-label": "Organization warning list" },
      actionForm(
        MODE_ACTION,
        { filter: "all" },
        el(
          "button",
          {
            type: "submit",
            id: "mode-all",
            ...(filter === "all" ? { "aria-current": "true" } : {}),
          },
          `All (${organizations.length})`,
        ),
      ),
      actionForm(
        MODE_ACTION,
        { filter: "unchecked" },
        el(
          "button",
          {
            type: "submit",
            id: "mode-unchecked",
            ...(filter === "unchecked" ? { "aria-current": "true" } : {}),
          },
          `Unchecked (${uncheckedCount})`,
        ),
      ),
    ),
  ];

  if (notice !== null) {
    body.push(el("p", {}, notice));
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
        "No unchecked organizations. The full list is still available with All.",
      ),
    );
  } else {
    body.push(
      el(
        "ul",
        {},
        ...visible.map((organization) => {
          const login = normalizedLogin(organization.login)!;
          const selected = login === selectedLogin;
          return el(
            "li",
            {},
            actionForm(
              SELECT_ACTION,
              { organization: login },
              el(
                "button",
                {
                  type: "submit",
                  id: `select-${login}`,
                  ...(selected ? { "aria-current": "true" } : {}),
                },
                selected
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

  return {
    title: "Organization membership warnings",
    body,
    announcement: `${countAnnouncement} ${filter === "unchecked" ? "Filtered to unchecked organizations." : "Showing all organizations."}${notice === null ? "" : ` ${notice}`}${visible.length === 0 && filter === "unchecked" && organizations.length > 0 ? " The filtered list is empty; use All to return to the full list." : ""}`,
  };
}

function makeState(
  organizations: readonly OwnOrganization[],
  options: OrganizationWarningNavigationOptions,
): OrganizationWarningNavigationState {
  const snapshot = snapshotOrganizations(organizations);
  const filter = options.filter ?? options.previous?.filter ?? "all";
  const visible = filteredOrganizations(snapshot, filter);
  const requested = normalizedLogin(
    options.selectedLogin ?? options.previous?.selectedLogin ?? null,
  );
  let selectedLogin =
    requested !== null &&
    visible.some(
      (organization) => normalizedLogin(organization.login) === requested,
    )
      ? requested
      : null;

  if (
    selectedLogin === null &&
    options.previous?.selectedLogin !== null &&
    options.previous?.selectedLogin !== undefined
  ) {
    const previousVisible = filteredOrganizations(
      options.previous.organizations,
      options.previous.filter,
    );
    const previousIndex = previousVisible.findIndex(
      (organization) =>
        normalizedLogin(organization.login) === options.previous?.selectedLogin,
    );
    if (visible.length > 0) {
      selectedLogin = normalizedLogin(
        visible[Math.min(Math.max(previousIndex, 0), visible.length - 1)].login,
      );
    }
  }

  if (selectedLogin === null && visible.length > 0) {
    selectedLogin = normalizedLogin(visible[0].login);
  }
  const notice = selectionChangeNotice(
    snapshot,
    filter,
    selectedLogin,
    options.previous,
    requested,
  );
  return {
    filter,
    organizations: snapshot,
    selectedLogin,
    view: buildView(snapshot, filter, selectedLogin, notice),
  };
}

/** Build a read-only, keyboard accessible view of marked organization warnings. */
export function startOrganizationWarningNavigation(
  organizations: readonly OwnOrganization[] = noOrganizations,
  options: OrganizationWarningNavigationOptions = {},
): OrganizationWarningNavigationState {
  return makeState(organizations, options);
}

/** Apply a view action to a fresh organization snapshot without changing it. */
export function handleOrganizationWarningNavigation(
  values: ActionValues,
  organizations: readonly OwnOrganization[] = noOrganizations,
  previous?: OrganizationWarningNavigationState,
): OrganizationWarningNavigationState {
  const action = singleValue(values, "action");
  if (action === MODE_ACTION) {
    const requestedFilter = singleValue(values, "filter");
    if (requestedFilter === "all" || requestedFilter === "unchecked") {
      return makeState(organizations, {
        filter: requestedFilter,
        previous,
      });
    }
  }
  if (action === SELECT_ACTION) {
    const requestedLogin = normalizedLogin(singleValue(values, "organization"));
    if (requestedLogin !== null && previous !== undefined) {
      return makeState(organizations, {
        filter: previous.filter,
        selectedLogin: requestedLogin,
        previous,
      });
    }
  }
  return makeState(organizations, { previous });
}
