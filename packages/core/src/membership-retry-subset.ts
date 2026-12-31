import type { BeltCommitEvidence } from "./belt-commit-evidence.ts";
import type { CommitMembership } from "./commit-membership.ts";

export type RetrySkillRef = {
  index: number;
  name: string;
  path: string;
};

export type NotMemberMembership = Extract<
  CommitMembership,
  { status: "not-member" }
>;

export type UnknownMembership = Extract<
  CommitMembership,
  { status: "unknown" }
>;

export type NotMemberPin = {
  repository: string;
  commit: string;
  membership: NotMemberMembership;
  skills: RetrySkillRef[];
};

export type UnknownPin = {
  repository: string;
  commit: string;
  membership: UnknownMembership;
  skills: RetrySkillRef[];
};

export type MembershipRetrySubset = {
  now: number;
  notMembers: NotMemberPin[];
  due: UnknownPin[];
  undated: UnknownPin[];
  deferred: UnknownPin[];
  readyToCheck: UnknownPin[];
};

type GroupedEntry = {
  repository: string;
  commit: string;
  membership: CommitMembership;
  skills: RetrySkillRef[];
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

type UnknownReason = UnknownMembership["reason"];

function parseRepository(value: string): string {
  if (typeof value !== "string") {
    throw new TypeError("Invalid repository");
  }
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

function cloneUnknownMembership(value: UnknownMembership): UnknownMembership {
  return value.retryAt === undefined
    ? { status: "unknown", reason: value.reason }
    : { status: "unknown", reason: value.reason, retryAt: value.retryAt };
}

function cloneUnknownPin(pin: UnknownPin): UnknownPin {
  return {
    repository: pin.repository,
    commit: pin.commit,
    membership: cloneUnknownMembership(pin.membership),
    skills: pin.skills.map((skill) => ({
      index: skill.index,
      name: skill.name,
      path: skill.path,
    })),
  };
}

function statusPriority(status: CommitMembership["status"]): number {
  if (status === "not-member") return 2;
  if (status === "unknown") return 1;
  return 0;
}

/**
 * Extract outstanding repository and full commit pairs from one
 * BeltCommitEvidence snapshot without mutating inputs, combining prior
 * snapshots, scheduling calls, or changing trust decisions.
 */
export function extractMembershipRetrySubset(
  evidence: BeltCommitEvidence,
  now: number,
): MembershipRetrySubset {
  if (
    typeof evidence !== "object" ||
    evidence === null ||
    !Array.isArray(evidence.skills)
  ) {
    throw new TypeError("Evidence must be a BeltCommitEvidence object");
  }
  if (typeof now !== "number" || !Number.isFinite(now)) {
    throw new TypeError("Clock timestamp must be a finite number");
  }

  const grouped = new Map<string, GroupedEntry>();

  for (const entry of evidence.skills) {
    const repository = parseRepository(entry.repository);
    const commit = parseCommit(entry.fullCommit);
    const membership = normalizeMembership(entry.membership);
    const skillRef: RetrySkillRef = {
      index: entry.index,
      name: entry.name,
      path: entry.path,
    };
    const key = `${repository}@${commit}`;
    const existing = grouped.get(key);
    if (existing) {
      existing.skills.push(skillRef);
      if (
        statusPriority(membership.status) >
        statusPriority(existing.membership.status)
      ) {
        existing.membership = membership;
      }
    } else {
      grouped.set(key, {
        repository,
        commit,
        membership,
        skills: [skillRef],
      });
    }
  }

  const notMembers: NotMemberPin[] = [];
  const due: UnknownPin[] = [];
  const undated: UnknownPin[] = [];
  const deferred: UnknownPin[] = [];
  const readyToCheck: UnknownPin[] = [];

  for (const group of grouped.values()) {
    if (group.membership.status === "member") {
      continue;
    }
    if (group.membership.status === "not-member") {
      notMembers.push({
        repository: group.repository,
        commit: group.commit,
        membership: {
          status: "not-member",
          branch: group.membership.branch,
          tip: group.membership.tip,
        },
        skills: group.skills,
      });
      continue;
    }
    const pin: UnknownPin = {
      repository: group.repository,
      commit: group.commit,
      membership: cloneUnknownMembership(group.membership),
      skills: group.skills,
    };
    if (group.membership.retryAt === undefined) {
      undated.push(pin);
      readyToCheck.push(cloneUnknownPin(pin));
    } else if (group.membership.retryAt <= now) {
      due.push(pin);
      readyToCheck.push(cloneUnknownPin(pin));
    } else {
      deferred.push(pin);
    }
  }

  return {
    now,
    notMembers,
    due,
    undated,
    deferred,
    readyToCheck,
  };
}
