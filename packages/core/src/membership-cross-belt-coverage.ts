import type { BeltCommitEvidence } from "./belt-commit-evidence.ts";
import type { CommitMembership } from "./commit-membership.ts";

export type BeltEvidenceMap =
  | Readonly<Record<string, BeltCommitEvidence>>
  | ReadonlyMap<string, BeltCommitEvidence>;

export type RevisionKey = {
  repository: string;
  commit: string;
};

export type CrossBeltCoverageOptions = {
  reviewedRevision?: RevisionKey;
};

export type UnresolvedClassification =
  "not-member" | "unknown" | "contradictory";

export type UnknownReason = Extract<
  CommitMembership,
  { status: "unknown" }
>["reason"];

export type AffectedSkillRef = {
  beltId: string;
  index: number;
  skillName: string;
  repo: string;
  path: string;
  membership: CommitMembership;
};

export type UnresolvedRevisionGroup = {
  repository: string;
  commit: string;
  classification: UnresolvedClassification;
  hasMember: boolean;
  hasConfirmedNotMember: boolean;
  hasUnknown: boolean;
  contradictory: boolean;
  observations: CommitMembership[];
  unknownReasons: UnknownReason[];
  affectedBeltIds: string[];
  beltCount: number;
  affectedSkills: AffectedSkillRef[];
  affectedSkillPaths: string[];
  skillCount: number;
  reviewed: boolean;
  beltsStillIncompleteIfReviewed: string[];
  beltsResolvedIfReviewed: string[];
};

export type BeltCoverageStatus =
  "complete" | "incomplete" | "contradictory" | "no-skills";

export type BeltCoverageSummary = {
  beltId: string;
  status: BeltCoverageStatus;
  isToolsOnly: boolean;
  hasUnresolvedEvidence: boolean;
  wouldRemainIncomplete: boolean;
  skillCount: number;
  unresolvedRevisions: RevisionKey[];
  remainingUnresolvedRevisions: RevisionKey[];
  notMemberRevisions: RevisionKey[];
  unknownRevisions: RevisionKey[];
  contradictoryRevisions: RevisionKey[];
};

export type CrossBeltCoverageSummary = {
  totalBelts: number;
  toolsOnlyBeltCount: number;
  completeBeltCount: number;
  incompleteBeltCount: number;
  notMemberBeltCount: number;
  unknownBeltCount: number;
  contradictoryBeltCount: number;
  unresolvedGroupCount: number;
  notMemberGroupCount: number;
  unknownGroupCount: number;
  contradictoryGroupCount: number;
};

export type CrossBeltCoverageReport = {
  reviewedRevision?: RevisionKey;
  summary: CrossBeltCoverageSummary;
  belts: BeltCoverageSummary[];
  incompleteBeltIds: string[];
  beltsStillIncompleteAfterReview: string[];
  unresolvedGroups: UnresolvedRevisionGroup[];
  notMemberGroups: UnresolvedRevisionGroup[];
  unknownGroups: UnresolvedRevisionGroup[];
  contradictoryGroups: UnresolvedRevisionGroup[];
};

type GroupAccumulator = {
  repository: string;
  commit: string;
  observationKeys: Map<string, CommitMembership>;
  unknownReasons: Set<UnknownReason>;
  affectedBeltIds: Set<string>;
  affectedSkills: AffectedSkillRef[];
  hasMember: boolean;
  hasConfirmedNotMember: boolean;
  hasUnknown: boolean;
};

type BeltAccumulator = {
  beltId: string;
  skillCount: number;
  notMemberKeys: Set<string>;
  unknownKeys: Set<string>;
  groupKeys: Set<string>;
};

const FULL_SHA = /^(?:[a-f\d]{40}|[a-f\d]{64})$/i;
const REPOSITORY_PATTERN = /^[a-z\d](?:[a-z\d-]*[a-z\d])?\/[a-z\d._-]+$/i;
const UNKNOWN_REASONS = new Set<string>([
  "offline",
  "rate-limited",
  "not-found",
  "moved",
  "invalid-response",
]);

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

function cloneMembership(value: CommitMembership): CommitMembership {
  if (value.status === "unknown") {
    return value.retryAt === undefined
      ? { status: "unknown", reason: value.reason }
      : { status: "unknown", reason: value.reason, retryAt: value.retryAt };
  }
  return { status: value.status, branch: value.branch, tip: value.tip };
}

function revisionKey(repository: string, commit: string): string {
  return `${repository}@${commit}`;
}

function observationKey(membership: CommitMembership): string {
  if (membership.status === "unknown") {
    return JSON.stringify([
      membership.status,
      membership.reason,
      membership.retryAt ?? null,
    ]);
  }
  return JSON.stringify([membership.status, membership.branch, membership.tip]);
}

function membershipRank(status: CommitMembership["status"]): number {
  if (status === "member") return 0;
  if (status === "not-member") return 1;
  return 2;
}

function compareStrings(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function compareObservations(
  left: CommitMembership,
  right: CommitMembership,
): number {
  const statusDiff = membershipRank(left.status) - membershipRank(right.status);
  if (statusDiff !== 0) return statusDiff;
  if (left.status === "unknown" && right.status === "unknown") {
    const reasonDiff = compareStrings(left.reason, right.reason);
    if (reasonDiff !== 0) return reasonDiff;
    return (left.retryAt ?? -1) - (right.retryAt ?? -1);
  }
  if (left.status !== "unknown" && right.status !== "unknown") {
    const branchDiff = compareStrings(left.branch, right.branch);
    if (branchDiff !== 0) return branchDiff;
    return compareStrings(left.tip, right.tip);
  }
  return 0;
}

function compareSkills(
  left: AffectedSkillRef,
  right: AffectedSkillRef,
): number {
  const beltDiff = compareStrings(left.beltId, right.beltId);
  if (beltDiff !== 0) return beltDiff;
  if (left.index !== right.index) return left.index - right.index;
  const pathDiff = compareStrings(left.path, right.path);
  if (pathDiff !== 0) return pathDiff;
  return compareStrings(left.skillName, right.skillName);
}

function compareRevisionKeys(left: RevisionKey, right: RevisionKey): number {
  const repoDiff = compareStrings(left.repository, right.repository);
  if (repoDiff !== 0) return repoDiff;
  return compareStrings(left.commit, right.commit);
}

function isContradictoryGroup(group: GroupAccumulator): boolean {
  const statusCount =
    (group.hasMember ? 1 : 0) +
    (group.hasConfirmedNotMember ? 1 : 0) +
    (group.hasUnknown ? 1 : 0);
  if (statusCount > 1) return true;

  // Conflicting branch/tip snapshots for the same status are also contradictory.
  let seenBranch: string | undefined;
  let seenTip: string | undefined;
  for (const observation of group.observationKeys.values()) {
    if (observation.status === "unknown") continue;
    if (seenBranch === undefined && seenTip === undefined) {
      seenBranch = observation.branch;
      seenTip = observation.tip;
      continue;
    }
    if (observation.branch !== seenBranch || observation.tip !== seenTip) {
      return true;
    }
  }
  return false;
}

function readEntries(
  evidenceByBelt: BeltEvidenceMap,
): Array<[string, BeltCommitEvidence]> {
  if (evidenceByBelt instanceof Map) {
    return Array.from(evidenceByBelt.entries());
  }
  if (
    typeof evidenceByBelt !== "object" ||
    evidenceByBelt === null ||
    Array.isArray(evidenceByBelt)
  ) {
    throw new TypeError("Belt evidence must be a record or Map");
  }
  return Object.entries(evidenceByBelt);
}

function validateEvidence(
  beltId: string,
  evidence: unknown,
): BeltCommitEvidence {
  if (typeof beltId !== "string" || beltId.trim().length === 0) {
    throw new TypeError("Belt identity must be a non-empty string");
  }
  if (
    typeof evidence !== "object" ||
    evidence === null ||
    Array.isArray(evidence)
  ) {
    throw new TypeError(`Belt evidence for "${beltId}" must be an object`);
  }
  const value = evidence as Record<string, unknown>;
  if (!Array.isArray(value.skills) || !Array.isArray(value.groups)) {
    throw new TypeError(
      `Belt evidence for "${beltId}" must include skills and groups arrays`,
    );
  }
  return evidence as BeltCommitEvidence;
}

function getOrCreateGroup(
  groups: Map<string, GroupAccumulator>,
  repository: string,
  commit: string,
): GroupAccumulator {
  const key = revisionKey(repository, commit);
  let group = groups.get(key);
  if (group === undefined) {
    group = {
      repository,
      commit,
      observationKeys: new Map(),
      unknownReasons: new Set(),
      affectedBeltIds: new Set(),
      affectedSkills: [],
      hasMember: false,
      hasConfirmedNotMember: false,
      hasUnknown: false,
    };
    groups.set(key, group);
  }
  return group;
}

function recordObservation(
  group: GroupAccumulator,
  membership: CommitMembership,
  beltId: string,
): void {
  group.affectedBeltIds.add(beltId);
  const obsKey = observationKey(membership);
  if (!group.observationKeys.has(obsKey)) {
    group.observationKeys.set(obsKey, cloneMembership(membership));
  }
  if (membership.status === "member") {
    group.hasMember = true;
  } else if (membership.status === "not-member") {
    group.hasConfirmedNotMember = true;
  } else {
    group.hasUnknown = true;
    group.unknownReasons.add(membership.reason);
  }
}

/**
 * Produce a read-only explanation of which belts would still lack complete
 * default-branch evidence after reviewing one shared revision.
 *
 * This module never requests new facts, never marks a publisher trusted, and
 * never changes membership policy. Contradictory observations are surfaced
 * without selecting a favorable snapshot.
 */
export function explainCrossBeltCoverage(
  evidenceByBelt: BeltEvidenceMap,
  options: CrossBeltCoverageOptions = {},
): CrossBeltCoverageReport {
  if (typeof options !== "object" || options === null) {
    throw new TypeError("Options must be an object");
  }

  let reviewedRevision: RevisionKey | undefined;
  let reviewedKey: string | undefined;
  if (options.reviewedRevision !== undefined) {
    if (
      typeof options.reviewedRevision !== "object" ||
      options.reviewedRevision === null
    ) {
      throw new TypeError("reviewedRevision must be an object");
    }
    reviewedRevision = {
      repository: parseRepository(options.reviewedRevision.repository),
      commit: parseCommit(options.reviewedRevision.commit),
    };
    reviewedKey = revisionKey(
      reviewedRevision.repository,
      reviewedRevision.commit,
    );
  }

  const rawEntries = readEntries(evidenceByBelt);
  const beltAccumulators = new Map<string, BeltAccumulator>();
  const groupAccumulators = new Map<string, GroupAccumulator>();

  for (const [beltId, rawEvidence] of rawEntries) {
    const evidence = validateEvidence(beltId, rawEvidence);
    if (beltAccumulators.has(beltId)) {
      throw new TypeError(`Duplicate belt identity "${beltId}"`);
    }
    const belt: BeltAccumulator = {
      beltId,
      skillCount: evidence.skills.length,
      notMemberKeys: new Set(),
      unknownKeys: new Set(),
      groupKeys: new Set(),
    };
    beltAccumulators.set(beltId, belt);

    for (const skill of evidence.skills) {
      if (typeof skill !== "object" || skill === null) {
        throw new TypeError(`Invalid skill evidence entry in belt "${beltId}"`);
      }
      const repository = parseRepository(skill.repository ?? skill.repo);
      const commit = parseCommit(skill.fullCommit ?? skill.commit);
      const key = revisionKey(repository, commit);
      const membership = normalizeMembership(skill.membership);
      const group = getOrCreateGroup(groupAccumulators, repository, commit);
      recordObservation(group, membership, beltId);
      group.affectedSkills.push({
        beltId,
        index: skill.index,
        skillName: skill.name,
        repo: skill.repo,
        path: skill.path,
        membership: cloneMembership(membership),
      });
      belt.groupKeys.add(key);
      if (membership.status === "not-member") belt.notMemberKeys.add(key);
      if (membership.status === "unknown") belt.unknownKeys.add(key);
    }

    for (const groupEntry of evidence.groups) {
      if (typeof groupEntry !== "object" || groupEntry === null) {
        throw new TypeError(`Invalid group evidence entry in belt "${beltId}"`);
      }
      const repository = parseRepository(groupEntry.repository);
      const commit = parseCommit(groupEntry.commit);
      const key = revisionKey(repository, commit);
      const membership = normalizeMembership(groupEntry.membership);
      const group = getOrCreateGroup(groupAccumulators, repository, commit);
      recordObservation(group, membership, beltId);
      belt.groupKeys.add(key);
      if (membership.status === "not-member") belt.notMemberKeys.add(key);
      if (membership.status === "unknown") belt.unknownKeys.add(key);
    }
  }

  const unresolvedMeta = new Map<
    string,
    {
      accumulator: GroupAccumulator;
      classification: UnresolvedClassification;
      contradictory: boolean;
    }
  >();

  for (const [key, group] of groupAccumulators) {
    const contradictory = isContradictoryGroup(group);
    if (!contradictory && !group.hasConfirmedNotMember && !group.hasUnknown) {
      continue;
    }
    const classification: UnresolvedClassification = contradictory
      ? "contradictory"
      : group.hasConfirmedNotMember
        ? "not-member"
        : "unknown";
    unresolvedMeta.set(key, {
      accumulator: group,
      classification,
      contradictory,
    });
  }

  const unresolvedKeysByBelt = new Map<string, Set<string>>();
  for (const beltId of beltAccumulators.keys()) {
    unresolvedKeysByBelt.set(beltId, new Set());
  }
  for (const [key, meta] of unresolvedMeta) {
    for (const beltId of meta.accumulator.affectedBeltIds) {
      unresolvedKeysByBelt.get(beltId)?.add(key);
    }
  }

  function keysToRevisions(keys: Iterable<string>): RevisionKey[] {
    const revisions: RevisionKey[] = [];
    for (const key of keys) {
      const group = groupAccumulators.get(key);
      if (group !== undefined) {
        revisions.push({ repository: group.repository, commit: group.commit });
      }
    }
    return revisions.sort(compareRevisionKeys);
  }

  const unresolvedGroups: UnresolvedRevisionGroup[] = [];
  const notMemberGroups: UnresolvedRevisionGroup[] = [];
  const unknownGroups: UnresolvedRevisionGroup[] = [];
  const contradictoryGroups: UnresolvedRevisionGroup[] = [];

  for (const [key, meta] of unresolvedMeta) {
    const group = meta.accumulator;
    const affectedBeltIds = Array.from(group.affectedBeltIds).sort(
      compareStrings,
    );
    const affectedSkills = group.affectedSkills
      .map((skill) => ({
        ...skill,
        membership: cloneMembership(skill.membership),
      }))
      .sort(compareSkills);
    const affectedSkillPaths = affectedSkills.map((skill) => skill.path);
    const observations = Array.from(group.observationKeys.values())
      .map(cloneMembership)
      .sort(compareObservations);
    const unknownReasons = Array.from(group.unknownReasons).sort(
      compareStrings,
    );

    const beltsStillIncompleteIfReviewed: string[] = [];
    const beltsResolvedIfReviewed: string[] = [];
    const reviewCanResolve = meta.classification === "unknown";
    for (const beltId of affectedBeltIds) {
      const beltUnresolved = unresolvedKeysByBelt.get(beltId);
      const hasOther =
        beltUnresolved !== undefined &&
        Array.from(beltUnresolved).some((otherKey) => otherKey !== key);
      if (hasOther || !reviewCanResolve) {
        beltsStillIncompleteIfReviewed.push(beltId);
      } else {
        beltsResolvedIfReviewed.push(beltId);
      }
    }

    const entry: UnresolvedRevisionGroup = {
      repository: group.repository,
      commit: group.commit,
      classification: meta.classification,
      hasMember: group.hasMember,
      hasConfirmedNotMember: group.hasConfirmedNotMember,
      hasUnknown: group.hasUnknown,
      contradictory: meta.contradictory,
      observations,
      unknownReasons,
      affectedBeltIds,
      beltCount: affectedBeltIds.length,
      affectedSkills,
      affectedSkillPaths,
      skillCount: affectedSkills.length,
      reviewed: reviewedKey !== undefined && reviewedKey === key,
      beltsStillIncompleteIfReviewed,
      beltsResolvedIfReviewed,
    };

    unresolvedGroups.push(entry);
    if (entry.classification === "contradictory") {
      contradictoryGroups.push(entry);
    } else if (entry.classification === "not-member") {
      notMemberGroups.push(entry);
    } else {
      unknownGroups.push(entry);
    }
  }

  unresolvedGroups.sort(compareRevisionKeys);
  notMemberGroups.sort(compareRevisionKeys);
  unknownGroups.sort(compareRevisionKeys);
  contradictoryGroups.sort(compareRevisionKeys);

  const sortedBeltIds = Array.from(beltAccumulators.keys()).sort(
    compareStrings,
  );
  const belts: BeltCoverageSummary[] = [];
  const incompleteBeltIds: string[] = [];
  const beltsStillIncompleteAfterReview: string[] = [];

  let toolsOnlyBeltCount = 0;
  let completeBeltCount = 0;
  let notMemberBeltCount = 0;
  let unknownBeltCount = 0;
  let contradictoryBeltCount = 0;

  for (const beltId of sortedBeltIds) {
    const belt = beltAccumulators.get(beltId)!;
    const unresolvedKeys =
      unresolvedKeysByBelt.get(beltId) ?? new Set<string>();
    const remainingKeys = Array.from(unresolvedKeys).filter(
      (key) =>
        key !== reviewedKey ||
        unresolvedMeta.get(key)?.classification !== "unknown",
    );
    const contradictoryKeys = Array.from(unresolvedKeys).filter(
      (key) => unresolvedMeta.get(key)?.contradictory === true,
    );

    const isToolsOnly = belt.skillCount === 0 && belt.groupKeys.size === 0;
    const hasUnresolvedEvidence = unresolvedKeys.size > 0;
    const wouldRemainIncomplete = remainingKeys.length > 0;

    let status: BeltCoverageStatus;
    if (isToolsOnly) {
      status = "no-skills";
      toolsOnlyBeltCount += 1;
    } else if (contradictoryKeys.length > 0) {
      status = "contradictory";
    } else if (hasUnresolvedEvidence) {
      status = "incomplete";
    } else {
      status = "complete";
      completeBeltCount += 1;
    }

    if (hasUnresolvedEvidence) incompleteBeltIds.push(beltId);
    if (wouldRemainIncomplete) beltsStillIncompleteAfterReview.push(beltId);
    if (belt.notMemberKeys.size > 0) notMemberBeltCount += 1;
    if (belt.unknownKeys.size > 0) unknownBeltCount += 1;
    if (contradictoryKeys.length > 0) contradictoryBeltCount += 1;

    belts.push({
      beltId,
      status,
      isToolsOnly,
      hasUnresolvedEvidence,
      wouldRemainIncomplete,
      skillCount: belt.skillCount,
      unresolvedRevisions: keysToRevisions(unresolvedKeys),
      remainingUnresolvedRevisions: keysToRevisions(remainingKeys),
      notMemberRevisions: keysToRevisions(belt.notMemberKeys),
      unknownRevisions: keysToRevisions(belt.unknownKeys),
      contradictoryRevisions: keysToRevisions(contradictoryKeys),
    });
  }

  return {
    ...(reviewedRevision !== undefined ? { reviewedRevision } : {}),
    summary: {
      totalBelts: belts.length,
      toolsOnlyBeltCount,
      completeBeltCount,
      incompleteBeltCount: incompleteBeltIds.length,
      notMemberBeltCount,
      unknownBeltCount,
      contradictoryBeltCount,
      unresolvedGroupCount: unresolvedGroups.length,
      notMemberGroupCount: notMemberGroups.length,
      unknownGroupCount: unknownGroups.length,
      contradictoryGroupCount: contradictoryGroups.length,
    },
    belts,
    incompleteBeltIds,
    beltsStillIncompleteAfterReview,
    unresolvedGroups,
    notMemberGroups,
    unknownGroups,
    contradictoryGroups,
  };
}
