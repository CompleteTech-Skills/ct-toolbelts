import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import {
  reconcileApprovalRepeatedAttemptDecisions,
  summarizeApprovalRepeatedAttemptAmbiguity,
} from "../packages/core/src/approval-repeated-attempt-ambiguity.ts";

const VERSION_A = `sha256:${"a".repeat(64)}`;
const VERSION_B = `sha256:${"b".repeat(64)}`;
const SKILL_ID = "skill:writer";

function stageItem(kind, itemId, version, operation, overrides = {}) {
  const setting = overrides.setting ?? "one-time";
  const scope =
    overrides.scope ??
    (kind === "tool" || setting === "never-ask" ? "belt" : "skill");
  const scopeId =
    overrides.scopeId ?? (scope === "belt" ? "belt:writing" : itemId);
  const evidence =
    overrides.includeEvidence === false
      ? undefined
      : {
          valid: true,
          scope,
          scopeId,
          setting,
          operations: [operation],
          itemId,
          approvedVersion: version,
          ...(overrides.evidenceOverrides ?? {}),
        };
  const facts = {
    operation,
    scope,
    scopeId,
    setting,
    itemId,
    currentVersion: version,
    isNewItem: overrides.isNewItem ?? false,
    scan: overrides.scan ?? (operation === "download" ? "missing" : "passed"),
    ...(evidence ? { evidence } : {}),
    ...(overrides.facts ?? {}),
  };
  const direct = decideApproval(facts);
  return {
    kind,
    itemId,
    version,
    facts,
    decision: overrides.decision ?? direct,
  };
}

function findGroup(groups, kind, itemId, version = VERSION_A) {
  return groups.find(
    (group) =>
      group.kind === kind &&
      group.itemId === itemId &&
      group.version === version,
  );
}

test("equal displayed outcomes with different direct results expose hidden ambiguity", () => {
  const allowedDownload = stageItem("skill", SKILL_ID, VERSION_A, "download");
  const allowedLoad = stageItem("skill", SKILL_ID, VERSION_A, "load");
  const stalePausedLoad = stageItem("skill", SKILL_ID, VERSION_A, "load", {
    scan: "failed",
    decision: allowedLoad.decision,
  });

  const lists = {
    download: [allowedDownload, allowedDownload],
    load: [allowedLoad, stalePausedLoad],
  };

  const originalSummary = summarizeApprovalRepeatedAttemptAmbiguity(lists);
  assert.equal(originalSummary.length, 1);
  assert.equal(originalSummary[0].classification, "interchangeable-repeats");

  const [group] = reconcileApprovalRepeatedAttemptDecisions(lists);
  assert.equal(group.displayed.classification, "interchangeable-repeats");
  assert.equal(group.direct.classification, "ambiguous-repeats");
  assert.equal(group.classificationChanged, true);
  assert.equal(group.interchangeabilityChanged, true);
  assert.equal(group.decisionMismatchCount, 1);
  assert.equal(group.outcomeMismatchCount, 1);
  assert.deepEqual(
    group.direct.load.map(({ outcome, attempts, unmatchedAttempts }) => ({
      outcome,
      attempts,
      unmatchedAttempts,
    })),
    [
      { outcome: "allowed", attempts: 1, unmatchedAttempts: null },
      { outcome: "paused", attempts: 1, unmatchedAttempts: null },
    ],
  );
  assert.deepEqual(group.mismatches, [
    {
      operation: "load",
      kind: "skill",
      itemId: SKILL_ID,
      version: VERSION_A,
      displayedOutcome: "allowed",
      directOutcome: "paused",
      count: 1,
      outcomeChanged: true,
      reasonChangedCount: 1,
      requiresHumanApprovalChangedCount: 1,
    },
  ]);
});

test("different displayed outcomes with equal direct results clear false ambiguity", () => {
  const allowedDownload = stageItem("skill", SKILL_ID, VERSION_A, "download");
  const allowedLoad = stageItem("skill", SKILL_ID, VERSION_A, "load");
  const staleAllowedLoad = stageItem("skill", SKILL_ID, VERSION_A, "load", {
    scan: "passed",
    decision: {
      outcome: "paused",
      reason: "Stale failed scan display.",
      requiresHumanApproval: true,
    },
  });

  const [group] = reconcileApprovalRepeatedAttemptDecisions({
    download: [allowedDownload, allowedDownload],
    load: [allowedLoad, staleAllowedLoad],
  });

  assert.equal(group.displayed.classification, "ambiguous-repeats");
  assert.equal(group.direct.classification, "interchangeable-repeats");
  assert.equal(group.classificationChanged, true);
  assert.equal(group.interchangeabilityChanged, true);
  assert.equal(group.decisionMismatchCount, 1);
  assert.equal(group.outcomeMismatchCount, 1);
  assert.deepEqual(
    group.direct.load.map(({ outcome, attempts, unmatchedAttempts }) => ({
      outcome,
      attempts,
      unmatchedAttempts,
    })),
    [{ outcome: "allowed", attempts: 2, unmatchedAttempts: 0 }],
  );
  assert.deepEqual(group.mismatches, [
    {
      operation: "load",
      kind: "skill",
      itemId: SKILL_ID,
      version: VERSION_A,
      displayedOutcome: "paused",
      directOutcome: "allowed",
      count: 1,
      outcomeChanged: true,
      reasonChangedCount: 1,
      requiresHumanApprovalChangedCount: 1,
    },
  ]);
});

test("unequal attempt counts preserve unmatched totals when stale outcomes change ambiguity", () => {
  const allowedDownload = stageItem("skill", SKILL_ID, VERSION_A, "download");
  const staleDownload = stageItem("skill", SKILL_ID, VERSION_A, "download", {
    includeEvidence: false,
    decision: allowedDownload.decision,
  });
  const allowedLoad = stageItem("skill", SKILL_ID, VERSION_A, "load");

  const [group] = reconcileApprovalRepeatedAttemptDecisions({
    download: [allowedDownload, staleDownload],
    load: [allowedLoad],
  });

  assert.equal(group.displayed.classification, "interchangeable-repeats");
  assert.equal(group.displayed.unmatchedAttempts, 1);
  assert.equal(group.displayed.download[0].unmatchedAttempts, 1);
  assert.equal(group.direct.classification, "ambiguous-repeats");
  assert.equal(group.direct.unmatchedAttempts, 1);
  assert.deepEqual(
    group.direct.download.map(({ outcome, attempts, unmatchedAttempts }) => ({
      outcome,
      attempts,
      unmatchedAttempts,
    })),
    [
      { outcome: "allowed", attempts: 1, unmatchedAttempts: null },
      { outcome: "approval-required", attempts: 1, unmatchedAttempts: null },
    ],
  );
  assert.equal(group.classificationChanged, true);
  assert.equal(group.interchangeabilityChanged, true);
  assert.equal(group.mismatches[0].operation, "download");
  assert.equal(group.mismatches[0].displayedOutcome, "allowed");
  assert.equal(group.mismatches[0].directOutcome, "approval-required");

  const [downloadOnly] = reconcileApprovalRepeatedAttemptDecisions({
    download: [staleDownload],
    load: [],
  });
  assert.equal(downloadOnly.displayed.classification, "unmatched");
  assert.equal(downloadOnly.direct.classification, "unmatched");
  assert.equal(downloadOnly.direct.unmatchedAttempts, 1);
  assert.equal(downloadOnly.classificationChanged, false);
  assert.equal(downloadOnly.outcomeMismatchCount, 1);
});

test("distinguishes mismatches by operation, kind, exact tool ID across servers, and version", () => {
  const toolServerA = "server-a/search";
  const toolServerB = "server-b/search";
  const allowedDownloadA = stageItem(
    "tool",
    toolServerA,
    VERSION_A,
    "download",
  );
  const staleDownloadA = stageItem("tool", toolServerA, VERSION_A, "download", {
    includeEvidence: false,
    decision: allowedDownloadA.decision,
  });
  const allowedLoadA = stageItem("tool", toolServerA, VERSION_A, "load");
  const allowedDownloadB = stageItem(
    "tool",
    toolServerB,
    VERSION_A,
    "download",
  );
  const allowedLoadB = stageItem("tool", toolServerB, VERSION_A, "load");
  const skillSameIdDownload = stageItem(
    "skill",
    toolServerA,
    VERSION_A,
    "download",
    { scope: "skill", scopeId: toolServerA },
  );
  const skillSameIdLoad = stageItem("skill", toolServerA, VERSION_A, "load", {
    scope: "skill",
    scopeId: toolServerA,
  });
  const versionBDownload = stageItem(
    "tool",
    toolServerA,
    VERSION_B,
    "download",
  );
  const versionBLoad = stageItem("tool", toolServerA, VERSION_B, "load");

  const groups = reconcileApprovalRepeatedAttemptDecisions({
    download: [
      allowedDownloadA,
      staleDownloadA,
      allowedDownloadB,
      allowedDownloadB,
      skillSameIdDownload,
      versionBDownload,
    ],
    load: [
      allowedLoadA,
      allowedLoadA,
      allowedLoadB,
      allowedLoadB,
      skillSameIdLoad,
      versionBLoad,
    ],
  });

  assert.equal(groups.length, 4);

  const groupToolA = findGroup(groups, "tool", toolServerA, VERSION_A);
  assert.equal(groupToolA.decisionMismatchCount, 1);
  assert.equal(groupToolA.mismatches[0].operation, "download");
  assert.equal(groupToolA.mismatches[0].itemId, toolServerA);
  assert.equal(groupToolA.interchangeabilityChanged, true);

  const groupToolB = findGroup(groups, "tool", toolServerB, VERSION_A);
  assert.equal(groupToolB.decisionMismatchCount, 0);
  assert.equal(groupToolB.classificationChanged, false);
  assert.deepEqual(groupToolB.mismatches, []);

  const groupSkill = findGroup(groups, "skill", toolServerA, VERSION_A);
  assert.equal(groupSkill.decisionMismatchCount, 0);
  assert.equal(groupSkill.direct.classification, "unique-pair");

  const groupToolAV2 = findGroup(groups, "tool", toolServerA, VERSION_B);
  assert.equal(groupToolAV2.decisionMismatchCount, 0);
  assert.equal(groupToolAV2.direct.classification, "unique-pair");
});

test("paused item from failed scan is flagged under every approval setting", () => {
  for (const setting of ["one-time", "one-time-plus-updates", "never-ask"]) {
    const scope = setting === "never-ask" ? "belt" : "skill";
    const scopeId = setting === "never-ask" ? "belt:writing" : SKILL_ID;
    const download = stageItem("skill", SKILL_ID, VERSION_A, "download", {
      setting,
      scope,
      scopeId,
    });
    const staleAllowedLoad = stageItem("skill", SKILL_ID, VERSION_A, "load", {
      setting,
      scope,
      scopeId,
      scan: "failed",
      decision: {
        outcome: "allowed",
        reason: "Cached stale approval.",
        requiresHumanApproval: false,
      },
    });

    const [group] = reconcileApprovalRepeatedAttemptDecisions({
      download: [download],
      load: [staleAllowedLoad],
    });

    assert.equal(group.direct.load[0].outcome, "paused", setting);
    assert.equal(group.displayed.load[0].outcome, "allowed", setting);
    assert.equal(group.outcomeMismatchCount, 1, setting);
    assert.deepEqual(
      group.mismatches.map((entry) => ({
        operation: entry.operation,
        displayedOutcome: entry.displayedOutcome,
        directOutcome: entry.directOutcome,
        requiresHumanApprovalChangedCount:
          entry.requiresHumanApprovalChangedCount,
      })),
      [
        {
          operation: "load",
          displayedOutcome: "allowed",
          directOutcome: "paused",
          requiresHumanApprovalChangedCount: 1,
        },
      ],
      setting,
    );
  }
});

test("reordering attempts preserves group totals and mismatches", () => {
  const downloadA1 = stageItem("skill", SKILL_ID, VERSION_A, "download");
  const downloadA2 = stageItem("skill", SKILL_ID, VERSION_A, "download", {
    includeEvidence: false,
    decision: downloadA1.decision,
  });
  const loadA1 = stageItem("skill", SKILL_ID, VERSION_A, "load");
  const loadA2 = stageItem("skill", SKILL_ID, VERSION_A, "load", {
    scan: "failed",
    decision: loadA1.decision,
  });
  const downloadB = stageItem("tool", "server-a/search", VERSION_B, "download");
  const loadB = stageItem("tool", "server-a/search", VERSION_B, "load");

  const first = reconcileApprovalRepeatedAttemptDecisions({
    download: [downloadA1, downloadB, downloadA2],
    load: [loadA1, loadB, loadA2],
  });
  const reordered = reconcileApprovalRepeatedAttemptDecisions({
    download: [downloadA2, downloadA1, downloadB],
    load: [loadB, loadA2, loadA1],
  });

  assert.deepEqual(first, reordered);
});

test("detects stale reason or review flag even when outcome matches", () => {
  const download = stageItem("skill", SKILL_ID, VERSION_A, "download");
  const load = stageItem("skill", SKILL_ID, VERSION_A, "load");
  const staleReasonLoad = stageItem("skill", SKILL_ID, VERSION_A, "load", {
    decision: {
      outcome: "allowed",
      reason: "Outdated displayed reason.",
      requiresHumanApproval: true,
    },
  });

  const [group] = reconcileApprovalRepeatedAttemptDecisions({
    download: [download, download],
    load: [load, staleReasonLoad],
  });

  assert.equal(group.classificationChanged, false);
  assert.equal(group.decisionMismatchCount, 1);
  assert.equal(group.outcomeMismatchCount, 0);
  assert.deepEqual(group.mismatches, [
    {
      operation: "load",
      kind: "skill",
      itemId: SKILL_ID,
      version: VERSION_A,
      displayedOutcome: "allowed",
      directOutcome: "allowed",
      count: 1,
      outcomeChanged: false,
      reasonChangedCount: 1,
      requiresHumanApprovalChangedCount: 1,
    },
  ]);
});

test("reuses stage validation and leaves inputs unmodified", () => {
  const wrongOperation = stageItem("skill", SKILL_ID, VERSION_A, "load");
  assert.throws(
    () =>
      reconcileApprovalRepeatedAttemptDecisions({
        download: [wrongOperation],
        load: [],
      }),
    /download stage facts must use the download operation/,
  );

  const mismatchedId = {
    ...stageItem("skill", SKILL_ID, VERSION_A, "download"),
    itemId: "skill:other",
  };
  assert.throws(
    () =>
      reconcileApprovalRepeatedAttemptDecisions({
        download: [mismatchedId],
        load: [],
      }),
    /facts item ID must match the stage item ID/,
  );

  const mismatchedVersion = {
    ...stageItem("skill", SKILL_ID, VERSION_A, "load"),
    version: VERSION_B,
  };
  assert.throws(
    () =>
      reconcileApprovalRepeatedAttemptDecisions({
        download: [],
        load: [mismatchedVersion],
      }),
    /facts current version must match the stage version/,
  );

  const missingEvidenceLoad = stageItem("skill", SKILL_ID, VERSION_A, "load", {
    includeEvidence: false,
  });
  const allowedDownload = stageItem("skill", SKILL_ID, VERSION_A, "download");
  const lists = Object.freeze({
    download: Object.freeze([Object.freeze(allowedDownload)]),
    load: Object.freeze([Object.freeze(missingEvidenceLoad)]),
  });

  const [group] = reconcileApprovalRepeatedAttemptDecisions(lists);
  assert.equal(group.direct.download[0].outcome, "allowed");
  assert.equal(group.direct.load[0].outcome, "approval-required");
  assert.equal(Object.isFrozen(group), true);
  assert.equal(Object.isFrozen(group.mismatches), true);
  assert.equal(lists.load[0].facts.evidence, undefined);
});
