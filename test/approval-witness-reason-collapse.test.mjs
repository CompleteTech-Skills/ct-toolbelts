import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { reviewApprovalMinimalEvidence } from "../packages/core/src/approval-minimal-evidence-review.ts";

const SCOPE_ID = "belt:site-tools";
const TOOL_PRIMARY = "tool:site-tools/check_links";
const TOOL_SIBLING = "tool:site-tools/check_images";
const CURRENT_VERSION = "a".repeat(40);
const PREVIOUS_VERSION = "b".repeat(40);

const OUTCOME_ORDER = [
  "allowed",
  "approval-required",
  "soft-warning",
  "paused",
  "unverified",
];

function freeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

function makeFacts(operation, overrides = {}) {
  return freeze({
    operation,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: "one-time",
    itemId: TOOL_PRIMARY,
    currentVersion: CURRENT_VERSION,
    isNewItem: false,
    scan: "passed",
    ...overrides,
  });
}

function makeRecord(operation, overrides = {}) {
  return freeze({
    valid: true,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: "one-time",
    operations: [operation],
    itemId: TOOL_PRIMARY,
    approvedVersion: CURRENT_VERSION,
    ...overrides,
  });
}

function buildIndependentSummary(facts, records) {
  const noEvidence = decideApproval(facts);
  const byOutcome = {
    allowed: [],
    "approval-required": [],
    "soft-warning": [],
    paused: [],
    unverified: [],
  };
  const reasonMap = new Map();
  const evaluations = [];

  for (let position = 0; position < records.length; position += 1) {
    const slotExists = Object.hasOwn(records, position);
    let present = false;
    let decision;
    if (!slotExists) {
      decision = {
        outcome: "unverified",
        reason: "The evidence record slot is missing.",
        requiresHumanApproval: true,
      };
    } else {
      const record = records[position];
      present = record !== undefined;
      decision = decideApproval(
        present ? { ...facts, evidence: record } : facts,
      );
    }

    byOutcome[decision.outcome].push(position);
    let byReason = reasonMap.get(decision.outcome);
    if (!byReason) {
      byReason = new Map();
      reasonMap.set(decision.outcome, byReason);
    }
    const key = `${decision.requiresHumanApproval ? "1" : "0"}\0${decision.reason}`;
    let bucket = byReason.get(key);
    if (!bucket) {
      bucket = {
        outcome: decision.outcome,
        reason: decision.reason,
        requiresHumanApproval: decision.requiresHumanApproval,
        positions: [],
      };
      byReason.set(key, bucket);
    }
    bucket.positions.push(position);
    evaluations.push({ position, present, decision });
  }

  const outcomeGroups = [];
  const reasonGroups = [];
  for (const outcome of OUTCOME_ORDER) {
    const positions = byOutcome[outcome];
    if (positions.length === 0) continue;
    outcomeGroups.push({
      outcome,
      positions,
      witnessCount: positions.length,
      soleWitnessPosition: positions.length === 1 ? positions[0] : null,
      matchesNoEvidence: outcome === noEvidence.outcome,
    });

    const buckets = Array.from(reasonMap.get(outcome).values()).sort((a, b) => {
      if (a.reason < b.reason) return -1;
      if (a.reason > b.reason) return 1;
      if (a.requiresHumanApproval === b.requiresHumanApproval) return 0;
      return a.requiresHumanApproval ? 1 : -1;
    });
    for (const bucket of buckets) {
      const matchesNoEvidenceOutcome = bucket.outcome === noEvidence.outcome;
      const matchesNoEvidenceReason = bucket.reason === noEvidence.reason;
      const matchesNoEvidenceHumanApproval =
        bucket.requiresHumanApproval === noEvidence.requiresHumanApproval;
      reasonGroups.push({
        outcome: bucket.outcome,
        reason: bucket.reason,
        requiresHumanApproval: bucket.requiresHumanApproval,
        positions: bucket.positions,
        witnessCount: bucket.positions.length,
        soleWitnessPosition:
          bucket.positions.length === 1 ? bucket.positions[0] : null,
        matchesNoEvidenceOutcome,
        matchesNoEvidenceReason,
        matchesNoEvidenceHumanApproval,
        matchesNoEvidence:
          matchesNoEvidenceOutcome &&
          matchesNoEvidenceReason &&
          matchesNoEvidenceHumanApproval,
      });
    }
  }

  const essentialPositions = [];
  const redundantPositions = [];
  const fullEvaluations = evaluations.map((entry) => {
    const soleWitnessForOutcome =
      byOutcome[entry.decision.outcome].length === 1;
    if (soleWitnessForOutcome) {
      essentialPositions.push(entry.position);
    } else {
      redundantPositions.push(entry.position);
    }
    return {
      ...entry,
      matchesNoEvidence: entry.decision.outcome === noEvidence.outcome,
      soleWitnessForOutcome,
    };
  });

  return {
    noEvidence,
    byOutcome,
    outcomeGroups,
    reasonGroups,
    evaluations: fullEvaluations,
    essentialPositions,
    redundantPositions,
    hasMultipleOutcomes: outcomeGroups.length > 1,
    recordCount: records.length,
  };
}

function assertReadOnlyAndMatchesIndependent(review, expected) {
  assert.equal(review.informationalOnly, true);
  assert.equal(review.grantsPermission, false);
  assert.equal(review.selectsWinningSetting, false);
  assert.equal(Object.isFrozen(review), true);
  assert.equal(Object.isFrozen(review.byOutcome), true);
  assert.equal(Object.isFrozen(review.evaluations), true);
  assert.equal(Object.isFrozen(review.outcomeGroups), true);
  assert.equal(Object.isFrozen(review.reasonGroups), true);
  assert.equal(Object.isFrozen(review.essentialPositions), true);
  assert.equal(Object.isFrozen(review.redundantPositions), true);

  for (const group of review.reasonGroups) {
    assert.equal(Object.isFrozen(group), true);
    assert.equal(Object.isFrozen(group.positions), true);
  }
  for (const group of review.outcomeGroups) {
    assert.equal(Object.isFrozen(group), true);
    assert.equal(Object.isFrozen(group.positions), true);
  }
  for (const evaluation of review.evaluations) {
    assert.equal(Object.isFrozen(evaluation), true);
    assert.equal(Object.isFrozen(evaluation.decision), true);
  }

  assert.deepEqual(review.noEvidence, expected.noEvidence);
  assert.deepEqual(review.byOutcome, expected.byOutcome);
  assert.deepEqual(review.outcomeGroups, expected.outcomeGroups);
  assert.deepEqual(review.reasonGroups, expected.reasonGroups);
  assert.deepEqual(review.evaluations, expected.evaluations);
  assert.deepEqual(review.essentialPositions, expected.essentialPositions);
  assert.deepEqual(review.redundantPositions, expected.redundantPositions);
  assert.equal(review.hasMultipleOutcomes, expected.hasMultipleOutcomes);
  assert.equal(review.recordCount, expected.recordCount);
}

function makeLabeledRecords(operation) {
  const otherOperation = operation === "download" ? "load" : "download";
  return [
    {
      label: "wrong-operation",
      record: makeRecord(otherOperation),
    },
    {
      label: "previous-version",
      record: makeRecord(operation, { approvedVersion: PREVIOUS_VERSION }),
    },
    {
      label: "sibling-exact",
      record: makeRecord(operation, { itemId: TOOL_SIBLING }),
    },
    {
      label: "missing-evidence",
      record: undefined,
    },
    {
      label: "exact-a",
      record: makeRecord(operation),
    },
    {
      label: "exact-b",
      record: makeRecord(operation),
    },
  ];
}

for (const operation of ["download", "load"]) {
  test(`preserves distinct human-approval reasons when outcome witnesses overlap (${operation})`, () => {
    const facts = makeFacts(operation);
    const labeled = makeLabeledRecords(operation);
    const records = freeze(labeled.map((entry) => entry.record));
    const snapshot = structuredClone(records);

    const review = reviewApprovalMinimalEvidence({ facts, records });
    const expected = buildIndependentSummary(facts, records);
    assertReadOnlyAndMatchesIndependent(review, expected);
    assert.deepEqual(records, snapshot);

    assert.equal(review.noEvidence.outcome, "approval-required");
    assert.equal(review.noEvidence.requiresHumanApproval, true);
    assert.equal(review.hasMultipleOutcomes, true);

    // At outcome level, previous-version shares approval-required with three other records.
    assert.deepEqual(review.byOutcome.allowed, [4, 5]);
    assert.deepEqual(review.byOutcome["approval-required"], [0, 1, 2, 3]);
    assert.deepEqual(review.essentialPositions, []);
    assert.deepEqual(review.redundantPositions, [0, 1, 2, 3, 4, 5]);
    assert.equal(review.evaluations[1].soleWitnessForOutcome, false);
    assert.equal(review.evaluations[1].matchesNoEvidence, true);

    // At full-reason level, previous-version is the sole witness for its version-mismatch reason.
    const versionMismatch = review.reasonGroups.find(
      (g) =>
        g.reason === "This version differs from the exact approved version.",
    );
    assert.ok(versionMismatch);
    assert.deepEqual(versionMismatch, {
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
    });

    const missingOrWrong = review.reasonGroups.find(
      (g) =>
        g.reason ===
        "No valid approval evidence matches this operation and scope.",
    );
    assert.ok(missingOrWrong);
    assert.deepEqual(missingOrWrong, {
      outcome: "approval-required",
      reason: "No valid approval evidence matches this operation and scope.",
      requiresHumanApproval: true,
      positions: [0, 2, 3],
      witnessCount: 3,
      soleWitnessPosition: null,
      matchesNoEvidenceOutcome: true,
      matchesNoEvidenceReason: true,
      matchesNoEvidenceHumanApproval: true,
      matchesNoEvidence: true,
    });

    const allowedGroup = review.reasonGroups.find(
      (g) => g.outcome === "allowed",
    );
    assert.ok(allowedGroup);
    assert.deepEqual(allowedGroup, {
      outcome: "allowed",
      reason: "The exact approved version matches.",
      requiresHumanApproval: false,
      positions: [4, 5],
      witnessCount: 2,
      soleWitnessPosition: null,
      matchesNoEvidenceOutcome: false,
      matchesNoEvidenceReason: false,
      matchesNoEvidenceHumanApproval: false,
      matchesNoEvidence: false,
    });

    // Removing the sole witness for version mismatch drops only that reason group;
    // the same outcome remains represented by wrong-operation, sibling, and missing evidence.
    const withoutPrev = freeze(
      labeled
        .filter((entry) => entry.label !== "previous-version")
        .map((entry) => entry.record),
    );
    const prunedReview = reviewApprovalMinimalEvidence({
      facts,
      records: withoutPrev,
    });
    assertReadOnlyAndMatchesIndependent(
      prunedReview,
      buildIndependentSummary(facts, withoutPrev),
    );
    assert.deepEqual(prunedReview.byOutcome["approval-required"], [0, 1, 2]);
    assert.deepEqual(prunedReview.byOutcome.allowed, [3, 4]);
    assert.equal(
      prunedReview.reasonGroups.some(
        (g) =>
          g.reason === "This version differs from the exact approved version.",
      ),
      false,
    );
    assert.equal(
      prunedReview.reasonGroups.some(
        (g) =>
          g.reason ===
            "No valid approval evidence matches this operation and scope." &&
          g.witnessCount === 3,
      ),
      true,
    );

    // Reversing record order preserves groups, human-approval flags, and no-evidence checks
    // while shifting positions to match the reversed indices.
    const reversedRecords = freeze([...records].reverse());
    const reversedReview = reviewApprovalMinimalEvidence({
      facts,
      records: reversedRecords,
    });
    assertReadOnlyAndMatchesIndependent(
      reversedReview,
      buildIndependentSummary(facts, reversedRecords),
    );
    assert.deepEqual(reversedReview.byOutcome.allowed, [0, 1]);
    assert.deepEqual(
      reversedReview.byOutcome["approval-required"],
      [2, 3, 4, 5],
    );
    const reversedVersionMismatch = reversedReview.reasonGroups.find(
      (g) =>
        g.reason === "This version differs from the exact approved version.",
    );
    assert.equal(reversedVersionMismatch.soleWitnessPosition, 4);
    assert.deepEqual(reversedVersionMismatch.positions, [4]);
    assert.equal(reversedVersionMismatch.matchesNoEvidence, false);
    assert.equal(reversedVersionMismatch.requiresHumanApproval, true);

    const reversedPruned = freeze([...withoutPrev].reverse());
    const reversedPrunedReview = reviewApprovalMinimalEvidence({
      facts,
      records: reversedPruned,
    });
    assertReadOnlyAndMatchesIndependent(
      reversedPrunedReview,
      buildIndependentSummary(facts, reversedPruned),
    );
    assert.deepEqual(reversedPrunedReview.byOutcome.allowed, [0, 1]);
    assert.deepEqual(
      reversedPrunedReview.byOutcome["approval-required"],
      [2, 3, 4],
    );
    assert.equal(
      reversedPrunedReview.reasonGroups.some(
        (g) =>
          g.reason === "This version differs from the exact approved version.",
      ),
      false,
    );

    // Removing one duplicate exact witness makes the remaining exact record essential.
    const withoutDuplicateExact = freeze(
      labeled
        .filter((entry) => entry.label !== "exact-b")
        .map((entry) => entry.record),
    );
    const singleExactReview = reviewApprovalMinimalEvidence({
      facts,
      records: withoutDuplicateExact,
    });
    assertReadOnlyAndMatchesIndependent(
      singleExactReview,
      buildIndependentSummary(facts, withoutDuplicateExact),
    );
    assert.deepEqual(singleExactReview.byOutcome.allowed, [4]);
    assert.deepEqual(singleExactReview.essentialPositions, [4]);
    assert.equal(singleExactReview.evaluations[4].soleWitnessForOutcome, true);
  });
}

test("fails closed for incomplete and ambiguous evidence while separating unverified reasons", () => {
  const facts = makeFacts("load", { setting: "never-ask" });
  const ambiguousObserved = makeRecord("load", {
    setting: "never-ask",
    itemId: undefined,
    approvedVersion: undefined,
    observedVersions: [
      { itemId: TOOL_PRIMARY, version: PREVIOUS_VERSION },
      { itemId: TOOL_PRIMARY, version: CURRENT_VERSION },
    ],
  });
  const missingApprovedVersion = makeRecord("load", {
    setting: "never-ask",
    itemId: undefined,
    approvedVersion: undefined,
  });
  const exact = makeRecord("load", {
    setting: "never-ask",
  });

  // Index 1 is intentionally left sparse to model a missing slot.
  const records = new Array(4);
  records[0] = ambiguousObserved;
  records[2] = missingApprovedVersion;
  records[3] = exact;

  const review = reviewApprovalMinimalEvidence({ facts, records });
  assertReadOnlyAndMatchesIndependent(
    review,
    buildIndependentSummary(facts, records),
  );
  assert.deepEqual(review.byOutcome.unverified, [0, 1, 2]);
  assert.deepEqual(review.byOutcome.allowed, [3]);
  assert.equal(review.evaluations[0].present, true);
  assert.equal(review.evaluations[1].present, false);
  assert.equal(review.evaluations[2].present, true);

  const unverifiedGroups = review.reasonGroups.filter(
    (g) => g.outcome === "unverified",
  );
  assert.equal(unverifiedGroups.length, 3);
  for (const group of unverifiedGroups) {
    assert.equal(group.requiresHumanApproval, true);
    assert.equal(group.witnessCount, 1);
    assert.equal(group.matchesNoEvidence, false);
    assert.equal(group.matchesNoEvidenceHumanApproval, true);
  }
  assert.deepEqual(
    unverifiedGroups.map((g) => g.reason),
    [
      "Observed item versions are ambiguous.",
      "The current or approved version is missing or blank.",
      "The evidence record slot is missing.",
    ],
  );

  // Removing the ambiguous record leaves the other two unverified reasons intact.
  const withoutAmbiguous = new Array(3);
  withoutAmbiguous[1] = missingApprovedVersion;
  withoutAmbiguous[2] = exact;
  const pruned = reviewApprovalMinimalEvidence({
    facts,
    records: withoutAmbiguous,
  });
  assertReadOnlyAndMatchesIndependent(
    pruned,
    buildIndependentSummary(facts, withoutAmbiguous),
  );
  assert.deepEqual(pruned.byOutcome.unverified, [0, 1]);
  assert.equal(
    pruned.reasonGroups.some(
      (g) => g.reason === "Observed item versions are ambiguous.",
    ),
    false,
  );
  assert.equal(
    pruned.reasonGroups.filter((g) => g.outcome === "unverified").length,
    2,
  );
});

test("treats missing scan before download differently from missing scan at load", () => {
  const exactDownload = makeRecord("download");
  const exactLoad = makeRecord("load");

  const downloadFacts = makeFacts("download", { scan: "missing" });
  const downloadReview = reviewApprovalMinimalEvidence({
    facts: downloadFacts,
    records: freeze([exactDownload]),
  });
  assertReadOnlyAndMatchesIndependent(
    downloadReview,
    buildIndependentSummary(downloadFacts, [exactDownload]),
  );
  assert.equal(downloadReview.evaluations[0].decision.outcome, "allowed");
  assert.equal(
    downloadReview.evaluations[0].decision.requiresHumanApproval,
    false,
  );

  const loadFacts = makeFacts("load", { scan: "missing" });
  const loadReview = reviewApprovalMinimalEvidence({
    facts: loadFacts,
    records: freeze([exactLoad]),
  });
  assertReadOnlyAndMatchesIndependent(
    loadReview,
    buildIndependentSummary(loadFacts, [exactLoad]),
  );
  assert.equal(loadReview.evaluations[0].decision.outcome, "unverified");
  assert.equal(loadReview.evaluations[0].decision.requiresHumanApproval, true);
  assert.equal(loadReview.noEvidence.outcome, "unverified");
  assert.equal(loadReview.noEvidence.requiresHumanApproval, true);
});

test("pauses both download and load when scan fails even with exact evidence", () => {
  for (const operation of ["download", "load"]) {
    const facts = makeFacts(operation, { scan: "failed" });
    const exact = makeRecord(operation);
    const review = reviewApprovalMinimalEvidence({
      facts,
      records: freeze([exact, exact]),
    });
    assertReadOnlyAndMatchesIndependent(
      review,
      buildIndependentSummary(facts, [exact, exact]),
    );
    assert.deepEqual(review.byOutcome.paused, [0, 1]);
    assert.deepEqual(review.byOutcome.allowed, []);
    assert.equal(review.noEvidence.outcome, "paused");
    assert.equal(review.noEvidence.requiresHumanApproval, true);
    assert.equal(review.reasonGroups[0].matchesNoEvidence, true);
    assert.equal(review.reasonGroups[0].requiresHumanApproval, true);
  }
});
