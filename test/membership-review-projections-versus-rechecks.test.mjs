import test from "node:test";
import assert from "node:assert/strict";
import { explainCrossBeltCoverage } from "../packages/core/src/membership-cross-belt-coverage.ts";

const COMMIT_SHARED = "a".repeat(40);
const COMMIT_SECOND_PIN = "b".repeat(40);
const COMMIT_CLEAN = "c".repeat(40);
const COMMIT_NON_MEMBER = "d".repeat(40);
const COMMIT_CONFLICT = "e".repeat(40);
const TIP_MAIN = "1".repeat(40);
const TIP_ALT = "2".repeat(40);

function normalizeRepo(repo) {
  return repo.replace(/^github\.com\//i, "").toLowerCase();
}

function normalizeCommit(commit) {
  return commit.toLowerCase();
}

function revisionKey(repository, commit) {
  return `${normalizeRepo(repository)}@${normalizeCommit(commit)}`;
}

function skillEntry(index, name, repo, path, commit, membership) {
  return {
    index,
    name,
    repo,
    repository: normalizeRepo(repo),
    path,
    commit,
    fullCommit: normalizeCommit(commit),
    membership: { ...membership },
  };
}

function makeEvidence(skills) {
  const groupMap = new Map();
  let memberCount = 0;
  let notMemberCount = 0;
  let unknownCount = 0;

  for (const skill of skills) {
    if (skill.membership.status === "member") memberCount += 1;
    else if (skill.membership.status === "not-member") notMemberCount += 1;
    else unknownCount += 1;

    const key = revisionKey(skill.repository, skill.fullCommit);
    const existing = groupMap.get(key);
    if (existing) {
      existing.skillCount += 1;
    } else {
      groupMap.set(key, {
        repository: skill.repository,
        commit: skill.fullCommit,
        membership: { ...skill.membership },
        skillCount: 1,
      });
    }
  }

  let status = "all-members";
  if (skills.length === 0) status = "no-skills";
  else if (notMemberCount > 0) status = "has-not-member";
  else if (unknownCount > 0) status = "unknown";

  return {
    status,
    checkedGroups: groupMap.size,
    skills,
    groups: Array.from(groupMap.values()),
    memberCount,
    notMemberCount,
    unknownCount,
  };
}

function deepFreeze(value) {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) {
    return value;
  }
  Object.freeze(value);
  for (const child of Object.values(value)) {
    deepFreeze(child);
  }
  return value;
}

/**
 * Rebuild a plain evidence collection with only the target repository + full
 * commit replaced by a confirmed default-branch member observation in both
 * skill and group entries.
 */
function confirmRevision(evidenceByBelt, targetRevision) {
  const targetRepo = normalizeRepo(targetRevision.repository);
  const targetCommit = normalizeCommit(targetRevision.commit);
  const confirmed = { status: "member", branch: "main", tip: TIP_MAIN };
  const next = {};

  for (const [beltId, evidence] of Object.entries(evidenceByBelt)) {
    const skills = evidence.skills.map((skill) => {
      const matches =
        normalizeRepo(skill.repository ?? skill.repo) === targetRepo &&
        normalizeCommit(skill.fullCommit ?? skill.commit) === targetCommit;
      return {
        ...skill,
        membership: matches ? { ...confirmed } : { ...skill.membership },
      };
    });

    const groups = evidence.groups.map((group) => {
      const matches =
        normalizeRepo(group.repository) === targetRepo &&
        normalizeCommit(group.commit) === targetCommit;
      return {
        ...group,
        membership: matches ? { ...confirmed } : { ...group.membership },
      };
    });

    let memberCount = 0;
    let notMemberCount = 0;
    let unknownCount = 0;
    for (const skill of skills) {
      if (skill.membership.status === "member") memberCount += 1;
      else if (skill.membership.status === "not-member") notMemberCount += 1;
      else unknownCount += 1;
    }

    let status = "all-members";
    if (skills.length === 0 && groups.length === 0) status = "no-skills";
    else if (notMemberCount > 0) status = "has-not-member";
    else if (unknownCount > 0) status = "unknown";

    next[beltId] = {
      status,
      checkedGroups: groups.length,
      skills,
      groups,
      memberCount,
      notMemberCount,
      unknownCount,
    };
  }

  return deepFreeze(next);
}

function buildSyntheticCollection() {
  const conflictMember = { status: "member", branch: "main", tip: TIP_MAIN };
  const conflictNotMember = {
    status: "not-member",
    branch: "main",
    tip: TIP_ALT,
  };

  return deepFreeze({
    "belt-two-pins": makeEvidence([
      skillEntry(
        0,
        "shared-pin",
        "github.com/Example-Org/Skills",
        "skills/shared-pin",
        COMMIT_SHARED.toUpperCase(),
        { status: "unknown", reason: "offline" },
      ),
      skillEntry(
        1,
        "second-pin",
        "example-org/other",
        "skills/second-pin",
        COMMIT_SECOND_PIN,
        { status: "unknown", reason: "rate-limited", retryAt: 1700000000000 },
      ),
    ]),
    "belt-shared-folders": makeEvidence([
      skillEntry(
        0,
        "folder-a",
        "GITHUB.COM/example-org/skills",
        "skills/folder-a",
        COMMIT_SHARED,
        { status: "unknown", reason: "offline" },
      ),
      skillEntry(
        1,
        "folder-b",
        "example-org/skills",
        "skills/folder-b",
        COMMIT_SHARED,
        { status: "unknown", reason: "not-found" },
      ),
      skillEntry(
        2,
        "folder-c",
        "example-org/skills",
        "nested/folder-c",
        COMMIT_SHARED.toUpperCase(),
        { status: "unknown", reason: "offline" },
      ),
      skillEntry(
        3,
        "already-member",
        "example-org/clean",
        "skills/clean",
        COMMIT_CLEAN,
        { status: "member", branch: "main", tip: TIP_MAIN },
      ),
    ]),
    "belt-same-commit-other-repo": makeEvidence([
      skillEntry(
        0,
        "other-repo-same-sha",
        "different-org/skills",
        "skills/other-repo-same-sha",
        COMMIT_SHARED,
        { status: "unknown", reason: "not-found" },
      ),
    ]),
    "belt-tools-only": makeEvidence([]),
    "belt-non-member": makeEvidence([
      skillEntry(
        0,
        "rejected-pin",
        "example-org/rejected",
        "skills/rejected",
        COMMIT_NON_MEMBER,
        { status: "not-member", branch: "main", tip: TIP_MAIN },
      ),
    ]),
    "belt-conflict-a": makeEvidence([
      skillEntry(
        0,
        "conflict-member",
        "example-org/conflict",
        "skills/conflict-a",
        COMMIT_CONFLICT,
        conflictMember,
      ),
    ]),
    "belt-conflict-b": makeEvidence([
      skillEntry(
        0,
        "conflict-not-member",
        "example-org/conflict",
        "skills/conflict-b",
        COMMIT_CONFLICT,
        conflictNotMember,
      ),
    ]),
  });
}

function assertProjectionMatchesRerun(evidenceByBelt, group) {
  const target = { repository: group.repository, commit: group.commit };
  const targetKey = revisionKey(target.repository, target.commit);

  const projected = explainCrossBeltCoverage(evidenceByBelt, {
    reviewedRevision: target,
  });
  const rerunInput = confirmRevision(evidenceByBelt, target);
  const rerun = explainCrossBeltCoverage(rerunInput);

  assert.deepEqual(projected.reviewedRevision, {
    repository: normalizeRepo(target.repository),
    commit: normalizeCommit(target.commit),
  });

  const projectedGroup = projected.unknownGroups.find(
    (entry) => revisionKey(entry.repository, entry.commit) === targetKey,
  );
  assert.ok(projectedGroup, `expected unknown group for ${targetKey}`);
  assert.equal(projectedGroup.reviewed, true);

  const rerunIncomplete = new Set(rerun.incompleteBeltIds);
  const actualResolved = projectedGroup.affectedBeltIds.filter(
    (beltId) => !rerunIncomplete.has(beltId),
  );
  const actualStillIncomplete = projectedGroup.affectedBeltIds.filter(
    (beltId) => rerunIncomplete.has(beltId),
  );

  assert.deepEqual(projectedGroup.beltsResolvedIfReviewed, actualResolved);
  assert.deepEqual(
    projectedGroup.beltsStillIncompleteIfReviewed,
    actualStillIncomplete,
  );
  assert.deepEqual(
    projected.beltsStillIncompleteAfterReview,
    rerun.incompleteBeltIds,
  );

  const rerunRemainingKeys = rerun.unresolvedGroups.map((entry) =>
    revisionKey(entry.repository, entry.commit),
  );
  assert.ok(!rerunRemainingKeys.includes(targetKey));

  const projectedRemainingKeys = new Set();
  for (const belt of projected.belts) {
    const rerunBelt = rerun.belts.find((entry) => entry.beltId === belt.beltId);
    assert.ok(rerunBelt, `missing belt ${belt.beltId} in rerun`);
    assert.equal(belt.wouldRemainIncomplete, rerunBelt.hasUnresolvedEvidence);
    assert.deepEqual(
      belt.remainingUnresolvedRevisions,
      rerunBelt.unresolvedRevisions,
    );
    for (const rev of belt.remainingUnresolvedRevisions) {
      projectedRemainingKeys.add(revisionKey(rev.repository, rev.commit));
    }
  }

  assert.deepEqual(
    Array.from(projectedRemainingKeys).sort(),
    [...rerunRemainingKeys].sort(),
  );

  const toolsOnly = projected.belts.find(
    (belt) => belt.beltId === "belt-tools-only",
  );
  assert.equal(toolsOnly.status, "no-skills");
  assert.equal(toolsOnly.isToolsOnly, true);
  assert.equal(toolsOnly.hasUnresolvedEvidence, false);
  assert.equal(toolsOnly.wouldRemainIncomplete, false);
  assert.deepEqual(toolsOnly.remainingUnresolvedRevisions, []);
}

test("unknown-revision review projections match independent single-revision reruns", () => {
  const collection = buildSyntheticCollection();
  const baseline = explainCrossBeltCoverage(collection);

  assert.equal(baseline.summary.toolsOnlyBeltCount, 1);
  assert.equal(baseline.unknownGroups.length, 3);
  assert.equal(baseline.notMemberGroups.length, 1);
  assert.equal(baseline.contradictoryGroups.length, 1);

  const sharedGroup = baseline.unknownGroups.find(
    (group) =>
      group.repository === "example-org/skills" &&
      group.commit === COMMIT_SHARED,
  );
  assert.ok(sharedGroup);
  assert.deepEqual(sharedGroup.affectedBeltIds, [
    "belt-shared-folders",
    "belt-two-pins",
  ]);
  assert.equal(sharedGroup.skillCount, 4);
  assert.deepEqual(sharedGroup.beltsResolvedIfReviewed, [
    "belt-shared-folders",
  ]);
  assert.deepEqual(sharedGroup.beltsStillIncompleteIfReviewed, [
    "belt-two-pins",
  ]);

  const sameShaOtherRepo = baseline.unknownGroups.find(
    (group) =>
      group.repository === "different-org/skills" &&
      group.commit === COMMIT_SHARED,
  );
  assert.ok(sameShaOtherRepo);
  assert.deepEqual(sameShaOtherRepo.affectedBeltIds, [
    "belt-same-commit-other-repo",
  ]);

  for (const group of baseline.unknownGroups) {
    assertProjectionMatchesRerun(collection, group);
  }
});

test("projections stay accurate after two different reviews in both orders", () => {
  const collection = buildSyntheticCollection();
  const reviewA = {
    repository: "github.com/Example-Org/Skills",
    commit: COMMIT_SHARED.toUpperCase(),
  };
  const reviewB = {
    repository: "example-org/other",
    commit: COMMIT_SECOND_PIN,
  };

  // Order 1: review A, then project every remaining unknown (including B), then review B.
  const afterA = confirmRevision(collection, reviewA);
  const reportAfterA = explainCrossBeltCoverage(afterA);
  assert.deepEqual(
    reportAfterA.unknownGroups.map((group) =>
      revisionKey(group.repository, group.commit),
    ),
    [
      revisionKey("different-org/skills", COMMIT_SHARED),
      revisionKey("example-org/other", COMMIT_SECOND_PIN),
    ],
  );
  for (const group of reportAfterA.unknownGroups) {
    assertProjectionMatchesRerun(afterA, group);
  }
  const secondPinAfterA = reportAfterA.unknownGroups.find(
    (group) =>
      group.repository === "example-org/other" &&
      group.commit === COMMIT_SECOND_PIN,
  );
  assert.deepEqual(secondPinAfterA.beltsResolvedIfReviewed, ["belt-two-pins"]);
  assert.deepEqual(secondPinAfterA.beltsStillIncompleteIfReviewed, []);

  // Order 2: review B, then project every remaining unknown (including A), then review A.
  const afterB = confirmRevision(collection, reviewB);
  const reportAfterB = explainCrossBeltCoverage(afterB);
  assert.deepEqual(
    reportAfterB.unknownGroups.map((group) =>
      revisionKey(group.repository, group.commit),
    ),
    [
      revisionKey("different-org/skills", COMMIT_SHARED),
      revisionKey("example-org/skills", COMMIT_SHARED),
    ],
  );
  for (const group of reportAfterB.unknownGroups) {
    assertProjectionMatchesRerun(afterB, group);
  }
  const sharedAfterB = reportAfterB.unknownGroups.find(
    (group) =>
      group.repository === "example-org/skills" &&
      group.commit === COMMIT_SHARED,
  );
  assert.deepEqual(sharedAfterB.beltsResolvedIfReviewed, [
    "belt-shared-folders",
    "belt-two-pins",
  ]);
  assert.deepEqual(sharedAfterB.beltsStillIncompleteIfReviewed, []);

  // Both orders yield identical coverage reports after confirming both revisions.
  const afterAB = explainCrossBeltCoverage(confirmRevision(afterA, reviewB));
  const afterBA = explainCrossBeltCoverage(confirmRevision(afterB, reviewA));
  assert.deepEqual(afterAB, afterBA);
});

test("confirmed non-member and contradictory revisions remain unresolved in hypothetical views", () => {
  const collection = buildSyntheticCollection();
  const baseline = explainCrossBeltCoverage(collection);

  const nonResolvedGroups = [
    ...baseline.notMemberGroups,
    ...baseline.contradictoryGroups,
  ];
  assert.equal(nonResolvedGroups.length, 2);

  for (const group of nonResolvedGroups) {
    const projected = explainCrossBeltCoverage(collection, {
      reviewedRevision: {
        repository: group.repository,
        commit: group.commit,
      },
    });

    assert.deepEqual(projected.reviewedRevision, {
      repository: normalizeRepo(group.repository),
      commit: normalizeCommit(group.commit),
    });

    const targetKey = revisionKey(group.repository, group.commit);
    const projectedGroup = projected.unresolvedGroups.find(
      (entry) => revisionKey(entry.repository, entry.commit) === targetKey,
    );
    assert.ok(projectedGroup);
    assert.equal(projectedGroup.reviewed, true);
    assert.deepEqual(projectedGroup.beltsResolvedIfReviewed, []);
    assert.deepEqual(
      projectedGroup.beltsStillIncompleteIfReviewed,
      group.affectedBeltIds,
    );
    assert.deepEqual(
      projected.beltsStillIncompleteAfterReview,
      baseline.incompleteBeltIds,
    );

    for (const beltId of group.affectedBeltIds) {
      const belt = projected.belts.find((entry) => entry.beltId === beltId);
      assert.ok(belt);
      assert.equal(belt.wouldRemainIncomplete, true);
      assert.ok(
        belt.remainingUnresolvedRevisions.some(
          (rev) => revisionKey(rev.repository, rev.commit) === targetKey,
        ),
      );
    }
  }
});
