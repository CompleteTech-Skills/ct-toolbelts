import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { explainApprovalVersionCoverage } from "../packages/core/src/approval-version-coverage.ts";
import { discloseApprovalWitnessVersions } from "../packages/core/src/approval-witness-version-disclosure.ts";

const ITEM = "github.com/example-org/skills/example";
const CURRENT = "a".repeat(40);
const PREVIOUS = "b".repeat(40);

function makeFacts(overrides = {}) {
  return {
    operation: "load",
    scope: "belt",
    scopeId: "belt:example",
    setting: "one-time",
    itemId: ITEM,
    currentVersion: CURRENT,
    isNewItem: false,
    scan: "passed",
    ...overrides,
  };
}

function makeRecord(overrides = {}) {
  return {
    valid: true,
    scope: "belt",
    scopeId: "belt:example",
    setting: "one-time",
    operations: ["load"],
    itemId: ITEM,
    approvedVersion: CURRENT,
    ...overrides,
  };
}

function makeSparseOps(prefix = ["load"], length = 2) {
  const ops = [...prefix];
  ops.length = length;
  return ops;
}

function jsonRoundTrip(value) {
  return JSON.parse(JSON.stringify(value));
}

function assertWitnessesAgreeWithCore(disclosure, facts, records) {
  assert.equal(disclosure.informationalOnly, true);
  assert.equal(disclosure.grantsPermission, false);
  assert.equal(disclosure.selectsWinningRecord, false);
  assert.equal(disclosure.combinesPermissions, false);
  assert.deepEqual(disclosure.noEvidence, decideApproval(facts));
  assert.equal(disclosure.witnesses.length, records.length);

  for (let i = 0; i < records.length; i += 1) {
    const witness = disclosure.witnesses[i];
    const slotExists = Object.hasOwn(records, i);
    assert.equal(witness.position, i);
    assert.equal(witness.slotExists, slotExists);
    if (!slotExists) {
      assert.equal(witness.evidenceSource, "missing-record");
      assert.equal(witness.coverage, null);
      assert.equal(witness.decision.outcome, "unverified");
      continue;
    }
    const record = records[i];
    const directFacts =
      record !== undefined ? { ...facts, evidence: record } : facts;
    const expectedDecision = decideApproval(directFacts);
    const expectedCoverage = explainApprovalVersionCoverage(directFacts);
    assert.deepEqual(witness.decision, expectedDecision);
    assert.deepEqual(witness.coverage, expectedCoverage);
    assert.equal(
      witness.explicitApprovalVersion,
      expectedCoverage.explicitApprovalVersion,
    );
    assert.deepEqual(
      witness.matchingHistoryVersions,
      expectedCoverage.matchingHistoryVersions,
    );
    assert.equal(
      witness.operationExplicitlyListed,
      expectedCoverage.operationExplicitlyListed,
    );
  }
}

test("rejects sparse operations before and after JSON conversion for exact and changed versions", () => {
  const sparseOps = makeSparseOps(["load"], 2);
  const sparseRecord = makeRecord({ operations: sparseOps });
  const roundTrippedRecord = jsonRoundTrip(sparseRecord);

  assert.equal(Object.hasOwn(sparseRecord.operations, 1), false);
  assert.equal(roundTrippedRecord.operations[1], null);

  for (const currentVersion of [CURRENT, PREVIOUS]) {
    for (const setting of ["one-time", "one-time-plus-updates"]) {
      const facts = makeFacts({ setting, currentVersion });
      const sparseWithSetting = { ...sparseRecord, setting };
      const jsonWithSetting = { ...roundTrippedRecord, setting };

      for (const record of [sparseWithSetting, jsonWithSetting]) {
        const directFacts = { ...facts, evidence: record };
        const expected = decideApproval(directFacts);
        const coverage = explainApprovalVersionCoverage(directFacts);

        assert.deepEqual(coverage.decision, expected);
        assert.equal(coverage.decision.outcome, "approval-required");
        assert.equal(coverage.explicitApprovalVersion, null);
        assert.equal(coverage.operationExplicitlyListed, false);
        assert.deepEqual(coverage.matchingHistoryVersions, []);
      }

      const validRecord = makeRecord({ setting, approvedVersion: CURRENT });
      const records = [validRecord, sparseWithSetting, jsonWithSetting];
      const disclosure = discloseApprovalWitnessVersions({ facts, records });
      assertWitnessesAgreeWithCore(disclosure, facts, records);

      const expectedValidOutcome =
        currentVersion === CURRENT
          ? "allowed"
          : setting === "one-time"
            ? "approval-required"
            : "soft-warning";
      assert.equal(
        disclosure.witnesses[0].decision.outcome,
        expectedValidOutcome,
      );
      assert.equal(disclosure.witnesses[0].evidenceSource, "explicit-approval");
      assert.equal(disclosure.witnesses[0].explicitApprovalVersion, CURRENT);
      assert.equal(disclosure.witnesses[0].operationExplicitlyListed, true);

      assert.equal(
        disclosure.witnesses[1].evidenceSource,
        "absent-version-evidence",
      );
      assert.equal(disclosure.witnesses[1].explicitApprovalVersion, null);
      assert.equal(disclosure.witnesses[1].operationExplicitlyListed, false);

      assert.equal(
        disclosure.witnesses[2].evidenceSource,
        "absent-version-evidence",
      );
      assert.equal(disclosure.witnesses[2].explicitApprovalVersion, null);
      assert.equal(disclosure.witnesses[2].operationExplicitlyListed, false);

      const rejectedGroup = disclosure.outcomeGroups.find(
        (group) => group.outcome === "approval-required",
      );
      assert.ok(rejectedGroup);
      assert.deepEqual(rejectedGroup.evidenceSources, [
        ...(expectedValidOutcome === "approval-required"
          ? ["explicit-approval"]
          : []),
        "absent-version-evidence",
      ]);
      assert.deepEqual(
        rejectedGroup.explicitApprovalVersions,
        expectedValidOutcome === "approval-required" ? [CURRENT] : [],
      );
    }
  }
});

test("rejects mixed valid and invalid operations while preserving valid partial coverage", () => {
  const facts = makeFacts({ setting: "one-time-plus-updates" });
  const validPartial = makeRecord({
    setting: "one-time-plus-updates",
    operations: ["search"],
  });
  const unknownOp = makeRecord({
    setting: "one-time-plus-updates",
    operations: ["load", "delete"],
  });
  const undefinedOp = makeRecord({
    setting: "one-time-plus-updates",
    operations: ["load", undefined],
  });
  const nullOp = makeRecord({
    setting: "one-time-plus-updates",
    operations: ["load", null],
  });
  const validLoad = makeRecord({
    setting: "one-time-plus-updates",
    operations: ["load"],
  });

  const records = [validPartial, unknownOp, undefinedOp, nullOp, validLoad];
  const disclosure = discloseApprovalWitnessVersions({ facts, records });
  assertWitnessesAgreeWithCore(disclosure, facts, records);

  for (const idx of [0, 1, 2, 3]) {
    assert.equal(
      disclosure.witnesses[idx].decision.outcome,
      "approval-required",
    );
    assert.equal(
      disclosure.witnesses[idx].evidenceSource,
      "absent-version-evidence",
    );
    assert.equal(disclosure.witnesses[idx].explicitApprovalVersion, null);
    assert.equal(disclosure.witnesses[idx].operationExplicitlyListed, false);
  }

  assert.equal(disclosure.witnesses[4].decision.outcome, "allowed");
  assert.equal(disclosure.witnesses[4].evidenceSource, "explicit-approval");
  assert.equal(disclosure.witnesses[4].explicitApprovalVersion, CURRENT);
  assert.equal(disclosure.witnesses[4].operationExplicitlyListed, true);

  assert.equal(disclosure.hasMixedExplanations, false);
  assert.deepEqual(disclosure.mixedOutcomeGroups, []);
  const rejectedGroup = disclosure.outcomeGroups.find(
    (g) => g.outcome === "approval-required",
  );
  assert.ok(rejectedGroup);
  assert.deepEqual(rejectedGroup.positions, [0, 1, 2, 3]);
  assert.equal(rejectedGroup.distinctExplanationCount, 1);
  assert.deepEqual(rejectedGroup.explicitApprovalVersions, []);
});

test("keeps indirect download rule for valid load-only records and blocks incomplete ones", () => {
  const facts = makeFacts({
    operation: "download",
    scope: "provider",
    scopeId: "provider:example",
    setting: "never-ask",
    scan: "passed",
  });
  const validIndirect = makeRecord({
    scope: "provider",
    scopeId: "provider:example",
    setting: "never-ask",
    operations: ["load"],
    approvedVersion: CURRENT,
  });
  const sparseIndirect = makeRecord({
    scope: "provider",
    scopeId: "provider:example",
    setting: "never-ask",
    operations: makeSparseOps(["load"], 2),
    approvedVersion: CURRENT,
  });
  const mixedIndirect = makeRecord({
    scope: "provider",
    scopeId: "provider:example",
    setting: "never-ask",
    operations: ["load", "invalid-op"],
    approvedVersion: CURRENT,
  });

  const records = [validIndirect, sparseIndirect, mixedIndirect];
  const disclosure = discloseApprovalWitnessVersions({ facts, records });
  assertWitnessesAgreeWithCore(disclosure, facts, records);

  assert.equal(disclosure.witnesses[0].decision.outcome, "allowed");
  assert.equal(disclosure.witnesses[0].operationExplicitlyListed, false);
  assert.equal(disclosure.witnesses[0].explicitApprovalVersion, CURRENT);
  assert.equal(disclosure.witnesses[0].evidenceSource, "explicit-approval");

  for (const idx of [1, 2]) {
    assert.equal(
      disclosure.witnesses[idx].decision.outcome,
      "approval-required",
    );
    assert.equal(disclosure.witnesses[idx].operationExplicitlyListed, false);
    assert.equal(disclosure.witnesses[idx].explicitApprovalVersion, null);
    assert.equal(
      disclosure.witnesses[idx].evidenceSource,
      "absent-version-evidence",
    );
  }
});

test("distinguishes observed history from explicit approval when operations list is incomplete", () => {
  const facts = makeFacts({
    scope: "organization",
    scopeId: "org:example",
    setting: "never-ask",
    currentVersion: CURRENT,
  });
  const validWithHistory = makeRecord({
    scope: "organization",
    scopeId: "org:example",
    setting: "never-ask",
    operations: ["load"],
    approvedVersion: CURRENT,
    observedVersions: [{ itemId: ITEM, version: CURRENT }],
  });
  const sparseWithHistory = makeRecord({
    scope: "organization",
    scopeId: "org:example",
    setting: "never-ask",
    operations: makeSparseOps(["load"], 2),
    approvedVersion: CURRENT,
    observedVersions: [{ itemId: ITEM, version: CURRENT }],
  });
  const invalidOpWithHistory = makeRecord({
    scope: "organization",
    scopeId: "org:example",
    setting: "never-ask",
    operations: ["load", "unknown"],
    approvedVersion: CURRENT,
    observedVersions: [{ itemId: ITEM, version: CURRENT }],
  });

  const records = [validWithHistory, sparseWithHistory, invalidOpWithHistory];
  const disclosure = discloseApprovalWitnessVersions({ facts, records });
  assertWitnessesAgreeWithCore(disclosure, facts, records);

  assert.equal(disclosure.witnesses[0].decision.outcome, "allowed");
  assert.equal(
    disclosure.witnesses[0].evidenceSource,
    "explicit-and-observed-history",
  );
  assert.equal(disclosure.witnesses[0].explicitApprovalVersion, CURRENT);
  assert.deepEqual(disclosure.witnesses[0].matchingHistoryVersions, [CURRENT]);

  for (const idx of [1, 2]) {
    assert.equal(
      disclosure.witnesses[idx].decision.outcome,
      "approval-required",
    );
    assert.equal(disclosure.witnesses[idx].evidenceSource, "observed-history");
    assert.equal(disclosure.witnesses[idx].explicitApprovalVersion, null);
    assert.deepEqual(disclosure.witnesses[idx].matchingHistoryVersions, [
      CURRENT,
    ]);
    assert.equal(disclosure.witnesses[idx].operationExplicitlyListed, false);
  }
});

test("paused failed-scan status never reports explicit coverage for incomplete operations", () => {
  const facts = makeFacts({
    scope: "belt",
    scopeId: "belt:example",
    setting: "one-time",
    scan: "failed",
  });
  const validRecord = makeRecord({ operations: ["load"] });
  const sparseRecord = makeRecord({ operations: makeSparseOps(["load"], 2) });
  const invalidOpRecord = makeRecord({ operations: ["load", "bad"] });

  const records = [validRecord, sparseRecord, invalidOpRecord];
  const disclosure = discloseApprovalWitnessVersions({ facts, records });
  assertWitnessesAgreeWithCore(disclosure, facts, records);

  for (const witness of disclosure.witnesses) {
    assert.equal(witness.decision.outcome, "paused");
    assert.equal(witness.decision.requiresHumanApproval, true);
  }

  assert.equal(disclosure.witnesses[0].evidenceSource, "explicit-approval");
  assert.equal(disclosure.witnesses[0].explicitApprovalVersion, CURRENT);
  assert.equal(disclosure.witnesses[0].operationExplicitlyListed, true);

  for (const idx of [1, 2]) {
    assert.equal(
      disclosure.witnesses[idx].evidenceSource,
      "absent-version-evidence",
    );
    assert.equal(disclosure.witnesses[idx].explicitApprovalVersion, null);
    assert.equal(disclosure.witnesses[idx].operationExplicitlyListed, false);
  }

  assert.equal(disclosure.hasMixedExplanations, true);
  assert.deepEqual(disclosure.mixedOutcomeGroups, ["paused"]);
  const pausedGroup = disclosure.outcomeGroups[0];
  assert.equal(pausedGroup.outcome, "paused");
  assert.deepEqual(pausedGroup.positions, [0, 1, 2]);
  assert.deepEqual(pausedGroup.evidenceSources, [
    "explicit-approval",
    "absent-version-evidence",
  ]);
  assert.deepEqual(pausedGroup.explicitApprovalVersions, [CURRENT]);
  assert.equal(pausedGroup.distinctExplanationCount, 2);
});
