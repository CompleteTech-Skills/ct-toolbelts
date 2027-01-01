import test from "node:test";
import assert from "node:assert/strict";
import { collectBeltCommitEvidence } from "../packages/core/src/belt-commit-evidence.ts";
import {
  explainUnresolvedMembership,
  formatUnresolvedMembershipReport,
} from "../packages/core/src/membership-unresolved-reasons.ts";
import { extractMembershipRetrySubset } from "../packages/core/src/membership-retry-subset.ts";

const COMMIT_SHARED = "a".repeat(40);
const COMMIT_OTHER = "b".repeat(40);
const TIP = "1".repeat(40);
const RETRY_AT = 1_700_000_000_000;

function skill(name, repo, path, commit) {
  return { kind: "skill", name, repo, path, commit };
}

function membershipFor(evidence, repository, commit) {
  return evidence.skills.find(
    (entry) => entry.repository === repository && entry.fullCommit === commit,
  ).membership;
}

function reports(evidence) {
  const explanation = explainUnresolvedMembership(evidence);
  return { explanation, report: formatUnresolvedMembershipReport(explanation) };
}

test("reason migration keeps shared folders together and matches each retry selection", async () => {
  const items = [
    skill("shared-one", "example-org/skills", "skills/one", COMMIT_SHARED),
    skill("other-revision", "example-org/skills", "skills/other", COMMIT_OTHER),
    skill("shared-two", "example-org/skills", "skills/two", COMMIT_SHARED),
    skill(
      "same-sha-other-repo",
      "another-org/skills",
      "skills/other-repo",
      COMMIT_SHARED,
    ),
  ];
  const fixture = new Map([
    [
      "example-org/skills@" + COMMIT_SHARED,
      { status: "unknown", reason: "offline" },
    ],
    [
      "example-org/skills@" + COMMIT_OTHER,
      { status: "unknown", reason: "not-found" },
    ],
    [
      "another-org/skills@" + COMMIT_SHARED,
      { status: "unknown", reason: "offline" },
    ],
  ]);
  const calls = [];
  const fixtureCheck = async (repository, commit) => {
    calls.push(`${repository}@${commit}`);
    return structuredClone(fixture.get(`${repository}@${commit}`));
  };

  let evidence = await collectBeltCommitEvidence(items, fixtureCheck);
  const initial = reports(evidence);
  assert.equal(initial.explanation.overallStatus, "unknown");
  assert.equal(initial.explanation.unknownCount, 4);
  assert.equal(initial.explanation.unresolvedPairCount, 3);
  assert.deepEqual(
    initial.explanation.groups.flatMap((group) =>
      group.entries.map((entry) => [
        group.reason,
        entry.repository,
        entry.fullCommit,
        entry.skills.map((item) => item.path),
      ]),
    ),
    [
      ["not-found", "example-org/skills", COMMIT_OTHER, ["skills/other"]],
      [
        "offline",
        "example-org/skills",
        COMMIT_SHARED,
        ["skills/one", "skills/two"],
      ],
      ["offline", "another-org/skills", COMMIT_SHARED, ["skills/other-repo"]],
    ],
  );
  assert.deepEqual(calls, [
    `example-org/skills@${COMMIT_SHARED}`,
    `example-org/skills@${COMMIT_OTHER}`,
    `another-org/skills@${COMMIT_SHARED}`,
  ]);

  // First retry: one reason changes, one pair is confirmed off the default branch,
  // and the remaining repository/commit pair resolves. The shared folders stay one pair.
  fixture.set(`example-org/skills@${COMMIT_SHARED}`, {
    status: "unknown",
    reason: "rate-limited",
    retryAt: RETRY_AT,
  });
  fixture.set(`example-org/skills@${COMMIT_OTHER}`, {
    status: "not-member",
    branch: "main",
    tip: TIP,
  });
  fixture.set(`another-org/skills@${COMMIT_SHARED}`, {
    status: "member",
    branch: "main",
    tip: TIP,
  });

  const firstSelection = extractMembershipRetrySubset(evidence, RETRY_AT - 1);
  assert.deepEqual(
    firstSelection.readyToCheck.map(
      (entry) => `${entry.repository}@${entry.commit}`,
    ),
    [
      `example-org/skills@${COMMIT_SHARED}`,
      `example-org/skills@${COMMIT_OTHER}`,
      `another-org/skills@${COMMIT_SHARED}`,
    ],
  );
  const selectedFirst = new Set(
    firstSelection.readyToCheck.map(
      (entry) => `${entry.repository}@${entry.commit}`,
    ),
  );
  const firstCallsStart = calls.length;
  evidence = await collectBeltCommitEvidence(
    items,
    async (repository, commit) => {
      const key = `${repository}@${commit}`;
      return selectedFirst.has(key)
        ? fixtureCheck(repository, commit)
        : membershipFor(evidence, repository, commit);
    },
  );
  assert.deepEqual(calls.slice(firstCallsStart), [
    `example-org/skills@${COMMIT_SHARED}`,
    `example-org/skills@${COMMIT_OTHER}`,
    `another-org/skills@${COMMIT_SHARED}`,
  ]);

  const afterFirst = reports(evidence);
  assert.equal(afterFirst.explanation.overallStatus, "has-not-member");
  assert.equal(afterFirst.explanation.unknownCount, 2);
  assert.equal(afterFirst.explanation.notMemberCount, 1);
  assert.equal(afterFirst.explanation.unresolvedPairCount, 1);
  assert.deepEqual(afterFirst.explanation.groups[0].entries, [
    {
      repository: "example-org/skills",
      fullCommit: COMMIT_SHARED,
      retryAt: RETRY_AT,
      skills: [
        { index: 0, name: "shared-one", path: "skills/one" },
        { index: 2, name: "shared-two", path: "skills/two" },
      ],
    },
  ]);
  assert.equal(afterFirst.explanation.notMembers.length, 1);
  assert.equal(
    afterFirst.explanation.notMembers[0].repository,
    "example-org/skills",
  );
  assert.equal(afterFirst.explanation.notMembers[0].fullCommit, COMMIT_OTHER);
  assert.match(
    afterFirst.report,
    /Rate limit \(rate-limited\): 1 pair\(s\), 2 skill\(s\)/,
  );
  assert.match(
    afterFirst.report,
    /Confirmed non-members \(separate from unknowns\):/,
  );
  assert.doesNotMatch(afterFirst.report, /same-sha-other-repo/);
  assert.deepEqual(
    membershipFor(evidence, "another-org/skills", COMMIT_SHARED),
    { status: "member", branch: "main", tip: TIP },
  );

  const afterFirstSnapshot = structuredClone(evidence);
  const dueSelection = extractMembershipRetrySubset(evidence, RETRY_AT);
  assert.deepEqual(
    dueSelection.due.map((entry) => [entry.repository, entry.commit]),
    [["example-org/skills", COMMIT_SHARED]],
  );
  assert.deepEqual(dueSelection.readyToCheck[0].skills, [
    { index: 0, name: "shared-one", path: "skills/one" },
    { index: 2, name: "shared-two", path: "skills/two" },
  ]);

  fixture.set(`example-org/skills@${COMMIT_SHARED}`, {
    status: "member",
    branch: "main",
    tip: TIP,
  });
  const selectedDue = new Set(
    dueSelection.readyToCheck.map(
      (entry) => `${entry.repository}@${entry.commit}`,
    ),
  );
  const dueCallsStart = calls.length;
  evidence = await collectBeltCommitEvidence(
    items,
    async (repository, commit) => {
      const key = `${repository}@${commit}`;
      return selectedDue.has(key)
        ? fixtureCheck(repository, commit)
        : membershipFor(evidence, repository, commit);
    },
  );
  assert.deepEqual(calls.slice(dueCallsStart), [
    `example-org/skills@${COMMIT_SHARED}`,
  ]);

  const final = reports(evidence);
  assert.equal(final.explanation.overallStatus, "has-not-member");
  assert.equal(final.explanation.memberCount, 3);
  assert.equal(final.explanation.notMemberCount, 1);
  assert.equal(final.explanation.unknownCount, 0);
  assert.equal(final.explanation.unresolvedPairCount, 0);
  assert.deepEqual(final.explanation.groups, []);
  assert.equal(final.explanation.notMembers.length, 1);
  assert.match(final.report, /Unresolved checks: none/);
  assert.match(
    final.report,
    /Confirmed non-members \(separate from unknowns\):/,
  );

  // Formatting and later retries never rewrite earlier evidence or reports.
  assert.deepEqual(reports(afterFirstSnapshot), afterFirst);
  assert.ok(
    initial.explanation.groups.some((group) => group.reason === "offline"),
  );
  assert.match(initial.report, /Offline response \(offline\)/);
  assert.match(afterFirst.report, /Rate limit \(rate-limited\)/);
  assert.doesNotMatch(final.report, /Unresolved checks:\n-/);
});
