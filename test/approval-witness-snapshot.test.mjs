import assert from "node:assert/strict";
import test from "node:test";
import { explainApprovalVersionCoverage } from "../packages/core/src/approval-version-coverage.ts";
import { reviewApprovalMinimalEvidence } from "../packages/core/src/approval-minimal-evidence-review.ts";
import { discloseApprovalWitnessVersions } from "../packages/core/src/approval-witness-version-disclosure.ts";

const ITEM = "github.com/example-org/skills/example";
const OTHER_ITEM = "github.com/example-org/skills/other";
const V1 = "1".repeat(40);
const V2 = "2".repeat(40);
const V3 = "3".repeat(40);

function clonePlain(value) {
  return structuredClone(value);
}

function makePlainFacts(overrides = {}) {
  return {
    operation: "load",
    scope: "belt",
    scopeId: "belt:example",
    setting: "never-ask",
    itemId: ITEM,
    currentVersion: V1,
    isNewItem: false,
    scan: "passed",
    ...overrides,
  };
}

function makePlainRecord(overrides = {}) {
  return {
    valid: true,
    scope: "belt",
    scopeId: "belt:example",
    setting: "never-ask",
    operations: ["load"],
    itemId: ITEM,
    approvedVersion: V1,
    ...overrides,
  };
}

function makeCountingObject(firstValues, revisedValues, counts, prefix) {
  const target = {};
  for (const key of Object.keys(firstValues)) {
    Object.defineProperty(target, key, {
      enumerable: true,
      configurable: true,
      get() {
        const fullKey = `${prefix}.${key}`;
        const count = (counts.get(fullKey) ?? 0) + 1;
        counts.set(fullKey, count);
        return count === 1 ? firstValues[key] : revisedValues[key];
      },
    });
  }
  return target;
}

function makeCountingArray(firstItems, revisedItems, counts, prefix) {
  const arr = new Array(firstItems.length);
  for (let i = 0; i < firstItems.length; i += 1) {
    if (!Object.hasOwn(firstItems, i)) {
      continue;
    }
    Object.defineProperty(arr, i, {
      enumerable: true,
      configurable: true,
      get() {
        const fullKey = `${prefix}[${i}]`;
        const count = (counts.get(fullKey) ?? 0) + 1;
        counts.set(fullKey, count);
        return count === 1 ? firstItems[i] : revisedItems[i];
      },
    });
  }
  return arr;
}

test("snapshots facts, records, operations, and observed versions against changing reads", () => {
  const counts = new Map();

  const plainFacts = makePlainFacts({
    setting: "never-ask",
    currentVersion: V1,
  });
  const revisedFacts = makePlainFacts({
    setting: "one-time",
    currentVersion: V2,
  });

  const sharedOps = makeCountingArray(
    ["load"],
    ["unload"],
    counts,
    "sharedOps",
  );
  const firstObservedRow = makeCountingObject(
    { itemId: ITEM, version: V1 },
    { itemId: ITEM, version: V3 },
    counts,
    "obs0",
  );
  const secondObservedRow = makeCountingObject(
    { itemId: ITEM, version: V2 },
    { itemId: OTHER_ITEM, version: V3 },
    counts,
    "obs1",
  );
  const observedArray = makeCountingArray(
    [firstObservedRow, secondObservedRow],
    [{ itemId: OTHER_ITEM, version: V3 }],
    counts,
    "observedVersions",
  );

  const plainExplicit = makePlainRecord({
    setting: "never-ask",
    operations: ["load"],
    approvedVersion: V1,
  });
  const plainHistory = makePlainRecord({
    setting: "never-ask",
    operations: ["load"],
    approvedVersion: V1,
    observedVersions: [
      { itemId: ITEM, version: V1 },
      { itemId: ITEM, version: V2 },
    ],
  });
  const plainRepeated = makePlainRecord({
    setting: "never-ask",
    operations: ["load"],
    approvedVersion: V1,
  });
  const plainRecords = [plainExplicit, plainHistory, plainRepeated];
  // Put a missing slot at index 3 and an explicit undefined at index 4.
  plainRecords.length = 5;
  plainRecords[4] = undefined;

  const countingExplicit = makeCountingObject(
    { ...plainExplicit, operations: sharedOps },
    {
      ...plainExplicit,
      valid: false,
      approvedVersion: V3,
      operations: ["search"],
    },
    counts,
    "rec0",
  );
  const countingHistory = makeCountingObject(
    {
      ...plainHistory,
      operations: makeCountingArray(["load"], ["search"], counts, "rec1Ops"),
      observedVersions: observedArray,
    },
    {
      ...plainHistory,
      valid: false,
      approvedVersion: V3,
      operations: [],
      observedVersions: [],
    },
    counts,
    "rec1",
  );
  const countingRecords = makeCountingArray(
    [countingExplicit, countingHistory, countingExplicit, , undefined],
    [
      { ...plainExplicit, valid: false },
      { ...plainHistory, valid: false },
      { ...plainExplicit, valid: false },
      { ...plainExplicit, valid: true },
      { ...plainExplicit, valid: true },
    ],
    counts,
    "records",
  );

  const countingInput = makeCountingObject(
    {
      facts: makeCountingObject(plainFacts, revisedFacts, counts, "facts"),
      records: countingRecords,
    },
    {
      facts: revisedFacts,
      records: [],
    },
    counts,
    "input",
  );

  const expectedReview = reviewApprovalMinimalEvidence({
    facts: plainFacts,
    records: plainRecords,
  });
  const disclosure = discloseApprovalWitnessVersions(countingInput);

  assert.deepEqual(disclosure.review, expectedReview);
  assert.equal(disclosure.recordCount, 5);
  assert.equal(disclosure.witnesses.length, 5);

  for (let position = 0; position < plainRecords.length; position += 1) {
    const witness = disclosure.witnesses[position];
    const slotExists = Object.hasOwn(plainRecords, position);
    assert.equal(witness.position, position);
    assert.equal(witness.slotExists, slotExists);
    if (!slotExists) {
      assert.equal(witness.present, false);
      assert.equal(witness.evidenceSource, "missing-record");
      assert.equal(witness.coverage, null);
      assert.equal(witness.decision.outcome, "unverified");
      continue;
    }
    const record = plainRecords[position];
    const expectedCoverage = explainApprovalVersionCoverage({
      ...plainFacts,
      ...(record !== undefined ? { evidence: record } : {}),
    });
    assert.deepEqual(witness.coverage, expectedCoverage);
    assert.deepEqual(witness.decision, expectedCoverage.decision);
  }

  // Repeated evidence at positions 0 and 2 agrees completely.
  assert.deepEqual(
    disclosure.witnesses[0].decision,
    disclosure.witnesses[2].decision,
  );
  assert.deepEqual(
    disclosure.witnesses[0].coverage,
    disclosure.witnesses[2].coverage,
  );

  // Explicit undefined at position 4 is distinct from missing slot at position 3.
  assert.equal(disclosure.witnesses[3].slotExists, false);
  assert.equal(disclosure.witnesses[3].evidenceSource, "missing-record");
  assert.equal(disclosure.witnesses[4].slotExists, true);
  assert.equal(
    disclosure.witnesses[4].evidenceSource,
    "absent-version-evidence",
  );
  assert.notEqual(disclosure.witnesses[4].coverage, null);

  // Conflicting observed versions at position 1 produce unverified.
  assert.equal(disclosure.witnesses[1].decision.outcome, "unverified");
  assert.deepEqual(disclosure.witnesses[1].matchingHistoryVersions, [V1, V2]);

  // Every getter was read only once during the snapshot (no second pass).
  assert.equal(counts.get("input.facts"), 1);
  assert.equal(counts.get("input.records"), 1);
  assert.equal(counts.get("facts.operation"), 1);
  assert.equal(counts.get("facts.setting"), 1);
  assert.equal(counts.get("facts.currentVersion"), 1);
  assert.equal(counts.get("records[0]"), 1);
  assert.equal(counts.get("records[1]"), 1);
  assert.equal(counts.get("records[2]"), 1);
  assert.equal(counts.get("records[4]"), 1);
  assert.equal(counts.get("observedVersions[0]"), 1);
  assert.equal(counts.get("observedVersions[1]"), 1);
  assert.equal(counts.get("obs0.version"), 1);
  assert.equal(counts.get("obs1.version"), 1);
  assert.equal(counts.get("rec1Ops[0]"), 1);
});

test("keeps paused item and mixed explanations consistent with plain calls", () => {
  const counts = new Map();
  const plainFacts = makePlainFacts({
    setting: "one-time-plus-updates",
    scan: "failed",
    currentVersion: V1,
  });
  const revisedFacts = makePlainFacts({
    setting: "one-time",
    scan: "passed",
    currentVersion: V2,
  });

  const plainA = makePlainRecord({
    setting: "one-time-plus-updates",
    approvedVersion: V2,
  });
  const plainB = makePlainRecord({
    setting: "one-time-plus-updates",
    approvedVersion: V3,
  });
  const plainRecords = [plainA, plainB];

  const countingInput = makeCountingObject(
    {
      facts: makeCountingObject(
        plainFacts,
        revisedFacts,
        counts,
        "pausedFacts",
      ),
      records: makeCountingArray(
        [
          makeCountingObject(
            plainA,
            { ...plainA, approvedVersion: V1 },
            counts,
            "p0",
          ),
          makeCountingObject(
            plainB,
            { ...plainB, approvedVersion: V1 },
            counts,
            "p1",
          ),
        ],
        [],
        counts,
        "pausedRecords",
      ),
    },
    { facts: revisedFacts, records: [] },
    counts,
    "pausedInput",
  );

  const expectedReview = reviewApprovalMinimalEvidence({
    facts: plainFacts,
    records: plainRecords,
  });
  const disclosure = discloseApprovalWitnessVersions(countingInput);

  assert.deepEqual(disclosure.review, expectedReview);
  assert.equal(disclosure.hasMixedExplanations, true);
  assert.deepEqual(disclosure.mixedOutcomeGroups, ["paused"]);
  assert.equal(disclosure.outcomeGroups.length, 1);
  assert.equal(disclosure.outcomeGroups[0].outcome, "paused");
  assert.deepEqual(disclosure.outcomeGroups[0].positions, [0, 1]);
  assert.deepEqual(disclosure.outcomeGroups[0].explicitApprovalVersions, [
    V2,
    V3,
  ]);
  assert.equal(counts.get("pausedFacts.scan"), 1);
  assert.equal(counts.get("p0.approvedVersion"), 1);
  assert.equal(counts.get("p1.approvedVersion"), 1);
});

test("retains invalid evidence handling and keeps result detached from later mutation", () => {
  const facts = makePlainFacts({
    setting: "never-ask",
    currentVersion: V1,
  });
  const sparseOps = ["load"];
  sparseOps.length = 2;

  const sparseObserved = [{ itemId: ITEM, version: V1 }];
  sparseObserved.length = 3;
  sparseObserved[2] = undefined;

  const mutableRecord = makePlainRecord({
    setting: "never-ask",
    operations: ["load"],
    observedVersions: [{ itemId: ITEM, version: V1 }],
  });
  const records = [
    mutableRecord,
    null,
    "not-an-object",
    makePlainRecord({ operations: sparseOps }),
    makePlainRecord({ operations: "load" }),
    makePlainRecord({ observedVersions: sparseObserved }),
    makePlainRecord({ observedVersions: "invalid" }),
    makePlainRecord({
      observedVersions: [null, { itemId: ITEM, version: V2 }],
    }),
  ];

  const expectedReview = reviewApprovalMinimalEvidence({ facts, records });
  const expectedCoverages = records.map((record) =>
    explainApprovalVersionCoverage({ ...facts, evidence: record }),
  );

  const disclosure = discloseApprovalWitnessVersions({ facts, records });
  const beforeMutation = clonePlain(disclosure);

  assert.deepEqual(disclosure.review, expectedReview);
  for (let i = 0; i < records.length; i += 1) {
    assert.deepEqual(disclosure.witnesses[i].coverage, expectedCoverages[i]);
  }

  // Mutate caller inputs after disclosure returns.
  facts.currentVersion = V3;
  facts.setting = "one-time";
  mutableRecord.approvedVersion = V3;
  mutableRecord.operations[0] = "unload";
  mutableRecord.operations.push("search");
  mutableRecord.observedVersions[0].version = V3;
  mutableRecord.observedVersions.push({ itemId: ITEM, version: V2 });
  records.push(makePlainRecord({ approvedVersion: V3 }));

  assert.deepEqual(disclosure, beforeMutation);
  assert.equal(Object.isFrozen(disclosure), true);
  assert.equal(Object.isFrozen(disclosure.witnesses), true);
  assert.equal(Object.isFrozen(disclosure.outcomeGroups), true);
  assert.equal(
    Object.isFrozen(disclosure.witnesses[0].matchingHistoryVersions),
    true,
  );
});

test("still rejects invalid top-level inputs with TypeError", () => {
  const facts = makePlainFacts();
  assert.throws(() => discloseApprovalWitnessVersions(null), TypeError);
  assert.throws(
    () => discloseApprovalWitnessVersions({ facts: null, records: [] }),
    TypeError,
  );
  assert.throws(
    () => discloseApprovalWitnessVersions({ facts, records: null }),
    TypeError,
  );
});
