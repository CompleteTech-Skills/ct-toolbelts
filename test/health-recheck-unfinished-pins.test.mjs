import assert from "node:assert/strict";
import test from "node:test";
import {
  buildPinRetryList,
  captureIncompleteBeltHealthBatch,
  computeBeltBatchEdition,
  reconcileHealthBatchRetries,
} from "../packages/core/src/health-recheck-unfinished-pins.ts";

const repoA = "github.com/example/skills-a";
const repoB = "github.com/example/skills-b";
const commit1 = "1".repeat(40);
const commit2 = "2".repeat(40);
const commit3 = "3".repeat(40);

const member = { status: "member", branch: "main", tip: commit3 };
const notMember = { status: "not-member", branch: "main", tip: commit3 };
const offline = { status: "unknown", reason: "offline" };
const rateLimited = {
  status: "unknown",
  reason: "rate-limited",
  retryAt: 1_700_000_000_000,
};

function belt(name, version, ...items) {
  return { format_version: 1, name, version, items };
}

function skill(name, path, commit, repo = repoA) {
  return { kind: "skill", name, path, repo, commit };
}

test("shared unchecked pin is deduplicated across belts and retains all positions", async () => {
  const alpha = belt(
    "alpha",
    "1.0.0",
    skill("shared-a", "skills/shared-a", commit1, repoA),
    skill("ok-a", "skills/ok-a", commit2, repoB),
  );
  const beta = belt(
    "beta",
    "1.0.0",
    skill("shared-b", "skills/shared-b", commit1, repoA),
    skill("shared-b-copy", "skills/shared-b-copy", commit1, repoA),
  );
  const calls = [];
  const batch = await captureIncompleteBeltHealthBatch(
    [alpha, beta],
    async (repo, commit) => {
      calls.push([repo, commit]);
      if (repo === repoA && commit === commit1) return rateLimited;
      return member;
    },
  );

  assert.deepEqual(calls, [
    [repoA, commit1],
    [repoB, commit2],
  ]);
  assert.equal(batch.complete, false);
  assert.deepEqual(batch.retryList, [{ repo: repoA, commit: commit1 }]);
  assert.deepEqual(buildPinRetryList(batch), [
    { repo: repoA, commit: commit1 },
  ]);
  assert.deepEqual(batch.unfinished, [
    {
      repo: repoA,
      commit: commit1,
      reason: "rate-limited",
      retryAt: 1_700_000_000_000,
      positions: [
        {
          belt: "alpha",
          beltIndex: 0,
          itemIndex: 0,
          name: "shared-a",
          path: "skills/shared-a",
          repo: repoA,
          commit: commit1,
        },
        {
          belt: "beta",
          beltIndex: 1,
          itemIndex: 0,
          name: "shared-b",
          path: "skills/shared-b",
          repo: repoA,
          commit: commit1,
        },
        {
          belt: "beta",
          beltIndex: 1,
          itemIndex: 1,
          name: "shared-b-copy",
          path: "skills/shared-b-copy",
          repo: repoA,
          commit: commit1,
        },
      ],
    },
  ]);
  assert.deepEqual(batch.health, [
    { belt: "alpha", broken: [], unchecked: 1 },
    { belt: "beta", broken: [], unchecked: 2 },
  ]);

  assert.equal(Object.isFrozen(batch), true);
  assert.equal(Object.isFrozen(batch.retryList), true);
  assert.equal(Object.isFrozen(batch.retryList[0]), true);
  assert.equal(Object.isFrozen(batch.unfinished[0].positions), true);
});

test("two revisions in one repository are tracked independently", async () => {
  const mixed = belt(
    "mixed",
    "1.0.0",
    skill("old-rev", "skills/old", commit1, repoA),
    skill("new-rev", "skills/new", commit2, repoA),
  );
  const calls = [];
  const batch = await captureIncompleteBeltHealthBatch(
    [mixed],
    async (repo, commit) => {
      calls.push([repo, commit]);
      if (commit === commit1) return offline;
      return member;
    },
  );

  assert.deepEqual(calls, [
    [repoA, commit1],
    [repoA, commit2],
  ]);
  assert.deepEqual(batch.retryList, [{ repo: repoA, commit: commit1 }]);
  assert.equal(batch.unfinished.length, 1);
  assert.equal(batch.unfinished[0].commit, commit1);
  assert.deepEqual(batch.health, [{ belt: "mixed", broken: [], unchecked: 1 }]);

  const reconciled = reconcileHealthBatchRetries(
    batch,
    [mixed],
    [{ repo: repoA, commit: commit1, membership: notMember }],
  );
  assert.equal(reconciled.ok, true);
  if (!reconciled.ok) return;
  assert.equal(reconciled.batch.complete, true);
  assert.equal(reconciled.resolvedCount, 1);
  assert.equal(reconciled.remainingCount, 0);
  assert.deepEqual(reconciled.batch.retryList, []);
  assert.deepEqual(reconciled.batch.health, [
    {
      belt: "mixed",
      broken: [
        {
          name: "old-rev",
          repo: repoA,
          path: "skills/old",
          commit: commit1,
          reason: "not-member",
        },
      ],
      unchecked: 0,
    },
  ]);
});

test("second inconclusive answer keeps the pin unfinished and preserves confirmed breakage", async () => {
  const partial = belt(
    "partial",
    "1.0.0",
    skill("confirmed-broken", "skills/broken", commit1, repoA),
    skill("still-unknown", "skills/unknown", commit2, repoA),
    skill("already-ok", "skills/ok", commit3, repoB),
  );
  const first = await captureIncompleteBeltHealthBatch(
    [partial],
    async (repo, commit) => {
      if (repo === repoA && commit === commit1) {
        return { status: "unknown", reason: "not-found" };
      }
      if (repo === repoA && commit === commit2) {
        return offline;
      }
      return member;
    },
  );

  assert.deepEqual(first.health, [
    {
      belt: "partial",
      broken: [
        {
          name: "confirmed-broken",
          repo: repoA,
          path: "skills/broken",
          commit: commit1,
          reason: "not-found",
        },
      ],
      unchecked: 1,
    },
  ]);

  const second = reconcileHealthBatchRetries(
    first,
    [partial],
    [{ repo: repoA, commit: commit2, membership: rateLimited }],
  );
  assert.equal(second.ok, true);
  if (!second.ok) return;
  assert.equal(second.batch.complete, false);
  assert.equal(second.resolvedCount, 0);
  assert.equal(second.remainingCount, 1);
  assert.deepEqual(second.batch.retryList, [{ repo: repoA, commit: commit2 }]);
  assert.equal(second.batch.unfinished[0].reason, "rate-limited");
  assert.equal(second.batch.unfinished[0].retryAt, 1_700_000_000_000);
  assert.deepEqual(second.batch.health, [
    {
      belt: "partial",
      broken: [
        {
          name: "confirmed-broken",
          repo: repoA,
          path: "skills/broken",
          commit: commit1,
          reason: "not-found",
        },
      ],
      unchecked: 1,
    },
  ]);
});

test("successful retry completes only the unfinished pins without repeating successful checks", async () => {
  const firstBelt = belt(
    "first",
    "1.0.0",
    skill("ok", "skills/ok", commit1, repoA),
    skill("retry-me", "skills/retry", commit2, repoB),
  );
  const secondBelt = belt(
    "second",
    "1.0.0",
    skill("broken", "skills/broken", commit3, repoA),
    skill("retry-me-too", "skills/retry-too", commit2, repoB),
  );

  const initialCalls = [];
  const batch = await captureIncompleteBeltHealthBatch(
    [firstBelt, secondBelt],
    async (repo, commit) => {
      initialCalls.push([repo, commit]);
      if (repo === repoA && commit === commit1) return member;
      if (repo === repoA && commit === commit3) {
        return { status: "unknown", reason: "moved" };
      }
      return offline;
    },
  );

  assert.equal(initialCalls.length, 3);
  assert.deepEqual(batch.retryList, [{ repo: repoB, commit: commit2 }]);

  const retryCalls = [];
  const retryResults = [];
  for (const pair of buildPinRetryList(batch)) {
    retryCalls.push([pair.repo, pair.commit]);
    retryResults.push({
      repo: pair.repo,
      commit: pair.commit,
      membership: member,
    });
  }
  assert.deepEqual(retryCalls, [[repoB, commit2]]);

  const reconciled = reconcileHealthBatchRetries(
    batch,
    [firstBelt, secondBelt],
    retryResults,
  );
  assert.equal(reconciled.ok, true);
  if (!reconciled.ok) return;
  assert.equal(reconciled.batch.complete, true);
  assert.equal(reconciled.resolvedCount, 1);
  assert.equal(reconciled.remainingCount, 0);
  assert.deepEqual(reconciled.batch.retryList, []);
  assert.deepEqual(reconciled.batch.health, [
    { belt: "first", broken: [], unchecked: 0 },
    {
      belt: "second",
      broken: [
        {
          name: "broken",
          repo: repoA,
          path: "skills/broken",
          commit: commit3,
          reason: "moved",
        },
      ],
      unchecked: 0,
    },
  ]);
});

test("edited belt between attempts is rejected with edition mismatch", async () => {
  const original = belt(
    "docs",
    "1.0.0",
    skill("write", "skills/write", commit1, repoA),
  );
  const edited = belt(
    "docs",
    "1.0.1",
    skill("write", "skills/write", commit2, repoA),
  );
  const batch = await captureIncompleteBeltHealthBatch(
    [original],
    async () => offline,
  );
  const expectedEdition = computeBeltBatchEdition([original]);
  const actualEdition = computeBeltBatchEdition([edited]);
  assert.equal(batch.edition, expectedEdition);
  assert.notEqual(expectedEdition, actualEdition);

  const result = reconcileHealthBatchRetries(
    batch,
    [edited],
    [{ repo: repoA, commit: commit1, membership: member }],
  );
  assert.deepEqual(result, {
    ok: false,
    reason: "edition-mismatch",
    expectedEdition,
    actualEdition,
  });
  // Original batch remains unchanged and unresolved.
  assert.equal(batch.complete, false);
  assert.deepEqual(batch.health, [{ belt: "docs", broken: [], unchecked: 1 }]);
});

test("missing retry answer never infers repair and extra pairs are ignored", async () => {
  const b = belt(
    "docs",
    "1.0.0",
    skill("ok", "skills/ok", commit1, repoA),
    skill("missing-retry", "skills/missing", commit2, repoA),
  );
  const batch = await captureIncompleteBeltHealthBatch(
    [b],
    async (_repo, commit) => (commit === commit1 ? member : offline),
  );

  const result = reconcileHealthBatchRetries(
    batch,
    [b],
    [{ repo: repoA, commit: commit1, membership: notMember }],
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.batch.complete, false);
  assert.equal(result.resolvedCount, 0);
  assert.equal(result.remainingCount, 1);
  assert.deepEqual(result.ignoredExtraPairs, [
    { repo: repoA, commit: commit1 },
  ]);
  assert.deepEqual(result.batch.health, [
    { belt: "docs", broken: [], unchecked: 1 },
  ]);
});

test("synchronous throw and rejected promise are retained as error pins", async () => {
  const b = belt(
    "errs",
    "1.0.0",
    skill("sync-throw", "skills/sync", commit1, repoA),
    skill("async-reject", "skills/async", commit2, repoB),
  );
  const batch = await captureIncompleteBeltHealthBatch([b], (repo) => {
    if (repo === repoA) {
      throw new Error("sync boom");
    }
    return Promise.reject(new Error("async boom"));
  });

  assert.equal(batch.complete, false);
  assert.equal(batch.unfinished.length, 2);
  assert.equal(batch.unfinished[0].reason, "error");
  assert.equal(batch.unfinished[1].reason, "error");
  assert.deepEqual(batch.health, [{ belt: "errs", broken: [], unchecked: 2 }]);

  const retryWithConflict = reconcileHealthBatchRetries(
    batch,
    [b],
    [
      { repo: repoA, commit: commit1, membership: member },
      { repo: repoA, commit: commit1, membership: notMember },
      { repo: repoB, commit: commit2, error: new Error("still failing") },
    ],
  );
  assert.equal(retryWithConflict.ok, true);
  if (!retryWithConflict.ok) return;
  assert.equal(retryWithConflict.batch.complete, false);
  assert.equal(retryWithConflict.resolvedCount, 0);
  assert.equal(retryWithConflict.remainingCount, 2);
  assert.equal(
    retryWithConflict.batch.unfinished[0].reason,
    "invalid-response",
  );
  assert.equal(retryWithConflict.batch.unfinished[1].reason, "error");
});
