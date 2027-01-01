import type { OwnOrganization } from "../../core/src/own-organization.ts";
import {
  organizationUncheckedImpact,
  type OrganizationUncheckedImpactInput,
} from "./organization-unchecked-impact.ts";
import {
  startOrganizationWarningNavigation,
  type OrganizationWarningNavigationState,
} from "./organization-warning-navigation.ts";
import { el, type PickerView } from "./picker-view.ts";

export type OrganizationRenameWarningReturnResult = {
  readonly status: "returned-to-organization" | "returned-to-list";
  readonly previousLogin: string | null;
  readonly currentLogin: string | null;
  readonly warning: string | null;
  readonly navigation: OrganizationWarningNavigationState;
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

function folderKey(repository: string, folder: string): string {
  return `${repository.toLowerCase()}\0${folder}`;
}

function membershipOf(
  organizations: readonly OwnOrganization[],
  login: string | null,
): OwnOrganization["membership"] | null {
  if (login === null) return null;
  return (
    organizations.find(
      (organization) => normalizedLogin(organization.login) === login,
    )?.membership ?? null
  );
}

function connectedLogin(
  previous: OrganizationUncheckedImpactInput,
  current: OrganizationUncheckedImpactInput,
  selectedLogin: string,
): string | null {
  const before = organizationUncheckedImpact(previous);
  const after = organizationUncheckedImpact(current);
  const beforeByFolder = new Map(
    before.entries.map((entry) => [
      folderKey(entry.repository, entry.folder),
      entry.owner.toLowerCase(),
    ]),
  );
  const unresolvedBefore = new Set(
    before.unresolvedOwners.map((entry) =>
      folderKey(entry.repository, entry.folder),
    ),
  );
  const unresolvedAfter = new Set(
    after.unresolvedOwners.map((entry) =>
      folderKey(entry.repository, entry.folder),
    ),
  );
  const candidates = new Set<string>();
  for (const entry of after.entries) {
    const key = folderKey(entry.repository, entry.folder);
    const oldOwner = beforeByFolder.get(key);
    if (
      oldOwner !== selectedLogin ||
      unresolvedBefore.has(key) ||
      unresolvedAfter.has(key)
    ) {
      continue;
    }
    candidates.add(entry.owner.toLowerCase());
  }
  return candidates.size === 1 ? [...candidates][0] : null;
}

function withNotice(view: PickerView, notice: string): PickerView {
  return {
    ...view,
    body: [...view.body, el("p", {}, notice)],
    announcement: `${view.announcement} ${notice}`,
  };
}

/** Join supplied owner snapshots to warning navigation without inferring identity from labels. */
export function organizationRenameWarningReturn(input: {
  readonly previous: OrganizationUncheckedImpactInput;
  readonly current: OrganizationUncheckedImpactInput;
  readonly selectedLogin: string | null;
}): OrganizationRenameWarningReturnResult {
  const selected = normalizedLogin(input.selectedLogin);
  const previousOrganizations = input.previous.organizations;
  const currentOrganizations = input.current.organizations;
  let currentLogin: string | null = null;

  if (
    selected !== null &&
    membershipOf(previousOrganizations, selected) !== null
  ) {
    if (membershipOf(currentOrganizations, selected) !== null) {
      currentLogin = selected;
    } else {
      const connected = connectedLogin(input.previous, input.current, selected);
      if (
        connected !== null &&
        membershipOf(currentOrganizations, connected) !== null
      ) {
        currentLogin = connected;
      }
    }
  }

  const navigation = startOrganizationWarningNavigation(currentOrganizations, {
    ...(currentLogin === null ? {} : { selectedLogin: currentLogin }),
  });
  const warning =
    currentLogin !== null &&
    membershipOf(previousOrganizations, selected) === "unchecked"
      ? `The unchecked warning remains attached to ${selected}, the organization under review.`
      : currentLogin !== null &&
          membershipOf(currentOrganizations, currentLogin) === "unchecked"
        ? `Membership for ${currentLogin} is unchecked in the supplied current snapshot.`
        : null;
  const status =
    currentLogin === null ? "returned-to-list" : "returned-to-organization";
  const notice =
    currentLogin === null
      ? "Organization identity is unresolved or ambiguous after refresh. Returned to the organization list."
      : selected !== currentLogin
        ? `Organization login changed from ${selected} to ${currentLogin} in the supplied facts. ${warning ?? ""}`.trim()
        : (warning ??
          `Returned to ${currentLogin}; no unchecked warning was supplied for the organization under review.`);

  return {
    status,
    previousLogin: currentLogin === null ? null : selected,
    currentLogin,
    warning,
    navigation,
    view: withNotice(navigation.view, notice),
  };
}
