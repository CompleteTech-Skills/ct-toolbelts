import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import {
  createUpdateNoticeFromEvidence,
  deriveChangedItemFromEvidence,
} from "../packages/core/src/version-notice-evidence.ts";

const repo = "github.com/example-org/sample-skills";
const skillId = "skill:release-check";
const skillName = "release-check";

const commitV1 = "1".repeat(40);
const commitV2 = "2".repeat(40);
const unrelatedCommit = "3".repeat(40);
const unrelatedFingerprintA = `sha256:${"4".repeat(64)}`;
const unrelatedFingerprintB = `sha256:${"5".repeat(64)}`;

function skillItem(currentCommit) {
  return {
    kind: "skill",
    itemId: skillId,
    name: skillName,
    repository: repo,
    currentCommit,
  };
}

function compareUrl(fromCommit, toCommit) {
  return `https://${repo}/compare/${fromCommit}...${toCommit}`;
}

function exactFacts({ setting = "one-time-plus-updates", approved, current }) {
  return {
    operation: "load",
    scope: "skill",
    scopeId: skillId,
    setting,
    itemId: skillId,
    currentVersion: current,
    isNewItem: false,
    scan: "passed",
    evidence: {
      valid: true,
      scope: "skill",
      scopeId: skillId,
      setting,
      operations: ["download", "load"],
      itemId: skillId,
      approvedVersion: approved,
    },
  };
}

function scopedFacts({ observed, current }) {
  return {
    operation: "load",
    scope: "belt",
    scopeId: "belt:sample-belt",
    setting: "never-ask",
    itemId: skillId,
    currentVersion: current,
    isNewItem: false,
    scan: "passed",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId: "belt:sample-belt",
      setting: "never-ask",
      operations: ["download", "load"],
      observedVersions: [
        { itemId: "skill:other-helper", version: unrelatedCommit },
        { itemId: skillId, version: observed },
        { itemId: "tool:local-server:format", version: unrelatedFingerprintA },
        {
          itemId: "tool:other-server:release-check",
          version: unrelatedFingerprintB,
        },
      ],
    },
  };
}

function clone(value) {
  return structuredClone(value);
}

test("exact item evidence tracks forward update, rollback direction, and unchanged request", () => {
  const forwardItem = skillItem(commitV2);
  const forwardFacts = exactFacts({ approved: commitV1, current: commitV2 });
  const forwardFactsBefore = clone(forwardFacts);
  const forwardItemBefore = clone(forwardItem);

  const forward = createUpdateNoticeFromEvidence(forwardFacts, forwardItem);
  const forwardExpectedDecision = decideApproval(forwardFacts);
  const forwardExpectedChanged = deriveChangedItemFromEvidence(
    forwardFacts,
    forwardItem,
  );
  const expectedForwardUrl = compareUrl(commitV1, commitV2);

  assert.deepEqual(forward.decision, forwardExpectedDecision);
  assert.equal(forward.decision.outcome, "soft-warning");
  assert.equal(forward.versionSource, "exact-item");
  assert.equal(forward.previousVersion, commitV1);
  assert.equal(forward.currentVersion, commitV2);
  assert.deepEqual(forward.changedItem, forwardExpectedChanged);
  assert.deepEqual(
    forward.notice,
    createUpdateNotice(forwardExpectedDecision, forwardExpectedChanged),
  );
  assert.equal(forward.notice.changesUrl, expectedForwardUrl);
  assert.equal(
    forward.notice.text,
    `${skillName} changed from ${commitV1.slice(0, 12)} to ${commitV2.slice(0, 12)}. Changes: ${expectedForwardUrl}`,
  );
  assert.equal(Object.isFrozen(forward), true);
  assert.deepEqual(forwardFacts, forwardFactsBefore);
  assert.deepEqual(forwardItem, forwardItemBefore);

  // Separate snapshot after observing commitV2, now rolling back to commitV1.
  const rollbackItem = skillItem(commitV1);
  const rollbackFacts = exactFacts({ approved: commitV2, current: commitV1 });
  const rollbackFactsBefore = clone(rollbackFacts);
  const rollbackItemBefore = clone(rollbackItem);

  const rollback = createUpdateNoticeFromEvidence(rollbackFacts, rollbackItem);
  const rollbackExpectedDecision = decideApproval(rollbackFacts);
  const rollbackExpectedChanged = deriveChangedItemFromEvidence(
    rollbackFacts,
    rollbackItem,
  );
  const expectedRollbackUrl = compareUrl(commitV2, commitV1);

  assert.deepEqual(rollback.decision, rollbackExpectedDecision);
  assert.equal(rollback.decision.outcome, "soft-warning");
  assert.equal(rollback.versionSource, "exact-item");
  assert.equal(rollback.previousVersion, commitV2);
  assert.equal(rollback.currentVersion, commitV1);
  assert.deepEqual(rollback.changedItem, rollbackExpectedChanged);
  assert.deepEqual(
    rollback.notice,
    createUpdateNotice(rollbackExpectedDecision, rollbackExpectedChanged),
  );
  assert.equal(rollback.notice.changesUrl, expectedRollbackUrl);
  assert.notEqual(rollback.notice.changesUrl, expectedForwardUrl);
  assert.equal(
    rollback.notice.text,
    `${skillName} changed from ${commitV2.slice(0, 12)} to ${commitV1.slice(0, 12)}. Changes: ${expectedRollbackUrl}`,
  );
  assert.equal(Object.isFrozen(rollback), true);
  assert.deepEqual(rollbackFacts, rollbackFactsBefore);
  assert.deepEqual(rollbackItem, rollbackItemBefore);

  // Subsequent unchanged request at the returned commit produces no soft warning.
  const unchangedItem = skillItem(commitV1);
  const unchangedFacts = exactFacts({ approved: commitV1, current: commitV1 });
  const unchangedFactsBefore = clone(unchangedFacts);

  const unchanged = createUpdateNoticeFromEvidence(
    unchangedFacts,
    unchangedItem,
  );
  assert.deepEqual(unchanged.decision, decideApproval(unchangedFacts));
  assert.equal(unchanged.decision.outcome, "allowed");
  assert.equal(unchanged.previousVersion, null);
  assert.equal(unchanged.versionSource, null);
  assert.equal(unchanged.changedItem, null);
  assert.equal(unchanged.notice, null);
  assert.equal(
    deriveChangedItemFromEvidence(unchangedFacts, unchangedItem),
    null,
  );
  assert.deepEqual(unchangedFacts, unchangedFactsBefore);
});

test("scoped never-ask history with unrelated items preserves rollback direction", () => {
  const forwardItem = skillItem(commitV2);
  const forwardFacts = scopedFacts({ observed: commitV1, current: commitV2 });
  const forwardFactsBefore = clone(forwardFacts);

  const forward = createUpdateNoticeFromEvidence(forwardFacts, forwardItem);
  const expectedForwardUrl = compareUrl(commitV1, commitV2);

  assert.equal(forward.decision.outcome, "soft-warning");
  assert.equal(forward.versionSource, "observed-scope");
  assert.equal(forward.itemId, skillId);
  assert.equal(forward.repository, repo);
  assert.equal(forward.previousVersion, commitV1);
  assert.equal(forward.currentVersion, commitV2);
  assert.equal(forward.notice.changesUrl, expectedForwardUrl);
  assert.deepEqual(forwardFacts, forwardFactsBefore);

  // Separate scoped snapshot recording commitV2 for the covered skill.
  const rollbackItem = skillItem(commitV1);
  const rollbackFacts = scopedFacts({ observed: commitV2, current: commitV1 });
  const rollbackFactsBefore = clone(rollbackFacts);

  const rollback = createUpdateNoticeFromEvidence(rollbackFacts, rollbackItem);
  const expectedRollbackUrl = compareUrl(commitV2, commitV1);

  assert.equal(rollback.decision.outcome, "soft-warning");
  assert.equal(rollback.versionSource, "observed-scope");
  assert.equal(rollback.itemId, skillId);
  assert.equal(rollback.repository, repo);
  assert.equal(rollback.previousVersion, commitV2);
  assert.equal(rollback.currentVersion, commitV1);
  assert.equal(rollback.notice.changesUrl, expectedRollbackUrl);
  assert.notEqual(rollback.notice.changesUrl, expectedForwardUrl);
  assert.equal(
    rollback.notice.text,
    `${skillName} changed from ${commitV2.slice(0, 12)} to ${commitV1.slice(0, 12)}. Changes: ${expectedRollbackUrl}`,
  );
  assert.deepEqual(rollbackFacts, rollbackFactsBefore);

  // Subsequent unchanged request at commitV1 with unrelated items still present.
  const unchangedItem = skillItem(commitV1);
  const unchangedFacts = scopedFacts({ observed: commitV1, current: commitV1 });
  const unchanged = createUpdateNoticeFromEvidence(
    unchangedFacts,
    unchangedItem,
  );

  assert.equal(unchanged.decision.outcome, "allowed");
  assert.equal(unchanged.previousVersion, null);
  assert.equal(unchanged.versionSource, null);
  assert.equal(unchanged.changedItem, null);
  assert.equal(unchanged.notice, null);
  assert.equal(
    deriveChangedItemFromEvidence(unchangedFacts, unchangedItem),
    null,
  );
});

test("rollback under one-time approval requires human approval with no soft warning", () => {
  const item = skillItem(commitV1);
  const facts = exactFacts({
    setting: "one-time",
    approved: commitV2,
    current: commitV1,
  });
  const factsBefore = clone(facts);
  const itemBefore = clone(item);

  const result = createUpdateNoticeFromEvidence(facts, item);
  assert.deepEqual(result.decision, decideApproval(facts));
  assert.equal(result.decision.outcome, "approval-required");
  assert.equal(result.decision.requiresHumanApproval, true);
  assert.equal(result.previousVersion, null);
  assert.equal(result.versionSource, null);
  assert.equal(result.changedItem, null);
  assert.equal(result.notice, null);
  assert.equal(deriveChangedItemFromEvidence(facts, item), null);
  assert.deepEqual(facts, factsBefore);
  assert.deepEqual(item, itemBefore);
});

test("derivation stays pure and depends only on the supplied snapshot", () => {
  const rollbackItem = skillItem(commitV1);
  const rollbackFacts = exactFacts({ approved: commitV2, current: commitV1 });
  const unchangedItem = skillItem(commitV1);
  const unchangedFacts = exactFacts({ approved: commitV1, current: commitV1 });

  const firstRollback = createUpdateNoticeFromEvidence(
    rollbackFacts,
    rollbackItem,
  );
  const unchanged = createUpdateNoticeFromEvidence(
    unchangedFacts,
    unchangedItem,
  );
  const secondRollback = createUpdateNoticeFromEvidence(
    rollbackFacts,
    rollbackItem,
  );

  assert.equal(unchanged.notice, null);
  assert.deepEqual(secondRollback, firstRollback);
  assert.equal(
    secondRollback.notice.changesUrl,
    compareUrl(commitV2, commitV1),
  );
});
