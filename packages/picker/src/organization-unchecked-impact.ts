import type { OwnOrganization } from "../../core/src/own-organization.ts";

export type SkillInventoryEntry = {
  readonly name: string;
  readonly repository: string;
  readonly folder: string;
};

export type RepositoryOwnerFact = {
  readonly repository: string;
  readonly owner: string | null;
};

export type OrganizationUncheckedImpactInput = {
  readonly inventory: readonly SkillInventoryEntry[];
  readonly ownerFacts: readonly RepositoryOwnerFact[];
  readonly organizations: readonly OwnOrganization[];
};

export type OrganizationImpactEntry = {
  readonly name: string;
  readonly repository: string;
  readonly folder: string;
  readonly owner: string;
  readonly organization: {
    readonly login: string;
    readonly status: "confirmed" | "unchecked" | "unmarked";
  };
};

export type UnresolvedOrganizationOwner = {
  readonly name: string;
  readonly repository: string;
  readonly folder: string;
  readonly owner: null;
};

export type OrganizationUncheckedImpact = {
  readonly entries: readonly OrganizationImpactEntry[];
  readonly unchecked: readonly OrganizationImpactEntry[];
  readonly unresolvedOwners: readonly UnresolvedOrganizationOwner[];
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

/** Rebuild a read-only organization impact explanation from one current snapshot. */
export function organizationUncheckedImpact(
  input: OrganizationUncheckedImpactInput,
): OrganizationUncheckedImpact {
  const ownerByRepository = new Map<string, string | null>();
  const conflictingRepositories = new Set<string>();
  for (const fact of input.ownerFacts) {
    const key = fact.repository.toLowerCase();
    const owner =
      typeof fact.owner === "string" ? normalizedLogin(fact.owner) : null;
    if (!ownerByRepository.has(key)) {
      ownerByRepository.set(key, owner);
    } else if (ownerByRepository.get(key) !== owner) {
      conflictingRepositories.add(key);
    }
  }

  const organizationByLogin = new Map<string, "confirmed" | "unchecked">();
  for (const organization of input.organizations) {
    const login = normalizedLogin(organization.login);
    if (login === null) continue;
    const previous = organizationByLogin.get(login);
    if (organization.membership === "confirmed" || previous === undefined) {
      organizationByLogin.set(login, organization.membership);
    }
  }

  const uniqueFolders = new Map<string, SkillInventoryEntry>();
  for (const entry of input.inventory) {
    const key = `${entry.repository}\0${entry.folder}`;
    if (!uniqueFolders.has(key)) uniqueFolders.set(key, entry);
  }

  const entries: OrganizationImpactEntry[] = [];
  const unresolvedOwners: UnresolvedOrganizationOwner[] = [];
  for (const entry of uniqueFolders.values()) {
    const repositoryKey = entry.repository.toLowerCase();
    const owner = ownerByRepository.get(repositoryKey) ?? null;
    if (owner === null || conflictingRepositories.has(repositoryKey)) {
      unresolvedOwners.push({
        name: entry.name,
        repository: entry.repository,
        folder: entry.folder,
        owner: null,
      });
      continue;
    }
    const status = organizationByLogin.get(owner) ?? "unmarked";
    entries.push({
      name: entry.name,
      repository: entry.repository,
      folder: entry.folder,
      owner,
      organization: { login: owner, status },
    });
  }

  entries.sort(
    (a, b) =>
      compareText(a.repository, b.repository) ||
      compareText(a.folder, b.folder),
  );
  unresolvedOwners.sort(
    (a, b) =>
      compareText(a.repository, b.repository) ||
      compareText(a.folder, b.folder),
  );
  return {
    entries,
    unchecked: entries.filter(
      (entry) => entry.organization.status === "unchecked",
    ),
    unresolvedOwners,
  };
}
