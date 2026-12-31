import type {
  OrganizationImpactEntry,
  OrganizationUncheckedImpact,
  UnresolvedOrganizationOwner,
} from "./organization-unchecked-impact.ts";

type OwnerState =
  | {
      readonly owner: string;
      readonly status: OrganizationImpactEntry["organization"]["status"];
    }
  | { readonly owner: null; readonly status: "unresolved" };

export type OrganizationOwnerTransition = {
  readonly name: string;
  readonly repository: string;
  readonly folder: string;
  readonly before: OwnerState;
  readonly after: OwnerState;
  readonly changes: readonly ("owner" | "membership" | "resolution")[];
  readonly uncheckedWarningApplies: boolean;
};

export type OrganizationOwnerTransitionReview = {
  readonly transitions: readonly OrganizationOwnerTransition[];
  readonly uncheckedWarningAppliesTo: readonly {
    readonly name: string;
    readonly repository: string;
    readonly folder: string;
    readonly owner: string;
  }[];
};

type SkillOwnerEntry = OrganizationImpactEntry | UnresolvedOrganizationOwner;

function folderKey(repository: string, folder: string): string {
  return `${repository.toLowerCase()}\0${folder}`;
}

function ownerState(entry: SkillOwnerEntry): OwnerState {
  return entry.owner === null
    ? { owner: null, status: "unresolved" }
    : { owner: entry.owner, status: entry.organization.status };
}

function entriesByFolder(
  impact: OrganizationUncheckedImpact,
): ReadonlyMap<string, SkillOwnerEntry> {
  return new Map(
    [...impact.entries, ...impact.unresolvedOwners].map((entry) => [
      folderKey(entry.repository, entry.folder),
      entry,
    ]),
  );
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Compare two supplied owner-impact snapshots for previously listed folders. */
export function organizationOwnerTransitionReview(input: {
  readonly previous: OrganizationUncheckedImpact;
  readonly current: OrganizationUncheckedImpact;
}): OrganizationOwnerTransitionReview {
  const previousByFolder = entriesByFolder(input.previous);
  const currentByFolder = entriesByFolder(input.current);
  const transitions: OrganizationOwnerTransition[] = [];

  for (const [key, beforeEntry] of previousByFolder) {
    const afterEntry = currentByFolder.get(key);
    // A missing current inventory row is not evidence of an ownership change.
    if (afterEntry === undefined) continue;

    const before = ownerState(beforeEntry);
    const after = ownerState(afterEntry);
    const changes: ("owner" | "membership" | "resolution")[] = [];
    if (
      before.owner !== null &&
      after.owner !== null &&
      before.owner !== after.owner
    ) {
      changes.push("owner");
    }
    if (before.status !== after.status) {
      if (before.owner === null || after.owner === null) {
        changes.push("resolution");
      } else {
        changes.push("membership");
      }
    }
    if (changes.length === 0) continue;

    transitions.push({
      name: afterEntry.name,
      repository: afterEntry.repository,
      folder: afterEntry.folder,
      before,
      after,
      changes,
      uncheckedWarningApplies:
        after.owner !== null && after.status === "unchecked",
    });
  }

  transitions.sort(
    (a, b) =>
      compareText(a.repository, b.repository) ||
      compareText(a.folder, b.folder),
  );

  return {
    transitions,
    uncheckedWarningAppliesTo: input.current.unchecked.map(
      ({ name, repository, folder, owner }) => ({
        name,
        repository,
        folder,
        owner,
      }),
    ),
  };
}
