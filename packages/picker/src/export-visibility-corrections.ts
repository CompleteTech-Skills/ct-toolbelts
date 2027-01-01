/**
 * Compare portability preflight results for one saved belt revision when only
 * repository visibility facts have changed. This module consumes existing
 * reviews and never retrieves repository data or exports belt content.
 */

import type {
  ExportPortabilityPreflightResult,
  ExportPortabilityWarning,
  RepositoryVisibility,
  ReviewedSkillEntry,
} from "./export-portability-preflight.ts";

export type VisibilityCorrectionStatus = "comparable" | "unavailable";

export type VisibilityCorrectionGroup = {
  readonly repo: string;
  readonly previousVisibility: RepositoryVisibility;
  readonly currentVisibility: RepositoryVisibility;
  readonly skills: readonly Pick<
    ReviewedSkillEntry,
    "name" | "path" | "commit"
  >[];
};

export type ExportVisibilityCorrections = {
  readonly status: "comparable";
  readonly reason: null;
  readonly previousRevision: string;
  readonly currentRevision: string;
  readonly newlyPrivateRepositories: readonly VisibilityCorrectionGroup[];
  readonly unresolvedRepositories: readonly VisibilityCorrectionGroup[];
  readonly nowPublicRepositories: readonly VisibilityCorrectionGroup[];
  readonly previousWarnings: readonly ExportPortabilityWarning[];
  readonly currentWarnings: readonly ExportPortabilityWarning[];
  readonly exported: false;
  readonly contactedRepositories: false;
  readonly summary: string;
};

export type UnavailableExportVisibilityCorrections = {
  readonly status: "unavailable";
  readonly reason: "cancelled_review" | "different_entry_revision";
  readonly previousRevision: string;
  readonly currentRevision: string;
  readonly newlyPrivateRepositories: readonly [];
  readonly unresolvedRepositories: readonly [];
  readonly nowPublicRepositories: readonly [];
  readonly previousWarnings: readonly ExportPortabilityWarning[];
  readonly currentWarnings: readonly ExportPortabilityWarning[];
  readonly exported: false;
  readonly contactedRepositories: false;
  readonly summary: string;
};

export type ExportVisibilityCorrectionResult =
  ExportVisibilityCorrections | UnavailableExportVisibilityCorrections;

function unavailable(
  previous: ExportPortabilityPreflightResult,
  current: ExportPortabilityPreflightResult,
  reason: UnavailableExportVisibilityCorrections["reason"],
): UnavailableExportVisibilityCorrections {
  return Object.freeze({
    status: "unavailable",
    reason,
    previousRevision: previous.entryRevision,
    currentRevision: current.entryRevision,
    newlyPrivateRepositories: Object.freeze([] as const),
    unresolvedRepositories: Object.freeze([] as const),
    nowPublicRepositories: Object.freeze([] as const),
    previousWarnings: previous.warnings,
    currentWarnings: current.warnings,
    exported: false,
    contactedRepositories: false,
    summary:
      reason === "cancelled_review"
        ? "Visibility correction comparison is unavailable because one preflight review was cancelled."
        : "Visibility correction comparison requires the same saved belt revision in both preflight results.",
  });
}

function skillMap(
  skills: ExportPortabilityPreflightResult["skills"],
): Map<string, ReviewedSkillEntry> {
  return new Map(
    skills.map((skill) => [`${skill.repo}\0${skill.path}`, skill] as const),
  );
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function groupsFor(
  beforeSkills: ReadonlyMap<string, ReviewedSkillEntry>,
  current: ExportPortabilityPreflightResult,
  matches: (
    before: RepositoryVisibility,
    after: RepositoryVisibility,
  ) => boolean,
): readonly VisibilityCorrectionGroup[] {
  const byRepo = new Map<
    string,
    VisibilityCorrectionGroup & {
      skills: Pick<ReviewedSkillEntry, "name" | "path" | "commit">[];
    }
  >();

  for (const skill of current.skills) {
    const before = beforeSkills.get(`${skill.repo}\0${skill.path}`);
    if (!before || !matches(before.visibility, skill.visibility)) continue;
    let group = byRepo.get(skill.repo);
    if (!group) {
      group = {
        repo: skill.repo,
        previousVisibility: before.visibility,
        currentVisibility: skill.visibility,
        skills: [],
      };
      byRepo.set(skill.repo, group);
    }
    group.skills.push(
      Object.freeze({
        name: skill.name,
        path: skill.path,
        commit: skill.commit,
      }),
    );
  }

  return Object.freeze(
    [...byRepo.values()]
      .sort((a, b) => compareCodeUnits(a.repo, b.repo))
      .map((group) =>
        Object.freeze({
          ...group,
          skills: Object.freeze(
            group.skills.sort(
              (a, b) =>
                compareCodeUnits(a.path, b.path) ||
                compareCodeUnits(a.commit, b.commit) ||
                compareCodeUnits(a.name, b.name),
            ),
          ),
        }),
      ),
  );
}

/** Compare visibility-only changes while retaining any local server warnings. */
export function compareExportVisibilityCorrections(
  previous: ExportPortabilityPreflightResult,
  current: ExportPortabilityPreflightResult,
): ExportVisibilityCorrectionResult {
  if (previous.status === "cancelled" || current.status === "cancelled") {
    return unavailable(previous, current, "cancelled_review");
  }
  if (
    previous.entryId !== current.entryId ||
    previous.entryOrigin !== current.entryOrigin ||
    previous.entryRevision !== current.entryRevision
  ) {
    return unavailable(previous, current, "different_entry_revision");
  }

  const beforeSkills = skillMap(previous.skills);
  const newlyPrivateRepositories = groupsFor(
    beforeSkills,
    current,
    (before, after) => before !== "private" && after === "private",
  );
  const unresolvedRepositories = groupsFor(
    beforeSkills,
    current,
    (_before, after) => after === "unknown",
  );
  const nowPublicRepositories = groupsFor(
    beforeSkills,
    current,
    (before, after) => before !== "public" && after === "public",
  );
  const affected =
    newlyPrivateRepositories.length +
    unresolvedRepositories.length +
    nowPublicRepositories.length;

  return Object.freeze({
    status: "comparable",
    reason: null,
    previousRevision: previous.entryRevision,
    currentRevision: current.entryRevision,
    newlyPrivateRepositories,
    unresolvedRepositories,
    nowPublicRepositories,
    previousWarnings: previous.warnings,
    currentWarnings: current.warnings,
    exported: false,
    contactedRepositories: false,
    summary: `${affected} repository visibility group(s) changed or remain unresolved. Current preflight warnings, including local server warnings, are retained; nothing was exported and no repositories were contacted.`,
  });
}
