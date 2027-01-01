import type { LibraryEntry } from "../../core/src/belt-library.ts";
import { readBelt } from "../../core/src/belt-reader.ts";
import type { OwnOrganization } from "../../core/src/own-organization.ts";

export type OrganizationWarningSharedFolderCountsInput = {
  readonly libraryEntries: readonly LibraryEntry[];
  readonly ownerFacts: readonly {
    readonly repository: string;
    readonly owner: string | null;
  }[];
  readonly organizations: readonly OwnOrganization[];
};

export type OrganizationWarningBeltCopy = {
  readonly id: string;
  readonly name: string;
  readonly origin: "saved" | "imported";
  readonly version: string;
};

export type OrganizationWarningSharedFolderReference = {
  readonly repository: string;
  readonly path: string;
  readonly pinnedVersions: readonly string[];
  readonly beltCopies: readonly OrganizationWarningBeltCopy[];
};

export type OrganizationWarningSharedFolderOwner = {
  readonly login: string;
  readonly beltReferenceCount: number;
  readonly distinctRepositoryPathCount: number;
  readonly distinctPinnedVersionCount: number;
  readonly references: readonly OrganizationWarningSharedFolderReference[];
};

export type OrganizationWarningSharedFolderCounts = {
  readonly owners: readonly OrganizationWarningSharedFolderOwner[];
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

function locationKey(repository: string, path: string): string {
  return `${repository.toLowerCase()}\0${path}`;
}

/** Summarize only unchecked owners from supplied local facts and library entries. */
export function organizationWarningSharedFolderCounts(
  input: OrganizationWarningSharedFolderCountsInput,
): OrganizationWarningSharedFolderCounts {
  const ownerByRepository = new Map<string, string | null>();
  const conflictingRepositories = new Set<string>();
  for (const fact of input.ownerFacts) {
    const repository = fact.repository.toLowerCase();
    const owner =
      typeof fact.owner === "string" ? normalizedLogin(fact.owner) : null;
    if (!ownerByRepository.has(repository)) {
      ownerByRepository.set(repository, owner);
    } else if (ownerByRepository.get(repository) !== owner) {
      conflictingRepositories.add(repository);
    }
  }

  const membershipByOwner = new Map<string, "confirmed" | "unchecked">();
  for (const organization of input.organizations) {
    const login = normalizedLogin(organization.login);
    if (login === null) continue;
    const previous = membershipByOwner.get(login);
    if (organization.membership === "confirmed" || previous === undefined) {
      membershipByOwner.set(login, organization.membership);
    }
  }

  type MutableReference = {
    repository: string;
    path: string;
    pinnedVersions: Set<string>;
    beltCopies: Map<string, OrganizationWarningBeltCopy>;
  };
  const byOwner = new Map<string, Map<string, MutableReference>>();

  for (const entry of input.libraryEntries) {
    const parsed = readBelt(
      entry.text,
      entry.origin === "saved" ? "local" : "portable",
    );
    if (!parsed.ok) continue;

    const seenLocations = new Set<string>();
    for (const item of parsed.belt.items) {
      if (item.kind !== "skill") continue;
      const repositoryKey = item.repo.toLowerCase();
      const owner = ownerByRepository.get(repositoryKey);
      if (
        owner === undefined ||
        owner === null ||
        conflictingRepositories.has(repositoryKey) ||
        membershipByOwner.get(owner) !== "unchecked"
      ) {
        continue;
      }
      const key = locationKey(item.repo, item.path);
      if (seenLocations.has(key)) continue;
      seenLocations.add(key);

      let references = byOwner.get(owner);
      if (references === undefined) {
        references = new Map();
        byOwner.set(owner, references);
      }
      let reference = references.get(key);
      if (reference === undefined) {
        reference = {
          repository: item.repo,
          path: item.path,
          pinnedVersions: new Set(),
          beltCopies: new Map(),
        };
        references.set(key, reference);
      }
      reference.pinnedVersions.add(item.commit);
      reference.beltCopies.set(`${entry.origin}\0${entry.id}`, {
        id: entry.id,
        name: entry.name,
        origin: entry.origin,
        version: entry.version,
      });
    }
  }

  const owners = [...byOwner.entries()]
    .sort(([a], [b]) => compareText(a, b))
    .map(([login, referencesByLocation]) => {
      const references: OrganizationWarningSharedFolderReference[] = [
        ...referencesByLocation.values(),
      ]
        .sort(
          (a, b) =>
            compareText(a.repository, b.repository) ||
            compareText(a.path, b.path),
        )
        .map((reference) => ({
          repository: reference.repository,
          path: reference.path,
          pinnedVersions: [...reference.pinnedVersions].sort(compareText),
          beltCopies: [...reference.beltCopies.values()].sort(
            (a, b) =>
              compareText(a.origin, b.origin) || compareText(a.id, b.id),
          ),
        }));
      return {
        login,
        beltReferenceCount: references.reduce(
          (count, reference) => count + reference.beltCopies.length,
          0,
        ),
        distinctRepositoryPathCount: references.length,
        distinctPinnedVersionCount: new Set(
          references.flatMap((reference) => reference.pinnedVersions),
        ).size,
        references,
      };
    });

  return { owners };
}
