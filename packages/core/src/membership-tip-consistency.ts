import type { BeltCommitEvidence } from "./belt-commit-evidence.ts";

export type MembershipTipResult = {
  status: "member" | "not-member";
  pin: string;
  folder: string;
};

export type MembershipTipObservation = {
  branch: string;
  tip: string;
  results: MembershipTipResult[];
};

export type UnknownMembershipTipResult = {
  reason: Extract<
    BeltCommitEvidence["skills"][number]["membership"],
    { status: "unknown" }
  >["reason"];
  retryAt?: number;
  pin: string;
  folder: string;
};

export type RepositoryMembershipTipConsistency = {
  repository: string;
  knownTipsDiffer: boolean;
  note: string | null;
  observations: MembershipTipObservation[];
  unknown: UnknownMembershipTipResult[];
};

export type MembershipTipConsistency = {
  repositories: RepositoryMembershipTipConsistency[];
};

/** Group supplied membership evidence by repository and observed branch/tip. */
export function groupMembershipTipConsistency(
  evidence: BeltCommitEvidence,
): MembershipTipConsistency {
  if (
    typeof evidence !== "object" ||
    evidence === null ||
    !Array.isArray(evidence.skills)
  ) {
    throw new TypeError("Membership evidence must contain a skills array");
  }

  const byRepository = new Map<
    string,
    {
      observations: Map<string, MembershipTipObservation>;
      unknown: UnknownMembershipTipResult[];
    }
  >();

  for (const skill of evidence.skills) {
    let repository = byRepository.get(skill.repository);
    if (!repository) {
      repository = { observations: new Map(), unknown: [] };
      byRepository.set(skill.repository, repository);
    }

    const membership = skill.membership;
    if (membership.status === "unknown") {
      repository.unknown.push({
        reason: membership.reason,
        ...(membership.retryAt === undefined
          ? {}
          : { retryAt: membership.retryAt }),
        pin: skill.commit,
        folder: skill.path,
      });
      continue;
    }

    const key = JSON.stringify([membership.branch, membership.tip]);
    let observation = repository.observations.get(key);
    if (!observation) {
      observation = {
        branch: membership.branch,
        tip: membership.tip,
        results: [],
      };
      repository.observations.set(key, observation);
    }
    observation.results.push({
      status: membership.status,
      pin: skill.commit,
      folder: skill.path,
    });
  }

  return {
    repositories: [...byRepository].map(([name, collected]) => {
      const observations = [...collected.observations.values()];
      const distinctTips = new Set(observations.map(({ tip }) => tip));
      const knownTipsDiffer = distinctTips.size > 1;
      return {
        repository: name,
        knownTipsDiffer,
        note: knownTipsDiffer
          ? "Known membership results for this repository were collected against different default branch tips."
          : null,
        observations,
        unknown: collected.unknown,
      };
    }),
  };
}
