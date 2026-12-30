import assert from "node:assert/strict";
import test from "node:test";
import { collectBeltCommitEvidence } from "../packages/core/src/belt-commit-evidence.ts";
import { groupMembershipTipConsistency } from "../packages/core/src/membership-tip-consistency.ts";

const A = "a".repeat(40);
const B = "b".repeat(40);
const C = "c".repeat(40);
const REPO = "example/project";

function skill(name, path, commit, repo = REPO) {
  return { kind: "skill", name, path, commit, repo };
}

test("separates observations when the default branch advances between comparisons", async () => {
  const items = [
    skill("first", "skills/first", A),
    skill("second", "skills/second", B),
  ];
  const evidence = await collectBeltCommitEvidence(
    items,
    async (_repo, commit) =>
      commit === A
        ? { status: "member", branch: "main", tip: B }
        : { status: "member", branch: "main", tip: C },
  );

  const report = groupMembershipTipConsistency(evidence);
  assert.equal(report.repositories.length, 1);
  assert.equal(report.repositories[0].knownTipsDiffer, true);
  assert.deepEqual(report.repositories[0].observations, [
    {
      branch: "main",
      tip: B,
      results: [{ status: "member", pin: A, folder: "skills/first" }],
    },
    {
      branch: "main",
      tip: C,
      results: [{ status: "member", pin: B, folder: "skills/second" }],
    },
  ]);
  assert.match(report.repositories[0].note, /different default branch tips/i);
});

test("groups equal tips together even when observed on different branches", async () => {
  const evidence = await collectBeltCommitEvidence(
    [skill("one", "one", A), skill("two", "two", B)],
    async (_repo, commit) => ({
      status: commit === A ? "member" : "not-member",
      branch: commit === A ? "main" : "stable",
      tip: C,
    }),
  );

  const report = groupMembershipTipConsistency(evidence);
  const repository = report.repositories[0];
  assert.equal(repository.knownTipsDiffer, false);
  assert.equal(repository.observations.length, 2);
  assert.ok(repository.observations.every((entry) => entry.tip === C));
  assert.equal(repository.observations[0].results[0].status, "member");
  assert.equal(repository.observations[1].results[0].status, "not-member");
});

test("retains fork-only nonmembership verdict and duplicate pins with every folder", async () => {
  const evidence = await collectBeltCommitEvidence(
    [skill("fork", "skills/fork", A), skill("copy", "skills/copy", A)],
    async () => ({ status: "not-member", branch: "main", tip: B }),
  );

  const observation =
    groupMembershipTipConsistency(evidence).repositories[0].observations[0];
  assert.deepEqual(observation.results, [
    { status: "not-member", pin: A, folder: "skills/fork" },
    { status: "not-member", pin: A, folder: "skills/copy" },
  ]);
});

test("keeps offline unknown results and reasons separate from branch observations", async () => {
  const evidence = await collectBeltCommitEvidence(
    [
      skill("online", "skills/online", A),
      skill("offline", "skills/offline", B),
    ],
    async (_repo, commit) =>
      commit === A
        ? { status: "member", branch: "main", tip: C }
        : { status: "unknown", reason: "offline" },
  );

  const repository = groupMembershipTipConsistency(evidence).repositories[0];
  assert.equal(repository.knownTipsDiffer, false);
  assert.deepEqual(repository.unknown, [
    { reason: "offline", pin: B, folder: "skills/offline" },
  ]);
  assert.equal(repository.observations.length, 1);
});
