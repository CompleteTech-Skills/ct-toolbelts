import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { explainApprovalVersionCoverage } from "../packages/core/src/approval-version-coverage.ts";
import { discloseApprovalWitnessVersions } from "../packages/core/src/approval-witness-version-disclosure.ts";

const ITEM = "github.com/example-org/skills/example";
const OTHER_ITEM = "github.com/example-org/skills/other";
const CURRENT = "a".repeat(40);
const PREVIOUS_A = "b".repeat(40);
const PREVIOUS_B = "c".repeat(40);

function freeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

function makeFacts(overrides = {}) {
  return freeze({
    operation: "load",
    scope: "belt",
    scopeId: "belt:example",
    setting: "one-time-plus-updates",
    itemId: ITEM,
    currentVersion: CURRENT,
    isNewItem: false,
    scan: "passed",
    ...overrides,
  });
}

function makeRecord(overrides = {}) {
  return freeze({
    valid: true,
    scope: "belt",
    scopeId: "belt:example",
    setting: "one-time-plus-updates",
    operations: ["load"],
    itemId: ITEM,
    approvedVersion: CURRENT,
    ...overrides,
  });
}

function assertWitnessDecisionsMatchCore(disclosure, facts, records) {
  assert.equal(disclosure.informationalOnly, true);
  assert.equal(disclosure.grantsPermission, false);
  assert.equal(disclosure.selectsWinningRecord, false);
  assert.equal(disclosure.combinesPermissions, false);
  assert.deepEqual(disclosure.noEvidence, decideApproval(facts));
  assert.equal(disclosure.witnesses.length, records.length);

  for (let position = 0; position < records.length; position += 1) {
    const witness = disclosure.witnesses[position];
    const slotExists = Object.hasOwn(records, position);
    assert.equal(witness.position, position);
    assert.equal(witness.slotExists, slotExists);

    if (!slotExists) {
      assert.equal(witness.present, false);
      assert.equal(witness.evidenceSource, "missing-record");
      assert.equal(witness.coverage, null);
      assert.equal(witness.decision.outcome, "unverified");
      assert.equal(witness.decision.requiresHumanApproval, true);
      continue;
    }

    const record = records[position];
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

test("flags mixed explanations when identical soft-warning comes from different earlier versions", () => {
  const facts = makeFacts({ setting: "one-time-plus-updates" });
  const priorA = makeRecord({ approvedVersion: PREVIOUS_A });
  const priorB = makeRecord({ approvedVersion: PREVIOUS_B });
  const records = freeze([priorA, priorB]);

  const disclosure = discloseApprovalWitnessVersions({ facts, records });
  assertWitnessDecisionsMatchCore(disclosure, facts, records);

  assert.equal(disclosure.hasMixedExplanations, true);
  assert.deepEqual(disclosure.mixedOutcomeGroups, ["soft-warning"]);
  assert.equal(disclosure.outcomeGroups.length, 1);

  const group = disclosure.outcomeGroups[0];
  assert.equal(group.outcome, "soft-warning");
  assert.deepEqual(group.positions, [0, 1]);
  assert.equal(group.witnessCount, 2);
  assert.equal(group.soleWitnessPosition, null);
  assert.deepEqual(group.evidenceSources, ["explicit-approval"]);
  assert.deepEqual(group.explicitApprovalVersions, [PREVIOUS_A, PREVIOUS_B]);
  assert.deepEqual(group.matchingHistoryVersions, []);
  assert.equal(group.distinctExplanationCount, 2);
  assert.equal(group.hasMixedExplanations, true);

  assert.equal(disclosure.witnesses[0].soleWitnessForOutcome, false);
  assert.equal(disclosure.witnesses[1].soleWitnessForOutcome, false);
  assert.equal(Object.isFrozen(disclosure), true);
  assert.equal(Object.isFrozen(disclosure.witnesses), true);
  assert.equal(Object.isFrozen(disclosure.outcomeGroups), true);
  assert.equal(Object.isFrozen(disclosure.mixedOutcomeGroups), true);
});

test("does not flag mixed explanations when two records share the exact same version reason", () => {
  const facts = makeFacts({ setting: "one-time-plus-updates" });
  const first = makeRecord({ approvedVersion: PREVIOUS_A });
  const second = makeRecord({ approvedVersion: PREVIOUS_A });
  const records = freeze([first, second]);

  const disclosure = discloseApprovalWitnessVersions({ facts, records });
  assertWitnessDecisionsMatchCore(disclosure, facts, records);

  assert.equal(disclosure.hasMixedExplanations, false);
  assert.deepEqual(disclosure.mixedOutcomeGroups, []);
  assert.equal(disclosure.outcomeGroups[0].distinctExplanationCount, 1);
  assert.equal(disclosure.outcomeGroups[0].hasMixedExplanations, false);
  assert.equal(
    disclosure.witnesses[0].explanationKey,
    disclosure.witnesses[1].explanationKey,
  );
});

test("distinguishes explicit approval, observed history alone, and combined evidence for the same outcome", () => {
  const facts = makeFacts({
    scope: "organization",
    scopeId: "org:example",
    setting: "never-ask",
  });
  const explicitOnly = makeRecord({
    scope: "organization",
    scopeId: "org:example",
    setting: "never-ask",
    itemId: ITEM,
    approvedVersion: PREVIOUS_A,
  });
  const historyOnly = makeRecord({
    scope: "organization",
    scopeId: "org:example",
    setting: "never-ask",
    itemId: undefined,
    approvedVersion: undefined,
    observedVersions: [{ itemId: ITEM, version: PREVIOUS_A }],
  });
  const explicitAndHistory = makeRecord({
    scope: "organization",
    scopeId: "org:example",
    setting: "never-ask",
    itemId: ITEM,
    approvedVersion: PREVIOUS_A,
    observedVersions: [{ itemId: ITEM, version: PREVIOUS_A }],
  });
  const records = freeze([explicitOnly, historyOnly, explicitAndHistory]);

  const disclosure = discloseApprovalWitnessVersions({ facts, records });
  assertWitnessDecisionsMatchCore(disclosure, facts, records);

  assert.deepEqual(
    disclosure.witnesses.map((w) => w.evidenceSource),
    ["explicit-approval", "observed-history", "explicit-and-observed-history"],
  );
  assert.equal(disclosure.witnesses[0].explicitApprovalVersion, PREVIOUS_A);
  assert.deepEqual(disclosure.witnesses[0].matchingHistoryVersions, []);

  assert.equal(disclosure.witnesses[1].explicitApprovalVersion, null);
  assert.deepEqual(disclosure.witnesses[1].matchingHistoryVersions, [
    PREVIOUS_A,
  ]);

  assert.equal(disclosure.witnesses[2].explicitApprovalVersion, PREVIOUS_A);
  assert.deepEqual(disclosure.witnesses[2].matchingHistoryVersions, [
    PREVIOUS_A,
  ]);

  assert.equal(disclosure.hasMixedExplanations, true);
  assert.deepEqual(disclosure.mixedOutcomeGroups, ["soft-warning"]);
  const group = disclosure.outcomeGroups[0];
  assert.equal(group.distinctExplanationCount, 3);
  assert.deepEqual(group.evidenceSources, [
    "explicit-approval",
    "observed-history",
    "explicit-and-observed-history",
  ]);
});

test("distinguishes sparse missing slots, explicit undefined records, and absent version evidence", () => {
  const facts = makeFacts({
    scope: "organization",
    scopeId: "org:example",
    setting: "never-ask",
  });
  const absentVersion = makeRecord({
    scope: "organization",
    scopeId: "org:example",
    setting: "never-ask",
    itemId: undefined,
    approvedVersion: undefined,
  });
  const records = new Array(3);
  records[1] = undefined;
  records[2] = absentVersion;
  // records[0] is intentionally left as a sparse hole.

  const disclosure = discloseApprovalWitnessVersions({ facts, records });
  assertWitnessDecisionsMatchCore(disclosure, facts, records);

  assert.equal(disclosure.witnesses[0].slotExists, false);
  assert.equal(disclosure.witnesses[0].present, false);
  assert.equal(disclosure.witnesses[0].evidenceSource, "missing-record");
  assert.equal(disclosure.witnesses[0].coverage, null);
  assert.equal(disclosure.witnesses[0].decision.outcome, "unverified");

  assert.equal(disclosure.witnesses[1].slotExists, true);
  assert.equal(disclosure.witnesses[1].present, false);
  assert.equal(
    disclosure.witnesses[1].evidenceSource,
    "absent-version-evidence",
  );
  assert.equal(disclosure.witnesses[1].decision.outcome, "approval-required");

  assert.equal(disclosure.witnesses[2].slotExists, true);
  assert.equal(disclosure.witnesses[2].present, true);
  assert.equal(
    disclosure.witnesses[2].evidenceSource,
    "absent-version-evidence",
  );
  assert.equal(disclosure.witnesses[2].decision.outcome, "unverified");

  assert.equal(disclosure.hasMixedExplanations, true);
  assert.deepEqual(disclosure.mixedOutcomeGroups, ["unverified"]);
  const unverifiedGroup = disclosure.outcomeGroups.find(
    (g) => g.outcome === "unverified",
  );
  assert.ok(unverifiedGroup);
  assert.deepEqual(unverifiedGroup.positions, [0, 2]);
  assert.deepEqual(unverifiedGroup.evidenceSources, [
    "missing-record",
    "absent-version-evidence",
  ]);
});

test("keeps mismatched scope, scopeId, setting, and item records from claiming explicit approval", () => {
  const facts = makeFacts({
    scope: "belt",
    scopeId: "belt:example",
    setting: "one-time",
    itemId: ITEM,
  });
  const wrongScope = makeRecord({
    scope: "organization",
    scopeId: "belt:example",
    setting: "one-time",
    approvedVersion: CURRENT,
  });
  const wrongScopeId = makeRecord({
    scope: "belt",
    scopeId: "belt:other",
    setting: "one-time",
    approvedVersion: CURRENT,
  });
  const wrongSetting = makeRecord({
    scope: "belt",
    scopeId: "belt:example",
    setting: "one-time-plus-updates",
    approvedVersion: CURRENT,
  });
  const wrongItem = makeRecord({
    scope: "belt",
    scopeId: "belt:example",
    setting: "one-time",
    itemId: OTHER_ITEM,
    approvedVersion: CURRENT,
  });
  const matching = makeRecord({
    scope: "belt",
    scopeId: "belt:example",
    setting: "one-time",
    itemId: ITEM,
    approvedVersion: CURRENT,
  });
  const records = freeze([
    wrongScope,
    wrongScopeId,
    wrongSetting,
    wrongItem,
    matching,
  ]);

  const disclosure = discloseApprovalWitnessVersions({ facts, records });
  assertWitnessDecisionsMatchCore(disclosure, facts, records);

  for (let i = 0; i < 4; i += 1) {
    assert.equal(disclosure.witnesses[i].decision.outcome, "approval-required");
    assert.equal(disclosure.witnesses[i].decision.requiresHumanApproval, true);
    assert.equal(
      disclosure.witnesses[i].evidenceSource,
      "absent-version-evidence",
    );
    assert.equal(disclosure.witnesses[i].explicitApprovalVersion, null);
    assert.deepEqual(disclosure.witnesses[i].matchingHistoryVersions, []);
    // Records 0-2 mismatch scope/scopeId/setting; record 3 is in scope for another item.
    assert.equal(disclosure.witnesses[i].operationExplicitlyListed, i === 3);
  }

  assert.equal(disclosure.witnesses[4].decision.outcome, "allowed");
  assert.equal(disclosure.witnesses[4].evidenceSource, "explicit-approval");
  assert.equal(disclosure.witnesses[4].explicitApprovalVersion, CURRENT);
  assert.equal(disclosure.hasMixedExplanations, true);
  assert.deepEqual(disclosure.mixedOutcomeGroups, ["approval-required"]);
});

test("evaluates search, download, load, and unload separately including never-ask download via load", () => {
  const searchFacts = freeze({
    operation: "search",
    scope: "provider",
    scopeId: "provider:example",
    setting: "never-ask",
  });
  const searchRecord = makeRecord({
    scope: "provider",
    scopeId: "provider:example",
    setting: "never-ask",
    operations: ["search"],
    itemId: undefined,
    approvedVersion: undefined,
  });
  const loadOnlyRecord = makeRecord({
    scope: "provider",
    scopeId: "provider:example",
    setting: "never-ask",
    operations: ["load"],
    itemId: ITEM,
    approvedVersion: CURRENT,
  });
  const searchDisclosure = discloseApprovalWitnessVersions({
    facts: searchFacts,
    records: freeze([searchRecord, loadOnlyRecord]),
  });
  assertWitnessDecisionsMatchCore(searchDisclosure, searchFacts, [
    searchRecord,
    loadOnlyRecord,
  ]);
  assert.equal(searchDisclosure.witnesses[0].decision.outcome, "allowed");
  assert.equal(searchDisclosure.witnesses[0].operationExplicitlyListed, true);
  assert.equal(
    searchDisclosure.witnesses[1].decision.outcome,
    "approval-required",
  );

  // Under never-ask, download is allowed by either explicit download or load.
  const downloadFacts = makeFacts({
    operation: "download",
    scope: "provider",
    scopeId: "provider:example",
    setting: "never-ask",
    scan: "missing",
  });
  const explicitDownload = makeRecord({
    scope: "provider",
    scopeId: "provider:example",
    setting: "never-ask",
    operations: ["download"],
    itemId: ITEM,
    approvedVersion: CURRENT,
  });
  const downloadRecords = freeze([explicitDownload, loadOnlyRecord]);
  const downloadDisclosure = discloseApprovalWitnessVersions({
    facts: downloadFacts,
    records: downloadRecords,
  });
  assertWitnessDecisionsMatchCore(
    downloadDisclosure,
    downloadFacts,
    downloadRecords,
  );
  assert.equal(downloadDisclosure.witnesses[0].decision.outcome, "allowed");
  assert.equal(downloadDisclosure.witnesses[0].operationExplicitlyListed, true);
  assert.equal(downloadDisclosure.witnesses[1].decision.outcome, "allowed");
  assert.equal(
    downloadDisclosure.witnesses[1].operationExplicitlyListed,
    false,
  );
  assert.equal(downloadDisclosure.hasMixedExplanations, true);
  assert.deepEqual(downloadDisclosure.mixedOutcomeGroups, ["allowed"]);

  // Unload stays independent from load and download.
  const unloadFacts = makeFacts({
    operation: "unload",
    scope: "provider",
    scopeId: "provider:example",
    setting: "never-ask",
    scan: "passed",
  });
  const unloadRecord = makeRecord({
    scope: "provider",
    scopeId: "provider:example",
    setting: "never-ask",
    operations: ["unload"],
    itemId: ITEM,
    approvedVersion: CURRENT,
  });
  const unloadRecords = freeze([unloadRecord, loadOnlyRecord]);
  const unloadDisclosure = discloseApprovalWitnessVersions({
    facts: unloadFacts,
    records: unloadRecords,
  });
  assertWitnessDecisionsMatchCore(unloadDisclosure, unloadFacts, unloadRecords);
  assert.equal(unloadDisclosure.witnesses[0].decision.outcome, "allowed");
  assert.equal(
    unloadDisclosure.witnesses[1].decision.outcome,
    "approval-required",
  );
});

test("keeps explicit approval suppressed when observed history conflicts under never-ask", () => {
  const facts = makeFacts({
    scope: "organization",
    scopeId: "org:example",
    setting: "never-ask",
  });
  const conflicting = makeRecord({
    scope: "organization",
    scopeId: "org:example",
    setting: "never-ask",
    itemId: ITEM,
    approvedVersion: CURRENT,
    observedVersions: [{ itemId: ITEM, version: PREVIOUS_A }],
  });
  const historyOnly = makeRecord({
    scope: "organization",
    scopeId: "org:example",
    setting: "never-ask",
    itemId: undefined,
    approvedVersion: undefined,
    observedVersions: [{ itemId: ITEM, version: PREVIOUS_A }],
  });
  const records = freeze([conflicting, historyOnly]);

  const disclosure = discloseApprovalWitnessVersions({ facts, records });
  assertWitnessDecisionsMatchCore(disclosure, facts, records);

  assert.equal(disclosure.witnesses[0].decision.outcome, "soft-warning");
  assert.equal(disclosure.witnesses[0].explicitApprovalVersion, null);
  assert.equal(disclosure.witnesses[0].evidenceSource, "observed-history");
  assert.equal(disclosure.witnesses[1].decision.outcome, "soft-warning");
  assert.equal(disclosure.witnesses[1].explicitApprovalVersion, null);
  assert.equal(disclosure.witnesses[1].evidenceSource, "observed-history");
  assert.equal(disclosure.hasMixedExplanations, false);
});

test("incomplete, failed-scan, disabled-scan, and empty inputs cannot create permission", () => {
  const emptyFacts = makeFacts();
  const emptyDisclosure = discloseApprovalWitnessVersions({
    facts: emptyFacts,
    records: freeze([]),
  });
  assertWitnessDecisionsMatchCore(emptyDisclosure, emptyFacts, []);
  assert.equal(emptyDisclosure.recordCount, 0);
  assert.equal(emptyDisclosure.hasMixedExplanations, false);
  assert.deepEqual(emptyDisclosure.outcomeGroups, []);

  const missingVersionFacts = makeFacts({ currentVersion: "" });
  const matchingRecord = makeRecord({ approvedVersion: CURRENT });
  const missingVersionDisclosure = discloseApprovalWitnessVersions({
    facts: missingVersionFacts,
    records: freeze([matchingRecord]),
  });
  assertWitnessDecisionsMatchCore(
    missingVersionDisclosure,
    missingVersionFacts,
    [matchingRecord],
  );
  assert.equal(
    missingVersionDisclosure.witnesses[0].decision.outcome,
    "unverified",
  );

  const failedScanFacts = makeFacts({ scan: "failed" });
  const failedScanDisclosure = discloseApprovalWitnessVersions({
    facts: failedScanFacts,
    records: freeze([matchingRecord]),
  });
  assertWitnessDecisionsMatchCore(failedScanDisclosure, failedScanFacts, [
    matchingRecord,
  ]);
  assert.equal(failedScanDisclosure.witnesses[0].decision.outcome, "paused");

  const disabledScanFacts = makeFacts({
    scope: "organization",
    scopeId: "org:example",
    setting: "never-ask",
    scan: "disabled",
  });
  const historyOnly = makeRecord({
    scope: "organization",
    scopeId: "org:example",
    setting: "never-ask",
    itemId: undefined,
    approvedVersion: undefined,
    observedVersions: [{ itemId: ITEM, version: CURRENT }],
  });
  const disabledDisclosure = discloseApprovalWitnessVersions({
    facts: disabledScanFacts,
    records: freeze([historyOnly]),
  });
  assertWitnessDecisionsMatchCore(disabledDisclosure, disabledScanFacts, [
    historyOnly,
  ]);
  assert.equal(
    disabledDisclosure.witnesses[0].decision.outcome,
    "approval-required",
  );
  assert.equal(
    disabledDisclosure.witnesses[0].evidenceSource,
    "observed-history",
  );

  assert.throws(() => discloseApprovalWitnessVersions(null), TypeError);
  assert.throws(
    () => discloseApprovalWitnessVersions({ facts: null, records: [] }),
    TypeError,
  );
  assert.throws(
    () => discloseApprovalWitnessVersions({ facts: emptyFacts, records: null }),
    TypeError,
  );
});
