import test from "node:test";
import assert from "node:assert/strict";
import { collectBeltCommitEvidence } from "../packages/core/src/belt-commit-evidence.ts";
import { extractMembershipRetrySubset } from "../packages/core/src/membership-retry-subset.ts";

const SHARED_COMMIT_UPPER = "A".repeat(40);
const SHARED_COMMIT_LOWER = SHARED_COMMIT_UPPER.toLowerCase();
const OTHER_COMMIT = "b".repeat(40);
const DECOY_COMMIT = "c".repeat(40);
const TIP_ALPHA = "1".repeat(40);
const TIP_BETA = "2".repeat(40);
const TIP_GAMMA = "3".repeat(40);
const NOW = 1_700_000_000_000;

function skill(name, repo, path, commit) {
  return { kind: "skill", name, repo, path, commit };
}

function tool(server) {
  return {
    kind: "tool",
    server,
    package: `npm:@example/${server}@1.0.0`,
    tools: [{ name: "ping", fingerprint: `sha256:${"0".repeat(64)}` }],
  };
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("binds every row and retry subset to initial snapshot when items mutate while checks wait", async () => {
  const alphaOne = skill(
    "alpha-one",
    "GitHub.com/Example-Org/Alpha-Repo",
    "skills/alpha-one",
    SHARED_COMMIT_UPPER,
  );
  const alphaTwo = skill(
    "alpha-two",
    "example-org/alpha-repo",
    "skills/alpha-two",
    SHARED_COMMIT_LOWER,
  );
  const betaSameCommit = skill(
    "beta-same-commit",
    "github.com/example-org/beta-repo",
    "skills/beta-same-commit",
    SHARED_COMMIT_LOWER,
  );
  const gammaOther = skill(
    "gamma-other",
    "example-org/gamma-repo",
    "skills/gamma-other",
    OTHER_COMMIT,
  );
  const items = [
    alphaOne,
    tool("helper"),
    alphaTwo,
    betaSameCommit,
    gammaOther,
  ];

  const firstCallStarted = createDeferred();
  const gate = createDeferred();
  const calls = [];

  const check = async (repository, commit) => {
    calls.push([repository, commit]);
    if (calls.length === 1) {
      firstCallStarted.resolve();
      await gate.promise;
    }
    if (repository === "example-org/alpha-repo") {
      return { status: "member", branch: "main", tip: TIP_ALPHA };
    }
    if (repository === "example-org/beta-repo") {
      return { status: "not-member", branch: "main", tip: TIP_BETA };
    }
    if (repository === "example-org/gamma-repo") {
      return { status: "unknown", reason: "rate-limited", retryAt: NOW };
    }
    throw new Error(`unexpected repository: ${repository}`);
  };

  const pending = collectBeltCommitEvidence(items, check);
  await firstCallStarted.promise;

  // Mutate every original skill object and the items array while the check waits.
  alphaOne.kind = "tool";
  alphaOne.name = "mutated-alpha-one";
  alphaOne.repo = "github.com/attacker-org/decoy-one";
  alphaOne.path = "skills/mutated-one";
  alphaOne.commit = DECOY_COMMIT;

  alphaTwo.name = "mutated-alpha-two";
  alphaTwo.repo = "example-org/beta-repo";
  alphaTwo.path = "skills/mutated-two";
  alphaTwo.commit = OTHER_COMMIT;

  betaSameCommit.name = "mutated-beta";
  betaSameCommit.repo = "example-org/alpha-repo";
  betaSameCommit.path = "skills/mutated-beta";
  betaSameCommit.commit = DECOY_COMMIT;

  gammaOther.name = "mutated-gamma";
  gammaOther.repo = "example-org/alpha-repo";
  gammaOther.path = "skills/mutated-gamma";
  gammaOther.commit = SHARED_COMMIT_LOWER;

  items.reverse();

  gate.resolve();
  const evidence = await pending;

  assert.deepEqual(calls, [
    ["example-org/alpha-repo", SHARED_COMMIT_LOWER],
    ["example-org/beta-repo", SHARED_COMMIT_LOWER],
    ["example-org/gamma-repo", OTHER_COMMIT],
  ]);
  assert.equal(evidence.checkedGroups, 3);
  assert.equal(evidence.status, "has-not-member");
  assert.equal(evidence.memberCount, 2);
  assert.equal(evidence.notMemberCount, 1);
  assert.equal(evidence.unknownCount, 1);

  assert.deepEqual(evidence.groups, [
    {
      repository: "example-org/alpha-repo",
      commit: SHARED_COMMIT_LOWER,
      membership: { status: "member", branch: "main", tip: TIP_ALPHA },
      skillCount: 2,
    },
    {
      repository: "example-org/beta-repo",
      commit: SHARED_COMMIT_LOWER,
      membership: { status: "not-member", branch: "main", tip: TIP_BETA },
      skillCount: 1,
    },
    {
      repository: "example-org/gamma-repo",
      commit: OTHER_COMMIT,
      membership: { status: "unknown", reason: "rate-limited", retryAt: NOW },
      skillCount: 1,
    },
  ]);

  assert.deepEqual(evidence.skills, [
    {
      index: 0,
      name: "alpha-one",
      repo: "GitHub.com/Example-Org/Alpha-Repo",
      repository: "example-org/alpha-repo",
      path: "skills/alpha-one",
      commit: SHARED_COMMIT_UPPER,
      fullCommit: SHARED_COMMIT_LOWER,
      membership: { status: "member", branch: "main", tip: TIP_ALPHA },
    },
    {
      index: 2,
      name: "alpha-two",
      repo: "example-org/alpha-repo",
      repository: "example-org/alpha-repo",
      path: "skills/alpha-two",
      commit: SHARED_COMMIT_LOWER,
      fullCommit: SHARED_COMMIT_LOWER,
      membership: { status: "member", branch: "main", tip: TIP_ALPHA },
    },
    {
      index: 3,
      name: "beta-same-commit",
      repo: "github.com/example-org/beta-repo",
      repository: "example-org/beta-repo",
      path: "skills/beta-same-commit",
      commit: SHARED_COMMIT_LOWER,
      fullCommit: SHARED_COMMIT_LOWER,
      membership: { status: "not-member", branch: "main", tip: TIP_BETA },
    },
    {
      index: 4,
      name: "gamma-other",
      repo: "example-org/gamma-repo",
      repository: "example-org/gamma-repo",
      path: "skills/gamma-other",
      commit: OTHER_COMMIT,
      fullCommit: OTHER_COMMIT,
      membership: { status: "unknown", reason: "rate-limited", retryAt: NOW },
    },
  ]);

  const subset = extractMembershipRetrySubset(evidence, NOW);
  assert.deepEqual(subset.notMembers, [
    {
      repository: "example-org/beta-repo",
      commit: SHARED_COMMIT_LOWER,
      membership: { status: "not-member", branch: "main", tip: TIP_BETA },
      skills: [
        {
          index: 3,
          name: "beta-same-commit",
          path: "skills/beta-same-commit",
        },
      ],
    },
  ]);
  assert.deepEqual(subset.due, [
    {
      repository: "example-org/gamma-repo",
      commit: OTHER_COMMIT,
      membership: { status: "unknown", reason: "rate-limited", retryAt: NOW },
      skills: [{ index: 4, name: "gamma-other", path: "skills/gamma-other" }],
    },
  ]);
  assert.deepEqual(subset.undated, []);
  assert.deepEqual(subset.deferred, []);
  assert.deepEqual(
    subset.readyToCheck.map((entry) => [entry.repository, entry.commit]),
    [["example-org/gamma-repo", OTHER_COMMIT]],
  );
});

test("preserves original snapshot when a deferred check throws amid mixed membership", async () => {
  const failingFirst = skill(
    "failing-first",
    "github.com/example-org/flaky-repo",
    "skills/failing-first",
    SHARED_COMMIT_UPPER,
  );
  const failingSibling = skill(
    "failing-sibling",
    "EXAMPLE-ORG/FLAKY-REPO",
    "skills/failing-sibling",
    SHARED_COMMIT_LOWER,
  );
  const sameCommitOtherRepo = skill(
    "other-repo-member",
    "example-org/solid-repo",
    "skills/other-repo-member",
    SHARED_COMMIT_LOWER,
  );
  const items = [
    tool("pre"),
    failingFirst,
    failingSibling,
    sameCommitOtherRepo,
  ];

  const started = createDeferred();
  const gate = createDeferred();
  const calls = [];

  const check = async (repository, commit) => {
    calls.push([repository, commit]);
    if (calls.length === 1) {
      started.resolve();
      await gate.promise;
    }
    if (repository === "example-org/flaky-repo") {
      throw new Error("simulated offline failure");
    }
    return { status: "member", branch: "main", tip: TIP_GAMMA };
  };

  const pending = collectBeltCommitEvidence(items, check);
  await started.promise;

  failingFirst.name = "replaced-first";
  failingFirst.repo = "example-org/solid-repo";
  failingFirst.path = "skills/replaced-first";
  failingFirst.commit = DECOY_COMMIT;

  failingSibling.name = "replaced-sibling";
  failingSibling.repo = "example-org/solid-repo";
  failingSibling.path = "skills/replaced-sibling";
  failingSibling.commit = OTHER_COMMIT;

  sameCommitOtherRepo.name = "replaced-solid";
  sameCommitOtherRepo.repo = "example-org/flaky-repo";
  sameCommitOtherRepo.path = "skills/replaced-solid";
  sameCommitOtherRepo.commit = DECOY_COMMIT;

  gate.resolve();
  const evidence = await pending;

  assert.deepEqual(calls, [
    ["example-org/flaky-repo", SHARED_COMMIT_LOWER],
    ["example-org/solid-repo", SHARED_COMMIT_LOWER],
  ]);
  assert.equal(evidence.checkedGroups, 2);
  assert.equal(evidence.status, "unknown");
  assert.equal(evidence.memberCount, 1);
  assert.equal(evidence.notMemberCount, 0);
  assert.equal(evidence.unknownCount, 2);

  assert.deepEqual(evidence.skills, [
    {
      index: 1,
      name: "failing-first",
      repo: "github.com/example-org/flaky-repo",
      repository: "example-org/flaky-repo",
      path: "skills/failing-first",
      commit: SHARED_COMMIT_UPPER,
      fullCommit: SHARED_COMMIT_LOWER,
      membership: { status: "unknown", reason: "offline" },
    },
    {
      index: 2,
      name: "failing-sibling",
      repo: "EXAMPLE-ORG/FLAKY-REPO",
      repository: "example-org/flaky-repo",
      path: "skills/failing-sibling",
      commit: SHARED_COMMIT_LOWER,
      fullCommit: SHARED_COMMIT_LOWER,
      membership: { status: "unknown", reason: "offline" },
    },
    {
      index: 3,
      name: "other-repo-member",
      repo: "example-org/solid-repo",
      repository: "example-org/solid-repo",
      path: "skills/other-repo-member",
      commit: SHARED_COMMIT_LOWER,
      fullCommit: SHARED_COMMIT_LOWER,
      membership: { status: "member", branch: "main", tip: TIP_GAMMA },
    },
  ]);

  const subset = extractMembershipRetrySubset(evidence, NOW);
  assert.deepEqual(subset.notMembers, []);
  assert.deepEqual(subset.due, []);
  assert.deepEqual(subset.deferred, []);
  assert.deepEqual(subset.undated, [
    {
      repository: "example-org/flaky-repo",
      commit: SHARED_COMMIT_LOWER,
      membership: { status: "unknown", reason: "offline" },
      skills: [
        { index: 1, name: "failing-first", path: "skills/failing-first" },
        { index: 2, name: "failing-sibling", path: "skills/failing-sibling" },
      ],
    },
  ]);
  assert.deepEqual(
    subset.readyToCheck.map((entry) => [entry.repository, entry.commit]),
    [["example-org/flaky-repo", SHARED_COMMIT_LOWER]],
  );
});
