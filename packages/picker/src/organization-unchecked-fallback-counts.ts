import type { OwnOrganization } from "../../core/src/own-organization.ts";

export type OrganizationFallbackInventoryEntry = {
  readonly copyId: string;
  readonly copyType: "saved" | "imported";
  readonly repository: string;
  readonly folder: string;
};

export type OrganizationFallbackOwnerFact = {
  readonly repository: string;
  readonly owner: string | null;
};

export type OrganizationUncheckedFallbackCountsInput = {
  readonly inventory: readonly OrganizationFallbackInventoryEntry[];
  readonly ownerFacts: readonly OrganizationFallbackOwnerFact[];
  readonly organizations: readonly OwnOrganization[];
};

export type OrganizationFallbackStatus = "confirmed" | "unchecked" | "unmarked";

export type OrganizationFallbackCopy = {
  readonly copyId: string;
  readonly copyType: "saved" | "imported";
  readonly paths: readonly string[];
};

export type OrganizationFallbackGroup = {
  readonly login: string;
  readonly status: OrganizationFallbackStatus;
  readonly repositories: readonly string[];
  readonly repositoryCount: number;
  readonly beltCopyCount: number;
  readonly copies: readonly OrganizationFallbackCopy[];
};

export type OrganizationFallbackCounts = {
  readonly organizations: number;
  readonly repositories: number;
  readonly beltCopies: number;
};

export type OrganizationFallbackUnresolvedCopy = {
  readonly copyId: string;
  readonly copyType: "saved" | "imported";
  readonly repository: string;
  readonly folder: string;
  readonly reason: "unknown-owner" | "conflicting-owner";
};

export type OrganizationUncheckedFallbackCounts = {
  readonly groups: readonly OrganizationFallbackGroup[];
  readonly confirmed: readonly OrganizationFallbackGroup[];
  readonly unchecked: readonly OrganizationFallbackGroup[];
  readonly unmarked: readonly OrganizationFallbackGroup[];
  readonly unresolved: readonly OrganizationFallbackUnresolvedCopy[];
  readonly unresolvedCount: number;
  readonly totals: Readonly<
    Record<OrganizationFallbackStatus, OrganizationFallbackCounts>
  >;
  readonly uncheckedOrganizations: number;
};

function normalizedLogin(value: string): string | null {
  if (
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

/** Count owners once while retaining each saved or imported belt copy for drill-down. */
export function organizationUncheckedFallbackCounts(
  input: OrganizationUncheckedFallbackCountsInput,
): OrganizationUncheckedFallbackCounts {
  const ownersByRepository = new Map<string, string | null>();
  const conflicts = new Set<string>();
  for (const fact of input.ownerFacts) {
    const repository = fact.repository.toLowerCase();
    const owner =
      typeof fact.owner === "string" ? normalizedLogin(fact.owner) : null;
    if (!ownersByRepository.has(repository))
      ownersByRepository.set(repository, owner);
    else if (ownersByRepository.get(repository) !== owner)
      conflicts.add(repository);
  }

  const statusByLogin = new Map<string, "confirmed" | "unchecked">();
  for (const organization of input.organizations) {
    const login = normalizedLogin(organization.login);
    if (login === null) continue;
    const previous = statusByLogin.get(login);
    if (organization.membership === "confirmed" || previous === undefined) {
      statusByLogin.set(login, organization.membership);
    }
  }

  type MutableOwner = {
    repositories: Map<string, string>;
    copies: Map<
      string,
      { copyId: string; copyType: "saved" | "imported"; paths: Set<string> }
    >;
  };
  const byOwner = new Map<string, MutableOwner>();
  const unresolved: OrganizationFallbackUnresolvedCopy[] = [];
  for (const entry of input.inventory) {
    const repositoryKey = entry.repository.toLowerCase();
    const owner = ownersByRepository.get(repositoryKey);
    if (owner === undefined || owner === null || conflicts.has(repositoryKey)) {
      unresolved.push({
        copyId: entry.copyId,
        copyType: entry.copyType,
        repository: entry.repository,
        folder: entry.folder,
        reason: conflicts.has(repositoryKey)
          ? "conflicting-owner"
          : "unknown-owner",
      });
      continue;
    }
    let group = byOwner.get(owner);
    if (group === undefined) {
      group = { repositories: new Map(), copies: new Map() };
      byOwner.set(owner, group);
    }
    if (!group.repositories.has(repositoryKey)) {
      group.repositories.set(repositoryKey, entry.repository);
    }
    const copyKey = `${entry.copyType}\0${entry.copyId}`;
    let copy = group.copies.get(copyKey);
    if (copy === undefined) {
      copy = {
        copyId: entry.copyId,
        copyType: entry.copyType,
        paths: new Set(),
      };
      group.copies.set(copyKey, copy);
    }
    copy.paths.add(entry.folder);
  }

  const groups: OrganizationFallbackGroup[] = [...byOwner.entries()]
    .sort(([a], [b]) => compareText(a, b))
    .map(([login, group]) => {
      const repositories = [...group.repositories.values()].sort(compareText);
      const copies = [...group.copies.values()]
        .sort(
          (a, b) =>
            compareText(a.copyType, b.copyType) ||
            compareText(a.copyId, b.copyId),
        )
        .map((copy) => ({
          copyId: copy.copyId,
          copyType: copy.copyType,
          paths: [...copy.paths].sort(compareText),
        }));
      return {
        login,
        status: statusByLogin.get(login) ?? "unmarked",
        repositories,
        repositoryCount: repositories.length,
        beltCopyCount: copies.length,
        copies,
      };
    });

  const confirmed = groups.filter((group) => group.status === "confirmed");
  const unchecked = groups.filter((group) => group.status === "unchecked");
  const unmarked = groups.filter((group) => group.status === "unmarked");
  unresolved.sort(
    (a, b) =>
      compareText(a.repository, b.repository) ||
      compareText(a.folder, b.folder) ||
      compareText(a.copyType, b.copyType) ||
      compareText(a.copyId, b.copyId),
  );
  const count = (
    selected: readonly OrganizationFallbackGroup[],
  ): OrganizationFallbackCounts => ({
    organizations: selected.length,
    repositories: selected.reduce(
      (total, group) => total + group.repositoryCount,
      0,
    ),
    beltCopies: new Set(
      selected.flatMap((group) =>
        group.copies.map((copy) => `${copy.copyType}\0${copy.copyId}`),
      ),
    ).size,
  });
  return {
    groups,
    confirmed,
    unchecked,
    unmarked,
    unresolved,
    unresolvedCount: unresolved.length,
    totals: {
      confirmed: count(confirmed),
      unchecked: count(unchecked),
      unmarked: count(unmarked),
    },
    uncheckedOrganizations: unchecked.length,
  };
}
