import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { reviewApprovalOperationRecordCoverage } from "../packages/core/src/approval-operation-record-coverage.ts";
import { discloseApprovalWitnessVersions } from "../packages/core/src/approval-witness-version-disclosure.ts";

const ITEM = "github.com/example-org/skills/example";
const CURRENT = "a".repeat(40);
const PREVIOUS_A = "b".repeat(40);
const PREVIOUS_B = "c".repeat(40);
const PREVIOUS_C = "d".repeat(40);
const ALL_OPERATIONS = Object.freeze(["search", "download", "load", "unload"]);

function freeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

function makeFacts(operation, overrides = {}) {
  if (operation === "search") {
    return freeze({
      operation: "search",
      scope: "belt",
      scopeId: "belt:example",
      setting: "one-time-plus-updates",
      ...overrides,
    });
  }
  return freeze({
    operation,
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

function makeSteps(overridesByOp = {}) {
  return freeze(
    ALL_OPERATIONS.map((operation) => ({
      operation,
      facts: makeFacts(operation, overridesByOp[operation] ?? {}),
    })),
  );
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

function discloseByOperation(steps, records) {
  const map = new Map();
  for (const step of steps) {
    if (step.facts !== undefined) {
      map.set(
        step.operation,
        discloseApprovalWitnessVersions({ facts: step.facts, records }),
      );
    }
  }
  return map;
}

function positionsForOutcome(disclosure, outcome) {
  const group = disclosure.outcomeGroups.find((g) => g.outcome === outcome);
  return group ? [...group.positions] : [];
}

function independentIntersection(positionLists) {
  if (positionLists.length === 0) return [];
  const sets = positionLists.map((list) => new Set(list));
  const [first, ...rest] = sets;
  return [...first]
    .filter((pos) => rest.every((set) => set.has(pos)))
    .sort((a, b) => a - b);
}

function assertReadOnlyFlags(coverage, disclosures) {
  assert.equal(coverage.informationalOnly, true);
  assert.equal(coverage.grantsPermission, false);
  assert.equal(coverage.selectsWinningSetting, false);
  assert.equal(coverage.combinesRecords, false);
  assert.equal(Object.isFrozen(coverage), true);
  assert.equal(Object.isFrozen(coverage.steps), true);
  assert.equal(Object.isFrozen(coverage.patterns), true);

  for (const disclosure of disclosures.values()) {
    assert.equal(disclosure.informationalOnly, true);
    assert.equal(disclosure.grantsPermission, false);
    assert.equal(disclosure.selectsWinningRecord, false);
    assert.equal(disclosure.combinesPermissions, false);
    assert.equal(Object.isFrozen(disclosure), true);
    assert.equal(Object.isFrozen(disclosure.witnesses), true);
    assert.equal(Object.isFrozen(disclosure.outcomeGroups), true);
  }
}

function assertJointTracesToDisclosures(coverage, disclosures, steps, records) {
  assertReadOnlyFlags(coverage, disclosures);
  assert.equal(coverage.recordCount, records.length);

  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    const reportedStep = coverage.steps[i];
    const disclosure = disclosures.get(step.operation);
    assert.equal(reportedStep.operation, step.operation);

    if (reportedStep.identityStatus === "matched") {
      assert.ok(disclosure);
      assert.deepEqual(reportedStep.noEvidence, decideApproval(step.facts));
      assert.deepEqual(reportedStep.noEvidence, disclosure.noEvidence);
      assert.deepEqual(reportedStep.review, disclosure.review);

      for (let pos = 0; pos < records.length; pos += 1) {
        const evalCell = reportedStep.review.evaluations[pos];
        const witness = disclosure.witnesses[pos];
        assert.equal(evalCell.position, witness.position);
        assert.equal(evalCell.present, witness.present);
        assert.deepEqual(evalCell.decision, witness.decision);
        assert.equal(evalCell.matchesNoEvidence, witness.matchesNoEvidence);
      }
    }
  }

  for (const pattern of coverage.patterns) {
    const perOpLists = [];
    for (const opMatch of pattern.perOperation) {
      const disclosure = disclosures.get(opMatch.operation);
      if (disclosure) {
        const expectedPositions = positionsForOutcome(
          disclosure,
          opMatch.expectedOutcome,
        );
        assert.deepEqual(opMatch.matchingPositions, expectedPositions);
        perOpLists.push(expectedPositions);
      } else {
        perOpLists.push([...opMatch.matchingPositions]);
      }
    }

    const expectedJoint = independentIntersection(perOpLists);
    assert.deepEqual(pattern.matchingRecordPositions, expectedJoint);
    assert.equal(pattern.fullMatchCount, expectedJoint.length);
    assert.equal(pattern.hasFullMatch, expectedJoint.length > 0);
  }
}

test("separate records at different versions cannot join until one record covers both outcomes", () => {
  const steps = makeSteps();
  const patterns = freeze([
    {
      label: "both-soft-warning",
      outcomes: { download: "soft-warning", load: "soft-warning" },
    },
    {
      label: "all-four-outcomes",
      outcomes: {
        search: "allowed",
        download: "soft-warning",
        load: "soft-warning",
        unload: "allowed",
      },
    },
  ]);

  const recordSearchDownload = makeRecord({
    operations: ["search", "download"],
    approvedVersion: PREVIOUS_A,
  });
  const recordLoadUnload = makeRecord({
    operations: ["load", "unload"],
    approvedVersion: PREVIOUS_B,
  });

  // Phase 1: separate records covering different operations at different versions.
  const separateRecords = freeze([recordSearchDownload, recordLoadUnload]);
  const separateCoverage = reviewApprovalOperationRecordCoverage({
    itemId: ITEM,
    steps,
    records: separateRecords,
    patterns,
  });
  const separateDisclosures = discloseByOperation(steps, separateRecords);

  assertJointTracesToDisclosures(
    separateCoverage,
    separateDisclosures,
    steps,
    separateRecords,
  );

  const downloadSeparate = separateDisclosures.get("download");
  const loadSeparate = separateDisclosures.get("load");
  assert.deepEqual(positionsForOutcome(downloadSeparate, "soft-warning"), [0]);
  assert.equal(
    downloadSeparate.witnesses[0].explicitApprovalVersion,
    PREVIOUS_A,
  );
  assert.deepEqual(positionsForOutcome(loadSeparate, "soft-warning"), [1]);
  assert.equal(loadSeparate.witnesses[1].explicitApprovalVersion, PREVIOUS_B);

  assert.deepEqual(separateCoverage.patterns[0].matchingRecordPositions, []);
  assert.equal(separateCoverage.patterns[0].hasFullMatch, false);
  assert.deepEqual(separateCoverage.patterns[0].partialMatchPositions, [0, 1]);
  assert.deepEqual(separateCoverage.patterns[0].partialMatchesByOperation, {
    download: [0],
    load: [1],
  });
  assert.deepEqual(separateCoverage.patterns[1].matchingRecordPositions, []);

  // Phase 2: add one record covering both requested outcomes at a third version.
  const sharedRecord = makeRecord({
    operations: ["search", "download", "load", "unload"],
    approvedVersion: PREVIOUS_C,
  });
  const combinedRecords = freeze([
    recordSearchDownload,
    recordLoadUnload,
    sharedRecord,
  ]);
  const combinedCoverage = reviewApprovalOperationRecordCoverage({
    itemId: ITEM,
    steps,
    records: combinedRecords,
    patterns,
  });
  const combinedDisclosures = discloseByOperation(steps, combinedRecords);

  assertJointTracesToDisclosures(
    combinedCoverage,
    combinedDisclosures,
    steps,
    combinedRecords,
  );

  const downloadCombined = combinedDisclosures.get("download");
  const loadCombined = combinedDisclosures.get("load");
  assert.deepEqual(
    positionsForOutcome(downloadCombined, "soft-warning"),
    [0, 2],
  );
  assert.equal(downloadCombined.hasMixedExplanations, true);
  assert.deepEqual(
    downloadCombined.outcomeGroups.find((g) => g.outcome === "soft-warning")
      .explicitApprovalVersions,
    [PREVIOUS_A, PREVIOUS_C],
  );
  assert.deepEqual(positionsForOutcome(loadCombined, "soft-warning"), [1, 2]);
  assert.equal(loadCombined.hasMixedExplanations, true);
  assert.deepEqual(
    loadCombined.outcomeGroups.find((g) => g.outcome === "soft-warning")
      .explicitApprovalVersions,
    [PREVIOUS_B, PREVIOUS_C],
  );
  assert.equal(
    downloadCombined.witnesses[2].explicitApprovalVersion,
    PREVIOUS_C,
  );
  assert.equal(loadCombined.witnesses[2].explicitApprovalVersion, PREVIOUS_C);

  assert.deepEqual(combinedCoverage.patterns[0].matchingRecordPositions, [2]);
  assert.equal(combinedCoverage.patterns[0].fullMatchCount, 1);
  assert.equal(combinedCoverage.patterns[0].hasFullMatch, true);
  assert.deepEqual(combinedCoverage.patterns[0].partialMatchPositions, [0, 1]);
  assert.deepEqual(combinedCoverage.patterns[0].partialMatchesByOperation, {
    download: [0],
    load: [1],
  });
  assert.deepEqual(combinedCoverage.patterns[1].matchingRecordPositions, [2]);

  // Repeated call produces identical pure output.
  assert.deepEqual(
    reviewApprovalOperationRecordCoverage({
      itemId: ITEM,
      steps,
      records: combinedRecords,
      patterns,
    }),
    combinedCoverage,
  );
  assert.deepEqual(
    discloseApprovalWitnessVersions({
      facts: steps[1].facts,
      records: combinedRecords,
    }),
    downloadCombined,
  );
});

test("identical records in separate positions share the same explanation and joint match set", () => {
  const steps = makeSteps();
  const identicalA = makeRecord({
    operations: ["search", "download", "load", "unload"],
    approvedVersion: PREVIOUS_A,
  });
  const downloadOnly = makeRecord({
    operations: ["download"],
    approvedVersion: PREVIOUS_A,
  });
  const identicalB = makeRecord({
    operations: ["search", "download", "load", "unload"],
    approvedVersion: PREVIOUS_A,
  });
  const records = freeze([identicalA, downloadOnly, identicalB]);
  const patterns = freeze([
    {
      label: "download-and-load-soft-warning",
      outcomes: { download: "soft-warning", load: "soft-warning" },
    },
    {
      label: "search-and-unload-allowed",
      outcomes: { search: "allowed", unload: "allowed" },
    },
  ]);

  const coverage = reviewApprovalOperationRecordCoverage({
    itemId: ITEM,
    steps,
    records,
    patterns,
  });
  const disclosures = discloseByOperation(steps, records);

  assertJointTracesToDisclosures(coverage, disclosures, steps, records);

  const downloadDisclosure = disclosures.get("download");
  const loadDisclosure = disclosures.get("load");
  assert.equal(downloadDisclosure.hasMixedExplanations, false);
  assert.equal(loadDisclosure.hasMixedExplanations, false);
  assert.equal(
    downloadDisclosure.witnesses[0].explanationKey,
    downloadDisclosure.witnesses[2].explanationKey,
  );
  assert.equal(
    loadDisclosure.witnesses[0].explanationKey,
    loadDisclosure.witnesses[2].explanationKey,
  );

  assert.deepEqual(coverage.patterns[0].matchingRecordPositions, [0, 2]);
  assert.equal(coverage.patterns[0].fullMatchCount, 2);
  assert.deepEqual(coverage.patterns[0].partialMatchPositions, [1]);
  assert.deepEqual(coverage.patterns[0].partialMatchesByOperation, {
    download: [1],
    load: [],
  });
  assert.deepEqual(coverage.patterns[1].matchingRecordPositions, [0, 2]);
});

test("missing step fact or missing version stays unverified and never implies permission", () => {
  const fullRecord = makeRecord({
    operations: ["search", "download", "load", "unload"],
    approvedVersion: CURRENT,
  });
  const records = freeze([fullRecord]);

  // Case A: load step omits facts entirely.
  const missingFactSteps = freeze([
    { operation: "search", facts: makeFacts("search") },
    { operation: "download", facts: makeFacts("download") },
    { operation: "load" },
    { operation: "unload", facts: makeFacts("unload") },
  ]);
  const missingFactPatterns = freeze([
    {
      label: "attempt-allowed-with-missing-fact",
      outcomes: { search: "allowed", load: "allowed" },
    },
    {
      label: "missing-fact-unverified",
      outcomes: { search: "allowed", load: "unverified" },
    },
  ]);

  const missingFactCoverage = reviewApprovalOperationRecordCoverage({
    itemId: ITEM,
    steps: missingFactSteps,
    records,
    patterns: missingFactPatterns,
  });
  const partialDisclosures = discloseByOperation(missingFactSteps, records);

  assertJointTracesToDisclosures(
    missingFactCoverage,
    partialDisclosures,
    missingFactSteps,
    records,
  );

  const loadStep = missingFactCoverage.steps[2];
  assert.equal(loadStep.identityStatus, "unverified");
  assert.equal(loadStep.noEvidence.outcome, "unverified");
  assert.equal(loadStep.noEvidence.requiresHumanApproval, true);
  assert.equal(loadStep.allRecordsMatchNoEvidence, true);
  assert.deepEqual(missingFactCoverage.patterns[0].matchingRecordPositions, []);
  assert.deepEqual(
    missingFactCoverage.patterns[1].matchingRecordPositions,
    [0],
  );
  assert.equal(missingFactCoverage.patterns[1].hasUnresolvedOutcome, true);
  assert.deepEqual(missingFactCoverage.patterns[1].indistinguishableSteps, [
    "load",
  ]);

  // Case B: load fact has an empty currentVersion.
  const missingVersionSteps = makeSteps({
    load: { currentVersion: "" },
  });
  const missingVersionCoverage = reviewApprovalOperationRecordCoverage({
    itemId: ITEM,
    steps: missingVersionSteps,
    records,
    patterns: missingFactPatterns,
  });
  const missingVersionDisclosures = discloseByOperation(
    missingVersionSteps,
    records,
  );

  assertJointTracesToDisclosures(
    missingVersionCoverage,
    missingVersionDisclosures,
    missingVersionSteps,
    records,
  );

  const loadDisclosure = missingVersionDisclosures.get("load");
  assert.equal(loadDisclosure.noEvidence.outcome, "approval-required");
  assert.equal(loadDisclosure.noEvidence.requiresHumanApproval, true);
  assert.equal(loadDisclosure.witnesses[0].decision.outcome, "unverified");
  assert.equal(
    loadDisclosure.witnesses[0].decision.requiresHumanApproval,
    true,
  );
  assert.equal(loadDisclosure.witnesses[0].matchesNoEvidence, false);
  assert.deepEqual(
    missingVersionCoverage.patterns[0].matchingRecordPositions,
    [],
  );
  assert.deepEqual(
    missingVersionCoverage.patterns[1].matchingRecordPositions,
    [0],
  );
});

test("new belt member traces differently under one-time-plus-updates versus never-ask", () => {
  const scopeOnlyUpdates = makeRecord({
    operations: ["search", "download", "load", "unload"],
    itemId: undefined,
    approvedVersion: undefined,
  });
  const explicitNewUpdates = makeRecord({
    operations: ["search", "download", "load", "unload"],
    itemId: ITEM,
    approvedVersion: CURRENT,
  });
  const updatesSteps = makeSteps({
    download: { isNewItem: true },
    load: { isNewItem: true },
    unload: { isNewItem: true },
  });
  const updatesRecords = freeze([scopeOnlyUpdates, explicitNewUpdates]);
  const allAllowedPattern = freeze([
    {
      label: "all-allowed",
      outcomes: {
        search: "allowed",
        download: "allowed",
        load: "allowed",
        unload: "allowed",
      },
    },
  ]);

  const updatesCoverage = reviewApprovalOperationRecordCoverage({
    itemId: ITEM,
    steps: updatesSteps,
    records: updatesRecords,
    patterns: allAllowedPattern,
  });
  const updatesDisclosures = discloseByOperation(updatesSteps, updatesRecords);
  assertJointTracesToDisclosures(
    updatesCoverage,
    updatesDisclosures,
    updatesSteps,
    updatesRecords,
  );

  assert.equal(
    updatesDisclosures.get("load").witnesses[0].evidenceSource,
    "absent-version-evidence",
  );
  assert.equal(
    updatesDisclosures.get("load").witnesses[0].decision.outcome,
    "approval-required",
  );
  assert.equal(
    updatesDisclosures.get("load").witnesses[1].evidenceSource,
    "explicit-approval",
  );
  assert.equal(
    updatesDisclosures.get("load").witnesses[1].explicitApprovalVersion,
    CURRENT,
  );
  assert.deepEqual(updatesCoverage.patterns[0].matchingRecordPositions, [1]);
  assert.deepEqual(updatesCoverage.patterns[0].partialMatchesByOperation, {
    search: [0],
    download: [],
    load: [],
    unload: [],
  });

  // Under never-ask, scope-only covers the new belt member without explicit version approval.
  const neverAskSteps = makeSteps({
    search: { setting: "never-ask" },
    download: { setting: "never-ask", isNewItem: true },
    load: { setting: "never-ask", isNewItem: true },
    unload: { setting: "never-ask", isNewItem: true },
  });
  const scopeOnlyNeverAsk = makeRecord({
    setting: "never-ask",
    operations: ["search", "download", "load", "unload"],
    itemId: undefined,
    approvedVersion: undefined,
  });
  const explicitNeverAsk = makeRecord({
    setting: "never-ask",
    operations: ["search", "download", "load", "unload"],
    itemId: ITEM,
    approvedVersion: CURRENT,
  });
  const neverAskRecords = freeze([scopeOnlyNeverAsk, explicitNeverAsk]);

  const neverAskCoverage = reviewApprovalOperationRecordCoverage({
    itemId: ITEM,
    steps: neverAskSteps,
    records: neverAskRecords,
    patterns: allAllowedPattern,
  });
  const neverAskDisclosures = discloseByOperation(
    neverAskSteps,
    neverAskRecords,
  );
  assertJointTracesToDisclosures(
    neverAskCoverage,
    neverAskDisclosures,
    neverAskSteps,
    neverAskRecords,
  );

  const neverAskLoad = neverAskDisclosures.get("load");
  assert.equal(neverAskLoad.hasMixedExplanations, true);
  assert.deepEqual(neverAskLoad.mixedOutcomeGroups, ["allowed"]);
  assert.deepEqual(neverAskLoad.outcomeGroups[0].evidenceSources, [
    "absent-version-evidence",
    "explicit-approval",
  ]);
  assert.deepEqual(
    neverAskCoverage.patterns[0].matchingRecordPositions,
    [0, 1],
  );
  assert.deepEqual(neverAskCoverage.patterns[0].partialMatchPositions, []);
});

test("failed scan fact pauses every record and matches no-evidence across operations", () => {
  const steps = makeSteps({
    search: { setting: "never-ask" },
    download: { setting: "never-ask", scan: "failed" },
    load: { setting: "never-ask", scan: "failed" },
    unload: { setting: "never-ask" },
  });
  const currentRecord = makeRecord({
    setting: "never-ask",
    operations: ["search", "download", "load", "unload"],
    approvedVersion: CURRENT,
  });
  const previousRecord = makeRecord({
    setting: "never-ask",
    operations: ["search", "download", "load", "unload"],
    approvedVersion: PREVIOUS_A,
  });
  const records = freeze([currentRecord, previousRecord]);
  const patterns = freeze([
    {
      label: "allowed-impossible-on-failed-scan",
      outcomes: {
        search: "allowed",
        download: "allowed",
        load: "allowed",
        unload: "allowed",
      },
    },
    {
      label: "paused-versioned-operations",
      outcomes: {
        search: "allowed",
        download: "paused",
        load: "paused",
        unload: "allowed",
      },
    },
  ]);

  const coverage = reviewApprovalOperationRecordCoverage({
    itemId: ITEM,
    steps,
    records,
    patterns,
  });
  const disclosures = discloseByOperation(steps, records);
  assertJointTracesToDisclosures(coverage, disclosures, steps, records);

  for (const op of ["download", "load"]) {
    const disclosure = disclosures.get(op);
    assert.equal(disclosure.noEvidence.outcome, "paused");
    assert.equal(disclosure.hasMixedExplanations, true);
    assert.deepEqual(disclosure.mixedOutcomeGroups, ["paused"]);
    assert.deepEqual(disclosure.outcomeGroups[0].explicitApprovalVersions, [
      CURRENT,
      PREVIOUS_A,
    ]);
    assert.equal(disclosure.witnesses[0].matchesNoEvidence, true);
    assert.equal(disclosure.witnesses[1].matchesNoEvidence, true);
  }

  assert.deepEqual(coverage.patterns[0].matchingRecordPositions, []);
  assert.equal(coverage.patterns[0].hasFullMatch, false);
  assert.deepEqual(coverage.patterns[1].matchingRecordPositions, [0, 1]);
  assert.equal(coverage.patterns[1].hasUnresolvedOutcome, true);
  assert.deepEqual(coverage.patterns[1].indistinguishableSteps, [
    "download",
    "load",
  ]);
  assert.equal(coverage.steps[1].allRecordsMatchNoEvidence, true);
  assert.equal(coverage.steps[2].allRecordsMatchNoEvidence, true);
});

test("empty, undefined, and sparse missing evidence cannot imply permission", () => {
  const steps = makeSteps();
  const patterns = freeze([
    {
      label: "all-allowed",
      outcomes: {
        search: "allowed",
        download: "allowed",
        load: "allowed",
        unload: "allowed",
      },
    },
    {
      label: "all-approval-required",
      outcomes: {
        search: "approval-required",
        download: "approval-required",
        load: "approval-required",
        unload: "approval-required",
      },
    },
    {
      label: "all-unverified",
      outcomes: {
        search: "unverified",
        download: "unverified",
        load: "unverified",
        unload: "unverified",
      },
    },
  ]);

  // Empty records list.
  const emptyRecords = freeze([]);
  const emptyCoverage = reviewApprovalOperationRecordCoverage({
    itemId: ITEM,
    steps,
    records: emptyRecords,
    patterns,
  });
  const emptyDisclosures = discloseByOperation(steps, emptyRecords);
  assertJointTracesToDisclosures(
    emptyCoverage,
    emptyDisclosures,
    steps,
    emptyRecords,
  );
  assert.deepEqual(emptyCoverage.patterns[0].matchingRecordPositions, []);
  assert.equal(emptyCoverage.patterns[0].hasFullMatch, false);
  for (const op of ALL_OPERATIONS) {
    assert.equal(
      emptyDisclosures.get(op).noEvidence.requiresHumanApproval,
      true,
    );
    assert.deepEqual(emptyDisclosures.get(op).witnesses, []);
  }

  // Mixed explicit undefined, sparse hole, and one valid full record.
  const sparseRecords = new Array(3);
  sparseRecords[0] = undefined;
  // sparseRecords[1] intentionally left as a sparse hole.
  sparseRecords[2] = makeRecord({
    operations: ["search", "download", "load", "unload"],
    approvedVersion: CURRENT,
  });

  const sparseCoverage = reviewApprovalOperationRecordCoverage({
    itemId: ITEM,
    steps,
    records: sparseRecords,
    patterns,
  });
  const sparseDisclosures = discloseByOperation(steps, sparseRecords);
  assertJointTracesToDisclosures(
    sparseCoverage,
    sparseDisclosures,
    steps,
    sparseRecords,
  );

  const loadDisclosure = sparseDisclosures.get("load");
  assert.equal(loadDisclosure.witnesses[0].slotExists, true);
  assert.equal(loadDisclosure.witnesses[0].present, false);
  assert.equal(
    loadDisclosure.witnesses[0].evidenceSource,
    "absent-version-evidence",
  );
  assert.equal(loadDisclosure.witnesses[0].matchesNoEvidence, true);

  assert.equal(loadDisclosure.witnesses[1].slotExists, false);
  assert.equal(loadDisclosure.witnesses[1].present, false);
  assert.equal(loadDisclosure.witnesses[1].evidenceSource, "missing-record");
  assert.equal(loadDisclosure.witnesses[1].coverage, null);
  assert.equal(loadDisclosure.witnesses[1].decision.outcome, "unverified");
  assert.equal(
    loadDisclosure.witnesses[1].decision.requiresHumanApproval,
    true,
  );

  assert.equal(loadDisclosure.witnesses[2].slotExists, true);
  assert.equal(loadDisclosure.witnesses[2].present, true);
  assert.equal(loadDisclosure.witnesses[2].evidenceSource, "explicit-approval");
  assert.equal(loadDisclosure.witnesses[2].decision.outcome, "allowed");

  assert.deepEqual(sparseCoverage.patterns[0].matchingRecordPositions, [2]);
  assert.deepEqual(sparseCoverage.patterns[1].matchingRecordPositions, [0]);
  assert.deepEqual(sparseCoverage.patterns[1].indistinguishableSteps, [
    "search",
    "download",
    "load",
    "unload",
  ]);
  assert.deepEqual(sparseCoverage.patterns[2].matchingRecordPositions, [1]);
  assert.equal(sparseCoverage.patterns[2].hasUnresolvedOutcome, true);
});
