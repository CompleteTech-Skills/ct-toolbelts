import {
  organizationUncheckedImpact,
  type OrganizationImpactEntry,
  type OrganizationUncheckedImpactInput,
  type UnresolvedOrganizationOwner,
} from "./organization-unchecked-impact.ts";

export type OrganizationInventorySnapshot = OrganizationUncheckedImpactInput;

export type OrganizationInventoryArrival = {
  readonly name: string;
  readonly repository: string;
  readonly folder: string;
  readonly owner: string | null;
  readonly organization: OrganizationImpactEntry["organization"] | null;
};

export type OrganizationSkillRename = {
  readonly repository: string;
  readonly folder: string;
  readonly previousName: string;
  readonly name: string;
  readonly owner: string | null;
  readonly organization: OrganizationImpactEntry["organization"] | null;
};

export type OrganizationInventoryArrivals = {
  readonly newFolders: readonly OrganizationInventoryArrival[];
  readonly newlyResolvedOwners: readonly OrganizationImpactEntry[];
  readonly renamedInPlace: readonly OrganizationSkillRename[];
  readonly unresolvedOwners: readonly UnresolvedOrganizationOwner[];
};

function folderKey(repository: string, folder: string): string {
  return `${repository.toLowerCase()}\0${folder}`;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function snapshotEntries(input: OrganizationInventorySnapshot): {
  readonly resolved: ReadonlyMap<string, OrganizationImpactEntry>;
  readonly unresolved: ReadonlyMap<string, UnresolvedOrganizationOwner>;
} {
  const impact = organizationUncheckedImpact(input);
  return {
    resolved: new Map(
      impact.entries.map((entry) => [
        folderKey(entry.repository, entry.folder),
        entry,
      ]),
    ),
    unresolved: new Map(
      impact.unresolvedOwners.map((entry) => [
        folderKey(entry.repository, entry.folder),
        entry,
      ]),
    ),
  };
}

/** Compare two supplied snapshots without inferring owners from skill labels. */
export function compareOrganizationInventoryArrivals(input: {
  readonly previous: OrganizationInventorySnapshot;
  readonly current: OrganizationInventorySnapshot;
}): OrganizationInventoryArrivals {
  const previous = snapshotEntries(input.previous);
  const current = snapshotEntries(input.current);
  const keys = new Set([
    ...previous.resolved.keys(),
    ...previous.unresolved.keys(),
  ]);
  const newFolders: OrganizationInventoryArrival[] = [];
  const newlyResolvedOwners: OrganizationImpactEntry[] = [];
  const renamedInPlace: OrganizationSkillRename[] = [];

  for (const [key, entry] of current.resolved) {
    const wasResolved = previous.resolved.get(key);
    const wasUnresolved = previous.unresolved.has(key);
    if (!keys.has(key)) {
      newFolders.push({
        name: entry.name,
        repository: entry.repository,
        folder: entry.folder,
        owner: entry.owner,
        organization: entry.organization,
      });
    } else if (wasUnresolved) {
      newlyResolvedOwners.push(entry);
    } else if (wasResolved !== undefined && wasResolved.name !== entry.name) {
      renamedInPlace.push({
        repository: entry.repository,
        folder: entry.folder,
        previousName: wasResolved.name,
        name: entry.name,
        owner: entry.owner,
        organization: entry.organization,
      });
    }
  }

  for (const [key, entry] of current.unresolved) {
    if (keys.has(key)) continue;
    newFolders.push({
      name: entry.name,
      repository: entry.repository,
      folder: entry.folder,
      owner: null,
      organization: null,
    });
  }

  newFolders.sort(
    (a, b) =>
      compareText(a.repository, b.repository) ||
      compareText(a.folder, b.folder),
  );
  newlyResolvedOwners.sort(
    (a, b) =>
      compareText(a.repository, b.repository) ||
      compareText(a.folder, b.folder),
  );
  renamedInPlace.sort(
    (a, b) =>
      compareText(a.repository, b.repository) ||
      compareText(a.folder, b.folder),
  );
  return {
    newFolders,
    newlyResolvedOwners,
    renamedInPlace,
    unresolvedOwners: [...current.unresolved.values()],
  };
}
