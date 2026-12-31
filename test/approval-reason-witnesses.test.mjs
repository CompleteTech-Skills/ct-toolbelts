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
    setting: "one-time",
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
    setting: "one-time",
    operations: ["load"],
    itemId: ITEM,
    approvedVersion: CURRENT,
    ...overrides,
  });
}

function assertReasonReviewInvariants(review) {
  assert.equal(review.informationalOnly, true);
  assert.equal(review.grantsPermission, false);
  assert.equal(review.selectsWinningSetting, false);
  assert.equal(Object.isFrozen(review), true);
  assert.equal(Object.isFrozen(review.reasonGroups), true);
  assert.equal(Object.isFrozen(review.outcomeGroups), true);
  assert.equal(Object.isFrozen(review.evaluations), true);

  const seenPositions = new Set();
  const countByOutcome = new Map();
  let totalWitnesses = 0;

  for (const group of review.reasonGroups) {
    assert.equal(Object.isFrozen(group), true);
    assert.equal(Object.isFrozen(group.positions), true);
    assert.equal(group.witnessCount, group.positions.length);
    assert.ok(group.witnessCount > 0);
    assert.equal(
      group.soleWitnessPosition,
      group.positions.length === 1 ? group.positions[0] : null,
    );
    assert.equal(
      group.matchesNoEvidenceOutcome,
      group.outcome === review.noEvidence.outcome,
    );
    assert.equal(
      group.matchesNoEvidenceReason,
      group.reason === review.noEvidence.reason,
    );
    assert.equal(
      group.matchesNoEvidenceHumanApproval,
      group.requiresHumanApproval === review.noEvidence.requiresHumanApproval,
    );
    assert.equal(
      group.matchesNoEvidence,
      group.matchesNoEvidenceOutcome &&
        group.matchesNoEvidenceReason &&
        group.matchesNoEvidenceHumanApproval,
    );

    for (let i = 0; i < group.positions.length; i += 1) {
      const pos = group.positions[i];
      if (i > 0) assert.ok(pos > group.positions[i - 1]);
      assert.equal(seenPositions.has(pos), false);
      seenPositions.add(pos);

      const evaluation = review.evaluations[pos];
      assert.equal(evaluation.decision.outcome, group.outcome);
      assert.equal(evaluation.decision.reason, group.reason);
      assert.equal(
        evaluation.decision.requiresHumanApproval,
        group.requiresHumanApproval,
      );
    }

    totalWitnesses += group.witnessCount;
    countByOutcome.set(
      group.outcome,
      (countByOutcome.get(group.outcome) ?? 0) + group.witnessCount,
    );
  }

  assert.equal(totalWitnesses, review.evaluations.length);
  assert.equal(totalWitnesses, review.recordCount);
  assert.equal(seenPositions.size, review.recordCount);

  for (const outcomeGroup of review.outcomeGroups) {
    assert.equal(
      countByOutcome.get(outcomeGroup.outcome) ?? 0,
      outcomeGroup.witnessCount,
    );
    const union = review.reasonGroups
      .filter((g) => g.outcome === outcomeGroup.outcome)
      .flatMap((g) => g.positions)
      .sort((a, b) => a - b);
    assert.deepEqual(union, outcomeGroup.positions);
  }
}

test("separates distinct approval-required reasons while keeping outcome groups intact", () => {
  const facts = makeFacts({ setting: "one-time" });
  const wrongOperation = makeRecord({ operations: ["download"] });
  const changedVersion = makeRecord({ approvedVersion: PREVIOUS });
  const exactVersion = makeRecord({ approvedVersion: CURRENT });

  const review = reviewApprovalMinimalEvidence({
    facts,
    records: freeze([wrongOperation, changedVersion, exactVersion]),
  });

  assertReasonReviewInvariants(review);
  assert.deepEqual(review.noEvidence, decideApproval(facts));
  assert.equal(review.noEvidence.outcome, "approval-required");
  assert.deepEqual(review.byOutcome, {
    allowed: [2],
    "approval-required": [0, 1],
    "soft-warning": [],
    paused: [],
    unverified: [],
  });
  assert.deepEqual(review.essentialPositions, [2]);
  assert.deepEqual(review.redundantPositions, [0, 1]);

  assert.deepEqual(review.reasonGroups, [
    {
      outcome: "allowed",
      reason: "The exact approved version matches.",
      requiresHumanApproval: false,
      positions: [2],
      witnessCount: 1,
      soleWitnessPosition: 2,
      matchesNoEvidenceOutcome: false,
      matchesNoEvidenceReason: false,
      matchesNoEvidenceHumanApproval: false,
      matchesNoEvidence: false,
    },
    {
      outcome: "approval-required",
      reason: "No valid approval evidence matches this operation and scope.",
      requiresHumanApproval: true,
      positions: [0],
      witnessCount: 1,
      soleWitnessPosition: 0,
      matchesNoEvidenceOutcome: true,
      matchesNoEvidenceReason: true,
      matchesNoEvidenceHumanApproval: true,
      matchesNoEvidence: true,
    },
    {
      outcome: "approval-required",
      reason: "This version differs from the exact approved version.",
      requiresHumanApproval: true,
      positions: [1],
      witnessCount: 1,
      soleWitnessPosition: 1,
      matchesNoEvidenceOutcome: true,
      matchesNoEvidenceReason: false,
      matchesNoEvidenceHumanApproval: true,
      matchesNoEvidence: false,
    },
  ]);

  assert.deepEqual(
    review.evaluations[0].decision,
    decideApproval({ ...facts, evidence: wrongOperation }),
  );
  assert.deepEqual(
    review.evaluations[1].decision,
    decideApproval({ ...facts, evidence: changedVersion }),
  );
  assert.deepEqual(
    review.evaluations[2].decision,
    decideApproval({ ...facts, evidence: exactVersion }),
  );
});

test("separates distinct unverified reasons for incomplete and ambiguous records", () => {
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
  const invalidObserved = makeRecord({
    setting: "never-ask",
    itemId: undefined,
    approvedVersion: undefined,
    observedVersions: [{ itemId: "", version: CURRENT }],
  });
  const missingApprovedVersion = makeRecord({
    setting: "never-ask",
    itemId: undefined,
    approvedVersion: undefined,
  });

  const records = new Array(4);
  records[0] = duplicateObserved;
  records[1] = invalidObserved;
  // index 2 intentionally sparse (missing slot)
  records[3] = missingApprovedVersion;

  const review = reviewApprovalMinimalEvidence({ facts, records });

  assertReasonReviewInvariants(review);
  assert.deepEqual(review.byOutcome.unverified, [0, 1, 2, 3]);
  assert.equal(review.hasMultipleOutcomes, false);
  assert.equal(review.reasonGroups.length, 4);
  assert.deepEqual(
    review.reasonGroups.map((g) => ({
      reason: g.reason,
      positions: g.positions,
      requiresHumanApproval: g.requiresHumanApproval,
      matchesNoEvidenceOutcome: g.matchesNoEvidenceOutcome,
      matchesNoEvidenceReason: g.matchesNoEvidenceReason,
      matchesNoEvidenceHumanApproval: g.matchesNoEvidenceHumanApproval,
      matchesNoEvidence: g.matchesNoEvidence,
    })),
    [
      {
        reason: "Observed item versions are ambiguous.",
        positions: [0],
        requiresHumanApproval: true,
        matchesNoEvidenceOutcome: false,
        matchesNoEvidenceReason: false,
        matchesNoEvidenceHumanApproval: true,
        matchesNoEvidence: false,
      },
      {
        reason: "Observed item versions are invalid.",
        positions: [1],
        requiresHumanApproval: true,
        matchesNoEvidenceOutcome: false,
        matchesNoEvidenceReason: false,
        matchesNoEvidenceHumanApproval: true,
        matchesNoEvidence: false,
      },
      {
        reason: "The current or approved version is missing or blank.",
        positions: [3],
        requiresHumanApproval: true,
        matchesNoEvidenceOutcome: false,
        matchesNoEvidenceReason: false,
        matchesNoEvidenceHumanApproval: true,
        matchesNoEvidence: false,
      },
      {
        reason: "The evidence record slot is missing.",
        positions: [2],
        requiresHumanApproval: true,
        matchesNoEvidenceOutcome: false,
        matchesNoEvidenceReason: false,
        matchesNoEvidenceHumanApproval: true,
        matchesNoEvidence: false,
      },
    ],
  );
});

test("groups repeated identical evidence in a single reason group with ascending positions", () => {
  const facts = makeFacts({ setting: "one-time" });
  const changed = makeRecord({ approvedVersion: PREVIOUS });
  const wrongItem = makeRecord({ itemId: OTHER_ITEM });

  const review = reviewApprovalMinimalEvidence({
    facts,
    records: [changed, wrongItem, changed, changed],
  });

  assertReasonReviewInvariants(review);
  assert.deepEqual(review.byOutcome["approval-required"], [0, 1, 2, 3]);
  assert.equal(review.reasonGroups.length, 2);
  assert.deepEqual(review.reasonGroups[0], {
    outcome: "approval-required",
    reason: "No valid approval evidence matches this operation and scope.",
    requiresHumanApproval: true,
    positions: [1],
    witnessCount: 1,
    soleWitnessPosition: 1,
    matchesNoEvidenceOutcome: true,
    matchesNoEvidenceReason: true,
    matchesNoEvidenceHumanApproval: true,
    matchesNoEvidence: true,
  });
  assert.deepEqual(review.reasonGroups[1], {
    outcome: "approval-required",
    reason: "This version differs from the exact approved version.",
    requiresHumanApproval: true,
    positions: [0, 2, 3],
    witnessCount: 3,
    soleWitnessPosition: null,
    matchesNoEvidenceOutcome: true,
    matchesNoEvidenceReason: false,
    matchesNoEvidenceHumanApproval: true,
    matchesNoEvidence: false,
  });
});

test("handles explicit undefined records, sparse holes, and empty record lists", () => {
  const facts = makeFacts({ setting: "one-time" });

  const empty = reviewApprovalMinimalEvidence({ facts, records: [] });
  assertReasonReviewInvariants(empty);
  assert.deepEqual(empty.reasonGroups, []);
  assert.equal(empty.recordCount, 0);

  const sparseAndUndefined = new Array(3);
  sparseAndUndefined[0] = undefined;
  // index 1 intentionally sparse
  sparseAndUndefined[2] = makeRecord({ approvedVersion: PREVIOUS });

  const review = reviewApprovalMinimalEvidence({
    facts,
    records: sparseAndUndefined,
  });
  assertReasonReviewInvariants(review);
  assert.equal(review.evaluations[0].present, false);
  assert.equal(review.evaluations[1].present, false);
  assert.equal(review.evaluations[2].present, true);

  const undefGroup = review.reasonGroups.find(
    (g) =>
      g.reason ===
      "No valid approval evidence matches this operation and scope.",
  );
  assert.deepEqual(undefGroup.positions, [0]);
  assert.equal(undefGroup.matchesNoEvidence, true);

  const sparseGroup = review.reasonGroups.find(
    (g) => g.reason === "The evidence record slot is missing.",
  );
  assert.deepEqual(sparseGroup.positions, [1]);
  assert.equal(sparseGroup.matchesNoEvidenceOutcome, false);
  assert.equal(sparseGroup.matchesNoEvidenceReason, false);
  assert.equal(sparseGroup.matchesNoEvidenceHumanApproval, true);
  assert.equal(sparseGroup.matchesNoEvidence, false);
});

test("keeps reason groups stable across reordered inputs while tracking original positions", () => {
  const facts = makeFacts({ setting: "one-time" });
  const a = makeRecord({ approvedVersion: CURRENT });
  const b = makeRecord({ approvedVersion: PREVIOUS });
  const c = makeRecord({ operations: ["unload"] });

  const forward = reviewApprovalMinimalEvidence({ facts, records: [a, b, c] });
  const reversed = reviewApprovalMinimalEvidence({ facts, records: [c, b, a] });

  assertReasonReviewInvariants(forward);
  assertReasonReviewInvariants(reversed);

  const summarize = (r) =>
    r.reasonGroups.map((g) => ({
      outcome: g.outcome,
      reason: g.reason,
      requiresHumanApproval: g.requiresHumanApproval,
      witnessCount: g.witnessCount,
      matchesNoEvidence: g.matchesNoEvidence,
    }));

  assert.deepEqual(summarize(forward), summarize(reversed));
  assert.deepEqual(
    forward.reasonGroups.map((g) => g.positions),
    [[0], [2], [1]],
  );
  assert.deepEqual(
    reversed.reasonGroups.map((g) => g.positions),
    [[2], [0], [1]],
  );
});

test("distinguishes changed versions across one-time and one-time-plus-updates", () => {
  const updatedFacts = makeFacts({ setting: "one-time-plus-updates" });
  const exact = makeRecord({
    setting: "one-time-plus-updates",
    approvedVersion: CURRENT,
  });
  const older = makeRecord({
    setting: "one-time-plus-updates",
    approvedVersion: PREVIOUS,
  });
  const wrongScope = makeRecord({
    setting: "one-time-plus-updates",
    scopeId: "belt:other",
  });

  const review = reviewApprovalMinimalEvidence({
    facts: updatedFacts,
    records: [exact, older, wrongScope],
  });

  assertReasonReviewInvariants(review);
  assert.deepEqual(
    review.reasonGroups.map((g) => ({
      outcome: g.outcome,
      reason: g.reason,
      requiresHumanApproval: g.requiresHumanApproval,
      positions: g.positions,
    })),
    [
      {
        outcome: "allowed",
        reason: "The exact approved version matches.",
        requiresHumanApproval: false,
        positions: [0],
      },
      {
        outcome: "approval-required",
        reason: "No valid approval evidence matches this operation and scope.",
        requiresHumanApproval: true,
        positions: [2],
      },
      {
        outcome: "soft-warning",
        reason:
          "The approved item changed; updates remain covered with a soft warning.",
        requiresHumanApproval: false,
        positions: [1],
      },
    ],
  );
});

test("preserves distinct reasons for unavailable evidence (disabled scan, failed scan, new item, blank version)", () => {
  const disabledFacts = makeFacts({ scan: "disabled", setting: "one-time" });
  const disabledExact = makeRecord({ approvedVersion: CURRENT });
  const disabledOlder = makeRecord({ approvedVersion: PREVIOUS });
  const disabledWrongOp = makeRecord({ operations: ["search"] });

  const disabledReview = reviewApprovalMinimalEvidence({
    facts: disabledFacts,
    records: [disabledExact, disabledOlder, disabledWrongOp],
  });

  assertReasonReviewInvariants(disabledReview);
  assert.deepEqual(
    disabledReview.reasonGroups.map((g) => ({
      outcome: g.outcome,
      reason: g.reason,
      positions: g.positions,
    })),
    [
      {
        outcome: "allowed",
        reason: "The unscanned version was explicitly approved.",
        positions: [0],
      },
      {
        outcome: "approval-required",
        reason: "No valid approval evidence matches this operation and scope.",
        positions: [2],
      },
      {
        outcome: "approval-required",
        reason: "This unscanned version needs explicit approval.",
        positions: [1],
      },
    ],
  );

  const newItemFacts = makeFacts({
    isNewItem: true,
    setting: "one-time-plus-updates",
  });
  const newItemExact = makeRecord({
    setting: "one-time-plus-updates",
    approvedVersion: CURRENT,
  });
  const newItemScopeOnly = makeRecord({
    setting: "one-time-plus-updates",
    approvedVersion: undefined,
  });
  const newItemOther = makeRecord({
    setting: "one-time-plus-updates",
    itemId: OTHER_ITEM,
  });

  const newItemReview = reviewApprovalMinimalEvidence({
    facts: newItemFacts,
    records: [newItemExact, newItemScopeOnly, newItemOther],
  });

  assertReasonReviewInvariants(newItemReview);
  assert.deepEqual(
    newItemReview.reasonGroups.map((g) => ({
      outcome: g.outcome,
      reason: g.reason,
      positions: g.positions,
    })),
    [
      {
        outcome: "allowed",
        reason: "The new item and exact version were explicitly approved.",
        positions: [0],
      },
      {
        outcome: "approval-required",
        reason: "A new item needs approval under this setting.",
        positions: [1],
      },
      {
        outcome: "approval-required",
        reason: "No valid approval evidence matches this operation and scope.",
        positions: [2],
      },
    ],
  );

  const failedScanFacts = makeFacts({ scan: "failed" });
  const failedReview = reviewApprovalMinimalEvidence({
    facts: failedScanFacts,
    records: [makeRecord({ approvedVersion: CURRENT }), undefined],
  });

  assertReasonReviewInvariants(failedReview);
  assert.deepEqual(failedReview.reasonGroups, [
    {
      outcome: "paused",
      reason: "The security scan failed; the item is paused.",
      requiresHumanApproval: true,
      positions: [0, 1],
      witnessCount: 2,
      soleWitnessPosition: null,
      matchesNoEvidenceOutcome: true,
      matchesNoEvidenceReason: true,
      matchesNoEvidenceHumanApproval: true,
      matchesNoEvidence: true,
    },
  ]);

  const blankVersionFacts = makeFacts({ currentVersion: "" });
  const blankSparse = new Array(2);
  blankSparse[0] = makeRecord();
  const blankReview = reviewApprovalMinimalEvidence({
    facts: blankVersionFacts,
    records: blankSparse,
  });

  assertReasonReviewInvariants(blankReview);
  assert.deepEqual(
    blankReview.reasonGroups.map((g) => ({
      outcome: g.outcome,
      reason: g.reason,
      positions: g.positions,
      matchesNoEvidenceOutcome: g.matchesNoEvidenceOutcome,
    })),
    [
      {
        outcome: "unverified",
        reason: "The current version is missing or blank.",
        positions: [0],
        matchesNoEvidenceOutcome: false,
      },
      {
        outcome: "unverified",
        reason: "The evidence record slot is missing.",
        positions: [1],
        matchesNoEvidenceOutcome: false,
      },
    ],
  );
});

test("ignores stray evidence in facts and never mutates inputs", () => {
  const factsWithStrayEvidence = freeze({
    ...makeFacts(),
    evidence: makeRecord({ approvedVersion: CURRENT }),
  });
  const older = makeRecord({ approvedVersion: PREVIOUS });
  const records = freeze([older]);

  const review = reviewApprovalMinimalEvidence({
    facts: factsWithStrayEvidence,
    records,
  });

  assertReasonReviewInvariants(review);
  assert.equal(review.noEvidence.outcome, "approval-required");
  assert.equal(
    review.noEvidence.reason,
    "No valid approval evidence matches this operation and scope.",
  );
  assert.deepEqual(review.reasonGroups, [
    {
      outcome: "approval-required",
      reason: "This version differs from the exact approved version.",
      requiresHumanApproval: true,
      positions: [0],
      witnessCount: 1,
      soleWitnessPosition: 0,
      matchesNoEvidenceOutcome: true,
      matchesNoEvidenceReason: false,
      matchesNoEvidenceHumanApproval: true,
      matchesNoEvidence: false,
    },
  ]);
});
