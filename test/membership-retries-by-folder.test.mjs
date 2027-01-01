import test from "node:test";
import assert from "node:assert/strict";
import { collectBeltCommitEvidence } from "../packages/core/src/belt-commit-evidence.ts";
import { summarizeMembershipFolderCoverage } from "../packages/core/src/membership-folder-coverage.ts";
import { extractMembershipRetrySubset } from "../packages/core/src/membership-retry-subset.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const COMMIT_C = "c".repeat(40);
const COMMIT_D = "d".repeat(40);
const TIP_MAIN = "1".repeat(40);
const START = 1_800_000_000_000;

function skill(name, repo, path, commit) {
  return { kind: "skill", name, repo, path, commit };
}

const ITEMS = [
  skill("shared-a", "example-org/alpha", "skills/shared", COMMIT_A),
  skill("shared-a-copy", "example-org/alpha", "skills/shared", COMMIT_A),
  skill("second-path-a", "example-org/alpha", "skills/second", COMMIT_A),
  skill("shared-b", "example-org/alpha", "skills/shared", COMMIT_B),
  skill("undated", "example-org/alpha", "skills/undated", COMMIT_C),
  skill("same-sha-other-repo", "other-org/beta", "skills/other", COMMIT_A),
  skill("confirmed-no", "example-org/alpha", "skills/rejected", COMMIT_D),
];

function resultFor(repository, commit, resolved = false) {
  if (repository === "example-org/alpha" && commit === COMMIT_A && resolved) {
    return { status: "member", branch: "main", tip: TIP_MAIN };
  }
  if (repository === "example-org/alpha" && commit === COMMIT_D) {
    return { status: "not-member", branch: "main", tip: TIP_MAIN };
  }
  if (repository === "example-org/alpha" && commit === COMMIT_C) {
    return { status: "unknown", reason: "offline" };
  }
  if (commit === COMMIT_A) {
    return {
      status: "unknown",
      reason: "rate-limited",
      retryAt: START + 10,
    };
  }
  if (commit === COMMIT_B) {
    return {
      status: "unknown",
      reason: "rate-limited",
      retryAt: START + 20,
    };
  }
  throw new Error(`Unexpected synthetic evidence key: ${repository}@${commit}`);
}

async function evidence(resolved = false) {
  return collectBeltCommitEvidence(ITEMS, async (repository, commit) =>
    resultFor(repository, commit, resolved),
  );
}

function keys(entries) {
  return entries.map(({ repository, commit }) => `${repository}@${commit}`);
}

test("folder coverage and retries agree across shared pins and retry snapshots", async () => {
  const initial = await evidence();
  const initialCoverage = summarizeMembershipFolderCoverage(initial);
  const initialRetries = extractMembershipRetrySubset(initial, START);

  assert.equal(initialCoverage.overallStatus, "has-not-member");
  assert.equal(initialCoverage.folderCount, 5);
  assert.equal(initialCoverage.checkedGroupCount, 5);
  assert.deepEqual(
    initialCoverage.folders.map((folder) => [
      folder.repository,
      folder.path,
      folder.skillCount,
      folder.revisionCount,
      folder.memberCount,
      folder.notMemberCount,
      folder.unknownCount,
      folder.indices,
    ]),
    [
      ["example-org/alpha", "skills/rejected", 1, 1, 0, 1, 0, [6]],
      ["example-org/alpha", "skills/second", 1, 1, 0, 0, 1, [2]],
      ["example-org/alpha", "skills/shared", 3, 2, 0, 0, 3, [0, 1, 3]],
      ["example-org/alpha", "skills/undated", 1, 1, 0, 0, 1, [4]],
      ["other-org/beta", "skills/other", 1, 1, 0, 0, 1, [5]],
    ],
  );
  assert.deepEqual(
    initialRetries.notMembers.map(({ repository, commit, skills }) => [
      repository,
      commit,
      skills.map(({ index }) => index),
    ]),
    [["example-org/alpha", COMMIT_D, [6]]],
  );
  assert.deepEqual(keys(initialRetries.due), []);
  assert.deepEqual(keys(initialRetries.undated), [
    `example-org/alpha@${COMMIT_C}`,
  ]);
  assert.deepEqual(keys(initialRetries.deferred), [
    `example-org/alpha@${COMMIT_A}`,
    `example-org/alpha@${COMMIT_B}`,
    `other-org/beta@${COMMIT_A}`,
  ]);
  assert.deepEqual(
    initialRetries.undated[0].skills.map(({ index }) => index),
    [4],
  );

  const atFirstRetry = extractMembershipRetrySubset(initial, START + 10);
  assert.deepEqual(keys(atFirstRetry.due), [
    `example-org/alpha@${COMMIT_A}`,
    `other-org/beta@${COMMIT_A}`,
  ]);
  assert.deepEqual(
    atFirstRetry.due.map((pin) => pin.skills.map(({ index }) => index)),
    [[0, 1, 2], [5]],
  );
  assert.deepEqual(keys(atFirstRetry.deferred), [
    `example-org/alpha@${COMMIT_B}`,
  ]);
  assert.deepEqual(keys(atFirstRetry.undated), [
    `example-org/alpha@${COMMIT_C}`,
  ]);

  const atSecondRetry = extractMembershipRetrySubset(initial, START + 20);
  assert.deepEqual(keys(atSecondRetry.due), [
    `example-org/alpha@${COMMIT_A}`,
    `example-org/alpha@${COMMIT_B}`,
    `other-org/beta@${COMMIT_A}`,
  ]);
  assert.deepEqual(
    atSecondRetry.due.map((pin) => pin.skills.map(({ index }) => index)),
    [[0, 1, 2], [3], [5]],
  );
  assert.deepEqual(keys(atSecondRetry.undated), [
    `example-org/alpha@${COMMIT_C}`,
  ]);

  // Advancing time alone leaves every unknown result unknown in folder coverage.
  assert.deepEqual(
    summarizeMembershipFolderCoverage(initial).folders.map((folder) => [
      folder.path,
      folder.memberCount,
      folder.unknownCount,
    ]),
    initialCoverage.folders.map((folder) => [
      folder.path,
      folder.memberCount,
      folder.unknownCount,
    ]),
  );

  // A refreshed snapshot changes exactly one repository+commit answer.
  const refreshed = await evidence(true);
  assert.equal(refreshed.memberCount - initial.memberCount, 3);
  assert.equal(refreshed.unknownCount, initial.unknownCount - 3);
  const refreshedCoverage = summarizeMembershipFolderCoverage(refreshed);
  assert.deepEqual(
    refreshedCoverage.folders.map((folder) => [
      folder.repository,
      folder.path,
      folder.skillCount,
      folder.revisionCount,
      folder.memberCount,
      folder.notMemberCount,
      folder.unknownCount,
      folder.indices,
    ]),
    [
      ["example-org/alpha", "skills/rejected", 1, 1, 0, 1, 0, [6]],
      ["example-org/alpha", "skills/second", 1, 1, 1, 0, 0, [2]],
      ["example-org/alpha", "skills/shared", 3, 2, 2, 0, 1, [0, 1, 3]],
      ["example-org/alpha", "skills/undated", 1, 1, 0, 0, 1, [4]],
      ["other-org/beta", "skills/other", 1, 1, 0, 0, 1, [5]],
    ],
  );
  const refreshedRetries = extractMembershipRetrySubset(refreshed, START + 20);
  assert.deepEqual(keys(refreshedRetries.due), [
    `example-org/alpha@${COMMIT_B}`,
    `other-org/beta@${COMMIT_A}`,
  ]);
  assert.deepEqual(
    refreshedRetries.due.map((pin) => pin.skills.map(({ index }) => index)),
    [[3], [5]],
  );
  assert.deepEqual(keys(refreshedRetries.undated), [
    `example-org/alpha@${COMMIT_C}`,
  ]);
  assert.deepEqual(keys(refreshedRetries.notMembers), [
    `example-org/alpha@${COMMIT_D}`,
  ]);
  assert.equal(refreshedCoverage.overallStatus, "has-not-member");
});
