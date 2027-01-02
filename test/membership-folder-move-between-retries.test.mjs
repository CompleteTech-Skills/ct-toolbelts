import test from "node:test";
import assert from "node:assert/strict";
import { collectBeltCommitEvidence } from "../packages/core/src/belt-commit-evidence.ts";
import { extractMembershipRetrySubset } from "../packages/core/src/membership-retry-subset.ts";
import { explainCrossBeltCoverage } from "../packages/core/src/membership-cross-belt-coverage.ts";

const REPO_ORIGIN = "example-org/origin-skills";
const REPO_TARGET = "example-org/target-skills";
const SHARED_COMMIT = "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2";
const TIP_ORIGIN = "1".repeat(40);
const TIP_TARGET = "2".repeat(40);

const RETRY_AT = 1_700_000_060_000;
const BEFORE_DUE = RETRY_AT - 1;
const AT_DUE = RETRY_AT;
const AFTER_DUE = RETRY_AT + 1;

function skillItem(name, repo, path, commit = SHARED_COMMIT) {
  return { kind: "skill", name, repo, path, commit };
}

function toolItem(server) {
  return {
    kind: "tool",
    server,
    package: `npm:@example/${server}@1.0.0`,
    tools: [{ name: "ping", fingerprint: `sha256:${"0".repeat(64)}` }],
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

function makeSyntheticEvidence(skills) {
  const groups = new Map();
  let memberCount = 0;
  let notMemberCount = 0;
  let unknownCount = 0;

  for (const skill of skills) {
    if (skill.membership.status === "member") memberCount += 1;
    else if (skill.membership.status === "not-member") notMemberCount += 1;
    else unknownCount += 1;

    const key = `${skill.repository}@${skill.fullCommit}`;
    const existing = groups.get(key);
    if (existing) {
      existing.skillCount += 1;
    } else {
      groups.set(key, {
        repository: skill.repository,
        commit: skill.fullCommit,
        membership: skill.membership,
        skillCount: 1,
      });
    }
  }

  const status =
    skills.length === 0
      ? "no-skills"
      : notMemberCount > 0
        ? "has-not-member"
        : unknownCount > 0
          ? "unknown"
          : "all-members";

  return deepFreeze({
    status,
    checkedGroups: groups.size,
    skills,
    groups: Array.from(groups.values()),
    memberCount,
    notMemberCount,
    unknownCount,
  });
}

function makeSkillEvidence(index, name, repo, path, commit, membership) {
  return {
    index,
    name,
    repo,
    repository: repo.replace(/^github\.com\//i, "").toLowerCase(),
    path,
    commit,
    fullCommit: commit.toLowerCase(),
    membership,
  };
}

test("moving one folder to another repository splits retry groups before and after due time", async () => {
  const suppliedCalls = [];
  const check = (outcomes) => async (repository, commit) => {
    suppliedCalls.push(`${repository}@${commit}`);
    return outcomes[repository];
  };

  const rev1Items = [
    skillItem("movable", REPO_ORIGIN, "skills/movable"),
    toolItem("helper"),
    skillItem("anchored", REPO_ORIGIN, "skills/anchored"),
  ];
  const rev2Items = [
    skillItem("anchored", REPO_ORIGIN, "skills/anchored"),
    skillItem("movable", REPO_TARGET, "skills/movable"),
    toolItem("helper"),
  ];

  const rev1 = deepFreeze(
    await collectBeltCommitEvidence(
      rev1Items,
      check({
        [REPO_ORIGIN]: {
          status: "unknown",
          reason: "rate-limited",
          retryAt: RETRY_AT,
        },
      }),
    ),
  );
  const rev2 = deepFreeze(
    await collectBeltCommitEvidence(
      rev2Items,
      check({
        [REPO_ORIGIN]: {
          status: "unknown",
          reason: "rate-limited",
          retryAt: RETRY_AT,
        },
        [REPO_TARGET]: {
          status: "unknown",
          reason: "moved",
        },
      }),
    ),
  );

  assert.deepEqual(suppliedCalls, [
    `${REPO_ORIGIN}@${SHARED_COMMIT}`,
    `${REPO_ORIGIN}@${SHARED_COMMIT}`,
    `${REPO_TARGET}@${SHARED_COMMIT}`,
  ]);

  // Before due time
  const rev1Before = extractMembershipRetrySubset(rev1, BEFORE_DUE);
  const rev2Before = extractMembershipRetrySubset(rev2, BEFORE_DUE);

  assert.deepEqual(rev1Before.due, []);
  assert.deepEqual(rev1Before.undated, []);
  assert.deepEqual(rev1Before.readyToCheck, []);
  assert.deepEqual(rev1Before.deferred, [
    {
      repository: REPO_ORIGIN,
      commit: SHARED_COMMIT,
      membership: {
        status: "unknown",
        reason: "rate-limited",
        retryAt: RETRY_AT,
      },
      skills: [
        { index: 0, name: "movable", path: "skills/movable" },
        { index: 2, name: "anchored", path: "skills/anchored" },
      ],
    },
  ]);

  assert.deepEqual(rev2Before.due, []);
  assert.deepEqual(rev2Before.deferred, [
    {
      repository: REPO_ORIGIN,
      commit: SHARED_COMMIT,
      membership: {
        status: "unknown",
        reason: "rate-limited",
        retryAt: RETRY_AT,
      },
      skills: [{ index: 0, name: "anchored", path: "skills/anchored" }],
    },
  ]);
  assert.deepEqual(rev2Before.undated, [
    {
      repository: REPO_TARGET,
      commit: SHARED_COMMIT,
      membership: { status: "unknown", reason: "moved" },
      skills: [{ index: 1, name: "movable", path: "skills/movable" }],
    },
  ]);
  assert.deepEqual(rev2Before.readyToCheck, rev2Before.undated);

  // At and after due time
  for (const now of [AT_DUE, AFTER_DUE]) {
    const rev1After = extractMembershipRetrySubset(rev1, now);
    const rev2After = extractMembershipRetrySubset(rev2, now);

    assert.deepEqual(rev1After.deferred, []);
    assert.deepEqual(rev1After.due, rev1Before.deferred);
    assert.deepEqual(rev1After.readyToCheck, rev1Before.deferred);

    assert.deepEqual(rev2After.deferred, []);
    assert.deepEqual(rev2After.due, rev2Before.deferred);
    assert.deepEqual(rev2After.undated, rev2Before.undated);
    assert.deepEqual(rev2After.readyToCheck, [
      ...rev2Before.deferred,
      ...rev2Before.undated,
    ]);
  }

  // Cross-belt coverage keeps both repositories distinct despite the same commit spelling
  const coverage = explainCrossBeltCoverage(
    deepFreeze({ "rev-1": rev1, "rev-2": rev2 }),
  );
  assert.equal(coverage.summary.totalBelts, 2);
  assert.equal(coverage.summary.completeBeltCount, 0);
  assert.equal(coverage.summary.incompleteBeltCount, 2);
  assert.equal(coverage.summary.unresolvedGroupCount, 2);
  assert.equal(coverage.summary.contradictoryGroupCount, 0);

  const originGroup = coverage.unresolvedGroups.find(
    (g) => g.repository === REPO_ORIGIN,
  );
  const targetGroup = coverage.unresolvedGroups.find(
    (g) => g.repository === REPO_TARGET,
  );
  assert.ok(originGroup);
  assert.ok(targetGroup);

  assert.deepEqual(originGroup.unknownReasons, ["rate-limited"]);
  assert.deepEqual(originGroup.affectedBeltIds, ["rev-1", "rev-2"]);
  assert.deepEqual(
    originGroup.affectedSkills.map((s) => [s.beltId, s.index, s.path]),
    [
      ["rev-1", 0, "skills/movable"],
      ["rev-1", 2, "skills/anchored"],
      ["rev-2", 0, "skills/anchored"],
    ],
  );

  assert.deepEqual(targetGroup.unknownReasons, ["moved"]);
  assert.deepEqual(targetGroup.affectedBeltIds, ["rev-2"]);
  assert.deepEqual(
    targetGroup.affectedSkills.map((s) => [s.beltId, s.index, s.path]),
    [["rev-2", 1, "skills/movable"]],
  );

  // Reviewing target repo never resolves origin repo or rev-1
  const reviewTarget = explainCrossBeltCoverage(
    deepFreeze({ "rev-1": rev1, "rev-2": rev2 }),
    { reviewedRevision: { repository: REPO_TARGET, commit: SHARED_COMMIT } },
  );
  assert.deepEqual(reviewTarget.beltsStillIncompleteAfterReview, [
    "rev-1",
    "rev-2",
  ]);

  // Reviewing origin repo resolves rev-1 only; rev-2 still lacks target evidence
  const reviewOrigin = explainCrossBeltCoverage(
    deepFreeze({ "rev-1": rev1, "rev-2": rev2 }),
    { reviewedRevision: { repository: REPO_ORIGIN, commit: SHARED_COMMIT } },
  );
  assert.deepEqual(reviewOrigin.beltsStillIncompleteAfterReview, ["rev-2"]);
});

test("different supplied outcomes for the same commit spelling never cross-contaminate repositories", () => {
  const rev1 = makeSyntheticEvidence([
    makeSkillEvidence(
      0,
      "movable",
      REPO_ORIGIN,
      "skills/movable",
      SHARED_COMMIT,
      {
        status: "not-member",
        branch: "main",
        tip: TIP_ORIGIN,
      },
    ),
    makeSkillEvidence(
      1,
      "anchored",
      REPO_ORIGIN,
      "skills/anchored",
      SHARED_COMMIT,
      {
        status: "not-member",
        branch: "main",
        tip: TIP_ORIGIN,
      },
    ),
  ]);

  const rev2 = makeSyntheticEvidence([
    makeSkillEvidence(
      0,
      "anchored",
      REPO_ORIGIN,
      "skills/anchored",
      SHARED_COMMIT,
      {
        status: "not-member",
        branch: "main",
        tip: TIP_ORIGIN,
      },
    ),
    makeSkillEvidence(
      3,
      "movable",
      REPO_TARGET,
      "skills/movable",
      SHARED_COMMIT,
      {
        status: "member",
        branch: "main",
        tip: TIP_TARGET,
      },
    ),
  ]);

  const rev2SubsetBefore = extractMembershipRetrySubset(rev2, BEFORE_DUE);
  const rev2SubsetAfter = extractMembershipRetrySubset(rev2, AFTER_DUE);

  for (const subset of [rev2SubsetBefore, rev2SubsetAfter]) {
    assert.deepEqual(subset.due, []);
    assert.deepEqual(subset.undated, []);
    assert.deepEqual(subset.deferred, []);
    assert.deepEqual(subset.readyToCheck, []);
    assert.deepEqual(subset.notMembers, [
      {
        repository: REPO_ORIGIN,
        commit: SHARED_COMMIT,
        membership: {
          status: "not-member",
          branch: "main",
          tip: TIP_ORIGIN,
        },
        skills: [{ index: 0, name: "anchored", path: "skills/anchored" }],
      },
    ]);
  }

  const coverage = explainCrossBeltCoverage(
    deepFreeze({ "rev-1": rev1, "rev-2": rev2 }),
  );
  assert.equal(coverage.summary.unresolvedGroupCount, 1);
  assert.equal(coverage.summary.notMemberGroupCount, 1);
  assert.equal(coverage.summary.contradictoryGroupCount, 0);
  assert.deepEqual(coverage.incompleteBeltIds, ["rev-1", "rev-2"]);

  const [group] = coverage.notMemberGroups;
  assert.equal(group.repository, REPO_ORIGIN);
  assert.equal(group.commit, SHARED_COMMIT);
  assert.equal(group.hasMember, false);
  assert.equal(group.hasConfirmedNotMember, true);
  assert.deepEqual(
    group.affectedSkills.map((s) => [s.beltId, s.index, s.path]),
    [
      ["rev-1", 0, "skills/movable"],
      ["rev-1", 1, "skills/anchored"],
      ["rev-2", 0, "skills/anchored"],
    ],
  );
});

test("removing one revision removes only its references and never establishes membership in the other repository", () => {
  const rev1 = makeSyntheticEvidence([
    makeSkillEvidence(
      0,
      "movable",
      `github.com/${REPO_ORIGIN.toUpperCase()}`,
      "skills/movable",
      SHARED_COMMIT.toUpperCase(),
      { status: "unknown", reason: "rate-limited", retryAt: RETRY_AT },
    ),
    makeSkillEvidence(
      2,
      "anchored",
      REPO_ORIGIN,
      "skills/anchored",
      SHARED_COMMIT,
      { status: "unknown", reason: "rate-limited", retryAt: RETRY_AT },
    ),
  ]);

  const rev2 = makeSyntheticEvidence([
    makeSkillEvidence(
      1,
      "anchored",
      REPO_ORIGIN,
      "skills/anchored",
      SHARED_COMMIT,
      { status: "unknown", reason: "rate-limited", retryAt: RETRY_AT },
    ),
    makeSkillEvidence(
      4,
      "movable",
      `GITHUB.COM/${REPO_TARGET}`,
      "skills/movable",
      SHARED_COMMIT,
      { status: "unknown", reason: "not-found" },
    ),
  ]);

  // Removing rev-1 leaves only rev-2's references; both repos remain unknown
  const onlyRev2 = explainCrossBeltCoverage(deepFreeze({ "rev-2": rev2 }));
  assert.equal(onlyRev2.summary.totalBelts, 1);
  assert.equal(onlyRev2.summary.completeBeltCount, 0);
  assert.equal(onlyRev2.summary.incompleteBeltCount, 1);
  assert.equal(onlyRev2.summary.unresolvedGroupCount, 2);
  assert.deepEqual(
    onlyRev2.unresolvedGroups.map((g) => ({
      repository: g.repository,
      classification: g.classification,
      hasMember: g.hasMember,
      unknownReasons: g.unknownReasons,
      affectedBeltIds: g.affectedBeltIds,
      skills: g.affectedSkills.map((s) => [s.beltId, s.index, s.path]),
    })),
    [
      {
        repository: REPO_ORIGIN,
        classification: "unknown",
        hasMember: false,
        unknownReasons: ["rate-limited"],
        affectedBeltIds: ["rev-2"],
        skills: [["rev-2", 1, "skills/anchored"]],
      },
      {
        repository: REPO_TARGET,
        classification: "unknown",
        hasMember: false,
        unknownReasons: ["not-found"],
        affectedBeltIds: ["rev-2"],
        skills: [["rev-2", 4, "skills/movable"]],
      },
    ],
  );

  // Removing rev-2 drops target repo entirely and keeps only rev-1's origin references
  const onlyRev1 = explainCrossBeltCoverage(deepFreeze({ "rev-1": rev1 }));
  assert.equal(onlyRev1.summary.totalBelts, 1);
  assert.equal(onlyRev1.summary.completeBeltCount, 0);
  assert.equal(onlyRev1.summary.incompleteBeltCount, 1);
  assert.equal(onlyRev1.summary.unresolvedGroupCount, 1);
  assert.deepEqual(
    onlyRev1.unresolvedGroups.map((g) => ({
      repository: g.repository,
      classification: g.classification,
      hasMember: g.hasMember,
      unknownReasons: g.unknownReasons,
      affectedBeltIds: g.affectedBeltIds,
      skills: g.affectedSkills.map((s) => [s.beltId, s.index, s.path]),
    })),
    [
      {
        repository: REPO_ORIGIN,
        classification: "unknown",
        hasMember: false,
        unknownReasons: ["rate-limited"],
        affectedBeltIds: ["rev-1"],
        skills: [
          ["rev-1", 0, "skills/movable"],
          ["rev-1", 2, "skills/anchored"],
        ],
      },
    ],
  );

  // Even when the target repo is supplied as member, removing rev-1 leaves origin unknown
  const rev2TargetMember = makeSyntheticEvidence([
    makeSkillEvidence(
      1,
      "anchored",
      REPO_ORIGIN,
      "skills/anchored",
      SHARED_COMMIT,
      { status: "unknown", reason: "rate-limited", retryAt: RETRY_AT },
    ),
    makeSkillEvidence(
      4,
      "movable",
      REPO_TARGET,
      "skills/movable",
      SHARED_COMMIT,
      { status: "member", branch: "main", tip: TIP_TARGET },
    ),
  ]);

  const onlyRev2Mixed = explainCrossBeltCoverage(
    deepFreeze({ "rev-2": rev2TargetMember }),
  );
  assert.equal(onlyRev2Mixed.summary.completeBeltCount, 0);
  assert.equal(onlyRev2Mixed.summary.incompleteBeltCount, 1);
  assert.equal(onlyRev2Mixed.summary.unresolvedGroupCount, 1);
  assert.equal(onlyRev2Mixed.unresolvedGroups[0].repository, REPO_ORIGIN);
  assert.equal(onlyRev2Mixed.unresolvedGroups[0].hasMember, false);

  const subsetBefore = extractMembershipRetrySubset(
    rev2TargetMember,
    BEFORE_DUE,
  );
  const subsetAfter = extractMembershipRetrySubset(rev2TargetMember, AFTER_DUE);
  assert.equal(subsetBefore.deferred.length, 1);
  assert.equal(subsetBefore.due.length, 0);
  assert.equal(subsetAfter.deferred.length, 0);
  assert.equal(subsetAfter.due.length, 1);
  assert.deepEqual(subsetAfter.due[0].skills, [
    { index: 1, name: "anchored", path: "skills/anchored" },
  ]);
  assert.deepEqual(subsetAfter.due[0].membership, {
    status: "unknown",
    reason: "rate-limited",
    retryAt: RETRY_AT,
  });
});

test("returned retry subset and coverage results are isolated snapshots of frozen inputs", () => {
  const rev2 = makeSyntheticEvidence([
    makeSkillEvidence(
      0,
      "anchored",
      REPO_ORIGIN,
      "skills/anchored",
      SHARED_COMMIT,
      {
        status: "unknown",
        reason: "offline",
      },
    ),
    makeSkillEvidence(
      2,
      "movable",
      REPO_TARGET,
      "skills/movable",
      SHARED_COMMIT,
      {
        status: "unknown",
        reason: "rate-limited",
        retryAt: RETRY_AT,
      },
    ),
  ]);

  const firstSubset = extractMembershipRetrySubset(rev2, BEFORE_DUE);
  firstSubset.undated[0].skills[0].path = "skills/mutated";
  firstSubset.readyToCheck[0].membership.reason = "not-found";

  const secondSubset = extractMembershipRetrySubset(rev2, BEFORE_DUE);
  assert.equal(secondSubset.undated[0].skills[0].path, "skills/anchored");
  assert.equal(secondSubset.undated[0].membership.reason, "offline");
  assert.equal(secondSubset.readyToCheck[0].membership.reason, "offline");
});
