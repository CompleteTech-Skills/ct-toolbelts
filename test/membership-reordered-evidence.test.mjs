import test from "node:test";
import assert from "node:assert/strict";
import { collectBeltCommitEvidence } from "../packages/core/src/belt-commit-evidence.ts";
import { isTrustedCommit } from "../packages/core/src/commit-membership.ts";

const REPO_SHARED = "example-org/shared-skills";
const REPO_REMOVED = "example-org/removed-skills";
const REPO_REPLACEMENT = "example-org/replacement-skills";
const REPO_OTHER = "example-org/other-skills";

const COMMIT_SHARED = "a".repeat(40);
const COMMIT_REMOVED = "b".repeat(40);
const COMMIT_REPLACEMENT = "c".repeat(40);
const COMMIT_OTHER = "d".repeat(40);

const TIP_SHARED = "1".repeat(40);
const TIP_REMOVED = "2".repeat(40);
const TIP_REPLACEMENT = "3".repeat(40);
const TIP_OTHER = "4".repeat(40);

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

function normalizeRepository(repo) {
  return repo.replace(/^github\.com\//i, "").toLowerCase();
}

function snapshotBelt(items) {
  return items.map((item) => ({ ...item }));
}

function expectedSkillsFromSnapshot(snapshot, membershipByKey) {
  const rows = [];
  for (let index = 0; index < snapshot.length; index++) {
    const item = snapshot[index];
    if (item.kind !== "skill") continue;
    const repository = normalizeRepository(item.repo);
    const fullCommit = item.commit.toLowerCase();
    const key = `${repository}@${fullCommit}`;
    const membership = membershipByKey.get(key);
    assert.ok(membership, `Missing expected membership for ${key}`);
    rows.push({
      index,
      name: item.name,
      repo: item.repo,
      repository,
      path: item.path,
      commit: item.commit,
      fullCommit,
      membership,
      trusted: isTrustedCommit(membership),
    });
  }
  return rows;
}

function summarizeSkills(evidence) {
  return evidence.skills.map((entry) => ({
    index: entry.index,
    name: entry.name,
    repo: entry.repo,
    repository: entry.repository,
    path: entry.path,
    commit: entry.commit,
    fullCommit: entry.fullCommit,
    membership: entry.membership,
    trusted: isTrustedCommit(entry.membership),
  }));
}

function createDeferredController() {
  const pending = [];
  const allCalls = [];
  const waiters = [];

  function notifyWaiters() {
    while (waiters.length > 0) {
      const waiter = waiters[0];
      if (allCalls.length < waiter.count) break;
      waiters.shift();
      waiter.resolve();
    }
  }

  function check(repository, commit) {
    return new Promise((resolve, reject) => {
      const entry = {
        index: allCalls.length,
        repository,
        commit,
        key: `${repository}@${commit}`,
        settled: false,
        resolve(value) {
          assert.equal(entry.settled, false, `Already settled ${entry.key}`);
          entry.settled = true;
          const pos = pending.indexOf(entry);
          if (pos !== -1) pending.splice(pos, 1);
          resolve(value);
        },
        reject(error) {
          assert.equal(entry.settled, false, `Already settled ${entry.key}`);
          entry.settled = true;
          const pos = pending.indexOf(entry);
          if (pos !== -1) pending.splice(pos, 1);
          reject(error);
        },
      };
      allCalls.push(entry);
      pending.push(entry);
      notifyWaiters();
    });
  }

  function waitForCalls(count) {
    if (allCalls.length >= count) return Promise.resolve();
    return new Promise((resolve) => {
      waiters.push({ count, resolve });
    });
  }

  function takePending(repository, commit) {
    const key = `${repository}@${commit}`;
    const entry = pending.find((item) => item.key === key);
    assert.ok(entry, `No pending deferred call for ${key}`);
    return entry;
  }

  return { check, allCalls, pending, waitForCalls, takePending };
}

test("reordering and replacing rows during a paused review preserves snapshot attribution when reviews finish out of order", async () => {
  const retryAt = 1_700_000_045_000;
  const controller = createDeferredController();

  // Original belt before the editor mutates it.
  const belt = [
    tool("lint"),
    skill(
      "shared-one",
      `github.com/${REPO_SHARED}`,
      "skills/shared-one",
      COMMIT_SHARED,
    ),
    skill(
      "removed-row",
      `github.com/${REPO_REMOVED}`,
      "skills/removed",
      COMMIT_REMOVED,
    ),
    skill(
      "shared-two",
      "GITHUB.COM/Example-Org/Shared-Skills",
      "skills/shared-two",
      COMMIT_SHARED.toUpperCase(),
    ),
    skill("other-row", REPO_OTHER, "skills/other", COMMIT_OTHER),
    tool("format"),
  ];
  const firstSnapshot = snapshotBelt(belt);

  // Start the first review; it pauses on the first group (REPO_SHARED).
  const firstReviewPromise = collectBeltCommitEvidence(belt, controller.check);
  await controller.waitForCalls(1);
  assert.equal(controller.pending.length, 1);
  assert.deepEqual(
    controller.allCalls.map((call) => [call.repository, call.commit]),
    [[REPO_SHARED, COMMIT_SHARED]],
  );

  // While the first review is paused, the editor reorders tool and skill rows
  // in place and replaces the removed row with a different repository.
  const replacementRow = skill(
    "replacement-row",
    `github.com/${REPO_REPLACEMENT}`,
    "skills/replacement",
    COMMIT_REPLACEMENT,
  );
  const movedSharedTwo = belt[3];
  const movedOther = belt[4];
  const movedSharedOne = belt[1];
  const movedFormat = belt[5];
  const movedLint = belt[0];
  belt.splice(
    0,
    belt.length,
    replacementRow,
    movedFormat,
    movedOther,
    movedSharedTwo,
    movedLint,
    movedSharedOne,
  );
  const secondSnapshot = snapshotBelt(belt);

  // Start the second review of the edited belt while the first is still paused.
  const secondReviewPromise = collectBeltCommitEvidence(belt, controller.check);
  await controller.waitForCalls(2);
  assert.equal(controller.pending.length, 2);
  assert.equal(
    controller.allCalls[1].key,
    `${REPO_REPLACEMENT}@${COMMIT_REPLACEMENT}`,
  );

  // Complete the second review's independent groups BEFORE the first review's
  // very first group finishes.
  const secondReplacement = controller.takePending(
    REPO_REPLACEMENT,
    COMMIT_REPLACEMENT,
  );
  secondReplacement.resolve({
    status: "member",
    branch: "main",
    tip: TIP_REPLACEMENT.toUpperCase(),
  });

  await controller.waitForCalls(3);
  const secondOther = controller.takePending(REPO_OTHER, COMMIT_OTHER);
  secondOther.resolve({
    status: "unknown",
    reason: "rate-limited",
    retryAt,
  });

  await controller.waitForCalls(4);
  const secondShared = controller.pending
    .filter((entry) => entry.key === `${REPO_SHARED}@${COMMIT_SHARED}`)
    .at(-1);
  assert.ok(secondShared, "Expected second review's shared group call");
  secondShared.resolve({
    status: "member",
    branch: "main",
    tip: TIP_SHARED,
  });

  const secondEvidence = await secondReviewPromise;

  // First review is still waiting on its initial REPO_SHARED call.
  assert.equal(controller.pending.length, 1);
  assert.equal(controller.pending[0], controller.allCalls[0]);

  // Now complete the first review's groups with different outcomes, including
  // a confirmed nonmember on the removed row and an unknown on the shared group.
  const firstShared = controller.pending[0];
  firstShared.resolve({ status: "unknown", reason: "offline" });

  await controller.waitForCalls(5);
  const firstRemoved = controller.takePending(REPO_REMOVED, COMMIT_REMOVED);
  firstRemoved.resolve({
    status: "not-member",
    branch: "trunk",
    tip: TIP_REMOVED,
  });

  await controller.waitForCalls(6);
  const firstOther = controller.takePending(REPO_OTHER, COMMIT_OTHER);
  firstOther.resolve({
    status: "member",
    branch: "main",
    tip: TIP_OTHER,
  });

  const firstEvidence = await firstReviewPromise;
  assert.equal(controller.pending.length, 0);

  // Verify the first review matches the original snapshot.
  const firstExpectedMemberships = new Map([
    [
      `${REPO_SHARED}@${COMMIT_SHARED}`,
      { status: "unknown", reason: "offline" },
    ],
    [
      `${REPO_REMOVED}@${COMMIT_REMOVED}`,
      { status: "not-member", branch: "trunk", tip: TIP_REMOVED },
    ],
    [
      `${REPO_OTHER}@${COMMIT_OTHER}`,
      { status: "member", branch: "main", tip: TIP_OTHER },
    ],
  ]);

  assert.equal(firstEvidence.status, "has-not-member");
  assert.equal(firstEvidence.checkedGroups, 3);
  assert.equal(firstEvidence.memberCount, 1);
  assert.equal(firstEvidence.notMemberCount, 1);
  assert.equal(firstEvidence.unknownCount, 2);
  assert.deepEqual(
    summarizeSkills(firstEvidence),
    expectedSkillsFromSnapshot(firstSnapshot, firstExpectedMemberships),
  );
  assert.deepEqual(firstEvidence.groups, [
    {
      repository: REPO_SHARED,
      commit: COMMIT_SHARED,
      membership: { status: "unknown", reason: "offline" },
      skillCount: 2,
    },
    {
      repository: REPO_REMOVED,
      commit: COMMIT_REMOVED,
      membership: { status: "not-member", branch: "trunk", tip: TIP_REMOVED },
      skillCount: 1,
    },
    {
      repository: REPO_OTHER,
      commit: COMMIT_OTHER,
      membership: { status: "member", branch: "main", tip: TIP_OTHER },
      skillCount: 1,
    },
  ]);

  // Verify the second review matches the edited snapshot independently.
  const secondExpectedMemberships = new Map([
    [
      `${REPO_REPLACEMENT}@${COMMIT_REPLACEMENT}`,
      { status: "member", branch: "main", tip: TIP_REPLACEMENT },
    ],
    [
      `${REPO_OTHER}@${COMMIT_OTHER}`,
      { status: "unknown", reason: "rate-limited", retryAt },
    ],
    [
      `${REPO_SHARED}@${COMMIT_SHARED}`,
      { status: "member", branch: "main", tip: TIP_SHARED },
    ],
  ]);

  assert.equal(secondEvidence.status, "unknown");
  assert.equal(secondEvidence.checkedGroups, 3);
  assert.equal(secondEvidence.memberCount, 3);
  assert.equal(secondEvidence.notMemberCount, 0);
  assert.equal(secondEvidence.unknownCount, 1);
  assert.deepEqual(
    summarizeSkills(secondEvidence),
    expectedSkillsFromSnapshot(secondSnapshot, secondExpectedMemberships),
  );
  assert.deepEqual(secondEvidence.groups, [
    {
      repository: REPO_REPLACEMENT,
      commit: COMMIT_REPLACEMENT,
      membership: { status: "member", branch: "main", tip: TIP_REPLACEMENT },
      skillCount: 1,
    },
    {
      repository: REPO_OTHER,
      commit: COMMIT_OTHER,
      membership: { status: "unknown", reason: "rate-limited", retryAt },
      skillCount: 1,
    },
    {
      repository: REPO_SHARED,
      commit: COMMIT_SHARED,
      membership: { status: "member", branch: "main", tip: TIP_SHARED },
      skillCount: 2,
    },
  ]);

  // Unknown and nonmember remain distinct and neither counts as trusted.
  for (const entry of firstEvidence.skills) {
    if (entry.name === "shared-one" || entry.name === "shared-two") {
      assert.equal(entry.membership.status, "unknown");
      assert.notEqual(entry.membership.status, "not-member");
      assert.equal(isTrustedCommit(entry.membership), false);
    } else if (entry.name === "removed-row") {
      assert.equal(entry.membership.status, "not-member");
      assert.equal(isTrustedCommit(entry.membership), false);
    } else {
      assert.equal(entry.membership.status, "member");
      assert.equal(isTrustedCommit(entry.membership), true);
    }
  }

  for (const entry of secondEvidence.skills) {
    if (entry.name === "other-row") {
      assert.equal(entry.membership.status, "unknown");
      assert.equal(entry.membership.retryAt, retryAt);
      assert.equal(isTrustedCommit(entry.membership), false);
    } else {
      assert.equal(entry.membership.status, "member");
      assert.equal(isTrustedCommit(entry.membership), true);
    }
  }

  // Returned membership objects are isolated copies across reviews and rows.
  firstEvidence.skills[0].membership.reason = "moved";
  assert.equal(firstEvidence.skills[2].membership.reason, "offline");
  assert.equal(firstEvidence.groups[0].membership.reason, "offline");
  assert.equal(secondEvidence.groups[2].membership.status, "member");
});

test("unknown evidence stays distinct from confirmed nonmembership when reordered rows reject or return malformed responses", async () => {
  const retryAt = 1_700_000_090_000;
  const controller = createDeferredController();

  const belt = [
    skill("shared-a", REPO_SHARED, "skills/a", COMMIT_SHARED),
    skill("removed", REPO_REMOVED, "skills/removed", COMMIT_REMOVED),
    tool("helper"),
    skill(
      "shared-b",
      `github.com/${REPO_SHARED}`,
      "skills/b",
      COMMIT_SHARED.toUpperCase(),
    ),
  ];
  const firstSnapshot = snapshotBelt(belt);

  const firstPromise = collectBeltCommitEvidence(belt, controller.check);
  await controller.waitForCalls(1);

  // Reorder repeated folders and replace the removed row with a new repository.
  const replacement = skill(
    "replacement",
    REPO_REPLACEMENT,
    "skills/replacement",
    COMMIT_REPLACEMENT,
  );
  const sharedA = belt[0];
  const helper = belt[2];
  const sharedB = belt[3];
  belt.splice(0, belt.length, helper, sharedB, sharedA, replacement);
  const secondSnapshot = snapshotBelt(belt);

  const secondPromise = collectBeltCommitEvidence(belt, controller.check);
  await controller.waitForCalls(2);

  // Resolve the first review's shared group as malformed (normalized to unknown)
  // and its removed row as a rejected callback (normalized to offline unknown).
  controller.allCalls[0].resolve({ status: "member" });
  await controller.waitForCalls(3);
  controller
    .takePending(REPO_REMOVED, COMMIT_REMOVED)
    .reject(new Error("offline fixture"));
  const firstEvidence = await firstPromise;

  // Complete the second review with unknown (rate-limited) for repeated folders
  // and confirmed nonmembership for the replacement repository.
  controller.allCalls[1].resolve({
    status: "unknown",
    reason: "rate-limited",
    retryAt,
  });
  await controller.waitForCalls(4);
  controller.takePending(REPO_REPLACEMENT, COMMIT_REPLACEMENT).resolve({
    status: "not-member",
    branch: "main",
    tip: TIP_REPLACEMENT,
  });
  const secondEvidence = await secondPromise;

  // First review has zero confirmed nonmembers and zero members, but is unknown
  // (never reported as all-members or success).
  assert.equal(firstEvidence.status, "unknown");
  assert.equal(firstEvidence.checkedGroups, 2);
  assert.equal(firstEvidence.memberCount, 0);
  assert.equal(firstEvidence.notMemberCount, 0);
  assert.equal(firstEvidence.unknownCount, 3);
  assert.deepEqual(
    summarizeSkills(firstEvidence),
    expectedSkillsFromSnapshot(
      firstSnapshot,
      new Map([
        [
          `${REPO_SHARED}@${COMMIT_SHARED}`,
          { status: "unknown", reason: "invalid-response" },
        ],
        [
          `${REPO_REMOVED}@${COMMIT_REMOVED}`,
          { status: "unknown", reason: "offline" },
        ],
      ]),
    ),
  );
  assert.equal(
    firstEvidence.skills.every((entry) => !isTrustedCommit(entry.membership)),
    true,
  );

  // Second review distinguishes the two unknown repeated folders from the single
  // confirmed nonmember replacement row.
  assert.equal(secondEvidence.status, "has-not-member");
  assert.equal(secondEvidence.checkedGroups, 2);
  assert.equal(secondEvidence.memberCount, 0);
  assert.equal(secondEvidence.notMemberCount, 1);
  assert.equal(secondEvidence.unknownCount, 2);
  assert.deepEqual(
    summarizeSkills(secondEvidence),
    expectedSkillsFromSnapshot(
      secondSnapshot,
      new Map([
        [
          `${REPO_SHARED}@${COMMIT_SHARED}`,
          { status: "unknown", reason: "rate-limited", retryAt },
        ],
        [
          `${REPO_REPLACEMENT}@${COMMIT_REPLACEMENT}`,
          { status: "not-member", branch: "main", tip: TIP_REPLACEMENT },
        ],
      ]),
    ),
  );
  assert.deepEqual(secondEvidence.groups, [
    {
      repository: REPO_SHARED,
      commit: COMMIT_SHARED,
      membership: { status: "unknown", reason: "rate-limited", retryAt },
      skillCount: 2,
    },
    {
      repository: REPO_REPLACEMENT,
      commit: COMMIT_REPLACEMENT,
      membership: {
        status: "not-member",
        branch: "main",
        tip: TIP_REPLACEMENT,
      },
      skillCount: 1,
    },
  ]);
  assert.equal(
    secondEvidence.skills.every((entry) => !isTrustedCommit(entry.membership)),
    true,
  );
});
