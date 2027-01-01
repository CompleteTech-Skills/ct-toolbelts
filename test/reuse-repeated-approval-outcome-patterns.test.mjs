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

function assertDeeplyFrozen(value, path = "root") {
  if (value === null || typeof value !== "object") return;
  assert.equal(Object.isFrozen(value), true, `${path} must be frozen`);
  for (const key of Object.keys(value)) {
    assertDeeplyFrozen(value[key], `${path}.${key}`);
  }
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

function assertPatternMatchesSingleCall(
  actualPattern,
  singlePattern,
  index,
  expectedLabel,
  expectedKeyOrder,
) {
  assert.equal(actualPattern.index, index);
  assert.equal(actualPattern.label, expectedLabel);
  assert.deepEqual(
    Object.keys(actualPattern.requestedOutcomes),
    expectedKeyOrder,
  );
  assert.deepEqual(
    actualPattern.requestedOutcomes,
    singlePattern.requestedOutcomes,
  );
  assert.equal(actualPattern.stepCount, singlePattern.stepCount);
  assert.deepEqual(
    actualPattern.matchingRecordPositions,
    singlePattern.matchingRecordPositions,
  );
  assert.equal(actualPattern.fullMatchCount, singlePattern.fullMatchCount);
  assert.deepEqual(actualPattern.perOperation, singlePattern.perOperation);
  assert.deepEqual(
    actualPattern.partialMatchesByOperation,
    singlePattern.partialMatchesByOperation,
  );
  assert.deepEqual(
    actualPattern.partialMatchPositions,
    singlePattern.partialMatchPositions,
  );
  assert.deepEqual(
    actualPattern.indistinguishableSteps,
    singlePattern.indistinguishableSteps,
  );
  assert.deepEqual(
    actualPattern.perOperationIndistinguishablePositions,
    singlePattern.perOperationIndistinguishablePositions,
  );
  assert.equal(actualPattern.hasFullMatch, singlePattern.hasFullMatch);
  assert.equal(
    actualPattern.hasUnresolvedOutcome,
    singlePattern.hasUnresolvedOutcome,
  );
}

test("reuses computed comparison for repeated and reordered patterns while preserving index, label, key order, and frozen output", () => {
  const steps = makeSteps();
  const records = freeze([
    makeRecord({ operations: ["search", "download", "load", "unload"] }),
    makeRecord({ operations: ["search", "load"] }),
    makeRecord({ operations: ["download", "unload"], itemId: OTHER_ITEM }),
    makeRecord({ operations: ["unload"], approvedVersion: PREVIOUS }),
    undefined,
  ]);

  const patternInputs = freeze([
    {
      label: "canonical-all",
      outcomes: {
        search: "allowed",
        download: "allowed",
        load: "allowed",
        unload: "allowed",
      },
    },
    {
      label: "reversed-all",
      outcomes: {
        unload: "allowed",
        load: "allowed",
        download: "allowed",
        search: "allowed",
      },
    },
    {
      // no label -> null
      outcomes: {
        load: "allowed",
        search: "allowed",
        unload: "allowed",
        download: "allowed",
      },
    },
    {
      label: "",
      outcomes: {
        download: "allowed",
        unload: "allowed",
        search: "allowed",
        load: "allowed",
      },
    },
    {
      label: "subset-search-load",
      outcomes: {
        search: "allowed",
        load: "allowed",
      },
    },
    {
      label: "subset-load-search",
      outcomes: {
        load: "allowed",
        search: "allowed",
      },
    },
    {
      label: "subset-search-load-approval-required",
      outcomes: {
        search: "allowed",
        load: "approval-required",
      },
    },
  ]);

  const batchReport = reviewApprovalOperationRecordCoverage({
    itemId: ITEM,
    steps,
    records,
    patterns: patternInputs,
  });

  assert.equal(batchReport.informationalOnly, true);
  assert.equal(batchReport.grantsPermission, false);
  assert.equal(batchReport.selectsWinningSetting, false);
  assert.equal(batchReport.combinesRecords, false);
  assert.equal(batchReport.patterns.length, patternInputs.length);
  assertDeeplyFrozen(batchReport);

  for (let i = 0; i < patternInputs.length; i += 1) {
    const inputPattern = patternInputs[i];
    const singleReport = reviewApprovalOperationRecordCoverage({
      itemId: ITEM,
      steps,
      records,
      patterns: [inputPattern],
    });
    assertPatternMatchesSingleCall(
      batchReport.patterns[i],
      singleReport.patterns[0],
      i,
      inputPattern.label ?? null,
      Object.keys(inputPattern.outcomes),
    );
  }

  // Equivalent patterns within one report reuse the exact same frozen comparison objects.
  for (const idx of [1, 2, 3]) {
    assert.equal(
      batchReport.patterns[idx].matchingRecordPositions,
      batchReport.patterns[0].matchingRecordPositions,
    );
    assert.equal(
      batchReport.patterns[idx].perOperation,
      batchReport.patterns[0].perOperation,
    );
    assert.equal(
      batchReport.patterns[idx].partialMatchesByOperation,
      batchReport.patterns[0].partialMatchesByOperation,
    );
    assert.equal(
      batchReport.patterns[idx].partialMatchPositions,
      batchReport.patterns[0].partialMatchPositions,
    );
    assert.equal(
      batchReport.patterns[idx].indistinguishableSteps,
      batchReport.patterns[0].indistinguishableSteps,
    );
    assert.equal(
      batchReport.patterns[idx].perOperationIndistinguishablePositions,
      batchReport.patterns[0].perOperationIndistinguishablePositions,
    );
    // Per-occurrence requestedOutcomes object stays distinct so each key order is preserved.
    assert.notEqual(
      batchReport.patterns[idx].requestedOutcomes,
      batchReport.patterns[0].requestedOutcomes,
    );
  }

  // Subset with reordered keys reuses its own comparison, distinct from the 4-op pattern.
  assert.equal(
    batchReport.patterns[5].matchingRecordPositions,
    batchReport.patterns[4].matchingRecordPositions,
  );
  assert.equal(
    batchReport.patterns[5].perOperation,
    batchReport.patterns[4].perOperation,
  );
  assert.notEqual(
    batchReport.patterns[4].matchingRecordPositions,
    batchReport.patterns[0].matchingRecordPositions,
  );
  assert.notEqual(
    batchReport.patterns[6].matchingRecordPositions,
    batchReport.patterns[4].matchingRecordPositions,
  );

  // Separate calls do not share comparison objects (no cross-call cache).
  const secondReport = reviewApprovalOperationRecordCoverage({
    itemId: ITEM,
    steps,
    records,
    patterns: [patternInputs[0]],
  });
  assert.notEqual(
    secondReport.patterns[0].matchingRecordPositions,
    batchReport.patterns[0].matchingRecordPositions,
  );
  assert.notEqual(
    secondReport.patterns[0].perOperation,
    batchReport.patterns[0].perOperation,
  );
});

test("reordering and repeating patterns keeps record visits constant without timing thresholds", () => {
  const steps = makeSteps();
  const baseRecords = Array.from({ length: 12 }, (_, index) => ({
    valid: true,
    scope: "belt",
    scopeId: "belt:example",
    setting: "one-time-plus-updates",
    operations:
      index % 2 === 0
        ? ["search", "download", "load", "unload"]
        : ["search", "load"],
    itemId: index % 3 === 0 ? OTHER_ITEM : ITEM,
    approvedVersion: index % 4 === 0 ? PREVIOUS : CURRENT,
  }));

  let visitsSingle = 0;
  const trackedSingle = baseRecords.map((record) => ({
    ...record,
    get operations() {
      visitsSingle += 1;
      return record.operations;
    },
  }));

  let visitsRepeated = 0;
  const trackedRepeated = baseRecords.map((record) => ({
    ...record,
    get operations() {
      visitsRepeated += 1;
      return record.operations;
    },
  }));

  const keyOrders = [
    ["search", "download", "load", "unload"],
    ["unload", "load", "download", "search"],
    ["load", "search", "unload", "download"],
    ["download", "unload", "search", "load"],
  ];
  const repeatedPatterns = Array.from({ length: 24 }, (_, idx) => {
    const outcomes = {};
    for (const op of keyOrders[idx % keyOrders.length]) {
      outcomes[op] = "allowed";
    }
    return freeze({ label: `repeat-${idx}`, outcomes });
  });

  const singleReport = reviewApprovalOperationRecordCoverage({
    itemId: ITEM,
    steps,
    records: trackedSingle,
    patterns: [repeatedPatterns[0]],
  });
  const repeatedReport = reviewApprovalOperationRecordCoverage({
    itemId: ITEM,
    steps,
    records: trackedRepeated,
    patterns: repeatedPatterns,
  });

  // Records are never re-read per repeated pattern.
  assert.equal(visitsRepeated, visitsSingle);
  assert.equal(repeatedReport.patterns.length, repeatedPatterns.length);

  // Every repeated pattern reuses the single computed comparison object.
  const firstComparison = repeatedReport.patterns[0];
  for (let i = 1; i < repeatedPatterns.length; i += 1) {
    assert.equal(repeatedReport.patterns[i].index, i);
    assert.equal(repeatedReport.patterns[i].label, `repeat-${i}`);
    assert.deepEqual(
      Object.keys(repeatedReport.patterns[i].requestedOutcomes),
      keyOrders[i % keyOrders.length],
    );
    assert.equal(
      repeatedReport.patterns[i].perOperation,
      firstComparison.perOperation,
    );
    assert.equal(
      repeatedReport.patterns[i].matchingRecordPositions,
      firstComparison.matchingRecordPositions,
    );
    assert.equal(
      repeatedReport.patterns[i].partialMatchPositions,
      firstComparison.partialMatchPositions,
    );
    assert.equal(
      repeatedReport.patterns[i].fullMatchCount,
      singleReport.patterns[0].fullMatchCount,
    );
    assert.deepEqual(
      repeatedReport.patterns[i].matchingRecordPositions,
      singleReport.patterns[0].matchingRecordPositions,
    );
  }
});

test("matches independent single-pattern calls across incomplete facts, new items, version changes, failed scans, and sparse slots", () => {
  const scenarios = [
    {
      name: "incomplete-and-mismatched-facts",
      steps: freeze([
        { operation: "search", facts: makeFacts("search") },
        { operation: "download" }, // missing facts -> unverified
        { operation: "load", facts: makeFacts("unload") }, // mismatched operation -> unverified
        {
          operation: "unload",
          facts: makeFacts("unload", { itemId: OTHER_ITEM }),
        }, // wrong item -> unverified
      ]),
      records: [
        makeRecord({ operations: ["search", "download", "load", "unload"] }),
        undefined,
        makeRecord({ operations: ["search"] }),
      ],
    },
    {
      name: "new-item-one-time-plus-updates",
      steps: makeSteps({
        download: { isNewItem: true, setting: "one-time-plus-updates" },
        load: { isNewItem: true, setting: "one-time-plus-updates" },
        unload: { isNewItem: true, setting: "one-time-plus-updates" },
      }),
      records: freeze([
        makeRecord({
          setting: "one-time-plus-updates",
          operations: ["search", "download", "load", "unload"],
        }),
        makeRecord({
          setting: "never-ask",
          operations: ["search", "download", "load", "unload"],
        }),
      ]),
    },
    {
      name: "version-change-across-settings",
      steps: makeSteps({
        search: { setting: "one-time" },
        download: { setting: "one-time", currentVersion: CURRENT },
        load: { setting: "one-time-plus-updates", currentVersion: CURRENT },
        unload: { setting: "never-ask", currentVersion: CURRENT },
      }),
      records: freeze([
        makeRecord({
          setting: "one-time",
          approvedVersion: PREVIOUS,
          operations: ["search", "download", "load", "unload"],
        }),
        makeRecord({
          setting: "one-time-plus-updates",
          approvedVersion: PREVIOUS,
          operations: ["load"],
        }),
        makeRecord({
          setting: "never-ask",
          approvedVersion: PREVIOUS,
          operations: ["unload"],
        }),
        makeRecord({
          setting: "one-time",
          approvedVersion: CURRENT,
          operations: ["search", "download"],
        }),
      ]),
    },
    {
      name: "failed-scan-pauses-under-every-setting",
      steps: makeSteps({
        download: { scan: "failed", setting: "never-ask" },
        load: { scan: "failed", setting: "one-time-plus-updates" },
        unload: { scan: "failed", setting: "one-time" },
      }),
      records: freeze([
        makeRecord({
          setting: "never-ask",
          operations: ["search", "download", "load", "unload"],
        }),
        makeRecord({
          setting: "one-time-plus-updates",
          operations: ["search", "load"],
        }),
      ]),
    },
    {
      name: "empty-records",
      steps: makeSteps(),
      records: freeze([]),
    },
  ];

  // Include a sparse array slot in scenario 0.
  const sparseRecords = new Array(4);
  sparseRecords[0] = makeRecord({
    operations: ["search", "download", "load", "unload"],
  });
  sparseRecords[2] = makeRecord({ operations: ["search"] });
  scenarios[0].records = sparseRecords;

  const patterns = freeze([
    {
      label: "mixed-a",
      outcomes: {
        search: "allowed",
        download: "unverified",
        load: "soft-warning",
        unload: "paused",
      },
    },
    {
      label: "mixed-a-reordered",
      outcomes: {
        unload: "paused",
        load: "soft-warning",
        download: "unverified",
        search: "allowed",
      },
    },
    {
      label: "approval-required-all",
      outcomes: {
        load: "approval-required",
        download: "approval-required",
      },
    },
    {
      label: "approval-required-all-reordered",
      outcomes: {
        download: "approval-required",
        load: "approval-required",
      },
    },
  ]);

  for (const scenario of scenarios) {
    const batch = reviewApprovalOperationRecordCoverage({
      itemId: ITEM,
      steps: scenario.steps,
      records: scenario.records,
      patterns,
    });

    assertDeeplyFrozen(batch);
    // Verify decideApproval outputs remain untouched on every evaluated cell.
    for (let s = 0; s < scenario.steps.length; s += 1) {
      const step = scenario.steps[s];
      if (
        step.facts &&
        step.facts.operation === step.operation &&
        (!step.facts.itemId || step.facts.itemId === ITEM)
      ) {
        assert.deepEqual(batch.steps[s].noEvidence, decideApproval(step.facts));
      } else {
        assert.equal(batch.steps[s].identityStatus, "unverified");
        assert.equal(batch.steps[s].noEvidence.outcome, "unverified");
        assert.equal(batch.steps[s].noEvidence.requiresHumanApproval, true);
      }
    }

    for (let i = 0; i < patterns.length; i += 1) {
      const single = reviewApprovalOperationRecordCoverage({
        itemId: ITEM,
        steps: scenario.steps,
        records: scenario.records,
        patterns: [patterns[i]],
      });
      assertPatternMatchesSingleCall(
        batch.patterns[i],
        single.patterns[0],
        i,
        patterns[i].label,
        Object.keys(patterns[i].outcomes),
      );
    }

    // Repeated pairs share comparison references.
    assert.equal(
      batch.patterns[1].perOperation,
      batch.patterns[0].perOperation,
    );
    assert.equal(
      batch.patterns[1].indistinguishableSteps,
      batch.patterns[0].indistinguishableSteps,
    );
    assert.equal(
      batch.patterns[1].perOperationIndistinguishablePositions,
      batch.patterns[0].perOperationIndistinguishablePositions,
    );
    assert.equal(
      batch.patterns[3].perOperation,
      batch.patterns[2].perOperation,
    );
  }
});

test("still validates every pattern occurrence including invalid late patterns", () => {
  const steps = makeSteps();
  const records = freeze([
    makeRecord({ operations: ["search", "download", "load", "unload"] }),
  ]);
  const validPattern = freeze({
    label: "valid",
    outcomes: { load: "allowed" },
  });

  const sparsePatterns = new Array(2);
  sparsePatterns[0] = validPattern;
  assert.throws(
    () =>
      reviewApprovalOperationRecordCoverage({
        itemId: ITEM,
        steps,
        records,
        patterns: sparsePatterns,
      }),
    TypeError,
  );

  const invalidLateCases = [
    null,
    { label: "no-outcomes" },
    { label: "array-outcomes", outcomes: ["allowed"] },
    { label: 123, outcomes: { load: "allowed" } },
    { label: "empty", outcomes: {} },
    { label: "bad-op", outcomes: { load: "allowed", deploy: "allowed" } },
    { label: "bad-outcome", outcomes: { load: "approved" } },
  ];

  for (const invalidPattern of invalidLateCases) {
    assert.throws(
      () =>
        reviewApprovalOperationRecordCoverage({
          itemId: ITEM,
          steps,
          records,
          patterns: [validPattern, invalidPattern],
        }),
      TypeError,
    );
  }

  // Operation absent from steps must also fail even after a valid pattern.
  assert.throws(
    () =>
      reviewApprovalOperationRecordCoverage({
        itemId: ITEM,
        steps: freeze([{ operation: "load", facts: makeFacts("load") }]),
        records,
        patterns: [
          validPattern,
          { label: "missing-step", outcomes: { unload: "allowed" } },
        ],
      }),
    TypeError,
  );
});
