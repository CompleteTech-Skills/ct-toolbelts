import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import {
  createUpdateNoticeFromEvidence,
  deriveChangedItemFromEvidence,
} from "../packages/core/src/version-notice-evidence.ts";

const previousCommit = "a".repeat(40);
const currentCommit = "b".repeat(40);
const sharedPrefix = "1234567890ab";
const similarPreviousCommit = `${sharedPrefix}${"c".repeat(28)}`;
const similarCurrentCommit = `${sharedPrefix}${"d".repeat(28)}`;
const previousFingerprint = `sha256:${"a".repeat(64)}`;
const currentFingerprint = `sha256:${"b".repeat(64)}`;
const otherFingerprint = `sha256:${"c".repeat(64)}`;

function skillItem(overrides = {}) {
  return {
    kind: "skill",
    itemId: "skill:writer",
    name: "writer",
    repository: "github.com/CompleteTech-Skills/ct-toolbelts",
    currentCommit,
    ...overrides,
  };
}

function toolItem(server, overrides = {}) {
  return {
    kind: "tool",
    itemId: `tool:${server}:search`,
    name: "search",
    server,
    currentFingerprint,
    ...overrides,
  };
}

function makeFacts(overrides = {}) {
  return {
    operation: "load",
    scope: "skill",
    scopeId: "skill:writer",
    setting: "one-time-plus-updates",
    itemId: "skill:writer",
    currentVersion: currentCommit,
    isNewItem: false,
    scan: "passed",
    evidence: {
      valid: true,
      scope: "skill",
      scopeId: "skill:writer",
      setting: "one-time-plus-updates",
      operations: ["download", "load"],
      itemId: "skill:writer",
      approvedVersion: previousCommit,
    },
    ...overrides,
  };
}

function clone(value) {
  return structuredClone(value);
}

test("changed skill with exact item evidence derives ChangedItem and comparison link", () => {
  const item = skillItem();
  const facts = makeFacts();
  const beforeFacts = clone(facts);
  const beforeItem = clone(item);

  const expectedDecision = decideApproval(facts);
  assert.equal(expectedDecision.outcome, "soft-warning");

  const changed = deriveChangedItemFromEvidence(facts, item);
  assert.deepEqual(changed, {
    kind: "skill",
    name: "writer",
    repository: "github.com/CompleteTech-Skills/ct-toolbelts",
    previousCommit,
    currentCommit,
  });
  assert.equal(Object.isFrozen(changed), true);

  const result = createUpdateNoticeFromEvidence(facts, item);
  assert.deepEqual(result.decision, expectedDecision);
  assert.equal(result.versionSource, "exact-item");
  assert.equal(result.previousVersion, previousCommit);
  assert.equal(result.currentVersion, currentCommit);
  assert.equal(result.itemId, "skill:writer");
  assert.equal(result.scope, "skill");
  assert.equal(result.scopeId, "skill:writer");
  assert.equal(result.server, null);
  assert.equal(
    result.repository,
    "github.com/CompleteTech-Skills/ct-toolbelts",
  );
  assert.deepEqual(result.changedItem, changed);
  assert.deepEqual(
    result.notice,
    createUpdateNotice(expectedDecision, changed),
  );
  assert.equal(
    result.notice.changesUrl,
    `https://github.com/CompleteTech-Skills/ct-toolbelts/compare/${previousCommit}...${currentCommit}`,
  );
  assert.equal(Object.isFrozen(result), true);
  assert.deepEqual(facts, beforeFacts);
  assert.deepEqual(item, beforeItem);
});

test("two tools sharing a name on different servers stay distinct under a broader grant", () => {
  const alpha = toolItem("alpha-server", {
    changedFields: ["description"],
  });
  const beta = toolItem("beta-server", {
    currentFingerprint: otherFingerprint,
    changedFields: ["inputSchema"],
  });
  const evidence = {
    valid: true,
    scope: "belt",
    scopeId: "belt:search-tools",
    setting: "never-ask",
    operations: ["download", "load"],
    observedVersions: [
      { itemId: alpha.itemId, version: previousFingerprint },
      { itemId: beta.itemId, version: currentFingerprint },
    ],
  };

  const alphaFacts = makeFacts({
    scope: "belt",
    scopeId: "belt:search-tools",
    setting: "never-ask",
    itemId: alpha.itemId,
    currentVersion: alpha.currentFingerprint,
    evidence,
  });
  const betaFacts = makeFacts({
    scope: "belt",
    scopeId: "belt:search-tools",
    setting: "never-ask",
    itemId: beta.itemId,
    currentVersion: beta.currentFingerprint,
    evidence,
  });

  const alphaResult = createUpdateNoticeFromEvidence(alphaFacts, alpha);
  const betaResult = createUpdateNoticeFromEvidence(betaFacts, beta);

  assert.equal(alphaResult.decision.outcome, "soft-warning");
  assert.equal(alphaResult.versionSource, "observed-scope");
  assert.equal(alphaResult.itemId, "tool:alpha-server:search");
  assert.equal(alphaResult.server, "alpha-server");
  assert.equal(alphaResult.previousVersion, previousFingerprint);
  assert.equal(alphaResult.currentVersion, currentFingerprint);
  assert.equal(alphaResult.notice.changesUrl, null);
  assert.deepEqual(alphaResult.notice.changedFields, ["description"]);
  assert.match(alphaResult.notice.text, /alpha-server/);

  assert.equal(betaResult.decision.outcome, "soft-warning");
  assert.equal(betaResult.versionSource, "observed-scope");
  assert.equal(betaResult.itemId, "tool:beta-server:search");
  assert.equal(betaResult.server, "beta-server");
  assert.equal(betaResult.previousVersion, currentFingerprint);
  assert.equal(betaResult.currentVersion, otherFingerprint);
  assert.equal(betaResult.notice.changesUrl, null);
  assert.deepEqual(betaResult.notice.changedFields, ["inputSchema"]);
  assert.match(betaResult.notice.text, /beta-server/);

  assert.notEqual(alphaResult.itemId, betaResult.itemId);
  assert.notEqual(alphaResult.notice.text, betaResult.notice.text);
});

test("unchanged version produces allowed decision and no notice", () => {
  const item = skillItem({ currentCommit: previousCommit });
  const facts = makeFacts({ currentVersion: previousCommit });

  const result = createUpdateNoticeFromEvidence(facts, item);
  assert.deepEqual(result.decision, decideApproval(facts));
  assert.equal(result.decision.outcome, "allowed");
  assert.equal(result.changedItem, null);
  assert.equal(result.notice, null);
  assert.equal(result.previousVersion, null);
  assert.equal(result.versionSource, null);
  assert.equal(deriveChangedItemFromEvidence(facts, item), null);
});

test("ambiguous observed version history produces unverified decision and no notice", () => {
  const item = toolItem("alpha-server");
  const facts = makeFacts({
    scope: "belt",
    scopeId: "belt:search-tools",
    setting: "never-ask",
    itemId: item.itemId,
    currentVersion: item.currentFingerprint,
    evidence: {
      valid: true,
      scope: "belt",
      scopeId: "belt:search-tools",
      setting: "never-ask",
      operations: ["download", "load"],
      observedVersions: [
        { itemId: item.itemId, version: previousFingerprint },
        { itemId: item.itemId, version: otherFingerprint },
      ],
    },
  });

  const result = createUpdateNoticeFromEvidence(facts, item);
  assert.deepEqual(result.decision, decideApproval(facts));
  assert.equal(result.decision.outcome, "unverified");
  assert.equal(result.changedItem, null);
  assert.equal(result.notice, null);
  assert.equal(result.previousVersion, null);
  assert.equal(result.versionSource, null);
  assert.equal(deriveChangedItemFromEvidence(facts, item), null);
});

test("one-time approval decision never produces a notice", () => {
  const item = skillItem();
  const facts = makeFacts({
    setting: "one-time",
    evidence: {
      valid: true,
      scope: "skill",
      scopeId: "skill:writer",
      setting: "one-time",
      operations: ["download", "load"],
      itemId: "skill:writer",
      approvedVersion: previousCommit,
    },
  });

  const result = createUpdateNoticeFromEvidence(facts, item);
  assert.deepEqual(result.decision, decideApproval(facts));
  assert.equal(result.decision.outcome, "approval-required");
  assert.equal(result.decision.requiresHumanApproval, true);
  assert.equal(result.changedItem, null);
  assert.equal(result.notice, null);
  assert.equal(result.previousVersion, null);
  assert.equal(deriveChangedItemFromEvidence(facts, item), null);
});

test("never infers history from display names when item IDs do not match", () => {
  const item = toolItem("alpha-server");
  const facts = makeFacts({
    scope: "belt",
    scopeId: "belt:search-tools",
    setting: "never-ask",
    itemId: item.itemId,
    currentVersion: item.currentFingerprint,
    evidence: {
      valid: true,
      scope: "belt",
      scopeId: "belt:search-tools",
      setting: "never-ask",
      operations: ["download", "load"],
      observedVersions: [
        { itemId: "search", version: previousFingerprint },
        { itemId: "tool:beta-server:search", version: previousFingerprint },
      ],
    },
  });

  const result = createUpdateNoticeFromEvidence(facts, item);
  assert.deepEqual(result.decision, decideApproval(facts));
  assert.equal(result.decision.outcome, "unverified");
  assert.equal(result.changedItem, null);
  assert.equal(result.notice, null);
  assert.equal(deriveChangedItemFromEvidence(facts, item), null);
});

test("full identifiers remain available even when abbreviated text looks similar", () => {
  const prefix = "a".repeat(200);
  const firstId = `tool:srv-1:${prefix}-alpha`;
  const secondId = `tool:srv-2:${prefix}-beta`;
  const firstName = `${prefix}-alpha`;
  const secondName = `${prefix}-beta`;
  const firstServer = `${prefix}-one`;
  const secondServer = `${prefix}-two`;

  const evidence = {
    valid: true,
    scope: "belt",
    scopeId: "belt:long-names",
    setting: "never-ask",
    operations: ["download", "load"],
    observedVersions: [
      { itemId: firstId, version: previousFingerprint },
      { itemId: secondId, version: previousFingerprint },
    ],
  };

  const first = createUpdateNoticeFromEvidence(
    makeFacts({
      scope: "belt",
      scopeId: "belt:long-names",
      setting: "never-ask",
      itemId: firstId,
      currentVersion: currentFingerprint,
      evidence,
    }),
    toolItem(firstServer, { itemId: firstId, name: firstName }),
  );
  const second = createUpdateNoticeFromEvidence(
    makeFacts({
      scope: "belt",
      scopeId: "belt:long-names",
      setting: "never-ask",
      itemId: secondId,
      currentVersion: currentFingerprint,
      evidence,
    }),
    toolItem(secondServer, { itemId: secondId, name: secondName }),
  );

  // Notice text abbreviates name and server to 200 characters, so they match.
  assert.equal(first.notice.name, second.notice.name);
  assert.equal(first.notice.server, second.notice.server);
  assert.equal(first.notice.text, second.notice.text);

  // Full identifiers remain intact for review.
  assert.equal(first.itemId, firstId);
  assert.equal(second.itemId, secondId);
  assert.equal(first.name, firstName);
  assert.equal(second.name, secondName);
  assert.equal(first.server, firstServer);
  assert.equal(second.server, secondServer);
  assert.notEqual(first.itemId, second.itemId);
  assert.notEqual(first.name, second.name);
  assert.notEqual(first.server, second.server);

  // Commits sharing a 12-hex prefix also expand in notice text and keep full values.
  const skillResult = createUpdateNoticeFromEvidence(
    makeFacts({
      currentVersion: similarCurrentCommit,
      evidence: {
        valid: true,
        scope: "skill",
        scopeId: "skill:writer",
        setting: "one-time-plus-updates",
        operations: ["download", "load"],
        itemId: "skill:writer",
        approvedVersion: similarPreviousCommit,
      },
    }),
    skillItem({ currentCommit: similarCurrentCommit }),
  );
  assert.equal(skillResult.previousVersion, similarPreviousCommit);
  assert.equal(skillResult.currentVersion, similarCurrentCommit);
  assert.match(
    skillResult.notice.text,
    new RegExp(`${similarPreviousCommit} to ${similarCurrentCommit}`),
  );
});

test("mismatched item identity or current version returns no derived notice", () => {
  const facts = makeFacts();
  const wrongItemId = skillItem({ itemId: "skill:other" });
  const wrongCurrent = skillItem({ currentCommit: similarCurrentCommit });

  assert.equal(deriveChangedItemFromEvidence(facts, wrongItemId), null);
  assert.equal(deriveChangedItemFromEvidence(facts, wrongCurrent), null);

  const mismatchedIdResult = createUpdateNoticeFromEvidence(facts, wrongItemId);
  assert.deepEqual(mismatchedIdResult.decision, decideApproval(facts));
  assert.equal(mismatchedIdResult.changedItem, null);
  assert.equal(mismatchedIdResult.notice, null);
  assert.equal(mismatchedIdResult.itemId, "skill:other");

  const mismatchedVersionResult = createUpdateNoticeFromEvidence(
    facts,
    wrongCurrent,
  );
  assert.deepEqual(mismatchedVersionResult.decision, decideApproval(facts));
  assert.equal(mismatchedVersionResult.changedItem, null);
  assert.equal(mismatchedVersionResult.notice, null);
  assert.equal(mismatchedVersionResult.currentVersion, similarCurrentCommit);
});

test("non-warning outcomes (failed scan, new item, disabled scan, missing evidence) produce no notice", () => {
  const item = skillItem();
  const cases = [
    makeFacts({ scan: "failed" }),
    makeFacts({ scan: "disabled" }),
    makeFacts({ isNewItem: true }),
    makeFacts({ evidence: undefined }),
    makeFacts({
      operation: "search",
      evidence: {
        valid: true,
        scope: "skill",
        scopeId: "skill:writer",
        setting: "one-time-plus-updates",
        operations: ["search"],
      },
    }),
  ];

  for (const facts of cases) {
    const result = createUpdateNoticeFromEvidence(facts, item);
    assert.deepEqual(result.decision, decideApproval(facts));
    assert.notEqual(result.decision.outcome, "soft-warning");
    assert.equal(result.changedItem, null);
    assert.equal(result.notice, null);
    assert.equal(deriveChangedItemFromEvidence(facts, item), null);
  }
});

test("malformed previous version in evidence yields no notice without crashing", () => {
  const item = skillItem();
  const facts = makeFacts({
    evidence: {
      valid: true,
      scope: "skill",
      scopeId: "skill:writer",
      setting: "one-time-plus-updates",
      operations: ["download", "load"],
      itemId: "skill:writer",
      approvedVersion: "not-a-commit-id",
    },
  });

  const result = createUpdateNoticeFromEvidence(facts, item);
  assert.deepEqual(result.decision, decideApproval(facts));
  assert.equal(result.decision.outcome, "soft-warning");
  assert.equal(result.changedItem, null);
  assert.equal(result.notice, null);
  assert.equal(result.previousVersion, null);
  assert.equal(deriveChangedItemFromEvidence(facts, item), null);
});

test("never-ask grant with download permitted through load evidence derives notice", () => {
  const item = skillItem();
  const facts = makeFacts({
    operation: "download",
    scope: "belt",
    scopeId: "belt:alpha",
    setting: "never-ask",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId: "belt:alpha",
      setting: "never-ask",
      operations: ["load"],
      observedVersions: [{ itemId: "skill:writer", version: previousCommit }],
    },
  });

  const result = createUpdateNoticeFromEvidence(facts, item);
  assert.deepEqual(result.decision, decideApproval(facts));
  assert.equal(result.decision.outcome, "soft-warning");
  assert.equal(result.versionSource, "observed-scope");
  assert.equal(result.previousVersion, previousCommit);
  assert.equal(result.currentVersion, currentCommit);
  assert.equal(
    result.notice.changesUrl,
    `https://github.com/CompleteTech-Skills/ct-toolbelts/compare/${previousCommit}...${currentCommit}`,
  );
});

test("observedVersions is ignored when setting is not never-ask", () => {
  const item = skillItem();
  const facts = makeFacts({
    scope: "belt",
    scopeId: "belt:alpha",
    setting: "one-time-plus-updates",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId: "belt:alpha",
      setting: "one-time-plus-updates",
      operations: ["download", "load"],
      observedVersions: [{ itemId: "skill:writer", version: previousCommit }],
    },
  });

  const result = createUpdateNoticeFromEvidence(facts, item);
  assert.deepEqual(result.decision, decideApproval(facts));
  assert.equal(result.decision.outcome, "approval-required");
  assert.equal(result.changedItem, null);
  assert.equal(result.notice, null);
});

test("mutating caller changedFields after deriving does not mutate returned notice data", () => {
  const changedFields = ["description"];
  const item = toolItem("alpha-server", { changedFields });
  const facts = makeFacts({
    scope: "belt",
    scopeId: "belt:alpha",
    itemId: item.itemId,
    currentVersion: item.currentFingerprint,
    evidence: {
      valid: true,
      scope: "belt",
      scopeId: "belt:alpha",
      setting: "one-time-plus-updates",
      operations: ["download", "load"],
      itemId: item.itemId,
      approvedVersion: previousFingerprint,
    },
  });

  const result = createUpdateNoticeFromEvidence(facts, item);
  changedFields.push("inputSchema");
  assert.deepEqual(result.changedItem.changedFields, ["description"]);
  assert.deepEqual(result.notice.changedFields, ["description"]);
});
