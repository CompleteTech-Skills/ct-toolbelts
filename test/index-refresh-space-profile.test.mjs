import assert from "node:assert/strict";
import test from "node:test";
import { runIndexRefreshSpaceProfile } from "../packages/core/src/index-refresh-space-profile.ts";

test("profiles replacement space for a 10,000-entry index through growth, shrink, and interrupted retry", async () => {
  const result = await runIndexRefreshSpaceProfile();

  assert.equal(result.initialEntries, 10_000);
  assert.deepEqual(
    result.steps.map((step) => step.name),
    ["growth", "shrinkage", "interrupted replacement", "successful retry"],
  );

  const [growth, shrinkage, interrupted, retry] = result.steps;
  assert.ok(growth.previousCommittedBytes > 0);
  assert.ok(growth.stagedReplacementBytes > growth.previousCommittedBytes);
  assert.ok(growth.finalCommittedBytes > growth.previousCommittedBytes);
  assert.equal(
    growth.computedLogicalPeakUpperBoundBytes,
    growth.previousCommittedBytes + growth.stagedReplacementBytes,
  );

  assert.equal(shrinkage.previousCommittedBytes, growth.finalCommittedBytes);
  assert.ok(
    shrinkage.stagedReplacementBytes < shrinkage.previousCommittedBytes,
  );
  assert.ok(shrinkage.finalCommittedBytes < shrinkage.previousCommittedBytes);
  assert.equal(
    shrinkage.computedLogicalPeakUpperBoundBytes,
    shrinkage.previousCommittedBytes + shrinkage.stagedReplacementBytes,
  );

  assert.equal(interrupted.completed, false);
  assert.equal(
    interrupted.finalCommittedBytes,
    interrupted.previousCommittedBytes,
  );
  assert.equal(interrupted.reopenEntryCount, shrinkage.finalEntryCount);
  assert.equal(retry.completed, true);
  assert.equal(retry.previousCommittedBytes, shrinkage.finalCommittedBytes);
  assert.equal(retry.finalEntryCount, 10_000);
  assert.equal(retry.reopenEntryCount, 10_000);

  for (const step of [growth, shrinkage, retry]) {
    assert.equal(step.completed, true);
    assert.equal(step.reopenEntryCount, step.finalEntryCount);
    assert.equal(step.queryableVerified, true);
  }
  assert.ok(
    result.steps.every((step) => !step.completed || step.queryableVerified),
  );
});
