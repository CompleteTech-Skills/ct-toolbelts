import {
  compareOrganizationInventoryArrivals,
  type OrganizationInventorySnapshot,
  type OrganizationSkillRename,
} from "./organization-inventory-arrivals.ts";
import { organizationUncheckedImpact } from "./organization-unchecked-impact.ts";

export type OrganizationRenamedSkill = Pick<
  OrganizationSkillRename,
  "repository" | "folder" | "previousName" | "name"
>;

export type OrganizationRenameImpactGroup = {
  readonly login: string;
  readonly status: "confirmed" | "unchecked" | "unmarked";
  readonly warning: string | null;
  readonly skills: readonly OrganizationRenamedSkill[];
};

export type OrganizationRenameImpactReview = {
  readonly groups: readonly OrganizationRenameImpactGroup[];
  readonly renamedSkills: readonly OrganizationRenamedSkill[];
};

const UNCHECKED_WARNING =
  "Membership in this organization is unchecked. Review before relying on organization approval settings.";

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function folderKey(repository: string, folder: string): string {
  return `${repository.toLowerCase()}\0${folder}`;
}

/**
 * Show label changes from supplied inventory snapshots in the current
 * organization review. Repository and folder identify a rename; labels never
 * identify a skill or move. No membership check or settings change is made.
 */
export function organizationRenameImpactReview(input: {
  readonly previous: OrganizationInventorySnapshot;
  readonly current: OrganizationInventorySnapshot;
}): OrganizationRenameImpactReview {
  const comparison = compareOrganizationInventoryArrivals(input);
  const previousOwners = new Map(
    organizationUncheckedImpact(input.previous).entries.map((entry) => [
      folderKey(entry.repository, entry.folder),
      entry.owner,
    ]),
  );
  const currentOwners = new Map(
    organizationUncheckedImpact(input.current).entries.map((entry) => [
      folderKey(entry.repository, entry.folder),
      entry.owner,
    ]),
  );
  const inPlaceRenames = comparison.renamedInPlace.filter((rename) => {
    const key = folderKey(rename.repository, rename.folder);
    return previousOwners.get(key) === currentOwners.get(key);
  });
  const renamedSkills: OrganizationRenamedSkill[] = comparison.renamedInPlace
    .filter((rename) =>
      inPlaceRenames.some(
        (inPlace) =>
          folderKey(inPlace.repository, inPlace.folder) ===
          folderKey(rename.repository, rename.folder),
      ),
    )
    .map(({ repository, folder, previousName, name }) => ({
      repository,
      folder,
      previousName,
      name,
    }));

  const groupsByLogin = new Map<
    string,
    {
      status: OrganizationRenameImpactGroup["status"];
      skills: OrganizationRenamedSkill[];
    }
  >();
  for (const rename of inPlaceRenames) {
    const organization = rename.organization;
    if (organization === null) continue;
    const group = groupsByLogin.get(organization.login) ?? {
      status: organization.status,
      skills: [],
    };
    group.skills.push({
      repository: rename.repository,
      folder: rename.folder,
      previousName: rename.previousName,
      name: rename.name,
    });
    groupsByLogin.set(organization.login, group);
  }

  const groups = [...groupsByLogin.entries()]
    .sort(([a], [b]) => compareText(a, b))
    .map(([login, group]) => ({
      login,
      status: group.status,
      warning: group.status === "unchecked" ? UNCHECKED_WARNING : null,
      skills: group.skills,
    }));

  return { groups, renamedSkills };
}
