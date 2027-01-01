/**
 * Read-only summary of membership warnings before and after a supplied batch
 * recheck. It uses synthetic or caller supplied facts only and never changes
 * organization markings or grants approval.
 */

import type {
  Membership,
  OwnOrganization,
} from "../../core/src/own-organization.ts";

export type OrganizationCheckRecoveryObservation = {
  readonly login: string;
  readonly membership: Membership;
};

export type OrganizationCheckRecoveryStatus =
  "confirmed" | "notMember" | "unavailable" | "absent";

export type OrganizationCheckRecoveryGroups = Readonly<
  Record<OrganizationCheckRecoveryStatus, readonly string[]>
>;

export type OrganizationCheckRecoveryEntry = {
  readonly login: string;
  readonly group: "previously-unchecked" | "introduced";
  readonly status: OrganizationCheckRecoveryStatus;
  readonly wasWarning: boolean;
  readonly isWarning: boolean;
};

export type OrganizationCheckRecoverySummary = {
  readonly granted: false;
  readonly warningCountBefore: number;
  readonly warningCountAfter: number;
  readonly previousUnchecked: OrganizationCheckRecoveryGroups;
  readonly previousUncheckedCounts: Readonly<
    Record<OrganizationCheckRecoveryStatus, number>
  >;
  readonly introduced: OrganizationCheckRecoveryGroups;
  readonly introducedCounts: Readonly<
    Record<OrganizationCheckRecoveryStatus, number>
  >;
  readonly entries: readonly OrganizationCheckRecoveryEntry[];
  readonly resolvedNames: readonly string[];
};

const statuses: readonly OrganizationCheckRecoveryStatus[] = [
  "confirmed",
  "notMember",
  "unavailable",
  "absent",
];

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

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function emptyGroups(): Record<OrganizationCheckRecoveryStatus, string[]> {
  return { confirmed: [], notMember: [], unavailable: [], absent: [] };
}

function resolveObservation(
  observations: readonly OrganizationCheckRecoveryObservation[],
  login: string,
): OrganizationCheckRecoveryStatus {
  let sawMember = false;
  let sawUnavailable = false;
  for (const observation of observations) {
    if (normalizedLogin(observation.login) !== login) continue;
    const membership: unknown = observation.membership;
    if (membership === "not-member") return "notMember";
    if (membership === "member") sawMember = true;
    else sawUnavailable = true;
  }
  if (!sawMember && !sawUnavailable) return "absent";
  return sawMember && !sawUnavailable ? "confirmed" : "unavailable";
}

function freezeGroups(
  groups: Record<OrganizationCheckRecoveryStatus, string[]>,
): OrganizationCheckRecoveryGroups {
  for (const status of statuses) {
    groups[status].sort(compareText);
    Object.freeze(groups[status]);
  }
  return Object.freeze(groups);
}

/** Compare the original unchecked warning owners with a fresh observation batch. */
export function compareOrganizationCheckRecoverySummary(
  original: readonly OwnOrganization[],
  latest: readonly OrganizationCheckRecoveryObservation[],
): OrganizationCheckRecoverySummary {
  const originalByLogin = new Map<string, OwnOrganization["membership"]>();
  for (const organization of original) {
    const login = normalizedLogin(organization.login);
    if (login === null) continue;
    const current = originalByLogin.get(login);
    if (current === undefined || organization.membership === "unchecked") {
      originalByLogin.set(login, organization.membership);
    }
  }

  const latestLogins = new Set<string>();
  for (const observation of latest) {
    const login = normalizedLogin(observation.login);
    if (login !== null) latestLogins.add(login);
  }

  const beforeLogins = [...originalByLogin]
    .filter(([, membership]) => membership === "unchecked")
    .map(([login]) => login)
    .sort(compareText);
  const introducedLogins = [...latestLogins]
    .filter((login) => !originalByLogin.has(login))
    .sort(compareText);
  const previousUnchecked = emptyGroups();
  const introduced = emptyGroups();
  const entries: OrganizationCheckRecoveryEntry[] = [];
  const resolvedNames: string[] = [];

  const addEntries = (
    logins: readonly string[],
    group: OrganizationCheckRecoveryEntry["group"],
    target: Record<OrganizationCheckRecoveryStatus, string[]>,
    wasWarning: boolean,
  ) => {
    for (const login of logins) {
      const status = latestLogins.has(login)
        ? resolveObservation(latest, login)
        : "absent";
      const isWarning = status === "unavailable";
      target[status].push(login);
      entries.push(
        Object.freeze({ login, group, status, wasWarning, isWarning }),
      );
      if (wasWarning && !isWarning) resolvedNames.push(login);
    }
  };

  addEntries(beforeLogins, "previously-unchecked", previousUnchecked, true);
  addEntries(introducedLogins, "introduced", introduced, false);
  entries.sort((a, b) => compareText(a.login, b.login));
  resolvedNames.sort(compareText);

  const warningCountBefore = beforeLogins.length;
  const warningCountAfter = entries.filter((entry) => entry.isWarning).length;
  const countsFor = (groups: OrganizationCheckRecoveryGroups) =>
    Object.freeze({
      confirmed: groups.confirmed.length,
      notMember: groups.notMember.length,
      unavailable: groups.unavailable.length,
      absent: groups.absent.length,
    });
  const frozenPreviousUnchecked = freezeGroups(previousUnchecked);
  const frozenIntroduced = freezeGroups(introduced);
  return Object.freeze({
    granted: false,
    warningCountBefore,
    warningCountAfter,
    previousUnchecked: frozenPreviousUnchecked,
    previousUncheckedCounts: countsFor(frozenPreviousUnchecked),
    introduced: frozenIntroduced,
    introducedCounts: countsFor(frozenIntroduced),
    entries: Object.freeze(entries),
    resolvedNames: Object.freeze(resolvedNames),
  });
}
