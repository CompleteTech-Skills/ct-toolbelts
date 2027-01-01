import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { reviewApprovalMinimalEvidence } from "../packages/core/src/approval-minimal-evidence-review.ts";

const ITEM = "github.com/example-org/skills/witness-turnover";
const CURRENT = "a".repeat(40);
const PREVIOUS = "b".repeat(40);
const BELT_SCOPE_ID = "belt:witness-turnover";
const OTHER_SCOPE_ID = "provider:unrelated";
const OPERATIONS = ["search", "download", "load", "unload", "search"];

const OUTCOME_ORDER = [
  "allowed",
  "approval-required",
  "soft-warning",
  "paused",
  "unverified",
];

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function makeFacts(operation, overrides = {}) {
  if (operation === "search") {
    return deepFreeze({
      operation: "search",
      scope: "belt",
      scopeId: BELT_SCOPE_ID,
      setting: "never-ask",
      itemId: ITEM,
      currentVersion: CURRENT,
      isNewItem: false,
      scan: "passed",
      ...overrides,
    });
  }
  return deepFreeze({
    operation,
    scope: "belt",
    scopeId: BELT_SCOPE_ID,
    setting: "never-ask",
    itemId: ITEM,
    currentVersion: CURRENT,
    isNewItem: false,
    scan: "passed",
    ...overrides,
  });
}

function makeRecord(overrides = {}) {
  return deepFreeze({
    valid: true,
    scope: "belt",
    scopeId: BELT_SCOPE_ID,
    setting: "never-ask",
    operations: ["load"],
    itemId: ITEM,
    approvedVersion: CURRENT,
    ...overrides,
  });
}

function makeSparseRecords(items, holeIndex) {
  const records = new Array(items.length);
  for (let index = 0; index < items.length; index += 1) {
    if (index !== holeIndex) {
      records[index] = items[index];
    }
  }
  return records;
}

/** Derive expected rows and sole witnesses independently from positions. */
function deriveExpectedWitnesses(facts, records) {
  const noEvidence = decideApproval(facts);
  const rows = [];
  const grouped = {
    allowed: [],
    "approval-required": [],
    "soft-warning": [],
    paused: [],
    unverified: [],
  };

  for (let position = 0; position < records.length; position += 1) {
    const slotExists = Object.hasOwn(records, position);
    if (!slotExists) {
      const decision = {
        outcome: "unverified",
        reason: "The evidence record slot is missing.",
        requiresHumanApproval: true,
      };
      grouped[decision.outcome].push(position);
      rows.push({ position, present: false, decision });
      continue;
    }

    const record = records[position];
    const present = record !== undefined;
    const decision = decideApproval(
      present ? { ...facts, evidence: record } : facts,
    );
    grouped[decision.outcome].push(position);
    rows.push({ position, present, decision });
  }

  const evaluations = rows.map((row) => ({
    position: row.position,
    present: row.present,
    decision: row.decision,
    matchesNoEvidence: row.decision.outcome === noEvidence.outcome,
    soleWitnessForOutcome: grouped[row.decision.outcome].length === 1,
  }));

  const essentialPositions = evaluations
    .filter((entry) => entry.soleWitnessForOutcome)
    .map((entry) => entry.position);
  const redundantPositions = evaluations
    .filter((entry) => !entry.soleWitnessForOutcome)
    .map((entry) => entry.position);

  const outcomeGroups = OUTCOME_ORDER.filter(
    (outcome) => grouped[outcome].length > 0,
  ).map((outcome) => ({
    outcome,
    positions: grouped[outcome],
    witnessCount: grouped[outcome].length,
    soleWitnessPosition:
      grouped[outcome].length === 1 ? grouped[outcome][0] : null,
    matchesNoEvidence: outcome === noEvidence.outcome,
  }));

  return {
    noEvidence,
    evaluations,
    byOutcome: grouped,
    outcomeGroups,
    essentialPositions,
    redundantPositions,
    hasMultipleOutcomes: outcomeGroups.length > 1,
    recordCount: records.length,
  };
}

function assertReviewMatchesExpected(review, expected) {
  assert.equal(review.informationalOnly, true);
  assert.equal(review.grantsPermission, false);
  assert.equal(review.selectsWinningSetting, false);
  assert.equal(review.recordCount, expected.recordCount);
  assert.equal(review.hasMultipleOutcomes, expected.hasMultipleOutcomes);
  assert.deepEqual(review.noEvidence, expected.noEvidence);
  assert.deepEqual(review.evaluations, expected.evaluations);
  assert.deepEqual(review.byOutcome, expected.byOutcome);
  assert.deepEqual(review.outcomeGroups, expected.outcomeGroups);
  assert.deepEqual(review.essentialPositions, expected.essentialPositions);
  assert.deepEqual(review.redundantPositions, expected.redundantPositions);
  assert.equal(Object.isFrozen(review), true);
  assert.equal(Object.isFrozen(review.evaluations), true);
  assert.equal(Object.isFrozen(review.byOutcome), true);
  assert.equal(Object.isFrozen(review.outcomeGroups), true);
}

test("never-ask turnover explains witness shifts across search, download, load, unload, and back", () => {
  const baseRecords = [
    // 0: search-only exact approval.
    makeRecord({ operations: ["search"] }),
    // 1: download-only via exact observedVersions (no direct itemId/approvedVersion).
    makeRecord({
      operations: ["download"],
      itemId: undefined,
      approvedVersion: undefined,
      observedVersions: [{ itemId: ITEM, version: CURRENT }],
    }),
    // 2: load-only exact itemId/approvedVersion (also covers download under never-ask).
    makeRecord({ operations: ["load"] }),
    // 3: load + unload with older observedVersions.
    makeRecord({
      operations: ["load", "unload"],
      itemId: undefined,
      approvedVersion: undefined,
      observedVersions: [{ itemId: ITEM, version: PREVIOUS }],
    }),
    // 4: download + unload with duplicate observedVersions for the same item.
    makeRecord({
      operations: ["download", "unload"],
      itemId: undefined,
      approvedVersion: undefined,
      observedVersions: [
        { itemId: ITEM, version: PREVIOUS },
        { itemId: ITEM, version: CURRENT },
      ],
    }),
    // 5: unrelated scope covering every operation (must not supply a missing operation).
    makeRecord({
      scope: "provider",
      scopeId: OTHER_SCOPE_ID,
      operations: ["search", "download", "load", "unload"],
    }),
    // 6: explicitly undefined slot.
    undefined,
    // 7: sparse hole (assigned as missing slot below).
    null,
  ];
  const records = Object.freeze(makeSparseRecords(baseRecords, 7));

  const reviews = new Map();
  for (const [step, operation] of OPERATIONS.entries()) {
    const facts = makeFacts(operation);
    const review = reviewApprovalMinimalEvidence({ facts, records });
    const expected = deriveExpectedWitnesses(facts, records);
    assertReviewMatchesExpected(review, expected);
    if (step === 0) {
      reviews.set("initial-search", review);
    } else if (step === OPERATIONS.length - 1) {
      assert.deepEqual(review, reviews.get("initial-search"));
    } else {
      reviews.set(operation, review);
    }
  }

  // Search: position 0 is sole allowed witness; sparse hole 7 is sole unverified witness.
  const searchReview = reviews.get("initial-search");
  assert.deepEqual(searchReview.byOutcome.allowed, [0]);
  assert.deepEqual(searchReview.byOutcome.unverified, [7]);
  assert.deepEqual(searchReview.essentialPositions, [0, 7]);
  assert.deepEqual(
    searchReview.evaluations[5].decision.outcome,
    "approval-required",
  );

  // Download: positions 1 and 2 both allow for different reasons; 3 is sole soft-warning;
  // duplicate versions (4) and sparse hole (7) share unverified.
  const downloadReview = reviews.get("download");
  assert.deepEqual(downloadReview.byOutcome.allowed, [1, 2]);
  assert.deepEqual(downloadReview.byOutcome["soft-warning"], [3]);
  assert.deepEqual(downloadReview.byOutcome.unverified, [4, 7]);
  assert.deepEqual(downloadReview.essentialPositions, [3]);
  assert.deepEqual(downloadReview.redundantPositions, [0, 1, 2, 4, 5, 6, 7]);
  assert.equal(downloadReview.evaluations[1].decision.outcome, "allowed");
  assert.equal(downloadReview.evaluations[2].decision.outcome, "allowed");
  assert.equal(downloadReview.evaluations[4].decision.outcome, "unverified");
  assert.equal(
    downloadReview.evaluations[5].decision.outcome,
    "approval-required",
  );
  assert.equal(downloadReview.evaluations[6].present, false);
  assert.equal(
    downloadReview.evaluations[6].decision.outcome,
    "approval-required",
  );
  assert.equal(downloadReview.evaluations[7].present, false);
  assert.equal(downloadReview.evaluations[7].decision.outcome, "unverified");

  // Load: position 2 is sole allowed witness; 3 is sole soft-warning; 7 is sole unverified.
  const loadReview = reviews.get("load");
  assert.deepEqual(loadReview.byOutcome.allowed, [2]);
  assert.deepEqual(loadReview.byOutcome["soft-warning"], [3]);
  assert.deepEqual(loadReview.byOutcome.unverified, [7]);
  assert.deepEqual(loadReview.essentialPositions, [2, 3, 7]);
  assert.equal(loadReview.evaluations[4].decision.outcome, "approval-required");
  assert.equal(loadReview.evaluations[5].decision.outcome, "approval-required");

  // Unload: positions 3 and 4 both allow for different reasons (unversioned ignores
  // older and duplicate observedVersions); sparse hole 7 is sole unverified witness.
  const unloadReview = reviews.get("unload");
  assert.deepEqual(unloadReview.byOutcome.allowed, [3, 4]);
  assert.deepEqual(unloadReview.byOutcome.unverified, [7]);
  assert.deepEqual(unloadReview.essentialPositions, [7]);
  assert.equal(
    unloadReview.evaluations[5].decision.outcome,
    "approval-required",
  );
});

test("one-time-plus-updates keeps load and download separate across operation turnover", () => {
  const setting = "one-time-plus-updates";
  const records = Object.freeze([
    // 0: exact load-only (must NOT allow download under one-time-plus-updates).
    makeRecord({ setting, operations: ["load"] }),
    // 1: exact download-only.
    makeRecord({ setting, operations: ["download"] }),
    // 2: exact search + download.
    makeRecord({ setting, operations: ["search", "download"] }),
    // 3: older search + unload (unversioned on search/unload).
    makeRecord({
      setting,
      operations: ["search", "unload"],
      approvedVersion: PREVIOUS,
    }),
    // 4: older download + load.
    makeRecord({
      setting,
      operations: ["download", "load"],
      approvedVersion: PREVIOUS,
    }),
    // 5: unrelated belt scope with every operation.
    makeRecord({
      setting,
      scopeId: "belt:other",
      operations: ["search", "download", "load", "unload"],
    }),
    // 6: absent explicit undefined record.
    undefined,
  ]);

  let initialSearch;
  for (const [step, operation] of OPERATIONS.entries()) {
    const facts = makeFacts(operation, { setting });
    const review = reviewApprovalMinimalEvidence({ facts, records });
    const expected = deriveExpectedWitnesses(facts, records);
    assertReviewMatchesExpected(review, expected);

    if (step === 0) {
      initialSearch = review;
      assert.deepEqual(review.byOutcome.allowed, [2, 3]);
      assert.deepEqual(review.essentialPositions, []);
    } else if (operation === "download") {
      assert.deepEqual(review.byOutcome.allowed, [1, 2]);
      assert.deepEqual(review.byOutcome["soft-warning"], [4]);
      assert.equal(review.evaluations[0].decision.outcome, "approval-required");
      assert.equal(review.evaluations[5].decision.outcome, "approval-required");
      assert.deepEqual(review.essentialPositions, [4]);
    } else if (operation === "load") {
      assert.deepEqual(review.byOutcome.allowed, [0]);
      assert.deepEqual(review.byOutcome["soft-warning"], [4]);
      assert.equal(review.evaluations[1].decision.outcome, "approval-required");
      assert.equal(review.evaluations[5].decision.outcome, "approval-required");
      assert.deepEqual(review.essentialPositions, [0, 4]);
    } else if (operation === "unload") {
      assert.deepEqual(review.byOutcome.allowed, [3]);
      assert.equal(review.evaluations[5].decision.outcome, "approval-required");
      assert.deepEqual(review.essentialPositions, [3]);
    } else if (step === OPERATIONS.length - 1) {
      assert.deepEqual(review, initialSearch);
    }
  }
});

test("failed scan pauses versioned operations while leaving unversioned operations on their own witnesses", () => {
  const baseRecords = [
    makeRecord({ operations: ["search", "download", "load", "unload"] }),
    makeRecord({
      operations: ["download", "load"],
      itemId: undefined,
      approvedVersion: undefined,
      observedVersions: [{ itemId: ITEM, version: PREVIOUS }],
    }),
    makeRecord({
      operations: ["download", "load"],
      itemId: undefined,
      approvedVersion: undefined,
      observedVersions: [
        { itemId: ITEM, version: PREVIOUS },
        { itemId: ITEM, version: CURRENT },
      ],
    }),
    makeRecord({
      scope: "organization",
      scopeId: "org:unrelated",
      operations: ["search", "download", "load", "unload"],
    }),
    undefined,
    null,
  ];
  const records = Object.freeze(makeSparseRecords(baseRecords, 5));

  for (const operation of OPERATIONS) {
    const facts = makeFacts(operation, { scan: "failed" });
    const review = reviewApprovalMinimalEvidence({ facts, records });
    const expected = deriveExpectedWitnesses(facts, records);
    assertReviewMatchesExpected(review, expected);

    if (operation === "download" || operation === "load") {
      assert.equal(review.noEvidence.outcome, "paused");
      assert.deepEqual(review.byOutcome.paused, [0, 1, 2, 3, 4]);
      assert.deepEqual(review.byOutcome.unverified, [5]);
      assert.deepEqual(review.byOutcome.allowed, []);
      assert.deepEqual(review.byOutcome["soft-warning"], []);
      assert.deepEqual(review.essentialPositions, [5]);
      assert.deepEqual(review.redundantPositions, [0, 1, 2, 3, 4]);
    } else {
      assert.equal(review.noEvidence.outcome, "approval-required");
      assert.deepEqual(review.byOutcome.paused, []);
      assert.deepEqual(review.byOutcome.allowed, [0]);
      assert.deepEqual(review.byOutcome.unverified, [5]);
      assert.equal(review.evaluations[3].decision.outcome, "approval-required");
    }
  }
});

test("stray evidence on facts never leaks into empty or absent reviews during operation turnover", () => {
  const strayEvidence = makeRecord({
    operations: ["search", "download", "load", "unload"],
  });

  for (const operation of OPERATIONS) {
    const cleanFacts = makeFacts(operation);
    const factsWithStrayEvidence = deepFreeze({
      ...cleanFacts,
      evidence: strayEvidence,
    });

    const emptyReview = reviewApprovalMinimalEvidence({
      facts: factsWithStrayEvidence,
      records: [],
    });
    assert.deepEqual(emptyReview.noEvidence, decideApproval(cleanFacts));
    assert.equal(emptyReview.recordCount, 0);
    assert.deepEqual(emptyReview.evaluations, []);
    assert.deepEqual(emptyReview.essentialPositions, []);
    assert.deepEqual(emptyReview.redundantPositions, []);

    const absentReview = reviewApprovalMinimalEvidence({
      facts: factsWithStrayEvidence,
      records: [undefined],
    });
    assert.deepEqual(absentReview.noEvidence, decideApproval(cleanFacts));
    assert.equal(absentReview.evaluations[0].present, false);
    assert.deepEqual(
      absentReview.evaluations[0].decision,
      decideApproval(cleanFacts),
    );
    assert.equal(absentReview.evaluations[0].matchesNoEvidence, true);
    assert.equal(absentReview.evaluations[0].soleWitnessForOutcome, true);
  }
});
