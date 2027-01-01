import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { reviewApprovalMinimalEvidence } from "../packages/core/src/approval-minimal-evidence-review.ts";

const PROVIDER_SCOPE_ID = "provider:example-provider";
const ITEM_A = "github.com/example-org/skills/alpha";
const ITEM_B = "github.com/example-org/skills/beta";
const VERSION_1 = "1".repeat(40);
const VERSION_2 = "2".repeat(40);
const VERSION_3 = "3".repeat(40);
const OUTCOME_ORDER = [
  "allowed",
  "approval-required",
  "soft-warning",
  "paused",
  "unverified",
];

function freezeDeep(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) {
      freezeDeep(value[key]);
    }
    Object.freeze(value);
  }
  return value;
}

function makeFacts(overrides = {}) {
  return freezeDeep({
    operation: "load",
    scope: "provider",
    scopeId: PROVIDER_SCOPE_ID,
    setting: "never-ask",
    itemId: ITEM_B,
    currentVersion: VERSION_1,
    isNewItem: false,
    scan: "passed",
    ...overrides,
  });
}

function makeScopeRecord(
  observedVersions,
  operations = ["load"],
  overrides = {},
) {
  return freezeDeep({
    valid: true,
    scope: "provider",
    scopeId: PROVIDER_SCOPE_ID,
    setting: "never-ask",
    operations,
    observedVersions,
    ...overrides,
  });
}

function makeSparseRecords(entries) {
  const records = new Array(entries.length);
  for (let index = 0; index < entries.length; index += 1) {
    if (Object.hasOwn(entries, index)) {
      records[index] = entries[index];
    }
  }
  return freezeDeep(records);
}

function withoutEvidence(facts) {
  const copy = { ...facts };
  delete copy.evidence;
  return copy;
}

function computeExpectedReview(facts, records) {
  const baseFacts = withoutEvidence(facts);
  const noEvidence = decideApproval(baseFacts);

  const byOutcome = {
    allowed: [],
    "approval-required": [],
    "soft-warning": [],
    paused: [],
    unverified: [],
  };
  const pending = [];

  for (let position = 0; position < records.length; position += 1) {
    if (!Object.hasOwn(records, position)) {
      const decision = {
        outcome: "unverified",
        reason: "The evidence record slot is missing.",
        requiresHumanApproval: true,
      };
      byOutcome[decision.outcome].push(position);
      pending.push({ position, present: false, decision });
      continue;
    }

    const record = records[position];
    const present = record !== undefined;
    const decision = decideApproval(
      present ? { ...baseFacts, evidence: record } : baseFacts,
    );
    byOutcome[decision.outcome].push(position);
    pending.push({ position, present, decision });
  }

  const essentialPositions = [];
  const redundantPositions = [];
  const evaluations = pending.map((entry) => {
    const soleWitnessForOutcome =
      byOutcome[entry.decision.outcome].length === 1;
    if (soleWitnessForOutcome) {
      essentialPositions.push(entry.position);
    } else {
      redundantPositions.push(entry.position);
    }
    return {
      position: entry.position,
      present: entry.present,
      decision: entry.decision,
      matchesNoEvidence: entry.decision.outcome === noEvidence.outcome,
      soleWitnessForOutcome,
    };
  });

  const outcomeGroups = OUTCOME_ORDER.filter(
    (outcome) => byOutcome[outcome].length > 0,
  ).map((outcome) => {
    const positions = byOutcome[outcome];
    return {
      outcome,
      positions,
      witnessCount: positions.length,
      soleWitnessPosition: positions.length === 1 ? positions[0] : null,
      matchesNoEvidence: outcome === noEvidence.outcome,
    };
  });

  return {
    noEvidence,
    evaluations,
    byOutcome,
    outcomeGroups,
    essentialPositions,
    redundantPositions,
    hasMultipleOutcomes: outcomeGroups.length > 1,
    recordCount: records.length,
  };
}

function assertMatchesExpected(review, facts, records) {
  const expected = computeExpectedReview(facts, records);

  assert.equal(review.informationalOnly, true);
  assert.equal(review.grantsPermission, false);
  assert.equal(review.selectsWinningSetting, false);
  assert.equal(Object.isFrozen(review), true);
  assert.equal(Object.isFrozen(review.byOutcome), true);
  assert.equal(Object.isFrozen(review.evaluations), true);
  assert.equal(Object.isFrozen(review.outcomeGroups), true);

  assert.deepEqual(review.noEvidence, expected.noEvidence);
  assert.deepEqual(review.evaluations, expected.evaluations);
  assert.deepEqual(review.byOutcome, expected.byOutcome);
  assert.deepEqual(review.outcomeGroups, expected.outcomeGroups);
  assert.deepEqual(review.essentialPositions, expected.essentialPositions);
  assert.deepEqual(review.redundantPositions, expected.redundantPositions);
  assert.equal(review.hasMultipleOutcomes, expected.hasMultipleOutcomes);
  assert.equal(review.recordCount, expected.recordCount);
}

test("tracks sole witnesses and original positions through version convergence and subsequent divergence", () => {
  const targetFacts = makeFacts({ itemId: ITEM_B, currentVersion: VERSION_1 });
  const stablePeerFacts = makeFacts({
    itemId: ITEM_A,
    currentVersion: VERSION_1,
  });

  // Slot 0 changes only ITEM_B's observed version across phases;
  // ITEM_A remains at VERSION_1 in every record.
  const repeatedDivergent = makeScopeRecord([
    { itemId: ITEM_A, version: VERSION_1 },
    { itemId: ITEM_B, version: VERSION_2 },
  ]);
  const otherOperation = makeScopeRecord(
    [
      { itemId: ITEM_A, version: VERSION_1 },
      { itemId: ITEM_B, version: VERSION_1 },
    ],
    ["unload"],
  );

  const phases = [
    { name: "initial divergence", betaVersion: VERSION_2 },
    { name: "convergence", betaVersion: VERSION_1 },
    { name: "subsequent divergence", betaVersion: VERSION_3 },
  ];

  const results = {};

  for (const phase of phases) {
    const varying = makeScopeRecord([
      { itemId: ITEM_A, version: VERSION_1 },
      { itemId: ITEM_B, version: phase.betaVersion },
    ]);

    // Position 2 is intentionally absent (sparse array hole).
    const sparseInput = [varying, repeatedDivergent, , otherOperation];
    const records = makeSparseRecords(sparseInput);

    const review = reviewApprovalMinimalEvidence({
      facts: targetFacts,
      records,
    });
    assertMatchesExpected(review, targetFacts, records);
    results[phase.name] = review;

    // The unchanged peer item keeps the same witness structure in every phase.
    const peerReview = reviewApprovalMinimalEvidence({
      facts: stablePeerFacts,
      records,
    });
    assertMatchesExpected(peerReview, stablePeerFacts, records);
    assert.deepEqual(peerReview.byOutcome.allowed, [0, 1]);
    assert.deepEqual(peerReview.byOutcome.unverified, [2]);
    assert.deepEqual(peerReview.byOutcome["approval-required"], [3]);
    assert.deepEqual(peerReview.essentialPositions, [2, 3]);
    assert.deepEqual(peerReview.redundantPositions, [0, 1]);
  }

  // Initial divergence: slots 0 and 1 both yield soft-warning.
  assert.deepEqual(results["initial divergence"].byOutcome, {
    allowed: [],
    "approval-required": [3],
    "soft-warning": [0, 1],
    paused: [],
    unverified: [2],
  });
  assert.deepEqual(results["initial divergence"].essentialPositions, [2, 3]);
  assert.deepEqual(results["initial divergence"].redundantPositions, [0, 1]);

  // Convergence: slot 0 becomes sole witness for allowed; slot 1 becomes sole witness for soft-warning.
  assert.deepEqual(results.convergence.byOutcome, {
    allowed: [0],
    "approval-required": [3],
    "soft-warning": [1],
    paused: [],
    unverified: [2],
  });
  assert.deepEqual(results.convergence.essentialPositions, [0, 1, 2, 3]);
  assert.deepEqual(results.convergence.redundantPositions, []);
  assert.equal(results.convergence.evaluations[0].soleWitnessForOutcome, true);
  assert.equal(results.convergence.evaluations[1].soleWitnessForOutcome, true);
  assert.equal(results.convergence.evaluations[2].present, false);
  assert.equal(results.convergence.evaluations[2].soleWitnessForOutcome, true);
  assert.equal(results.convergence.evaluations[3].soleWitnessForOutcome, true);

  // Subsequent divergence: slot 0 returns to soft-warning alongside slot 1.
  assert.deepEqual(results["subsequent divergence"].byOutcome, {
    allowed: [],
    "approval-required": [3],
    "soft-warning": [0, 1],
    paused: [],
    unverified: [2],
  });
  assert.deepEqual(results["subsequent divergence"].essentialPositions, [2, 3]);
  assert.deepEqual(results["subsequent divergence"].redundantPositions, [0, 1]);
});

test("keeps a repeated matching record redundant while another record converges and diverges", () => {
  const facts = makeFacts({ itemId: ITEM_B, currentVersion: VERSION_1 });
  const matching = makeScopeRecord([
    { itemId: ITEM_A, version: VERSION_1 },
    { itemId: ITEM_B, version: VERSION_1 },
  ]);
  const repeatedMatching = makeScopeRecord([
    { itemId: ITEM_A, version: VERSION_1 },
    { itemId: ITEM_B, version: VERSION_1 },
  ]);
  const otherOperation = makeScopeRecord(
    [
      { itemId: ITEM_A, version: VERSION_1 },
      { itemId: ITEM_B, version: VERSION_1 },
    ],
    ["download"],
  );

  const phases = [
    { name: "divergent", betaVersion: VERSION_2, expectedEssential: [2, 3, 4] },
    { name: "converged", betaVersion: VERSION_1, expectedEssential: [2, 3] },
    {
      name: "re-diverged",
      betaVersion: VERSION_3,
      expectedEssential: [2, 3, 4],
    },
  ];

  for (const phase of phases) {
    const varying = makeScopeRecord([
      { itemId: ITEM_A, version: VERSION_1 },
      { itemId: ITEM_B, version: phase.betaVersion },
    ]);
    const records = makeSparseRecords([
      matching,
      repeatedMatching,
      ,
      otherOperation,
      varying,
    ]);

    const review = reviewApprovalMinimalEvidence({ facts, records });
    assertMatchesExpected(review, facts, records);
    assert.deepEqual(review.essentialPositions, phase.expectedEssential);
    assert.equal(review.evaluations[2].position, 2);
    assert.equal(review.evaluations[2].present, false);
    assert.equal(review.evaluations[3].position, 3);
    assert.equal(review.evaluations[4].position, 4);
  }
});

test("keeps failed scan input paused regardless of record order", () => {
  const failedFacts = makeFacts({
    itemId: ITEM_B,
    currentVersion: VERSION_1,
    scan: "failed",
  });
  const matching = makeScopeRecord([
    { itemId: ITEM_A, version: VERSION_1 },
    { itemId: ITEM_B, version: VERSION_1 },
  ]);
  const repeated = makeScopeRecord([
    { itemId: ITEM_A, version: VERSION_1 },
    { itemId: ITEM_B, version: VERSION_1 },
  ]);
  const divergent = makeScopeRecord([
    { itemId: ITEM_A, version: VERSION_1 },
    { itemId: ITEM_B, version: VERSION_2 },
  ]);
  const otherOperation = makeScopeRecord(
    [
      { itemId: ITEM_A, version: VERSION_1 },
      { itemId: ITEM_B, version: VERSION_1 },
    ],
    ["unload"],
  );

  const denseOrders = [
    [matching, repeated, divergent, otherOperation],
    [otherOperation, divergent, repeated, matching],
    [divergent, otherOperation, matching, repeated],
    [repeated, matching, otherOperation, divergent],
  ];

  for (const order of denseOrders) {
    const records = freezeDeep(order);
    const review = reviewApprovalMinimalEvidence({
      facts: failedFacts,
      records,
    });
    assertMatchesExpected(review, failedFacts, records);
    assert.equal(review.noEvidence.outcome, "paused");
    assert.deepEqual(review.byOutcome.paused, [0, 1, 2, 3]);
    assert.deepEqual(review.byOutcome.allowed, []);
    assert.deepEqual(review.byOutcome["soft-warning"], []);
    assert.equal(review.hasMultipleOutcomes, false);
    assert.deepEqual(review.essentialPositions, []);
    assert.deepEqual(review.redundantPositions, [0, 1, 2, 3]);
  }

  // With a sparse absent slot, every present record remains paused and only
  // the missing slot is reported as unverified (still requiring human approval).
  const sparseOrders = [
    makeSparseRecords([, matching, repeated, divergent, otherOperation]),
    makeSparseRecords([otherOperation, divergent, , repeated, matching]),
    makeSparseRecords([matching, repeated, otherOperation, divergent, ,]),
  ];

  for (const records of sparseOrders) {
    const review = reviewApprovalMinimalEvidence({
      facts: failedFacts,
      records,
    });
    assertMatchesExpected(review, failedFacts, records);
    assert.equal(review.noEvidence.outcome, "paused");
    assert.deepEqual(review.byOutcome.allowed, []);
    assert.deepEqual(review.byOutcome["soft-warning"], []);
    assert.equal(review.byOutcome.paused.length, 4);
    assert.equal(review.byOutcome.unverified.length, 1);
    for (const evaluation of review.evaluations) {
      if (evaluation.present) {
        assert.equal(evaluation.decision.outcome, "paused");
      } else {
        assert.equal(evaluation.decision.outcome, "unverified");
        assert.equal(evaluation.decision.requiresHumanApproval, true);
      }
    }
  }
});

test("evaluates explicit undefined at an absent position against the no-evidence baseline", () => {
  const facts = makeFacts({
    itemId: ITEM_B,
    currentVersion: VERSION_1,
    scan: "passed",
  });
  const converged = makeScopeRecord([
    { itemId: ITEM_A, version: VERSION_1 },
    { itemId: ITEM_B, version: VERSION_1 },
  ]);
  const otherOperation = makeScopeRecord(
    [
      { itemId: ITEM_A, version: VERSION_1 },
      { itemId: ITEM_B, version: VERSION_1 },
    ],
    ["search"],
  );

  const records = freezeDeep([converged, undefined, otherOperation]);
  const review = reviewApprovalMinimalEvidence({ facts, records });
  assertMatchesExpected(review, facts, records);
  assert.equal(review.noEvidence.outcome, "approval-required");
  assert.equal(review.evaluations[1].present, false);
  assert.equal(review.evaluations[1].decision.outcome, "approval-required");
  assert.equal(review.evaluations[1].matchesNoEvidence, true);
  assert.deepEqual(review.byOutcome.allowed, [0]);
  assert.deepEqual(review.byOutcome["approval-required"], [1, 2]);
  assert.deepEqual(review.essentialPositions, [0]);
  assert.deepEqual(review.redundantPositions, [1, 2]);
});
