import test from "node:test";
import assert from "node:assert/strict";
import { explainCrossBeltCoverage } from "../packages/core/src/membership-cross-belt-coverage.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const COMMIT_C = "c".repeat(40);
const COMMIT_SHA256 = "d".repeat(64);
const TIP_1 = "1".repeat(40);
const TIP_2 = "2".repeat(40);

function skillEntry(index, name, repo, path, commit, membership) {
  const repository = repo.replace(/^github\.com\//i, "").toLowerCase();
  const fullCommit = commit.toLowerCase();
  return {
    index,
    name,
    repo,
    repository,
    path,
    commit,
    fullCommit,
    membership,
  };
}

function makeEvidence(skills, statusOverride) {
  const groupMap = new Map();
  let memberCount = 0;
  let notMemberCount = 0;
  let unknownCount = 0;

  for (const skill of skills) {
    if (skill.membership.status === "member") memberCount += 1;
    else if (skill.membership.status === "not-member") notMemberCount += 1;
    else unknownCount += 1;

    const key = `${skill.repository}@${skill.fullCommit}`;
    const existing = groupMap.get(key);
    if (existing) {
      existing.skillCount += 1;
    } else {
      groupMap.set(key, {
        repository: skill.repository,
        commit: skill.fullCommit,
        membership: skill.membership,
        skillCount: 1,
      });
    }
  }

  let status = statusOverride;
  if (!status) {
    if (skills.length === 0) status = "no-skills";
    else if (notMemberCount > 0) status = "has-not-member";
    else if (unknownCount > 0) status = "unknown";
    else status = "all-members";
  }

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

test("two overlapping belts count each belt once per commit and retain every skill path", () => {
  const input = deepFreeze({
    "belt-alpha": makeEvidence([
      skillEntry(
        0,
        "alpha-one",
        "github.com/Example-Org/Skills",
        "skills/alpha-one",
        COMMIT_A.toUpperCase(),
        { status: "unknown", reason: "offline" },
      ),
      skillEntry(
        1,
        "alpha-two",
        "example-org/skills",
        "skills/alpha-two",
        COMMIT_A,
        { status: "unknown", reason: "offline" },
      ),
      skillEntry(
        2,
        "alpha-clean",
        "example-org/clean",
        "skills/clean",
        COMMIT_C,
        { status: "member", branch: "main", tip: TIP_1 },
      ),
    ]),
    "belt-beta": makeEvidence([
      skillEntry(
        0,
        "beta-shared",
        "GITHUB.COM/example-org/Skills",
        "skills/beta-shared",
        COMMIT_A,
        { status: "unknown", reason: "rate-limited", retryAt: 1700000000000 },
      ),
      skillEntry(
        1,
        "beta-extra",
        "example-org/other",
        "skills/beta-extra",
        COMMIT_B,
        { status: "not-member", branch: "main", tip: TIP_2 },
      ),
    ]),
  });

  const report = explainCrossBeltCoverage(input, {
    reviewedRevision: {
      repository: "GITHUB.COM/Example-Org/Skills",
      commit: COMMIT_A.toUpperCase(),
    },
  });

  assert.deepEqual(report.reviewedRevision, {
    repository: "example-org/skills",
    commit: COMMIT_A,
  });
  assert.deepEqual(report.summary, {
    totalBelts: 2,
    toolsOnlyBeltCount: 0,
    completeBeltCount: 0,
    incompleteBeltCount: 2,
    notMemberBeltCount: 1,
    unknownBeltCount: 2,
    contradictoryBeltCount: 0,
    unresolvedGroupCount: 2,
    notMemberGroupCount: 1,
    unknownGroupCount: 1,
    contradictoryGroupCount: 0,
  });

  assert.deepEqual(report.incompleteBeltIds, ["belt-alpha", "belt-beta"]);
  assert.deepEqual(report.beltsStillIncompleteAfterReview, ["belt-beta"]);

  assert.equal(report.notMemberGroups.length, 1);
  assert.equal(report.unknownGroups.length, 1);
  assert.equal(report.contradictoryGroups.length, 0);

  const shared = report.unknownGroups[0];
  assert.equal(shared.repository, "example-org/skills");
  assert.equal(shared.commit, COMMIT_A);
  assert.equal(shared.classification, "unknown");
  assert.equal(shared.reviewed, true);
  assert.equal(shared.beltCount, 2);
  assert.deepEqual(shared.affectedBeltIds, ["belt-alpha", "belt-beta"]);
  assert.equal(shared.skillCount, 3);
  assert.deepEqual(shared.affectedSkillPaths, [
    "skills/alpha-one",
    "skills/alpha-two",
    "skills/beta-shared",
  ]);
  assert.deepEqual(shared.unknownReasons, ["offline", "rate-limited"]);
  assert.deepEqual(shared.beltsResolvedIfReviewed, ["belt-alpha"]);
  assert.deepEqual(shared.beltsStillIncompleteIfReviewed, ["belt-beta"]);

  const extra = report.notMemberGroups[0];
  assert.equal(extra.repository, "example-org/other");
  assert.equal(extra.commit, COMMIT_B);
  assert.equal(extra.classification, "not-member");
  assert.equal(extra.reviewed, false);
  assert.equal(extra.hasConfirmedNotMember, true);
  assert.equal(extra.hasUnknown, false);
  assert.equal(extra.beltCount, 1);
  assert.deepEqual(extra.affectedBeltIds, ["belt-beta"]);

  const alpha = report.belts.find((belt) => belt.beltId === "belt-alpha");
  const beta = report.belts.find((belt) => belt.beltId === "belt-beta");
  assert.equal(alpha.wouldRemainIncomplete, false);
  assert.deepEqual(alpha.remainingUnresolvedRevisions, []);
  assert.equal(beta.wouldRemainIncomplete, true);
  assert.deepEqual(beta.remainingUnresolvedRevisions, [
    { repository: "example-org/other", commit: COMMIT_B },
  ]);

  // Returned observations are isolated copies.
  shared.observations[0].reason = "moved";
  assert.equal(input["belt-alpha"].skills[0].membership.reason, "offline");
});

test("identical commit text in distinct repositories stays in separate groups", () => {
  const input = {
    "belt-one": makeEvidence([
      skillEntry(0, "one", "org-a/skills", "skills/shared-path", COMMIT_A, {
        status: "not-member",
        branch: "main",
        tip: TIP_1,
      }),
    ]),
    "belt-two": makeEvidence([
      skillEntry(0, "two", "org-b/skills", "skills/shared-path", COMMIT_A, {
        status: "unknown",
        reason: "not-found",
      }),
    ]),
  };

  const report = explainCrossBeltCoverage(input, {
    reviewedRevision: { repository: "org-a/skills", commit: COMMIT_A },
  });

  assert.equal(report.unresolvedGroups.length, 2);
  assert.equal(report.contradictoryGroups.length, 0);
  assert.equal(report.notMemberGroups.length, 1);
  assert.equal(report.unknownGroups.length, 1);
  assert.equal(report.notMemberGroups[0].repository, "org-a/skills");
  assert.equal(report.unknownGroups[0].repository, "org-b/skills");
  assert.deepEqual(report.beltsStillIncompleteAfterReview, [
    "belt-one",
    "belt-two",
  ]);
});

test("conflicting snapshots across belts are surfaced without selecting a favorable one", () => {
  const input = {
    "belt-favorable": makeEvidence([
      skillEntry(0, "fav-skill", "example-org/shared", "skills/fav", COMMIT_A, {
        status: "member",
        branch: "main",
        tip: TIP_1,
      }),
    ]),
    "belt-negative": makeEvidence([
      skillEntry(0, "neg-skill", "example-org/shared", "skills/neg", COMMIT_A, {
        status: "not-member",
        branch: "main",
        tip: TIP_1,
      }),
    ]),
    "belt-unknown": makeEvidence([
      skillEntry(0, "unk-skill", "example-org/shared", "skills/unk", COMMIT_A, {
        status: "unknown",
        reason: "offline",
      }),
    ]),
    "belt-tip-conflict-a": makeEvidence([
      skillEntry(
        0,
        "tip-a",
        "example-org/tip-drift",
        "skills/tip-a",
        COMMIT_B,
        { status: "member", branch: "main", tip: TIP_1 },
      ),
    ]),
    "belt-tip-conflict-b": makeEvidence([
      skillEntry(
        0,
        "tip-b",
        "example-org/tip-drift",
        "skills/tip-b",
        COMMIT_B,
        { status: "member", branch: "main", tip: TIP_2 },
      ),
    ]),
  };

  const report = explainCrossBeltCoverage(input);

  assert.equal(report.summary.completeBeltCount, 0);
  assert.equal(report.summary.incompleteBeltCount, 5);
  assert.equal(report.summary.contradictoryBeltCount, 5);
  assert.equal(report.summary.contradictoryGroupCount, 2);
  assert.equal(report.notMemberGroups.length, 0);
  assert.equal(report.unknownGroups.length, 0);

  const sharedConflict = report.contradictoryGroups.find(
    (group) => group.repository === "example-org/shared",
  );
  assert.ok(sharedConflict);
  assert.equal(sharedConflict.contradictory, true);
  assert.equal(sharedConflict.hasMember, true);
  assert.equal(sharedConflict.hasConfirmedNotMember, true);
  assert.equal(sharedConflict.hasUnknown, true);
  assert.equal(sharedConflict.beltCount, 3);
  assert.deepEqual(sharedConflict.observations, [
    { status: "member", branch: "main", tip: TIP_1 },
    { status: "not-member", branch: "main", tip: TIP_1 },
    { status: "unknown", reason: "offline" },
  ]);

  const tipConflict = report.contradictoryGroups.find(
    (group) => group.repository === "example-org/tip-drift",
  );
  assert.ok(tipConflict);
  assert.equal(tipConflict.contradictory, true);
  assert.equal(tipConflict.hasMember, true);
  assert.equal(tipConflict.hasConfirmedNotMember, false);
  assert.equal(tipConflict.hasUnknown, false);
  assert.deepEqual(tipConflict.observations, [
    { status: "member", branch: "main", tip: TIP_1 },
    { status: "member", branch: "main", tip: TIP_2 },
  ]);

  const favorableBelt = report.belts.find(
    (belt) => belt.beltId === "belt-favorable",
  );
  assert.equal(favorableBelt.status, "contradictory");
  assert.equal(favorableBelt.hasUnresolvedEvidence, true);
});

test("tools-only belt is reported as no-skills and never incomplete", () => {
  const input = {
    "tools-only": makeEvidence([]),
    "complete-belt": makeEvidence([
      skillEntry(0, "good", "example-org/good", "skills/good", COMMIT_SHA256, {
        status: "member",
        branch: "main",
        tip: TIP_1.repeat(1).slice(0, 40),
      }),
    ]),
  };

  const report = explainCrossBeltCoverage(input);

  assert.deepEqual(report.summary, {
    totalBelts: 2,
    toolsOnlyBeltCount: 1,
    completeBeltCount: 1,
    incompleteBeltCount: 0,
    notMemberBeltCount: 0,
    unknownBeltCount: 0,
    contradictoryBeltCount: 0,
    unresolvedGroupCount: 0,
    notMemberGroupCount: 0,
    unknownGroupCount: 0,
    contradictoryGroupCount: 0,
  });

  const toolsOnly = report.belts.find((belt) => belt.beltId === "tools-only");
  assert.deepEqual(toolsOnly, {
    beltId: "tools-only",
    status: "no-skills",
    isToolsOnly: true,
    hasUnresolvedEvidence: false,
    wouldRemainIncomplete: false,
    skillCount: 0,
    unresolvedRevisions: [],
    remainingUnresolvedRevisions: [],
    notMemberRevisions: [],
    unknownRevisions: [],
    contradictoryRevisions: [],
  });
  assert.deepEqual(report.incompleteBeltIds, []);
  assert.deepEqual(report.beltsStillIncompleteAfterReview, []);
});

test("reviewing a confirmed non-member revision does not resolve its belt", () => {
  const report = explainCrossBeltCoverage(
    {
      "belt-negative": makeEvidence([
        skillEntry(
          0,
          "negative",
          "example-org/skills",
          "skills/negative",
          COMMIT_A,
          {
            status: "not-member",
            branch: "main",
            tip: TIP_1,
          },
        ),
      ]),
    },
    {
      reviewedRevision: { repository: "example-org/skills", commit: COMMIT_A },
    },
  );

  const belt = report.belts[0];
  const group = report.notMemberGroups[0];
  assert.equal(group.reviewed, true);
  assert.deepEqual(group.beltsStillIncompleteIfReviewed, ["belt-negative"]);
  assert.deepEqual(group.beltsResolvedIfReviewed, []);
  assert.equal(belt.wouldRemainIncomplete, true);
  assert.deepEqual(belt.remainingUnresolvedRevisions, [
    { repository: "example-org/skills", commit: COMMIT_A },
  ]);
  assert.deepEqual(report.beltsStillIncompleteAfterReview, ["belt-negative"]);
});

test("reviewing a contradictory revision does not resolve affected belts", () => {
  const report = explainCrossBeltCoverage(
    {
      "belt-member": makeEvidence([
        skillEntry(
          0,
          "member",
          "example-org/skills",
          "skills/member",
          COMMIT_A,
          {
            status: "member",
            branch: "main",
            tip: TIP_1,
          },
        ),
      ]),
      "belt-negative": makeEvidence([
        skillEntry(
          0,
          "negative",
          "example-org/skills",
          "skills/negative",
          COMMIT_A,
          {
            status: "not-member",
            branch: "main",
            tip: TIP_1,
          },
        ),
      ]),
    },
    {
      reviewedRevision: { repository: "example-org/skills", commit: COMMIT_A },
    },
  );

  const group = report.contradictoryGroups[0];
  assert.equal(group.reviewed, true);
  assert.deepEqual(group.beltsStillIncompleteIfReviewed, [
    "belt-member",
    "belt-negative",
  ]);
  assert.deepEqual(group.beltsResolvedIfReviewed, []);
  assert.deepEqual(
    report.belts.map((belt) => belt.wouldRemainIncomplete),
    [true, true],
  );
  assert.deepEqual(report.beltsStillIncompleteAfterReview, [
    "belt-member",
    "belt-negative",
  ]);
});

test("contradiction between skill and group entries inside one belt is caught", () => {
  const evidence = makeEvidence(
    [
      skillEntry(0, "a", "example-org/repo", "skills/a", COMMIT_A, {
        status: "member",
        branch: "main",
        tip: TIP_1,
      }),
    ],
    "all-members",
  );
  evidence.groups[0].membership = {
    status: "not-member",
    branch: "main",
    tip: TIP_1,
  };

  const report = explainCrossBeltCoverage({ "single-belt": evidence });
  assert.equal(report.summary.completeBeltCount, 0);
  assert.equal(report.summary.contradictoryGroupCount, 1);
  assert.equal(report.contradictoryGroups[0].beltCount, 1);
  assert.deepEqual(report.contradictoryGroups[0].affectedSkillPaths, [
    "skills/a",
  ]);
});

test("malformed membership values fail closed as unknown invalid-response", () => {
  const report = explainCrossBeltCoverage({
    "bad-belt": {
      status: "all-members",
      checkedGroups: 1,
      skills: [
        skillEntry(0, "s", "example-org/repo", "skills/s", COMMIT_A, {
          status: "member",
          branch: "",
          tip: "not-a-sha",
        }),
      ],
      groups: [],
      memberCount: 1,
      notMemberCount: 0,
      unknownCount: 0,
    },
  });

  assert.equal(report.summary.completeBeltCount, 0);
  assert.equal(report.summary.unknownGroupCount, 1);
  assert.deepEqual(report.unknownGroups[0].observations, [
    { status: "unknown", reason: "invalid-response" },
  ]);
});

test("supports Map input with insertion-order-independent output", () => {
  const alpha = makeEvidence([
    skillEntry(0, "a", "example-org/repo", "skills/a", COMMIT_A, {
      status: "unknown",
      reason: "offline",
    }),
  ]);
  const beta = makeEvidence([
    skillEntry(0, "b", "example-org/repo", "skills/b", COMMIT_A, {
      status: "unknown",
      reason: "offline",
    }),
  ]);

  const first = explainCrossBeltCoverage(
    new Map([
      ["beta", beta],
      ["alpha", alpha],
    ]),
  );
  const second = explainCrossBeltCoverage(
    new Map([
      ["alpha", alpha],
      ["beta", beta],
    ]),
  );

  assert.deepEqual(first, second);
});

test("rejects invalid inputs without side effects", () => {
  assert.throws(() => explainCrossBeltCoverage(null), TypeError);
  assert.throws(() => explainCrossBeltCoverage([]), TypeError);
  assert.throws(
    () => explainCrossBeltCoverage({ "  ": makeEvidence([]) }),
    TypeError,
  );
  assert.throws(() => explainCrossBeltCoverage({ bad: null }), TypeError);
  assert.throws(
    () => explainCrossBeltCoverage({ bad: { skills: [], groups: null } }),
    TypeError,
  );
  assert.throws(
    () =>
      explainCrossBeltCoverage(
        {},
        { reviewedRevision: { repository: "invalid", commit: COMMIT_A } },
      ),
    TypeError,
  );
  assert.throws(
    () =>
      explainCrossBeltCoverage(
        {},
        { reviewedRevision: { repository: "org/repo", commit: "short" } },
      ),
    TypeError,
  );
});
