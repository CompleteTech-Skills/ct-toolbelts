import assert from "node:assert/strict";
import test from "node:test";
import { createUpdateNoticeFromEvidence } from "../packages/core/src/version-notice-evidence.ts";

const oldCommit = "a".repeat(40);
const otherOldCommit = "c".repeat(40);
const currentCommit = "b".repeat(40);
const itemId = "github.com/example/skills/editor";
const siblingItemId = "github.com/example/skills/editor-pro";
const item = {
  kind: "skill",
  itemId,
  name: "Editor",
  repository: "github.com/example/skills",
  currentCommit,
};

function facts({ setting, evidence, currentVersion = currentCommit }) {
  return {
    operation: "load",
    scope: setting === "never-ask" ? "belt" : "skill",
    scopeId: setting === "never-ask" ? "belt:synthetic" : itemId,
    setting,
    itemId,
    currentVersion,
    isNewItem: false,
    scan: "passed",
    evidence,
  };
}

test("version notice follows item history across direct and observed evidence", () => {
  const direct = createUpdateNoticeFromEvidence(
    facts({
      setting: "one-time-plus-updates",
      evidence: {
        valid: true,
        scope: "skill",
        scopeId: itemId,
        setting: "one-time-plus-updates",
        operations: ["download", "load"],
        itemId,
        approvedVersion: oldCommit,
      },
    }),
    item,
  );

  const observed = createUpdateNoticeFromEvidence(
    facts({
      setting: "never-ask",
      evidence: {
        valid: true,
        scope: "belt",
        scopeId: "belt:synthetic",
        setting: "never-ask",
        operations: ["download", "load"],
        observedVersions: [{ itemId, version: oldCommit }],
      },
    }),
    item,
  );

  assert.equal(direct.decision.outcome, "soft-warning");
  assert.equal(direct.versionSource, "exact-item");
  assert.equal(observed.decision.outcome, "soft-warning");
  assert.equal(observed.versionSource, "observed-scope");
  for (const result of [direct, observed]) {
    assert.equal(result.name, "Editor");
    assert.equal(result.notice.name, "Editor");
    assert.equal(
      result.notice.changesUrl,
      `https://github.com/example/skills/compare/${oldCommit}...${currentCommit}`,
    );
    assert.equal(result.notice.previousVersion, oldCommit);
    assert.equal(result.notice.currentVersion, currentCommit);
    assert.equal(result.previousVersion, oldCommit);
    assert.equal(result.currentVersion, currentCommit);
  }

  const changedObservedHistory = createUpdateNoticeFromEvidence(
    facts({
      setting: "never-ask",
      evidence: {
        valid: true,
        scope: "belt",
        scopeId: "belt:synthetic",
        setting: "never-ask",
        operations: ["download", "load"],
        observedVersions: [{ itemId, version: otherOldCommit }],
      },
    }),
    item,
  );
  assert.equal(changedObservedHistory.versionSource, "observed-scope");
  assert.equal(changedObservedHistory.notice.name, "Editor");
  assert.equal(
    changedObservedHistory.notice.changesUrl,
    `https://github.com/example/skills/compare/${otherOldCommit}...${currentCommit}`,
  );
  assert.equal(changedObservedHistory.notice.previousVersion, otherOldCommit);
  assert.equal(changedObservedHistory.notice.currentVersion, currentCommit);

  const missingHistory = createUpdateNoticeFromEvidence(
    facts({
      setting: "never-ask",
      evidence: {
        valid: true,
        scope: "belt",
        scopeId: "belt:synthetic",
        setting: "never-ask",
        operations: ["download", "load"],
        observedVersions: [],
      },
    }),
    item,
  );
  assert.equal(missingHistory.decision.outcome, "unverified");
  assert.equal(missingHistory.notice, null);
  assert.equal(missingHistory.notice?.changesUrl, undefined);

  const siblingOnlyHistory = createUpdateNoticeFromEvidence(
    facts({
      setting: "never-ask",
      evidence: {
        valid: true,
        scope: "belt",
        scopeId: "belt:synthetic",
        setting: "never-ask",
        operations: ["download", "load"],
        observedVersions: [{ itemId: siblingItemId, version: oldCommit }],
      },
    }),
    item,
  );
  assert.equal(siblingOnlyHistory.decision.outcome, "unverified");
  assert.equal(siblingOnlyHistory.notice, null);

  const unchanged = createUpdateNoticeFromEvidence(
    facts({
      setting: "never-ask",
      evidence: {
        valid: true,
        scope: "belt",
        scopeId: "belt:synthetic",
        setting: "never-ask",
        operations: ["download", "load"],
        observedVersions: [{ itemId, version: currentCommit }],
      },
    }),
    item,
  );
  assert.equal(unchanged.decision.outcome, "allowed");
  assert.equal(unchanged.notice, null);

  const noLongerSoftWarning = createUpdateNoticeFromEvidence(
    facts({
      setting: "one-time",
      evidence: {
        valid: true,
        scope: "skill",
        scopeId: itemId,
        setting: "one-time",
        operations: ["download", "load"],
        itemId,
        approvedVersion: oldCommit,
      },
    }),
    item,
  );
  assert.equal(noLongerSoftWarning.decision.outcome, "approval-required");
  assert.equal(noLongerSoftWarning.previousVersion, null);
  assert.equal(noLongerSoftWarning.versionSource, null);
  assert.equal(noLongerSoftWarning.changedItem, null);
  assert.equal(noLongerSoftWarning.notice, null);
});
