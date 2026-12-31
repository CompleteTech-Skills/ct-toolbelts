import type {
  BeltCommitEvidence,
  SkillCommitEvidence,
} from "./belt-commit-evidence.ts";

export type MembershipBranchSkill = Pick<
  SkillCommitEvidence,
  "index" | "name" | "path" | "commit" | "fullCommit"
> & { status: "member" | "not-member" };

export type MembershipUnknownSkill = Pick<
  SkillCommitEvidence,
  "index" | "name" | "path" | "commit" | "fullCommit"
>;

export type MembershipBranchObservation = {
  branch: string;
  tip: string;
  skills: MembershipBranchSkill[];
};

export type MembershipUnknownObservation = {
  reason: Extract<
    SkillCommitEvidence["membership"],
    { status: "unknown" }
  >["reason"];
  retryAt?: number;
  skills: MembershipUnknownSkill[];
};

export type MembershipRepositorySummary = {
  repository: string;
  hasDifferentTips: boolean;
  observations: MembershipBranchObservation[];
  unknown: MembershipUnknownObservation[];
};

function skillDetails(skill: SkillCommitEvidence) {
  return {
    index: skill.index,
    name: skill.name,
    path: skill.path,
    commit: skill.commit,
    fullCommit: skill.fullCommit,
  };
}

/** Summarizes supplied membership evidence without performing membership checks. */
export function summarizeMembershipBranchEvidence(
  evidence: BeltCommitEvidence,
): MembershipRepositorySummary[] {
  const repositories = new Map<
    string,
    {
      observations: Map<string, MembershipBranchObservation>;
      unknown: Map<string, MembershipUnknownObservation>;
      tips: Set<string>;
    }
  >();

  for (const skill of evidence.skills) {
    let repository = repositories.get(skill.repository);
    if (!repository) {
      repository = {
        observations: new Map(),
        unknown: new Map(),
        tips: new Set(),
      };
      repositories.set(skill.repository, repository);
    }

    if (skill.membership.status === "unknown") {
      const key = JSON.stringify([
        skill.membership.reason,
        skill.membership.retryAt,
      ]);
      let group = repository.unknown.get(key);
      if (!group) {
        group = {
          reason: skill.membership.reason,
          ...(skill.membership.retryAt === undefined
            ? {}
            : { retryAt: skill.membership.retryAt }),
          skills: [],
        };
        repository.unknown.set(key, group);
      }
      group.skills.push(skillDetails(skill));
      continue;
    }

    const { branch, tip, status } = skill.membership;
    const key = JSON.stringify([branch, tip]);
    let group = repository.observations.get(key);
    if (!group) {
      group = { branch, tip, skills: [] };
      repository.observations.set(key, group);
    }
    group.skills.push({ ...skillDetails(skill), status });
    repository.tips.add(tip);
  }

  return [...repositories].map(([name, value]) => ({
    repository: name,
    hasDifferentTips: value.tips.size > 1,
    observations: [...value.observations.values()],
    unknown: [...value.unknown.values()],
  }));
}
