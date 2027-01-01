import type { BeltItem } from "./belt-reader.ts";
import type { CommitMembership } from "./commit-membership.ts";

export type CommitMembershipCheck = (
  repository: string,
  commit: string,
) => Promise<CommitMembership>;

export type SkillCommitEvidence = {
  index: number;
  name: string;
  repo: string;
  repository: string;
  path: string;
  commit: string;
  fullCommit: string;
  membership: CommitMembership;
};

export type CommitEvidenceGroup = {
  repository: string;
  commit: string;
  membership: CommitMembership;
  skillCount: number;
};

export type BeltCommitEvidenceStatus =
  "all-members" | "has-not-member" | "unknown" | "no-skills";

export type BeltCommitEvidence = {
  status: BeltCommitEvidenceStatus;
  checkedGroups: number;
  skills: SkillCommitEvidence[];
  groups: CommitEvidenceGroup[];
  memberCount: number;
  notMemberCount: number;
  unknownCount: number;
};

type PlannedSkill = {
  index: number;
  name: string;
  repo: string;
  repository: string;
  path: string;
  commit: string;
  fullCommit: string;
  key: string;
};

type PlannedGroup = {
  repository: string;
  commit: string;
  skillCount: number;
};

const FULL_SHA = /^(?:[a-f\d]{40}|[a-f\d]{64})$/i;
const REPOSITORY_PATTERN = /^[a-z\d](?:[a-z\d-]*[a-z\d])?\/[a-z\d._-]+$/i;
const UNKNOWN_REASONS = new Set([
  "offline",
  "rate-limited",
  "not-found",
  "moved",
  "invalid-response",
]);

type UnknownReason = Extract<CommitMembership, { status: "unknown" }>["reason"];

function parseRepository(value: string): string {
  if (typeof value !== "string") throw new TypeError("Invalid repository");
  const normalized = value.replace(/^github\.com\//i, "").toLowerCase();
  if (
    !REPOSITORY_PATTERN.test(normalized) ||
    /\/(?:\.|\.\.)$/.test(normalized)
  ) {
    throw new TypeError("Repository must be owner/name");
  }
  return normalized;
}

function parseCommit(value: string): string {
  if (typeof value !== "string" || !FULL_SHA.test(value)) {
    throw new TypeError("Commit must be a full 40 or 64 character SHA");
  }
  return value.toLowerCase();
}

function normalizeMembership(raw: unknown): CommitMembership {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { status: "unknown", reason: "invalid-response" };
  }
  const value = raw as Record<string, unknown>;
  if (value.status === "member" || value.status === "not-member") {
    if (
      typeof value.branch !== "string" ||
      value.branch.length === 0 ||
      typeof value.tip !== "string" ||
      !FULL_SHA.test(value.tip)
    ) {
      return { status: "unknown", reason: "invalid-response" };
    }
    return {
      status: value.status,
      branch: value.branch,
      tip: value.tip.toLowerCase(),
    };
  }
  if (
    value.status === "unknown" &&
    typeof value.reason === "string" &&
    UNKNOWN_REASONS.has(value.reason)
  ) {
    const reason = value.reason as UnknownReason;
    if (typeof value.retryAt === "number" && Number.isFinite(value.retryAt)) {
      return { status: "unknown", reason, retryAt: value.retryAt };
    }
    return { status: "unknown", reason };
  }
  return { status: "unknown", reason: "invalid-response" };
}

function cloneMembership(value: CommitMembership): CommitMembership {
  if (value.status === "unknown") {
    return value.retryAt === undefined
      ? { status: "unknown", reason: value.reason }
      : { status: "unknown", reason: value.reason, retryAt: value.retryAt };
  }
  return { status: value.status, branch: value.branch, tip: value.tip };
}

function deriveStatus(
  skillCount: number,
  notMemberCount: number,
  unknownCount: number,
): BeltCommitEvidenceStatus {
  if (skillCount === 0) return "no-skills";
  if (notMemberCount > 0) return "has-not-member";
  if (unknownCount > 0) return "unknown";
  return "all-members";
}

export async function collectBeltCommitEvidence(
  items: readonly BeltItem[],
  check: CommitMembershipCheck,
): Promise<BeltCommitEvidence> {
  if (!Array.isArray(items)) {
    throw new TypeError("Items must be an array");
  }
  if (typeof check !== "function") {
    throw new TypeError("Membership check must be a function");
  }

  const plannedSkills: PlannedSkill[] = [];
  const plannedGroups = new Map<string, PlannedGroup>();

  for (let index = 0; index < items.length; index++) {
    const item = items[index];
    if (!item || item.kind !== "skill") continue;
    const { name, repo, path, commit } = item;
    const repository = parseRepository(repo);
    const fullCommit = parseCommit(commit);
    const key = `${repository}@${fullCommit}`;
    plannedSkills.push({
      index,
      name,
      repo,
      repository,
      path,
      commit,
      fullCommit,
      key,
    });
    const existing = plannedGroups.get(key);
    if (existing) {
      existing.skillCount += 1;
    } else {
      plannedGroups.set(key, { repository, commit: fullCommit, skillCount: 1 });
    }
  }

  if (plannedSkills.length === 0) {
    return {
      status: "no-skills",
      checkedGroups: 0,
      skills: [],
      groups: [],
      memberCount: 0,
      notMemberCount: 0,
      unknownCount: 0,
    };
  }

  const resultsByKey = new Map<string, CommitMembership>();
  const groups: CommitEvidenceGroup[] = [];

  for (const [key, group] of plannedGroups) {
    let membership: CommitMembership;
    try {
      membership = normalizeMembership(
        await check(group.repository, group.commit),
      );
    } catch {
      membership = { status: "unknown", reason: "offline" };
    }
    resultsByKey.set(key, membership);
    groups.push({
      repository: group.repository,
      commit: group.commit,
      membership: cloneMembership(membership),
      skillCount: group.skillCount,
    });
  }

  let memberCount = 0;
  let notMemberCount = 0;
  let unknownCount = 0;

  const skills: SkillCommitEvidence[] = plannedSkills.map((planned) => {
    const resolved = resultsByKey.get(planned.key) ?? {
      status: "unknown",
      reason: "invalid-response",
    };
    const membership = cloneMembership(resolved);
    if (membership.status === "member") memberCount += 1;
    else if (membership.status === "not-member") notMemberCount += 1;
    else unknownCount += 1;
    return {
      index: planned.index,
      name: planned.name,
      repo: planned.repo,
      repository: planned.repository,
      path: planned.path,
      commit: planned.commit,
      fullCommit: planned.fullCommit,
      membership,
    };
  });

  return {
    status: deriveStatus(skills.length, notMemberCount, unknownCount),
    checkedGroups: groups.length,
    skills,
    groups,
    memberCount,
    notMemberCount,
    unknownCount,
  };
}
