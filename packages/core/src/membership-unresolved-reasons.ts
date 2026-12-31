import type {
  BeltCommitEvidence,
  BeltCommitEvidenceStatus,
  SkillCommitEvidence,
} from "./belt-commit-evidence.ts";
import type { CommitMembership } from "./commit-membership.ts";

export type UnresolvedReason = Extract<
  CommitMembership,
  { status: "unknown" }
>["reason"];

export type AffectedSkill = {
  index: number;
  name: string;
  path: string;
};

export type UnresolvedCommitEntry = {
  repository: string;
  fullCommit: string;
  skills: AffectedSkill[];
  retryAt?: number;
};

export type UnresolvedReasonGroup = {
  reason: UnresolvedReason;
  label: string;
  entryCount: number;
  skillCount: number;
  entries: UnresolvedCommitEntry[];
};

export type ConfirmedNonMemberEntry = {
  repository: string;
  fullCommit: string;
  branch: string;
  tip: string;
  skills: AffectedSkill[];
};

export type UnresolvedMembershipExplanation = {
  overallStatus: BeltCommitEvidenceStatus;
  memberCount: number;
  notMemberCount: number;
  unknownCount: number;
  unresolvedPairCount: number;
  groups: UnresolvedReasonGroup[];
  notMembers: ConfirmedNonMemberEntry[];
};

const VALID_STATUSES = new Set<BeltCommitEvidenceStatus>([
  "all-members",
  "has-not-member",
  "unknown",
  "no-skills",
]);

const REASON_ORDER: readonly UnresolvedReason[] = [
  "moved",
  "not-found",
  "offline",
  "rate-limited",
  "invalid-response",
];

const REASON_LABELS: Record<UnresolvedReason, string> = {
  moved: "Moved repository",
  "not-found": "Missing information",
  offline: "Offline response",
  "rate-limited": "Rate limit",
  "invalid-response": "Invalid reply",
};

const VALID_REASONS = new Set<string>(REASON_ORDER);

const FULL_SHA = /^(?:[a-f\d]{40}|[a-f\d]{64})$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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
    const reason = raw.reason as UnresolvedReason;
    if (typeof raw.retryAt === "number" && Number.isFinite(raw.retryAt)) {
      return { status: "unknown", reason, retryAt: raw.retryAt };
    }
    return { status: "unknown", reason };
  }
  return { status: "unknown", reason: "invalid-response" };
}

function readSkillIdentity(raw: unknown): {
  index: number;
  name: string;
  path: string;
  repository: string;
  fullCommit: string;
  membership: CommitMembership;
} {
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
  if (typeof raw.path !== "string") {
    throw new TypeError("Skill evidence path must be a string");
  }
  if (typeof raw.repository !== "string" || raw.repository.length === 0) {
    throw new TypeError("Skill evidence repository must be a non-empty string");
  }
  if (typeof raw.fullCommit !== "string" || !FULL_SHA.test(raw.fullCommit)) {
    throw new TypeError(
      "Skill evidence fullCommit must be a full 40 or 64 character SHA",
    );
  }
  return {
    index: raw.index,
    name: raw.name,
    path: raw.path,
    repository: raw.repository.toLowerCase(),
    fullCommit: raw.fullCommit.toLowerCase(),
    membership: normalizeMembership(raw.membership),
  };
}

function sortByBeltOrder(
  skills: readonly SkillCommitEvidence[],
): ReturnType<typeof readSkillIdentity>[] {
  return skills
    .map((entry) => readSkillIdentity(entry))
    .sort((a, b) => a.index - b.index);
}

/**
 * Turn an existing BeltCommitEvidence snapshot into a pure offline explanation
 * of what remains unknown for a reviewer. Keeps confirmed non-members separate
 * from unknowns and preserves the original overall verdict intact.
 */
export function explainUnresolvedMembership(
  evidence: BeltCommitEvidence,
): UnresolvedMembershipExplanation {
  if (!isRecord(evidence)) {
    throw new TypeError("Evidence must be an object");
  }
  if (
    typeof evidence.status !== "string" ||
    !VALID_STATUSES.has(evidence.status as BeltCommitEvidenceStatus)
  ) {
    throw new TypeError("Evidence status is invalid");
  }
  if (!Array.isArray(evidence.skills)) {
    throw new TypeError("Evidence skills must be an array");
  }

  const overallStatus = evidence.status as BeltCommitEvidenceStatus;
  const orderedSkills = sortByBeltOrder(evidence.skills);

  const reasonBuckets = new Map<
    UnresolvedReason,
    Map<string, UnresolvedCommitEntry>
  >();
  const nonMemberMap = new Map<string, ConfirmedNonMemberEntry>();

  let memberCount = 0;
  let notMemberCount = 0;
  let unknownCount = 0;

  for (const skill of orderedSkills) {
    const affected: AffectedSkill = {
      index: skill.index,
      name: skill.name,
      path: skill.path,
    };
    const pairKey = `${skill.repository}@${skill.fullCommit}`;

    if (skill.membership.status === "member") {
      memberCount += 1;
      continue;
    }

    if (skill.membership.status === "not-member") {
      notMemberCount += 1;
      const existing = nonMemberMap.get(pairKey);
      if (existing) {
        existing.skills.push(affected);
      } else {
        nonMemberMap.set(pairKey, {
          repository: skill.repository,
          fullCommit: skill.fullCommit,
          branch: skill.membership.branch,
          tip: skill.membership.tip,
          skills: [affected],
        });
      }
      continue;
    }

    unknownCount += 1;
    const reason = skill.membership.reason;
    let bucket = reasonBuckets.get(reason);
    if (!bucket) {
      bucket = new Map<string, UnresolvedCommitEntry>();
      reasonBuckets.set(reason, bucket);
    }
    const existing = bucket.get(pairKey);
    if (existing) {
      existing.skills.push(affected);
      if (skill.membership.retryAt !== undefined) {
        existing.retryAt =
          existing.retryAt === undefined
            ? skill.membership.retryAt
            : Math.max(existing.retryAt, skill.membership.retryAt);
      }
    } else {
      const entry: UnresolvedCommitEntry = {
        repository: skill.repository,
        fullCommit: skill.fullCommit,
        skills: [affected],
      };
      if (skill.membership.retryAt !== undefined) {
        entry.retryAt = skill.membership.retryAt;
      }
      bucket.set(pairKey, entry);
    }
  }

  const groups: UnresolvedReasonGroup[] = [];
  let unresolvedPairCount = 0;

  for (const reason of REASON_ORDER) {
    const bucket = reasonBuckets.get(reason);
    if (!bucket || bucket.size === 0) continue;
    const entries = Array.from(bucket.values());
    let skillCount = 0;
    for (const entry of entries) {
      skillCount += entry.skills.length;
    }
    unresolvedPairCount += entries.length;
    groups.push({
      reason,
      label: REASON_LABELS[reason],
      entryCount: entries.length,
      skillCount,
      entries,
    });
  }

  return {
    overallStatus,
    memberCount,
    notMemberCount,
    unknownCount,
    unresolvedPairCount,
    groups,
    notMembers: Array.from(nonMemberMap.values()),
  };
}

function formatRetryAt(retryAt: number): string {
  return new Date(retryAt).toISOString();
}

/**
 * Format an UnresolvedMembershipExplanation as plain text for review.
 */
export function formatUnresolvedMembershipReport(
  explanation: UnresolvedMembershipExplanation,
): string {
  const lines: string[] = [
    `Overall verdict: ${explanation.overallStatus}`,
    `Counts: ${explanation.memberCount} member, ${explanation.notMemberCount} confirmed non-member, ${explanation.unknownCount} unknown (${explanation.unresolvedPairCount} unresolved pairs)`,
  ];

  if (explanation.groups.length === 0) {
    lines.push("Unresolved checks: none");
  } else {
    lines.push("Unresolved checks:");
    for (const group of explanation.groups) {
      lines.push(
        `- ${group.label} (${group.reason}): ${group.entryCount} pair(s), ${group.skillCount} skill(s)`,
      );
      for (const entry of group.entries) {
        const retrySuffix =
          entry.retryAt === undefined
            ? ""
            : ` (retry at ${formatRetryAt(entry.retryAt)})`;
        lines.push(`  - ${entry.repository}@${entry.fullCommit}${retrySuffix}`);
        for (const skill of entry.skills) {
          lines.push(`    - ${skill.name} (${skill.path})`);
        }
      }
    }
  }

  if (explanation.notMembers.length > 0) {
    lines.push("Confirmed non-members (separate from unknowns):");
    for (const entry of explanation.notMembers) {
      lines.push(
        `- ${entry.repository}@${entry.fullCommit} (default branch ${entry.branch} tip ${entry.tip})`,
      );
      for (const skill of entry.skills) {
        lines.push(`  - ${skill.name} (${skill.path})`);
      }
    }
  }

  return lines.join("\n");
}
