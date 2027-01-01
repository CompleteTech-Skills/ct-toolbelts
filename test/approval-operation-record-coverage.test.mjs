import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { reviewApprovalOperationRecordCoverage } from "../packages/core/src/approval-operation-record-coverage.ts";

const ITEM = "github.com/example-org/skills/example";
const OTHER_ITEM = "github.com/example-org/skills/other";
const CURRENT = "a".repeat(40);
const PREVIOUS = "b".repeat(40);
const ALL_OPERATIONS = ["search", "download", "load", "unload"];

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

function assertEveryCellMatchesDecideApproval(report, steps, records) {
  for (let s = 0; s < steps.length; s += 1) {
    const step = steps[s];
    const reportedStep = report.steps[s];
    assert.equal(reportedStep.operation, step.operation);
    assert.deepEqual(reportedStep.noEvidence, decideApproval(step.facts));
    assert.deepEqual(
      reportedStep.review.noEvidence,
      decideApproval(step.facts),
    );
    for (let p = 0; p < records.length; p += 1) {
      const evalCell = reportedStep.review.evaluations[p];
      assert.equal(evalCell.position, p);
      if (!Object.hasOwn(records, p)) {
        assert.equal(evalCell.present, false);
        assert.equal(evalCell.decision.outcome, "unverified");
        assert.equal(evalCell.decision.requiresHumanApproval, true);
        continue;
      }
      const record = records[p];
      const expected = decideApproval({
        ...step.facts,
        ...(record !== undefined ? { evidence: record } : {}),
      });
      assert.deepEqual(evalCell.decision, expected);
    }
  }
}

test("distinguishes identical per-operation totals with different joint coverage", () => {
  const steps = makeSteps();
  const pattern = freeze({
    label: "all-allowed",
    outcomes: {
      search: "allowed",
      download: "allowed",
      load: "allowed",
      unload: "allowed",
    },
  });

  // Scenario A: record 0 covers all four operations; record 1 covers none.
  const joinedRecords = freeze([
    makeRecord({ operations: ["search", "download", "load", "unload"] }),
    makeRecord({ operations: [], itemId: OTHER_ITEM }),
  ]);
  const joinedReport = reviewApprovalOperationRecordCoverage({
    itemId: ITEM,
    steps,
    records: joinedRecords,
    patterns: [pattern],
  });

  // Scenario B: separate records each cover two operations (same 1/2 total per op).
  const splitRecords = freeze([
    makeRecord({ operations: ["search", "download"] }),
    makeRecord({ operations: ["load", "unload"] }),
  ]);
  const splitReport = reviewApprovalOperationRecordCoverage({
    itemId: ITEM,
    steps,
    records: splitRecords,
    patterns: [pattern],
  });

  assertEveryCellMatchesDecideApproval(joinedReport, steps, joinedRecords);
  assertEveryCellMatchesDecideApproval(splitReport, steps, splitRecords);

  const joinedPattern = joinedReport.patterns[0];
  const splitPattern = splitReport.patterns[0];

  // Identical per-operation match counts across every single operation.
  assert.deepEqual(
    joinedPattern.perOperation.map((op) => op.matchCount),
    splitPattern.perOperation.map((op) => op.matchCount),
  );
  assert.deepEqual(
    joinedPattern.perOperation.map((op) => op.matchCount),
    [1, 1, 1, 1],
  );

  // Completely different joint coverage: never pieced together!
  assert.deepEqual(joinedPattern.matchingRecordPositions, [0]);
  assert.equal(joinedPattern.fullMatchCount, 1);
  assert.equal(joinedPattern.hasFullMatch, true);
  assert.deepEqual(joinedPattern.partialMatchPositions, []);
  assert.deepEqual(joinedPattern.partialMatchesByOperation, {
    search: [],
    download: [],
    load: [],
    unload: [],
  });

  assert.deepEqual(splitPattern.matchingRecordPositions, []);
  assert.equal(splitPattern.fullMatchCount, 0);
  assert.equal(splitPattern.hasFullMatch, false);
  assert.deepEqual(splitPattern.partialMatchPositions, [0, 1]);
  assert.deepEqual(splitPattern.partialMatchesByOperation, {
    search: [0],
    download: [0],
    load: [1],
    unload: [1],
  });

  // Flags and immutability.
  assert.equal(joinedReport.informationalOnly, true);
  assert.equal(joinedReport.grantsPermission, false);
  assert.equal(joinedReport.selectsWinningSetting, false);
  assert.equal(joinedReport.combinesRecords, false);
  assert.equal(Object.isFrozen(joinedReport), true);
  assert.equal(Object.isFrozen(joinedPattern), true);
  assert.equal(Object.isFrozen(joinedPattern.partialMatchesByOperation), true);
});

test("tracks reordered records accurately by position", () => {
  const steps = makeSteps();
  const full = makeRecord({
    operations: ["search", "download", "load", "unload"],
  });
  const downloadLoadOnly = makeRecord({ operations: ["download", "load"] });
  const searchUnloadOnly = makeRecord({ operations: ["search", "unload"] });
  const pattern = {
    outcomes: {
      search: "allowed",
      download: "allowed",
      load: "allowed",
      unload: "allowed",
    },
  };

  const orderA = reviewApprovalOperationRecordCoverage({
    itemId: ITEM,
    steps,
    records: [full, downloadLoadOnly, searchUnloadOnly],
    patterns: [pattern],
  });
  const orderB = reviewApprovalOperationRecordCoverage({
    itemId: ITEM,
    steps,
    records: [searchUnloadOnly, downloadLoadOnly, full],
    patterns: [pattern],
  });

  assertEveryCellMatchesDecideApproval(orderA, steps, [
    full,
    downloadLoadOnly,
    searchUnloadOnly,
  ]);
  assertEveryCellMatchesDecideApproval(orderB, steps, [
    searchUnloadOnly,
    downloadLoadOnly,
    full,
  ]);

  assert.deepEqual(orderA.patterns[0].matchingRecordPositions, [0]);
  assert.deepEqual(orderA.patterns[0].partialMatchesByOperation, {
    search: [2],
    download: [1],
    load: [1],
    unload: [2],
  });

  assert.deepEqual(orderB.patterns[0].matchingRecordPositions, [2]);
  assert.deepEqual(orderB.patterns[0].partialMatchesByOperation, {
    search: [0],
    download: [1],
    load: [1],
    unload: [0],
  });
});

test("reports missing, undefined, and sparse evidence alongside no-evidence comparison", () => {
  const steps = makeSteps();
  const allApprovalRequired = {
    label: "all-approval-required",
    outcomes: {
      search: "approval-required",
      download: "approval-required",
      load: "approval-required",
      unload: "approval-required",
    },
  };

  const empty = reviewApprovalOperationRecordCoverage({
    itemId: ITEM,
    steps,
    records: [],
    patterns: [allApprovalRequired],
  });
  assert.equal(empty.recordCount, 0);
  assert.deepEqual(empty.patterns[0].matchingRecordPositions, []);
  assert.deepEqual(empty.patterns[0].indistinguishableSteps, ALL_OPERATIONS);
  assert.equal(empty.steps[0].allRecordsMatchNoEvidence, false);

  const sparse = new Array(3);
  sparse[0] = undefined;
  // sparse[1] intentionally absent (hole)
  sparse[2] = makeRecord({
    operations: ["search", "download", "load", "unload"],
  });

  const report = reviewApprovalOperationRecordCoverage({
    itemId: ITEM,
    steps,
    records: sparse,
    patterns: [
      allApprovalRequired,
      {
        label: "all-unverified",
        outcomes: {
          search: "unverified",
          download: "unverified",
          load: "unverified",
          unload: "unverified",
        },
      },
    ],
  });

  assertEveryCellMatchesDecideApproval(report, steps, sparse);

  // Explicit undefined matches noEvidence (approval-required).
  assert.deepEqual(report.patterns[0].matchingRecordPositions, [0]);
  assert.deepEqual(report.patterns[0].indistinguishableSteps, ALL_OPERATIONS);
  assert.equal(report.patterns[0].hasUnresolvedOutcome, true);
  assert.deepEqual(
    report.patterns[0].perOperation[0].indistinguishableFromNoEvidencePositions,
    [0],
  );

  // Sparse slot is unverified across all steps.
  assert.deepEqual(report.patterns[1].matchingRecordPositions, [1]);
  assert.deepEqual(report.patterns[1].indistinguishableSteps, []);
  assert.equal(report.patterns[1].hasUnresolvedOutcome, true);
});

test("reflects changed version across operations under one-time-plus-updates and one-time", () => {
  const stepsUpdates = makeSteps();
  const olderRecord = makeRecord({
    operations: ["search", "download", "load", "unload"],
    approvedVersion: PREVIOUS,
  });
  const exactRecord = makeRecord({
    operations: ["search", "download", "load", "unload"],
    approvedVersion: CURRENT,
  });

  const updatesReport = reviewApprovalOperationRecordCoverage({
    itemId: ITEM,
    steps: stepsUpdates,
    records: [olderRecord, exactRecord],
    patterns: [
      {
        label: "update-soft-warning",
        outcomes: {
          search: "allowed",
          download: "soft-warning",
          load: "soft-warning",
          unload: "allowed",
        },
      },
      {
        label: "exact-allowed",
        outcomes: {
          search: "allowed",
          download: "allowed",
          load: "allowed",
          unload: "allowed",
        },
      },
    ],
  });

  assertEveryCellMatchesDecideApproval(updatesReport, stepsUpdates, [
    olderRecord,
    exactRecord,
  ]);
  assert.deepEqual(updatesReport.patterns[0].matchingRecordPositions, [0]);
  assert.deepEqual(updatesReport.patterns[0].partialMatchesByOperation, {
    search: [1],
    download: [],
    load: [],
    unload: [1],
  });
  assert.deepEqual(updatesReport.patterns[1].matchingRecordPositions, [1]);

  const stepsOneTime = makeSteps({
    search: { setting: "one-time" },
    download: { setting: "one-time" },
    load: { setting: "one-time" },
    unload: { setting: "one-time" },
  });
  const oneTimeOlder = makeRecord({
    setting: "one-time",
    operations: ["search", "download", "load", "unload"],
    approvedVersion: PREVIOUS,
  });
  const oneTimeReport = reviewApprovalOperationRecordCoverage({
    itemId: ITEM,
    steps: stepsOneTime,
    records: [oneTimeOlder],
    patterns: [
      {
        label: "one-time-reapprove-versioned",
        outcomes: {
          search: "allowed",
          download: "approval-required",
          load: "approval-required",
          unload: "allowed",
        },
      },
    ],
  });

  assertEveryCellMatchesDecideApproval(oneTimeReport, stepsOneTime, [
    oneTimeOlder,
  ]);
  assert.deepEqual(oneTimeReport.patterns[0].matchingRecordPositions, [0]);
  assert.deepEqual(oneTimeReport.patterns[0].indistinguishableSteps, [
    "download",
    "load",
  ]);
});

test("distinguishes new belt member coverage under one-time-plus-updates versus never-ask", () => {
  const updatesSteps = makeSteps({
    download: { isNewItem: true },
    load: { isNewItem: true },
    unload: { isNewItem: true },
  });
  const scopeOnly = makeRecord({
    operations: ["search", "download", "load", "unload"],
    itemId: undefined,
    approvedVersion: undefined,
  });
  const explicitNew = makeRecord({
    operations: ["search", "download", "load", "unload"],
    itemId: ITEM,
    approvedVersion: CURRENT,
  });

  const updatesReport = reviewApprovalOperationRecordCoverage({
    itemId: ITEM,
    steps: updatesSteps,
    records: [scopeOnly, explicitNew],
    patterns: [
      {
        label: "all-allowed",
        outcomes: {
          search: "allowed",
          download: "allowed",
          load: "allowed",
          unload: "allowed",
        },
      },
    ],
  });
  assertEveryCellMatchesDecideApproval(updatesReport, updatesSteps, [
    scopeOnly,
    explicitNew,
  ]);
  assert.deepEqual(updatesReport.patterns[0].matchingRecordPositions, [1]);
  assert.deepEqual(updatesReport.patterns[0].partialMatchesByOperation, {
    search: [0],
    download: [],
    load: [],
    unload: [],
  });

  const neverAskSteps = makeSteps({
    search: { setting: "never-ask" },
    download: { setting: "never-ask", isNewItem: true },
    load: { setting: "never-ask", isNewItem: true },
    unload: { setting: "never-ask", isNewItem: true },
  });
  const neverAskScope = makeRecord({
    setting: "never-ask",
    operations: ["search", "download", "load", "unload"],
    itemId: undefined,
    approvedVersion: undefined,
  });
  const neverAskReport = reviewApprovalOperationRecordCoverage({
    itemId: ITEM,
    steps: neverAskSteps,
    records: [neverAskScope, explicitNew],
    patterns: [
      {
        label: "all-allowed",
        outcomes: {
          search: "allowed",
          download: "allowed",
          load: "allowed",
          unload: "allowed",
        },
      },
    ],
  });
  assertEveryCellMatchesDecideApproval(neverAskReport, neverAskSteps, [
    neverAskScope,
    explicitNew,
  ]);
  assert.deepEqual(neverAskReport.patterns[0].matchingRecordPositions, [0]);
  assert.deepEqual(neverAskReport.patterns[0].partialMatchPositions, []);
});

test("keeps failed scan paused and indistinguishable from no evidence", () => {
  const steps = makeSteps({
    download: { scan: "failed" },
    load: { scan: "failed" },
  });
  const full = makeRecord({
    operations: ["search", "download", "load", "unload"],
  });
  const older = makeRecord({
    operations: ["search", "download", "load", "unload"],
    approvedVersion: PREVIOUS,
  });

  const report = reviewApprovalOperationRecordCoverage({
    itemId: ITEM,
    steps,
    records: [full, older],
    patterns: [
      {
        label: "paused-versioned",
        outcomes: {
          search: "allowed",
          download: "paused",
          load: "paused",
          unload: "allowed",
        },
      },
    ],
  });

  assertEveryCellMatchesDecideApproval(report, steps, [full, older]);
  assert.deepEqual(report.patterns[0].matchingRecordPositions, [0, 1]);
  assert.deepEqual(report.patterns[0].indistinguishableSteps, [
    "download",
    "load",
  ]);
  assert.equal(report.steps[1].allRecordsMatchNoEvidence, true);
  assert.equal(report.steps[2].allRecordsMatchNoEvidence, true);
  assert.equal(report.steps[0].allRecordsMatchNoEvidence, false);
});

test("keeps ambiguous and mismatched facts unresolved as unverified", () => {
  const neverAskSteps = makeSteps({
    search: { setting: "never-ask" },
    download: { setting: "never-ask" },
    load: { setting: "never-ask" },
    unload: { setting: "never-ask" },
  });
  const ambiguousRecord = makeRecord({
    setting: "never-ask",
    operations: ["search", "download", "load", "unload"],
    itemId: undefined,
    approvedVersion: undefined,
    observedVersions: [
      { itemId: ITEM, version: PREVIOUS },
      { itemId: ITEM, version: CURRENT },
    ],
  });
  const clearRecord = makeRecord({
    setting: "never-ask",
    operations: ["search", "download", "load", "unload"],
    itemId: undefined,
    approvedVersion: undefined,
    observedVersions: [{ itemId: ITEM, version: CURRENT }],
  });

  const ambiguousReport = reviewApprovalOperationRecordCoverage({
    itemId: ITEM,
    steps: neverAskSteps,
    records: [ambiguousRecord, clearRecord],
    patterns: [
      {
        label: "ambiguous-versioned",
        outcomes: {
          search: "allowed",
          download: "unverified",
          load: "unverified",
          unload: "allowed",
        },
      },
    ],
  });
  assertEveryCellMatchesDecideApproval(ambiguousReport, neverAskSteps, [
    ambiguousRecord,
    clearRecord,
  ]);
  assert.deepEqual(ambiguousReport.patterns[0].matchingRecordPositions, [0]);
  assert.equal(ambiguousReport.patterns[0].hasUnresolvedOutcome, true);

  // Mismatched itemId and missing facts stay unverified.
  const mismatchedSteps = [
    { operation: "search", facts: makeFacts("search") },
    {
      operation: "download",
      facts: makeFacts("download", { itemId: OTHER_ITEM }),
    },
    { operation: "load" },
    { operation: "unload", facts: makeFacts("search") },
  ];
  const mismatchedReport = reviewApprovalOperationRecordCoverage({
    itemId: ITEM,
    steps: mismatchedSteps,
    records: [clearRecord],
    patterns: [
      {
        outcomes: {
          download: "unverified",
          load: "unverified",
          unload: "unverified",
        },
      },
    ],
  });
  assert.equal(mismatchedReport.steps[0].identityStatus, "matched");
  assert.equal(mismatchedReport.steps[1].identityStatus, "unverified");
  assert.equal(mismatchedReport.steps[2].identityStatus, "unverified");
  assert.equal(mismatchedReport.steps[3].identityStatus, "unverified");
  for (const stepIndex of [1, 2, 3]) {
    const review = mismatchedReport.steps[stepIndex].review;
    const [reasonGroup] = review.reasonGroups;
    assert.equal(reasonGroup.outcome, "unverified");
    assert.equal(reasonGroup.reason, review.noEvidence.reason);
    assert.equal(reasonGroup.requiresHumanApproval, true);
    assert.deepEqual(reasonGroup.positions, [0]);
    assert.equal(reasonGroup.matchesNoEvidence, true);
  }
  assert.notEqual(
    mismatchedReport.steps[1].review.reasonGroups[0].reason,
    mismatchedReport.steps[2].review.reasonGroups[0].reason,
  );
  assert.deepEqual(mismatchedReport.patterns[0].matchingRecordPositions, [0]);
  assert.deepEqual(mismatchedReport.patterns[0].indistinguishableSteps, [
    "download",
    "load",
    "unload",
  ]);
});

test("rejects malformed structural inputs", () => {
  const steps = makeSteps();
  const validPattern = { outcomes: { search: "allowed" } };

  assert.throws(() => reviewApprovalOperationRecordCoverage(null), {
    name: "TypeError",
  });
  assert.throws(
    () =>
      reviewApprovalOperationRecordCoverage({
        itemId: "   ",
        steps,
        records: [],
        patterns: [validPattern],
      }),
    { name: "TypeError" },
  );
  assert.throws(
    () =>
      reviewApprovalOperationRecordCoverage({
        itemId: ITEM,
        steps: [
          { operation: "search", facts: makeFacts("search") },
          { operation: "search", facts: makeFacts("search") },
        ],
        records: [],
        patterns: [validPattern],
      }),
    { name: "TypeError" },
  );
  assert.throws(
    () =>
      reviewApprovalOperationRecordCoverage({
        itemId: ITEM,
        steps: [{ operation: "search", facts: makeFacts("search") }],
        records: [],
        patterns: [{ outcomes: {} }],
      }),
    { name: "TypeError" },
  );
  assert.throws(
    () =>
      reviewApprovalOperationRecordCoverage({
        itemId: ITEM,
        steps: [{ operation: "search", facts: makeFacts("search") }],
        records: [],
        patterns: [{ outcomes: { load: "allowed" } }],
      }),
    { name: "TypeError" },
  );
  assert.throws(
    () =>
      reviewApprovalOperationRecordCoverage({
        itemId: ITEM,
        steps: [{ operation: "search", facts: makeFacts("search") }],
        records: [],
        patterns: [{ outcomes: { search: "granted" } }],
      }),
    { name: "TypeError" },
  );
});
