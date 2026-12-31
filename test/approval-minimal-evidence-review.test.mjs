import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { reviewApprovalMinimalEvidence } from "../packages/core/src/approval-minimal-evidence-review.ts";

const ITEM = "github.com/example-org/skills/example";
const OTHER_ITEM = "github.com/example-org/skills/other";
const CURRENT = "a".repeat(40);
const PREVIOUS = "b".repeat(40);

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

test("reports overlapping exact and update records as separate sole witnesses", () => {
  const facts = makeFacts();
  const exact = makeRecord({ approvedVersion: CURRENT });
  const older = makeRecord({ approvedVersion: PREVIOUS });
  const review = reviewApprovalMinimalEvidence({
    facts,
    records: freeze([exact, older]),
  });

  assert.equal(review.informationalOnly, true);
  assert.equal(review.grantsPermission, false);
  assert.equal(review.selectsWinningSetting, false);
  assert.deepEqual(review.noEvidence, decideApproval(facts));
  assert.equal(review.noEvidence.outcome, "approval-required");
  assert.equal(review.hasMultipleOutcomes, true);
  assert.equal(review.recordCount, 2);

  assert.deepEqual(review.byOutcome, {
    allowed: [0],
    "approval-required": [],
    "soft-warning": [1],
    paused: [],
    unverified: [],
  });
  assert.deepEqual(review.essentialPositions, [0, 1]);
  assert.deepEqual(review.redundantPositions, []);
  assert.equal(review.evaluations[0].soleWitnessForOutcome, true);
  assert.equal(review.evaluations[0].matchesNoEvidence, false);
  assert.equal(review.evaluations[1].soleWitnessForOutcome, true);
  assert.equal(review.evaluations[1].matchesNoEvidence, false);
  assert.deepEqual(
    review.outcomeGroups.map((g) => ({
      outcome: g.outcome,
      positions: g.positions,
      soleWitnessPosition: g.soleWitnessPosition,
      matchesNoEvidence: g.matchesNoEvidence,
    })),
    [
      {
        outcome: "allowed",
        positions: [0],
        soleWitnessPosition: 0,
        matchesNoEvidence: false,
      },
      {
        outcome: "soft-warning",
        positions: [1],
        soleWitnessPosition: 1,
        matchesNoEvidence: false,
      },
    ],
  );
  assert.equal(Object.isFrozen(review), true);
  assert.equal(Object.isFrozen(review.byOutcome), true);
  assert.equal(Object.isFrozen(review.evaluations), true);
  assert.equal(Object.isFrozen(review.outcomeGroups), true);
});

test("marks duplicate matching witnesses as redundant and keeps unique outcomes essential", () => {
  const facts = makeFacts();
  const exactA = makeRecord({ approvedVersion: CURRENT });
  const exactB = makeRecord({
    approvedVersion: CURRENT,
    operations: ["download", "load"],
  });
  const update = makeRecord({ approvedVersion: PREVIOUS });

  const review = reviewApprovalMinimalEvidence({
    facts,
    records: [exactA, update, exactB],
  });

  assert.deepEqual(review.byOutcome.allowed, [0, 2]);
  assert.deepEqual(review.byOutcome["soft-warning"], [1]);
  assert.deepEqual(review.essentialPositions, [1]);
  assert.deepEqual(review.redundantPositions, [0, 2]);
  assert.equal(review.outcomeGroups[0].soleWitnessPosition, null);
  assert.equal(review.outcomeGroups[0].witnessCount, 2);
  assert.equal(review.outcomeGroups[1].soleWitnessPosition, 1);
  assert.equal(review.outcomeGroups[1].witnessCount, 1);
});

test("flags ambiguous duplicate observedVersions under never-ask as unverified", () => {
  const facts = makeFacts({ setting: "never-ask" });
  const duplicateObserved = makeRecord({
    setting: "never-ask",
    itemId: undefined,
    approvedVersion: undefined,
    observedVersions: [
      { itemId: ITEM, version: PREVIOUS },
      { itemId: ITEM, version: CURRENT },
    ],
  });
  const clearObserved = makeRecord({
    setting: "never-ask",
    itemId: undefined,
    approvedVersion: undefined,
    observedVersions: [{ itemId: ITEM, version: CURRENT }],
  });

  const review = reviewApprovalMinimalEvidence({
    facts,
    records: [duplicateObserved, clearObserved],
  });

  assert.equal(review.noEvidence.outcome, "approval-required");
  assert.deepEqual(review.byOutcome.unverified, [0]);
  assert.deepEqual(review.byOutcome.allowed, [1]);
  assert.deepEqual(review.essentialPositions, [0, 1]);
  assert.deepEqual(review.redundantPositions, []);
});

test("evaluates new belt members independently without granting across settings", () => {
  const oneTimeUpdatesFacts = makeFacts({ isNewItem: true });
  const explicitNew = makeRecord({ approvedVersion: CURRENT });
  const scopeOnly = makeRecord({
    itemId: undefined,
    approvedVersion: undefined,
  });
  const otherItem = makeRecord({
    itemId: OTHER_ITEM,
    approvedVersion: CURRENT,
  });

  const updatesReview = reviewApprovalMinimalEvidence({
    facts: oneTimeUpdatesFacts,
    records: [explicitNew, scopeOnly, otherItem],
  });

  assert.equal(updatesReview.noEvidence.outcome, "approval-required");
  assert.deepEqual(updatesReview.byOutcome.allowed, [0]);
  assert.deepEqual(updatesReview.byOutcome["approval-required"], [1, 2]);
  assert.deepEqual(updatesReview.essentialPositions, [0]);
  assert.deepEqual(updatesReview.redundantPositions, [1, 2]);
  assert.equal(updatesReview.evaluations[1].matchesNoEvidence, true);
  assert.equal(updatesReview.evaluations[2].matchesNoEvidence, true);

  const neverAskFacts = makeFacts({ setting: "never-ask", isNewItem: true });
  const neverAskScope = makeRecord({
    setting: "never-ask",
    itemId: undefined,
    approvedVersion: undefined,
  });
  const neverAskReview = reviewApprovalMinimalEvidence({
    facts: neverAskFacts,
    records: [neverAskScope, explicitNew],
  });

  assert.deepEqual(neverAskReview.byOutcome.allowed, [0]);
  assert.deepEqual(neverAskReview.byOutcome["approval-required"], [1]);
  assert.deepEqual(neverAskReview.essentialPositions, [0, 1]);
});

test("does not combine unrelated operation records into a grant", () => {
  const facts = makeFacts({ operation: "load" });
  const downloadOnly = makeRecord({ operations: ["download"] });
  const unloadOnly = makeRecord({ operations: ["unload"] });
  const searchOnly = makeRecord({ operations: ["search"] });

  const review = reviewApprovalMinimalEvidence({
    facts,
    records: [downloadOnly, unloadOnly, searchOnly],
  });

  assert.equal(review.noEvidence.outcome, "approval-required");
  assert.deepEqual(review.byOutcome.allowed, []);
  assert.deepEqual(review.byOutcome["approval-required"], [0, 1, 2]);
  assert.equal(review.hasMultipleOutcomes, false);
  assert.deepEqual(review.essentialPositions, []);
  assert.deepEqual(review.redundantPositions, [0, 1, 2]);
});

test("includes the no-evidence comparison when records are absent or sparse", () => {
  const facts = makeFacts();
  const emptyReview = reviewApprovalMinimalEvidence({ facts, records: [] });
  assert.deepEqual(emptyReview.noEvidence, decideApproval(facts));
  assert.equal(emptyReview.recordCount, 0);
  assert.deepEqual(emptyReview.evaluations, []);
  assert.deepEqual(emptyReview.outcomeGroups, []);
  assert.deepEqual(emptyReview.essentialPositions, []);
  assert.deepEqual(emptyReview.redundantPositions, []);
  assert.equal(emptyReview.hasMultipleOutcomes, false);

  const sparse = new Array(2);
  sparse[1] = makeRecord({ approvedVersion: CURRENT });
  const sparseReview = reviewApprovalMinimalEvidence({
    facts,
    records: sparse,
  });
  assert.equal(sparseReview.evaluations[0].present, false);
  assert.equal(sparseReview.evaluations[0].decision.outcome, "unverified");
  assert.equal(sparseReview.evaluations[1].present, true);
  assert.equal(sparseReview.evaluations[1].decision.outcome, "allowed");
  assert.deepEqual(sparseReview.essentialPositions, [0, 1]);

  const explicitUndefined = reviewApprovalMinimalEvidence({
    facts,
    records: [undefined],
  });
  assert.equal(explicitUndefined.evaluations[0].present, false);
  assert.equal(
    explicitUndefined.evaluations[0].decision.outcome,
    "approval-required",
  );
  assert.equal(explicitUndefined.evaluations[0].matchesNoEvidence, true);
  assert.equal(explicitUndefined.evaluations[0].soleWitnessForOutcome, true);
});

test("keeps failed scan outcomes paused across supplied records", () => {
  const facts = makeFacts({ scan: "failed" });
  const exact = makeRecord({ approvedVersion: CURRENT });
  const older = makeRecord({ approvedVersion: PREVIOUS });

  const review = reviewApprovalMinimalEvidence({
    facts,
    records: [exact, older],
  });

  assert.equal(review.noEvidence.outcome, "paused");
  assert.deepEqual(review.byOutcome.paused, [0, 1]);
  assert.deepEqual(review.byOutcome.allowed, []);
  assert.deepEqual(review.byOutcome["soft-warning"], []);
  assert.equal(review.hasMultipleOutcomes, false);
  assert.deepEqual(review.essentialPositions, []);
  assert.deepEqual(review.redundantPositions, [0, 1]);
  assert.equal(review.evaluations[0].matchesNoEvidence, true);
  assert.equal(review.evaluations[1].matchesNoEvidence, true);
});

test("fails closed on incomplete facts and rejects malformed inputs", () => {
  const blankVersionFacts = {
    operation: "load",
    scope: "belt",
    scopeId: "belt:example",
    setting: "one-time-plus-updates",
    itemId: ITEM,
    currentVersion: "",
    isNewItem: false,
    scan: "passed",
  };
  const blankVersionReview = reviewApprovalMinimalEvidence({
    facts: blankVersionFacts,
    records: [makeRecord()],
  });

  assert.equal(
    blankVersionReview.noEvidence.outcome,
    decideApproval(blankVersionFacts).outcome,
  );
  assert.equal(blankVersionReview.noEvidence.outcome, "approval-required");
  assert.equal(
    blankVersionReview.evaluations[0].decision.outcome,
    "unverified",
  );
  assert.equal(blankVersionReview.evaluations[0].matchesNoEvidence, false);
  assert.equal(blankVersionReview.evaluations[0].soleWitnessForOutcome, true);

  const blankScopeFacts = {
    operation: "load",
    scope: "belt",
    scopeId: "   ",
    setting: "one-time-plus-updates",
    itemId: ITEM,
    currentVersion: CURRENT,
    isNewItem: false,
    scan: "passed",
  };
  const blankScopeReview = reviewApprovalMinimalEvidence({
    facts: blankScopeFacts,
    records: [makeRecord()],
  });

  assert.equal(blankScopeReview.noEvidence.outcome, "unverified");
  assert.equal(blankScopeReview.evaluations[0].decision.outcome, "unverified");
  assert.equal(blankScopeReview.evaluations[0].matchesNoEvidence, true);
  assert.equal(blankScopeReview.evaluations[0].soleWitnessForOutcome, true);

  assert.throws(() => reviewApprovalMinimalEvidence(null), {
    name: "TypeError",
  });
  assert.throws(
    () => reviewApprovalMinimalEvidence({ facts: null, records: [] }),
    { name: "TypeError" },
  );
  assert.throws(
    () =>
      reviewApprovalMinimalEvidence({ facts: makeFacts(), records: "invalid" }),
    { name: "TypeError" },
  );
});

test("matches direct decideApproval evaluation and never leaks evidence from facts", () => {
  const factsWithStrayEvidence = freeze({
    ...makeFacts(),
    evidence: makeRecord({ approvedVersion: CURRENT }),
  });
  const older = makeRecord({ approvedVersion: PREVIOUS });

  const review = reviewApprovalMinimalEvidence({
    facts: factsWithStrayEvidence,
    records: [older],
  });

  assert.equal(review.noEvidence.outcome, "approval-required");
  assert.equal(review.evaluations[0].decision.outcome, "soft-warning");
  assert.deepEqual(
    review.evaluations[0].decision,
    decideApproval({ ...makeFacts(), evidence: older }),
  );
});
