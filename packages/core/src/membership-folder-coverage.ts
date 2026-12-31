import type {
  BeltCommitEvidence,
  BeltCommitEvidenceStatus,
  SkillCommitEvidence,
} from "./belt-commit-evidence.ts";
import type { CommitMembership } from "./commit-membership.ts";

export type FolderCoverageUnknownReason = Extract<
  CommitMembership,
  { status: "unknown" }
>["reason"];

export type FolderCoverageSkillRef = {
  index: number;
  name: string;
  commit: string;
  fullCommit: string;
};

export type FolderBranchRevision = {
  fullCommit: string;
  branch: string;
  tip: string;
  indices: number[];
  skills: FolderCoverageSkillRef[];
};

export type FolderUnknownRevision = {
  fullCommit: string;
  reason: FolderCoverageUnknownReason;
  retryAt?: number;
  indices: number[];
  skills: FolderCoverageSkillRef[];
};

export type RepositoryFolderCoverage = {
  repository: string;
  path: string;
  skillCount: number;
  revisionCount: number;
  hasMultipleRevisions: boolean;
  memberCount: number;
  notMemberCount: number;
  unknownCount: number;
  indices: number[];
  members: FolderBranchRevision[];
  notMembers: FolderBranchRevision[];
  unknowns: FolderUnknownRevision[];
};

export type FolderCoverageUnknownSummary = {
  reason: FolderCoverageUnknownReason;
  folderCount: number;
  groupCount: number;
  skillCount: number;
};

export type MembershipFolderCoverageSummary = {
  overallStatus: BeltCommitEvidenceStatus;
  folderCount: number;
  checkedGroupCount: number;
  skillCount: number;
  memberCount: number;
  notMemberCount: number;
  unknownCount: number;
  folders: RepositoryFolderCoverage[];
  unknownReasons: FolderCoverageUnknownSummary[];
};

type ParsedSkill = {
  index: number;
  name: string;
  repository: string;
  path: string;
  commit: string;
  fullCommit: string;
  membership: CommitMembership;
};

type FolderAccumulator = {
  repository: string;
  path: string;
  skillCount: number;
  revisions: Set<string>;
  memberCount: number;
  notMemberCount: number;
  unknownCount: number;
  indices: number[];
  members: Map<string, FolderBranchRevision>;
  notMembers: Map<string, FolderBranchRevision>;
  unknowns: Map<string, FolderUnknownRevision>;
};

const VALID_STATUSES = new Set<BeltCommitEvidenceStatus>([
  "all-members",
  "has-not-member",
  "unknown",
  "no-skills",
]);

const REASON_ORDER: readonly FolderCoverageUnknownReason[] = [
  "moved",
  "not-found",
  "offline",
  "rate-limited",
  "invalid-response",
];

const VALID_REASONS = new Set<string>(REASON_ORDER);
const FULL_SHA = /^(?:[a-f\d]{40}|[a-f\d]{64})$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function normalizeMembership(raw: unknown): CommitMembership {
  if (!isRecord(raw)) {
    return { status: "unknown", reason: "invalid-response" };
  }
  if (raw.status === "member" || raw.status === "not-member") {
    if (
      typeof raw.branch !== "string" ||
      raw.branch.length === 0 ||
      typeof raw.tip !== "string" ||
      !FULL_SHA.test(raw.tip)
    ) {
      return { status: "unknown", reason: "invalid-response" };
    }
    return {
      status: raw.status,
      branch: raw.branch,
      tip: raw.tip.toLowerCase(),
    };
  }
  if (
    raw.status === "unknown" &&
    typeof raw.reason === "string" &&
    VALID_REASONS.has(raw.reason)
  ) {
    const reason = raw.reason as FolderCoverageUnknownReason;
    if (typeof raw.retryAt === "number" && Number.isFinite(raw.retryAt)) {
      return { status: "unknown", reason, retryAt: raw.retryAt };
    }
    return { status: "unknown", reason };
  }
  return { status: "unknown", reason: "invalid-response" };
}

function parseSkill(raw: unknown): ParsedSkill {
  if (!isRecord(raw)) {
    throw new TypeError("Skill evidence entry must be an object");
  }
  if (
    typeof raw.index !== "number" ||
    !Number.isInteger(raw.index) ||
    raw.index < 0
  ) {
    throw new TypeError("Skill evidence index must be a non-negative integer");
  }
  if (typeof raw.name !== "string") {
    throw new TypeError("Skill evidence name must be a string");
  }
  if (typeof raw.repository !== "string" || raw.repository.length === 0) {
    throw new TypeError("Skill evidence repository must be a non-empty string");
  }
  if (typeof raw.path !== "string" || raw.path.length === 0) {
    throw new TypeError("Skill evidence path must be a non-empty string");
  }
  if (typeof raw.commit !== "string" || raw.commit.length === 0) {
    throw new TypeError("Skill evidence commit must be a non-empty string");
  }
  if (typeof raw.fullCommit !== "string" || !FULL_SHA.test(raw.fullCommit)) {
    throw new TypeError(
      "Skill evidence fullCommit must be a full 40 or 64 character SHA",
    );
  }
  return {
    index: raw.index,
    name: raw.name,
    repository: raw.repository.toLowerCase(),
    path: raw.path,
    commit: raw.commit,
    fullCommit: raw.fullCommit.toLowerCase(),
    membership: normalizeMembership(raw.membership),
  };
}

function readSkills(skills: readonly SkillCommitEvidence[]): ParsedSkill[] {
  return skills
    .map((entry) => parseSkill(entry))
    .sort((a, b) => a.index - b.index);
}

/**
 * Summarize an existing BeltCommitEvidence snapshot by affected repository
 * folder for offline review. Preserves the original overall verdict, keeps
 * unknown reasons separate from negative evidence, and counts distinct folders
 * separately from checked commit groups and skill rows.
 */
export function summarizeMembershipFolderCoverage(
  evidence: BeltCommitEvidence,
): MembershipFolderCoverageSummary {
  if (!isRecord(evidence)) {
    throw new TypeError("Evidence must be an object");
  }
  if (
    typeof evidence.status !== "string" ||
    !VALID_STATUSES.has(evidence.status as BeltCommitEvidenceStatus)
  ) {
    throw new TypeError("Evidence status is invalid");
  }
  if (
    typeof evidence.checkedGroups !== "number" ||
    !Number.isInteger(evidence.checkedGroups) ||
    evidence.checkedGroups < 0
  ) {
    throw new TypeError(
      "Evidence checkedGroups must be a non-negative integer",
    );
  }
  if (!Array.isArray(evidence.skills)) {
    throw new TypeError("Evidence skills must be an array");
  }

  const overallStatus = evidence.status as BeltCommitEvidenceStatus;
  const orderedSkills = readSkills(evidence.skills);

  const folderMap = new Map<string, FolderAccumulator>();
  const reasonStats = new Map<
    FolderCoverageUnknownReason,
    { folders: Set<string>; groups: Set<string>; skillCount: number }
  >();

  let memberCount = 0;
  let notMemberCount = 0;
  let unknownCount = 0;

  for (const skill of orderedSkills) {
    const folderKey = JSON.stringify([skill.repository, skill.path]);
    let folder = folderMap.get(folderKey);
    if (!folder) {
      folder = {
        repository: skill.repository,
        path: skill.path,
        skillCount: 0,
        revisions: new Set(),
        memberCount: 0,
        notMemberCount: 0,
        unknownCount: 0,
        indices: [],
        members: new Map(),
        notMembers: new Map(),
        unknowns: new Map(),
      };
      folderMap.set(folderKey, folder);
    }

    const ref: FolderCoverageSkillRef = {
      index: skill.index,
      name: skill.name,
      commit: skill.commit,
      fullCommit: skill.fullCommit,
    };

    folder.skillCount += 1;
    folder.revisions.add(skill.fullCommit);
    folder.indices.push(skill.index);

    if (skill.membership.status === "member") {
      memberCount += 1;
      folder.memberCount += 1;
      const revKey = JSON.stringify([
        skill.fullCommit,
        skill.membership.branch,
        skill.membership.tip,
      ]);
      const existing = folder.members.get(revKey);
      if (existing) {
        existing.indices.push(skill.index);
        existing.skills.push(ref);
      } else {
        folder.members.set(revKey, {
          fullCommit: skill.fullCommit,
          branch: skill.membership.branch,
          tip: skill.membership.tip,
          indices: [skill.index],
          skills: [ref],
        });
      }
      continue;
    }

    if (skill.membership.status === "not-member") {
      notMemberCount += 1;
      folder.notMemberCount += 1;
      const revKey = JSON.stringify([
        skill.fullCommit,
        skill.membership.branch,
        skill.membership.tip,
      ]);
      const existing = folder.notMembers.get(revKey);
      if (existing) {
        existing.indices.push(skill.index);
        existing.skills.push(ref);
      } else {
        folder.notMembers.set(revKey, {
          fullCommit: skill.fullCommit,
          branch: skill.membership.branch,
          tip: skill.membership.tip,
          indices: [skill.index],
          skills: [ref],
        });
      }
      continue;
    }

    unknownCount += 1;
    folder.unknownCount += 1;
    const reason = skill.membership.reason;
    const revKey = JSON.stringify([skill.fullCommit, reason]);
    const existing = folder.unknowns.get(revKey);
    if (existing) {
      existing.indices.push(skill.index);
      existing.skills.push(ref);
      if (skill.membership.retryAt !== undefined) {
        existing.retryAt =
          existing.retryAt === undefined
            ? skill.membership.retryAt
            : Math.max(existing.retryAt, skill.membership.retryAt);
      }
    } else {
      const entry: FolderUnknownRevision = {
        fullCommit: skill.fullCommit,
        reason,
        indices: [skill.index],
        skills: [ref],
      };
      if (skill.membership.retryAt !== undefined) {
        entry.retryAt = skill.membership.retryAt;
      }
      folder.unknowns.set(revKey, entry);
    }

    let stats = reasonStats.get(reason);
    if (!stats) {
      stats = { folders: new Set(), groups: new Set(), skillCount: 0 };
      reasonStats.set(reason, stats);
    }
    stats.folders.add(folderKey);
    stats.groups.add(JSON.stringify([skill.repository, skill.fullCommit]));
    stats.skillCount += 1;
  }

  const folders: RepositoryFolderCoverage[] = [...folderMap.values()]
    .sort(
      (a, b) =>
        compareText(a.repository, b.repository) || compareText(a.path, b.path),
    )
    .map((folder) => ({
      repository: folder.repository,
      path: folder.path,
      skillCount: folder.skillCount,
      revisionCount: folder.revisions.size,
      hasMultipleRevisions: folder.revisions.size > 1,
      memberCount: folder.memberCount,
      notMemberCount: folder.notMemberCount,
      unknownCount: folder.unknownCount,
      indices: folder.indices,
      members: [...folder.members.values()],
      notMembers: [...folder.notMembers.values()],
      unknowns: [...folder.unknowns.values()],
    }));

  const unknownReasons: FolderCoverageUnknownSummary[] = [];
  for (const reason of REASON_ORDER) {
    const stats = reasonStats.get(reason);
    if (!stats) continue;
    unknownReasons.push({
      reason,
      folderCount: stats.folders.size,
      groupCount: stats.groups.size,
      skillCount: stats.skillCount,
    });
  }

  return {
    overallStatus,
    folderCount: folders.length,
    checkedGroupCount: evidence.checkedGroups,
    skillCount: orderedSkills.length,
    memberCount,
    notMemberCount,
    unknownCount,
    folders,
    unknownReasons,
  };
}
