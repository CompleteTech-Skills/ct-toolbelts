import test from "node:test";
import assert from "node:assert/strict";
import { collectBeltCommitEvidence } from "../packages/core/src/belt-commit-evidence.ts";
import {
  explainUnresolvedMembership,
  formatUnresolvedMembershipReport,
} from "../packages/core/src/membership-unresolved-reasons.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const COMMIT_C = "c".repeat(40);
const COMMIT_D = "d".repeat(40);
const COMMIT_E = "e".repeat(40);
const COMMIT_F = "f".repeat(40);
const TIP_MAIN = "1".repeat(40);
const TIP_TRUNK = "2".repeat(40);
const RETRY_AT = 1_700_000_060_000;

function skill(name, repo, path, commit) {
  return { kind: "skill", name, repo, path, commit };
}

test("one repository with several pins separates each unresolved reason and leaves non-members separate", async () => {
  const items = [
    skill("pin-moved", "example-org/skills", "skills/moved", COMMIT_A),
    skill("pin-missing", "example-org/skills", "skills/missing", COMMIT_B),
    skill("pin-offline", "example-org/skills", "skills/offline", COMMIT_C),
    skill("pin-rate", "example-org/skills", "skills/rate", COMMIT_D),
    skill("pin-invalid", "example-org/skills", "skills/invalid", COMMIT_E),
    skill("pin-fork", "example-org/skills", "skills/fork", COMMIT_F),
  ];

  const evidence = await collectBeltCommitEvidence(
    items,
    async (_repository, commit) => {
      if (commit === COMMIT_A) return { status: "unknown", reason: "moved" };
      if (commit === COMMIT_B)
        return { status: "unknown", reason: "not-found" };
      if (commit === COMMIT_C) return { status: "unknown", reason: "offline" };
      if (commit === COMMIT_D) {
        return {
          status: "unknown",
          reason: "rate-limited",
          retryAt: RETRY_AT,
        };
      }
      if (commit === COMMIT_E) {
        return { status: "unknown", reason: "invalid-response" };
      }
      return { status: "not-member", branch: "main", tip: TIP_MAIN };
    },
  );

  assert.equal(evidence.status, "has-not-member");
  const snapshotBefore = structuredClone(evidence);

  const explanation = explainUnresolvedMembership(evidence);

  // Original evidence object is not mutated and overall verdict stays intact.
  assert.deepEqual(evidence, snapshotBefore);
  assert.equal(explanation.overallStatus, "has-not-member");
  assert.equal(explanation.memberCount, 0);
  assert.equal(explanation.notMemberCount, 1);
  assert.equal(explanation.unknownCount, 5);
  assert.equal(explanation.unresolvedPairCount, 5);

  assert.deepEqual(
    explanation.groups.map((g) => g.reason),
    ["moved", "not-found", "offline", "rate-limited", "invalid-response"],
  );
  assert.deepEqual(explanation.groups[0].entries, [
    {
      repository: "example-org/skills",
      fullCommit: COMMIT_A,
      skills: [{ index: 0, name: "pin-moved", path: "skills/moved" }],
    },
  ]);
  assert.deepEqual(explanation.groups[1].entries, [
    {
      repository: "example-org/skills",
      fullCommit: COMMIT_B,
      skills: [{ index: 1, name: "pin-missing", path: "skills/missing" }],
    },
  ]);
  assert.deepEqual(explanation.groups[2].entries, [
    {
      repository: "example-org/skills",
      fullCommit: COMMIT_C,
      skills: [{ index: 2, name: "pin-offline", path: "skills/offline" }],
    },
  ]);
  assert.deepEqual(explanation.groups[3].entries, [
    {
      repository: "example-org/skills",
      fullCommit: COMMIT_D,
      retryAt: RETRY_AT,
      skills: [{ index: 3, name: "pin-rate", path: "skills/rate" }],
    },
  ]);
  assert.deepEqual(explanation.groups[4].entries, [
    {
      repository: "example-org/skills",
      fullCommit: COMMIT_E,
      skills: [{ index: 4, name: "pin-invalid", path: "skills/invalid" }],
    },
  ]);

  // Confirmed non-members are strictly separate from unknown groups.
  assert.deepEqual(explanation.notMembers, [
    {
      repository: "example-org/skills",
      fullCommit: COMMIT_F,
      branch: "main",
      tip: TIP_MAIN,
      skills: [{ index: 5, name: "pin-fork", path: "skills/fork" }],
    },
  ]);
});

test("shared pins in different folders and repeated skill names stay deduplicated per pair in belt order", async () => {
  const items = [
    skill("lint", "github.com/Example-Org/Skills", "skills/lint-a", COMMIT_A),
    skill("ok", "other-org/ok-repo", "skills/ok", COMMIT_B),
    skill(
      "lint",
      "example-org/skills",
      "skills/lint-b",
      COMMIT_A.toUpperCase(),
    ),
    skill("check", "example-org/skills", "skills/check", COMMIT_A),
  ];

  const evidence = await collectBeltCommitEvidence(
    items,
    async (repository) => {
      if (repository === "example-org/skills") {
        return { status: "unknown", reason: "rate-limited", retryAt: RETRY_AT };
      }
      return { status: "member", branch: "main", tip: TIP_MAIN };
    },
  );

  // Also test that out-of-order evidence.skills arrays still report in belt order.
  const reordered = {
    ...evidence,
    skills: [
      evidence.skills[3],
      evidence.skills[1],
      evidence.skills[2],
      evidence.skills[0],
    ],
  };

  const explanation = explainUnresolvedMembership(reordered);

  assert.equal(explanation.overallStatus, "unknown");
  assert.equal(explanation.memberCount, 1);
  assert.equal(explanation.notMemberCount, 0);
  assert.equal(explanation.unknownCount, 3);
  assert.equal(explanation.unresolvedPairCount, 1);
  assert.equal(explanation.groups.length, 1);
  assert.equal(explanation.groups[0].reason, "rate-limited");
  assert.equal(explanation.groups[0].entryCount, 1);
  assert.equal(explanation.groups[0].skillCount, 3);
  assert.deepEqual(explanation.groups[0].entries, [
    {
      repository: "example-org/skills",
      fullCommit: COMMIT_A,
      retryAt: RETRY_AT,
      skills: [
        { index: 0, name: "lint", path: "skills/lint-a" },
        { index: 2, name: "lint", path: "skills/lint-b" },
        { index: 3, name: "check", path: "skills/check" },
      ],
    },
  ]);

  const report = formatUnresolvedMembershipReport(explanation);
  assert.match(report, /Overall verdict: unknown/);
  assert.match(
    report,
    /Rate limit \(rate-limited\): 1 pair\(s\), 3 skill\(s\)/,
  );
  assert.match(
    report,
    new RegExp(
      `example-org/skills@${COMMIT_A} \\(retry at ${new Date(RETRY_AT).toISOString()}\\)`,
    ),
  );
  assert.match(
    report,
    /lint \(skills\/lint-a\)[\s\S]*lint \(skills\/lint-b\)[\s\S]*check \(skills\/check\)/,
  );
});

test("mixed failures across repositories never merge distinct pairs with the same commit SHA", async () => {
  const items = [
    skill("alpha", "org-one/skills", "skills/alpha", COMMIT_A),
    skill("beta", "org-two/skills", "skills/beta", COMMIT_A),
    skill("gamma", "org-three/skills", "skills/gamma", COMMIT_B),
    skill("delta", "org-four/skills", "skills/delta", COMMIT_B),
  ];

  const evidence = await collectBeltCommitEvidence(
    items,
    async (repository) => {
      if (repository === "org-one/skills") {
        return { status: "unknown", reason: "offline" };
      }
      if (repository === "org-two/skills") {
        return { status: "unknown", reason: "offline" };
      }
      if (repository === "org-three/skills") {
        return { status: "unknown", reason: "not-found" };
      }
      return { status: "not-member", branch: "trunk", tip: TIP_TRUNK };
    },
  );

  const explanation = explainUnresolvedMembership(evidence);
  assert.equal(explanation.overallStatus, "has-not-member");
  assert.equal(explanation.unresolvedPairCount, 3);
  assert.equal(explanation.groups.length, 2);

  const notFound = explanation.groups.find((g) => g.reason === "not-found");
  const offline = explanation.groups.find((g) => g.reason === "offline");
  assert.ok(notFound);
  assert.ok(offline);
  assert.equal(offline.entryCount, 2);
  assert.deepEqual(
    offline.entries.map((e) => [e.repository, e.fullCommit]),
    [
      ["org-one/skills", COMMIT_A],
      ["org-two/skills", COMMIT_A],
    ],
  );
  assert.equal(explanation.notMembers.length, 1);
  assert.equal(explanation.notMembers[0].branch, "trunk");
  assert.equal(explanation.notMembers[0].tip, TIP_TRUNK);

  const report = formatUnresolvedMembershipReport(explanation);
  assert.match(report, /Confirmed non-members \(separate from unknowns\):/);
  assert.match(report, new RegExp(`org-four/skills@${COMMIT_B}`));
});

test("second snapshot where only some checks resolve updates unknowns while keeping remaining failures and verdict", async () => {
  const items = [
    skill("first", "org-one/skills", "skills/first", COMMIT_A),
    skill("second", "org-two/skills", "skills/second", COMMIT_B),
    skill("third", "org-three/skills", "skills/third", COMMIT_C),
  ];

  const firstSnapshot = await collectBeltCommitEvidence(
    items,
    async (repository) => {
      if (repository === "org-one/skills") {
        return { status: "unknown", reason: "offline" };
      }
      if (repository === "org-two/skills") {
        return { status: "unknown", reason: "rate-limited", retryAt: RETRY_AT };
      }
      return { status: "unknown", reason: "moved" };
    },
  );

  const firstExplanation = explainUnresolvedMembership(firstSnapshot);
  assert.equal(firstExplanation.overallStatus, "unknown");
  assert.equal(firstExplanation.memberCount, 0);
  assert.equal(firstExplanation.unknownCount, 3);
  assert.equal(firstExplanation.groups.length, 3);

  // Second snapshot: first resolves as member, second becomes confirmed non-member,
  // third remains moved with no change.
  const secondSnapshot = await collectBeltCommitEvidence(
    items,
    async (repository) => {
      if (repository === "org-one/skills") {
        return { status: "member", branch: "main", tip: TIP_MAIN };
      }
      if (repository === "org-two/skills") {
        return { status: "not-member", branch: "main", tip: TIP_MAIN };
      }
      return { status: "unknown", reason: "moved" };
    },
  );

  const secondExplanation = explainUnresolvedMembership(secondSnapshot);
  assert.equal(secondExplanation.overallStatus, "has-not-member");
  assert.equal(secondExplanation.memberCount, 1);
  assert.equal(secondExplanation.notMemberCount, 1);
  assert.equal(secondExplanation.unknownCount, 1);
  assert.equal(secondExplanation.unresolvedPairCount, 1);
  assert.deepEqual(
    secondExplanation.groups.map((g) => g.reason),
    ["moved"],
  );
  assert.equal(
    secondExplanation.groups[0].entries[0].repository,
    "org-three/skills",
  );
  assert.equal(secondExplanation.notMembers.length, 1);
  assert.equal(secondExplanation.notMembers[0].repository, "org-two/skills");
});

test("all-members and no-skills snapshots report zero unresolved checks without changing verdict", async () => {
  const noSkills = await collectBeltCommitEvidence([], async () => {
    throw new Error("should not be called");
  });
  const noSkillsExplanation = explainUnresolvedMembership(noSkills);
  assert.deepEqual(noSkillsExplanation, {
    overallStatus: "no-skills",
    memberCount: 0,
    notMemberCount: 0,
    unknownCount: 0,
    unresolvedPairCount: 0,
    groups: [],
    notMembers: [],
  });
  assert.match(
    formatUnresolvedMembershipReport(noSkillsExplanation),
    /Overall verdict: no-skills\nCounts: 0 member, 0 confirmed non-member, 0 unknown \(0 unresolved pairs\)\nUnresolved checks: none/,
  );

  const allMembers = await collectBeltCommitEvidence(
    [skill("ok", "org-one/skills", "skills/ok", COMMIT_A)],
    async () => ({ status: "member", branch: "main", tip: TIP_MAIN }),
  );
  const allMembersExplanation = explainUnresolvedMembership(allMembers);
  assert.equal(allMembersExplanation.overallStatus, "all-members");
  assert.equal(allMembersExplanation.memberCount, 1);
  assert.equal(allMembersExplanation.unknownCount, 0);
  assert.equal(allMembersExplanation.groups.length, 0);
  assert.equal(allMembersExplanation.notMembers.length, 0);
});

test("malformed membership entries fail closed as invalid-response and invalid input throws TypeError", () => {
  const malformedEvidence = {
    status: "unknown",
    checkedGroups: 1,
    groups: [],
    memberCount: 0,
    notMemberCount: 0,
    unknownCount: 1,
    skills: [
      {
        index: 0,
        name: "bad",
        repo: "org-one/skills",
        repository: "org-one/skills",
        path: "skills/bad",
        commit: COMMIT_A,
        fullCommit: COMMIT_A,
        membership: { status: "unknown", reason: "unexpected-reason" },
      },
      {
        index: 1,
        name: "incomplete-member",
        repo: "org-two/skills",
        repository: "org-two/skills",
        path: "skills/incomplete",
        commit: COMMIT_B,
        fullCommit: COMMIT_B,
        membership: { status: "member" },
      },
    ],
  };

  const explanation = explainUnresolvedMembership(malformedEvidence);
  assert.equal(explanation.overallStatus, "unknown");
  assert.equal(explanation.memberCount, 0);
  assert.equal(explanation.unknownCount, 2);
  assert.deepEqual(
    explanation.groups.map((g) => g.reason),
    ["invalid-response"],
  );
  assert.equal(explanation.groups[0].entryCount, 2);

  assert.throws(() => explainUnresolvedMembership(null), TypeError);
  assert.throws(
    () => explainUnresolvedMembership({ status: "bogus", skills: [] }),
    TypeError,
  );
  assert.throws(
    () => explainUnresolvedMembership({ status: "unknown", skills: "no" }),
    TypeError,
  );
});
