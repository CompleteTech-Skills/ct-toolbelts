import type { BeltOrigin, LibraryEntry } from "../../core/src/belt-library.ts";
import { readBelt, type SkillItem } from "../../core/src/belt-reader.ts";
import type { OwnOrganization } from "../../core/src/own-organization.ts";
import {
  organizationUncheckedImpact,
  type OrganizationImpactEntry,
  type RepositoryOwnerFact,
  type SkillInventoryEntry,
  type UnresolvedOrganizationOwner,
} from "./organization-unchecked-impact.ts";

export type OrganizationImpactByBeltInput = {
  readonly libraryEntries: readonly LibraryEntry[];
  readonly ownerFacts: readonly RepositoryOwnerFact[];
  readonly organizations: readonly OwnOrganization[];
};

export type BeltUnresolvedOwnerReason = "unknown-owner" | "conflicting-owner";

export type BeltOrganizationImpactSkill = {
  readonly name: string;
  readonly repository: string;
  readonly folder: string;
  readonly owner: string;
  readonly organization: OrganizationImpactEntry["organization"];
};

export type BeltUnresolvedSkillOwner = {
  readonly name: string;
  readonly repository: string;
  readonly folder: string;
  readonly owner: null;
  readonly reason: BeltUnresolvedOwnerReason;
};

export type OrganizationBeltImpact = {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly origin: BeltOrigin;
  readonly skillCount: number;
  readonly toolCount: number;
  readonly skills: readonly BeltOrganizationImpactSkill[];
  readonly unchecked: readonly BeltOrganizationImpactSkill[];
  readonly confirmed: readonly BeltOrganizationImpactSkill[];
  readonly unmarked: readonly BeltOrganizationImpactSkill[];
  readonly unresolvedOwners: readonly BeltUnresolvedSkillOwner[];
  readonly affectedSkillCount: number;
  readonly hasUncheckedImpact: boolean;
  readonly hasUnresolvedOwners: boolean;
};

export type UnreadableBeltEntry = {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly origin: BeltOrigin;
};

export type OrganizationImpactByBeltSummary = {
  readonly totalBelts: number;
  readonly affectedBelts: number;
  readonly beltsWithUnresolvedOwners: number;
  readonly totalUncheckedSkillOccurrences: number;
  readonly uniqueUncheckedSkills: number;
  readonly uniqueUnresolvedOwners: number;
};

export type OrganizationImpactByBelt = {
  readonly notice: string;
  readonly belts: readonly OrganizationBeltImpact[];
  readonly affectedBelts: readonly OrganizationBeltImpact[];
  readonly unreadableBelts: readonly UnreadableBeltEntry[];
  readonly impact: {
    readonly entries: readonly OrganizationImpactEntry[];
    readonly unchecked: readonly OrganizationImpactEntry[];
    readonly unresolvedOwners: readonly UnresolvedOrganizationOwner[];
  };
  readonly summary: OrganizationImpactByBeltSummary;
};

const INFORMATIONAL_NOTICE =
  "This view is informational and offline. It does not query GitHub membership, change organization settings, or grant trust.";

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

function folderKey(repository: string, folder: string): string {
  return `${repository.toLowerCase()}\0${folder}`;
}

function findConflictingRepositories(
  ownerFacts: readonly RepositoryOwnerFact[],
): ReadonlySet<string> {
  const seen = new Map<string, string | null>();
  const conflicting = new Set<string>();
  for (const fact of ownerFacts) {
    const key = fact.repository.toLowerCase();
    const owner =
      typeof fact.owner === "string" ? normalizedLogin(fact.owner) : null;
    if (!seen.has(key)) {
      seen.set(key, owner);
    } else if (seen.get(key) !== owner) {
      conflicting.add(key);
    }
  }
  return conflicting;
}

function readMode(origin: BeltOrigin): "local" | "portable" {
  return origin === "saved" ? "local" : "portable";
}

function sortByLocation<
  T extends { readonly repository: string; readonly folder: string },
>(items: T[]): T[] {
  return items.sort(
    (a, b) =>
      compareText(a.repository, b.repository) ||
      compareText(a.folder, b.folder),
  );
}

/**
 * Adapt supplied library entries and repository owner facts to
 * organizationUncheckedImpact and group the results back by belt and origin.
 * Read-only and offline: never queries membership, changes settings, grants
 * trust, or infers ownership from listing labels.
 */
export function organizationImpactByBelt(
  input: OrganizationImpactByBeltInput,
): OrganizationImpactByBelt {
  const parsedBelts: {
    readonly entry: LibraryEntry;
    readonly skills: readonly SkillItem[];
    readonly toolCount: number;
  }[] = [];
  const unreadableBelts: UnreadableBeltEntry[] = [];
  const inventory: SkillInventoryEntry[] = [];

  for (const entry of input.libraryEntries) {
    const parsed = readBelt(entry.text, readMode(entry.origin));
    if (!parsed.ok) {
      unreadableBelts.push({
        id: entry.id,
        name: entry.name,
        version: entry.version,
        origin: entry.origin,
      });
      continue;
    }

    const uniqueSkills = new Map<string, SkillItem>();
    let toolCount = 0;
    for (const item of parsed.belt.items) {
      if (item.kind === "tool") {
        toolCount += 1;
        continue;
      }
      const key = folderKey(item.repo, item.path);
      if (!uniqueSkills.has(key)) {
        uniqueSkills.set(key, item);
        inventory.push({
          name: item.name,
          repository: item.repo,
          folder: item.path,
        });
      }
    }

    parsedBelts.push({
      entry,
      skills: [...uniqueSkills.values()],
      toolCount,
    });
  }

  const impact = organizationUncheckedImpact({
    inventory,
    ownerFacts: input.ownerFacts,
    organizations: input.organizations,
  });

  const conflictingRepositories = findConflictingRepositories(input.ownerFacts);
  const resolvedByFolder = new Map<string, OrganizationImpactEntry>(
    impact.entries.map((item) => [
      folderKey(item.repository, item.folder),
      item,
    ]),
  );
  const unresolvedByFolder = new Map<string, UnresolvedOrganizationOwner>(
    impact.unresolvedOwners.map((item) => [
      folderKey(item.repository, item.folder),
      item,
    ]),
  );

  const belts: OrganizationBeltImpact[] = parsedBelts.map(
    ({ entry, skills, toolCount }) => {
      const resolvedSkills: BeltOrganizationImpactSkill[] = [];
      const unresolvedOwners: BeltUnresolvedSkillOwner[] = [];
      const seenInBelt = new Set<string>();

      for (const skill of skills) {
        const key = folderKey(skill.repo, skill.path);
        if (seenInBelt.has(key)) continue;
        seenInBelt.add(key);

        const resolved = resolvedByFolder.get(key);
        if (resolved !== undefined) {
          resolvedSkills.push({
            name: skill.name,
            repository: skill.repo,
            folder: skill.path,
            owner: resolved.owner,
            organization: { ...resolved.organization },
          });
          continue;
        }

        const unresolved = unresolvedByFolder.get(key);
        const reason: BeltUnresolvedOwnerReason = conflictingRepositories.has(
          skill.repo.toLowerCase(),
        )
          ? "conflicting-owner"
          : "unknown-owner";
        unresolvedOwners.push({
          name: unresolved?.name ?? skill.name,
          repository: skill.repo,
          folder: skill.path,
          owner: null,
          reason,
        });
      }

      sortByLocation(resolvedSkills);
      sortByLocation(unresolvedOwners);

      const unchecked = resolvedSkills.filter(
        (skill) => skill.organization.status === "unchecked",
      );
      const confirmed = resolvedSkills.filter(
        (skill) => skill.organization.status === "confirmed",
      );
      const unmarked = resolvedSkills.filter(
        (skill) => skill.organization.status === "unmarked",
      );

      return {
        id: entry.id,
        name: entry.name,
        version: entry.version,
        origin: entry.origin,
        skillCount: resolvedSkills.length + unresolvedOwners.length,
        toolCount,
        skills: resolvedSkills,
        unchecked,
        confirmed,
        unmarked,
        unresolvedOwners,
        affectedSkillCount: unchecked.length,
        hasUncheckedImpact: unchecked.length > 0,
        hasUnresolvedOwners: unresolvedOwners.length > 0,
      };
    },
  );

  belts.sort(
    (a, b) =>
      compareText(a.name, b.name) ||
      compareText(a.origin, b.origin) ||
      compareText(a.id, b.id),
  );
  unreadableBelts.sort(
    (a, b) =>
      compareText(a.name, b.name) ||
      compareText(a.origin, b.origin) ||
      compareText(a.id, b.id),
  );

  const affectedBelts = belts.filter((belt) => belt.hasUncheckedImpact);
  const totalUncheckedSkillOccurrences = affectedBelts.reduce(
    (sum, belt) => sum + belt.affectedSkillCount,
    0,
  );

  return {
    notice: INFORMATIONAL_NOTICE,
    belts,
    affectedBelts,
    unreadableBelts,
    impact,
    summary: {
      totalBelts: belts.length,
      affectedBelts: affectedBelts.length,
      beltsWithUnresolvedOwners: belts.filter(
        (belt) => belt.hasUnresolvedOwners,
      ).length,
      totalUncheckedSkillOccurrences,
      uniqueUncheckedSkills: impact.unchecked.length,
      uniqueUnresolvedOwners: impact.unresolvedOwners.length,
    },
  };
}
