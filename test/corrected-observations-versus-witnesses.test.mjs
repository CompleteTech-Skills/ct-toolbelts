import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { reviewApprovalMinimalEvidence } from "../packages/core/src/approval-minimal-evidence-review.ts";
import {
  previewApprovalOperationCorrection,
  previewApprovalOperationCorrectionDetailed,
} from "../packages/core/src/approval-operation-correction-preview.ts";

const SCOPE = "belt";
const SCOPE_ID = "belt:alpha";
const OTHER_SCOPE_ID = "belt:other";
const SETTING = "never-ask";

const ITEM_A = "server-a/lookup";
const ITEM_B = "server-b/lookup";
const EARLIER = "1111111111111111111111111111111111111111";
const CURRENT = "2222222222222222222222222222222222222222";

function freeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

function makeGrant(operations, observedVersions, scopeId = SCOPE_ID) {
  return freeze({
    valid: true,
    scope: SCOPE,
    scopeId,
    setting: SETTING,
    operations,
    ...(observedVersions !== undefined ? { observedVersions } : {}),
  });
}

function makeFact(overrides = {}) {
  return freeze({
    operation: "load",
    scope: SCOPE,
    scopeId: SCOPE_ID,
    setting: SETTING,
    itemId: ITEM_A,
    currentVersion: CURRENT,
    isNewItem: false,
    scan: "passed",
    ...overrides,
  });
}

function stripDetailed(rows) {
  return rows.map(
    ({ inputIndex: _inputIndex, currentVersion: _currentVersion, ...rest }) =>
      rest,
  );
}

function buildObservedSets() {
  return {
    ambiguous: freeze([
      { itemId: ITEM_A, version: EARLIER },
      { itemId: ITEM_A, version: CURRENT },
      { itemId: ITEM_B, version: CURRENT },
    ]),
    earlier: freeze([
      { itemId: ITEM_A, version: EARLIER },
      { itemId: ITEM_B, version: CURRENT },
    ]),
    current: freeze([
      { itemId: ITEM_A, version: CURRENT },
      { itemId: ITEM_B, version: CURRENT },
    ]),
  };
}

function buildScenarioFacts(evidenceForScope, otherScopeEvidence) {
  return freeze([
    // 0: item A load (passed) -> affected by every edit to item A's observations
    makeFact({
      operation: "load",
      itemId: ITEM_A,
      evidence: evidenceForScope.load,
    }),
    // 1: item A download (passed) -> affected by every edit to item A's observations
    makeFact({
      operation: "download",
      itemId: ITEM_A,
      evidence: evidenceForScope.download,
    }),
    // 2: item A search (unversioned) -> unchanged across observed-version edits
    makeFact({
      operation: "search",
      itemId: ITEM_A,
      currentVersion: undefined,
      isNewItem: undefined,
      scan: undefined,
      evidence: evidenceForScope.search,
    }),
    // 3: item A unload (unversioned) -> unchanged across observed-version edits
    makeFact({
      operation: "unload",
      itemId: ITEM_A,
      evidence: evidenceForScope.unload,
    }),
    // 4: item B load (passed) -> second item in same scope, unchanged
    makeFact({
      operation: "load",
      itemId: ITEM_B,
      evidence: evidenceForScope.load,
    }),
    // 5: unrelated same-name item in a different scope -> unchanged
    makeFact({
      operation: "load",
      scopeId: OTHER_SCOPE_ID,
      itemId: ITEM_A,
      evidence: otherScopeEvidence,
    }),
    // 6: independent failed scan for item A -> must stay paused
    makeFact({
      operation: "load",
      itemId: ITEM_A,
      scan: "failed",
      evidence: evidenceForScope.load,
    }),
  ]);
}

function assertWitnessesMatchDecideApproval(review, facts, records) {
  assert.equal(review.informationalOnly, true);
  assert.equal(review.grantsPermission, false);
  assert.equal(review.selectsWinningSetting, false);
  assert.equal(Object.isFrozen(review), true);
  assert.equal(review.recordCount, records.length);

  const expectedNoEvidence = decideApproval(facts);
  assert.deepEqual(review.noEvidence, expectedNoEvidence);

  const expectedByOutcome = {
    allowed: [],
    "approval-required": [],
    "soft-warning": [],
    paused: [],
    unverified: [],
  };

  for (let position = 0; position < records.length; position += 1) {
    const record = records[position];
    const expected = decideApproval({
      ...facts,
      ...(record !== undefined ? { evidence: record } : {}),
    });
    const actual = review.evaluations[position];

    assert.equal(actual.position, position);
    assert.equal(actual.present, record !== undefined);
    assert.deepEqual(actual.decision, expected);
    assert.equal(
      actual.matchesNoEvidence,
      expected.outcome === expectedNoEvidence.outcome,
    );
    expectedByOutcome[expected.outcome].push(position);
  }

  assert.deepEqual(review.byOutcome, expectedByOutcome);

  const expectedEssential = [];
  const expectedRedundant = [];
  for (let position = 0; position < records.length; position += 1) {
    const outcome = review.evaluations[position].decision.outcome;
    const isSole = expectedByOutcome[outcome].length === 1;
    assert.equal(review.evaluations[position].soleWitnessForOutcome, isSole);
    if (isSole) expectedEssential.push(position);
    else expectedRedundant.push(position);
  }
  assert.deepEqual(review.essentialPositions, expectedEssential);
  assert.deepEqual(review.redundantPositions, expectedRedundant);
  assert.equal(
    review.hasMultipleOutcomes,
    Object.values(expectedByOutcome).filter((list) => list.length > 0).length >
      1,
  );
}

function assertDetailedMatchesDecideApproval(
  facts,
  replacement,
  detailed,
  summary,
) {
  assert.deepEqual(summary, stripDetailed(detailed));

  const expected = [];
  for (let inputIndex = 0; inputIndex < facts.length; inputIndex += 1) {
    const row = facts[inputIndex];
    const matches =
      row.scope === SCOPE &&
      row.scopeId === SCOPE_ID &&
      replacement.setting === SETTING;
    const before = decideApproval(row);
    const after = decideApproval(
      matches ? { ...row, evidence: replacement } : row,
    );
    if (
      before.outcome !== after.outcome ||
      before.requiresHumanApproval !== after.requiresHumanApproval
    ) {
      expected.push({
        inputIndex,
        currentVersion: row.currentVersion,
        operation: row.operation,
        itemId: row.itemId,
        previousOutcome: before.outcome,
        proposedOutcome: after.outcome,
        previousRequiresHumanApproval: before.requiresHumanApproval,
        proposedRequiresHumanApproval: after.requiresHumanApproval,
      });
    }
  }

  assert.deepEqual(detailed, expected);
}

test("replacing ambiguous observations with earlier then current updates only matching operation decisions", () => {
  const observed = buildObservedSets();
  const otherScopeGrant = makeGrant(
    ["load"],
    observed.ambiguous,
    OTHER_SCOPE_ID,
  );

  // Separate records for each operation in the never-ask scope.
  const initialRecords = {
    search: makeGrant(["search"], observed.ambiguous),
    download: makeGrant(["download"], observed.ambiguous),
    load: makeGrant(["load"], observed.ambiguous),
    unload: makeGrant(["unload"], observed.ambiguous),
  };

  const factsInitial = buildScenarioFacts(initialRecords, otherScopeGrant);

  // Verify baseline outcomes before any edit.
  assert.deepEqual(decideApproval(factsInitial[0]), {
    outcome: "unverified",
    reason: "Observed item versions are ambiguous.",
    requiresHumanApproval: true,
  });
  assert.deepEqual(decideApproval(factsInitial[1]), {
    outcome: "unverified",
    reason: "Observed item versions are ambiguous.",
    requiresHumanApproval: true,
  });
  assert.equal(decideApproval(factsInitial[2]).outcome, "allowed");
  assert.equal(decideApproval(factsInitial[3]).outcome, "allowed");
  assert.equal(decideApproval(factsInitial[4]).outcome, "allowed");
  assert.equal(decideApproval(factsInitial[5]).outcome, "unverified");
  assert.deepEqual(decideApproval(factsInitial[6]), {
    outcome: "paused",
    reason: "The security scan failed; the item is paused.",
    requiresHumanApproval: true,
  });

  // Step 1: replace ambiguous pair for item A with one earlier version (load-only grant).
  const loadEarlier = makeGrant(["load"], observed.earlier);
  const detailedStep1 = previewApprovalOperationCorrectionDetailed({
    facts: factsInitial,
    scope: SCOPE,
    scopeId: SCOPE_ID,
    identity: ITEM_A,
    evidence: loadEarlier,
  });
  const summaryStep1 = previewApprovalOperationCorrection({
    facts: factsInitial,
    scope: SCOPE,
    scopeId: SCOPE_ID,
    identity: ITEM_A,
    evidence: loadEarlier,
  });
  assertDetailedMatchesDecideApproval(
    factsInitial,
    loadEarlier,
    detailedStep1,
    summaryStep1,
  );

  // Detailed rows include load (0), download (1, covered by load under never-ask),
  // search (2, loses search operation), and unload (3, loses unload operation).
  // Item B (4), other scope (5), and failed-scan item A (6) remain unchanged.
  assert.deepEqual(detailedStep1, [
    {
      inputIndex: 0,
      currentVersion: CURRENT,
      operation: "load",
      itemId: ITEM_A,
      previousOutcome: "unverified",
      proposedOutcome: "soft-warning",
      previousRequiresHumanApproval: true,
      proposedRequiresHumanApproval: false,
    },
    {
      inputIndex: 1,
      currentVersion: CURRENT,
      operation: "download",
      itemId: ITEM_A,
      previousOutcome: "unverified",
      proposedOutcome: "soft-warning",
      previousRequiresHumanApproval: true,
      proposedRequiresHumanApproval: false,
    },
    {
      inputIndex: 2,
      currentVersion: undefined,
      operation: "search",
      itemId: ITEM_A,
      previousOutcome: "allowed",
      proposedOutcome: "approval-required",
      previousRequiresHumanApproval: false,
      proposedRequiresHumanApproval: true,
    },
    {
      inputIndex: 3,
      currentVersion: CURRENT,
      operation: "unload",
      itemId: ITEM_A,
      previousOutcome: "allowed",
      proposedOutcome: "approval-required",
      previousRequiresHumanApproval: false,
      proposedRequiresHumanApproval: true,
    },
  ]);

  // Verify the soft-warning reason explicitly after step 1.
  assert.deepEqual(
    decideApproval({ ...factsInitial[0], evidence: loadEarlier }),
    {
      outcome: "soft-warning",
      reason:
        "The approved item changed; updates remain covered with a soft warning.",
      requiresHumanApproval: false,
    },
  );
  // Independent failed scan stays paused after step 1.
  assert.deepEqual(
    decideApproval({ ...factsInitial[6], evidence: loadEarlier }),
    {
      outcome: "paused",
      reason: "The security scan failed; the item is paused.",
      requiresHumanApproval: true,
    },
  );

  // Step 2: replace the earlier version with the current version using matching operations.
  const allOpsEarlier = makeGrant(
    ["search", "download", "load", "unload"],
    observed.earlier,
  );
  const allOpsCurrent = makeGrant(
    ["search", "download", "load", "unload"],
    observed.current,
  );
  const factsAfterEarlier = freeze([
    { ...factsInitial[0], evidence: allOpsEarlier },
    { ...factsInitial[1], evidence: allOpsEarlier },
    { ...factsInitial[2], evidence: allOpsEarlier },
    { ...factsInitial[3], evidence: allOpsEarlier },
    { ...factsInitial[4], evidence: allOpsEarlier },
    factsInitial[5],
    { ...factsInitial[6], evidence: allOpsEarlier },
  ]);

  const detailedStep2 = previewApprovalOperationCorrectionDetailed({
    facts: factsAfterEarlier,
    scope: SCOPE,
    scopeId: SCOPE_ID,
    identity: ITEM_A,
    evidence: allOpsCurrent,
  });
  const summaryStep2 = previewApprovalOperationCorrection({
    facts: factsAfterEarlier,
    scope: SCOPE,
    scopeId: SCOPE_ID,
    identity: ITEM_A,
    evidence: allOpsCurrent,
  });
  assertDetailedMatchesDecideApproval(
    factsAfterEarlier,
    allOpsCurrent,
    detailedStep2,
    summaryStep2,
  );

  // Only item A's versioned passed-scan operations change from soft-warning -> allowed.
  // Search (2), unload (3), item B (4), other scope (5), and failed-scan item A (6) stay unchanged.
  assert.deepEqual(detailedStep2, [
    {
      inputIndex: 0,
      currentVersion: CURRENT,
      operation: "load",
      itemId: ITEM_A,
      previousOutcome: "soft-warning",
      proposedOutcome: "allowed",
      previousRequiresHumanApproval: false,
      proposedRequiresHumanApproval: false,
    },
    {
      inputIndex: 1,
      currentVersion: CURRENT,
      operation: "download",
      itemId: ITEM_A,
      previousOutcome: "soft-warning",
      proposedOutcome: "allowed",
      previousRequiresHumanApproval: false,
      proposedRequiresHumanApproval: false,
    },
  ]);

  // Verify the unrelated same-name item and failed-scan row remain unchanged.
  assert.equal(decideApproval(factsAfterEarlier[4]).outcome, "allowed");
  assert.equal(decideApproval(factsAfterEarlier[5]).outcome, "unverified");
  assert.deepEqual(decideApproval(factsAfterEarlier[6]), {
    outcome: "paused",
    reason: "The security scan failed; the item is paused.",
    requiresHumanApproval: true,
  });
  assert.deepEqual(
    decideApproval({ ...factsAfterEarlier[6], evidence: allOpsCurrent }),
    {
      outcome: "paused",
      reason: "The security scan failed; the item is paused.",
      requiresHumanApproval: true,
    },
  );
});

test("minimal evidence witness positions track ambiguous, earlier, and current edits per operation", () => {
  const observed = buildObservedSets();
  const otherScopeGrant = makeGrant(
    ["load"],
    observed.ambiguous,
    OTHER_SCOPE_ID,
  );

  // Position layout across all three snapshots:
  // 0: search grant
  // 1: download grant
  // 2: load grant
  // 3: unload grant
  // 4: unrelated same-name grant (different scopeId)
  const recordsBefore = freeze([
    makeGrant(["search"], observed.ambiguous),
    makeGrant(["download"], observed.ambiguous),
    makeGrant(["load"], observed.ambiguous),
    makeGrant(["unload"], observed.ambiguous),
    otherScopeGrant,
  ]);
  const recordsEarlier = freeze([
    makeGrant(["search"], observed.earlier),
    makeGrant(["download"], observed.earlier),
    makeGrant(["load"], observed.earlier),
    makeGrant(["unload"], observed.earlier),
    otherScopeGrant,
  ]);
  const recordsCurrent = freeze([
    makeGrant(["search"], observed.current),
    makeGrant(["download"], observed.current),
    makeGrant(["load"], observed.current),
    makeGrant(["unload"], observed.current),
    otherScopeGrant,
  ]);

  const itemALoad = makeFact({ operation: "load", itemId: ITEM_A });
  const itemADownload = makeFact({ operation: "download", itemId: ITEM_A });
  const itemASearch = makeFact({
    operation: "search",
    itemId: ITEM_A,
    currentVersion: undefined,
    isNewItem: undefined,
    scan: undefined,
  });
  const itemAUnload = makeFact({ operation: "unload", itemId: ITEM_A });
  const itemBLoad = makeFact({ operation: "load", itemId: ITEM_B });
  const otherScopeLoad = makeFact({
    operation: "load",
    scopeId: OTHER_SCOPE_ID,
    itemId: ITEM_A,
  });
  const itemAFailed = makeFact({
    operation: "load",
    itemId: ITEM_A,
    scan: "failed",
  });

  // 1. Item A load: ambiguous -> earlier (soft-warning) -> current (allowed).
  const loadBefore = reviewApprovalMinimalEvidence({
    facts: itemALoad,
    records: recordsBefore,
  });
  const loadEarlier = reviewApprovalMinimalEvidence({
    facts: itemALoad,
    records: recordsEarlier,
  });
  const loadCurrent = reviewApprovalMinimalEvidence({
    facts: itemALoad,
    records: recordsCurrent,
  });

  assertWitnessesMatchDecideApproval(loadBefore, itemALoad, recordsBefore);
  assertWitnessesMatchDecideApproval(loadEarlier, itemALoad, recordsEarlier);
  assertWitnessesMatchDecideApproval(loadCurrent, itemALoad, recordsCurrent);

  assert.deepEqual(loadBefore.byOutcome, {
    allowed: [],
    "approval-required": [0, 1, 3, 4],
    "soft-warning": [],
    paused: [],
    unverified: [2],
  });
  assert.deepEqual(loadBefore.essentialPositions, [2]);
  assert.deepEqual(loadEarlier.byOutcome, {
    allowed: [],
    "approval-required": [0, 1, 3, 4],
    "soft-warning": [2],
    paused: [],
    unverified: [],
  });
  assert.deepEqual(loadEarlier.essentialPositions, [2]);
  assert.deepEqual(loadCurrent.byOutcome, {
    allowed: [2],
    "approval-required": [0, 1, 3, 4],
    "soft-warning": [],
    paused: [],
    unverified: [],
  });
  assert.deepEqual(loadCurrent.essentialPositions, [2]);

  // 2. Item A download: both download (1) and load (2) grants apply under never-ask.
  const downloadBefore = reviewApprovalMinimalEvidence({
    facts: itemADownload,
    records: recordsBefore,
  });
  const downloadEarlier = reviewApprovalMinimalEvidence({
    facts: itemADownload,
    records: recordsEarlier,
  });
  const downloadCurrent = reviewApprovalMinimalEvidence({
    facts: itemADownload,
    records: recordsCurrent,
  });

  assertWitnessesMatchDecideApproval(
    downloadBefore,
    itemADownload,
    recordsBefore,
  );
  assertWitnessesMatchDecideApproval(
    downloadEarlier,
    itemADownload,
    recordsEarlier,
  );
  assertWitnessesMatchDecideApproval(
    downloadCurrent,
    itemADownload,
    recordsCurrent,
  );

  assert.deepEqual(downloadBefore.byOutcome.unverified, [1, 2]);
  assert.deepEqual(downloadBefore.byOutcome["approval-required"], [0, 3, 4]);
  assert.deepEqual(downloadEarlier.byOutcome["soft-warning"], [1, 2]);
  assert.deepEqual(downloadEarlier.byOutcome["approval-required"], [0, 3, 4]);
  assert.deepEqual(downloadCurrent.byOutcome.allowed, [1, 2]);
  assert.deepEqual(downloadCurrent.byOutcome["approval-required"], [0, 3, 4]);

  // 3. Unchanged cases: search, unload, item B load, other scope, and failed scan.
  for (const [facts, expectedOutcome, expectedPositions] of [
    [itemASearch, "allowed", [0]],
    [itemAUnload, "allowed", [3]],
    [itemBLoad, "allowed", [2]],
    [otherScopeLoad, "unverified", [4]],
    [itemAFailed, "paused", [0, 1, 2, 3, 4]],
  ]) {
    const rBefore = reviewApprovalMinimalEvidence({
      facts,
      records: recordsBefore,
    });
    const rEarlier = reviewApprovalMinimalEvidence({
      facts,
      records: recordsEarlier,
    });
    const rCurrent = reviewApprovalMinimalEvidence({
      facts,
      records: recordsCurrent,
    });

    assertWitnessesMatchDecideApproval(rBefore, facts, recordsBefore);
    assertWitnessesMatchDecideApproval(rEarlier, facts, recordsEarlier);
    assertWitnessesMatchDecideApproval(rCurrent, facts, recordsCurrent);

    assert.deepEqual(rBefore.byOutcome[expectedOutcome], expectedPositions);
    assert.deepEqual(rEarlier.byOutcome, rBefore.byOutcome);
    assert.deepEqual(rCurrent.byOutcome, rBefore.byOutcome);
    assert.deepEqual(rEarlier.essentialPositions, rBefore.essentialPositions);
    assert.deepEqual(rCurrent.essentialPositions, rBefore.essentialPositions);
  }
});

test("reason groups distinguish unresolved ambiguous, soft warning, allowed, and paused decisions", () => {
  const observed = buildObservedSets();
  const itemALoad = makeFact({ operation: "load", itemId: ITEM_A });
  const itemAFailed = makeFact({
    operation: "load",
    itemId: ITEM_A,
    scan: "failed",
  });

  // One review holding all three observation states side by side.
  const combined = freeze([
    makeGrant(["load"], observed.ambiguous),
    makeGrant(["load"], observed.earlier),
    makeGrant(["load"], observed.current),
    makeGrant(["download"], observed.current),
  ]);

  const reviewLoad = reviewApprovalMinimalEvidence({
    facts: itemALoad,
    records: combined,
  });
  assertWitnessesMatchDecideApproval(reviewLoad, itemALoad, combined);
  assert.deepEqual(
    reviewLoad.reasonGroups.map((group) => ({
      outcome: group.outcome,
      reason: group.reason,
      requiresHumanApproval: group.requiresHumanApproval,
      positions: group.positions,
      soleWitnessPosition: group.soleWitnessPosition,
    })),
    [
      {
        outcome: "allowed",
        reason: "The exact approved version matches.",
        requiresHumanApproval: false,
        positions: [2],
        soleWitnessPosition: 2,
      },
      {
        outcome: "approval-required",
        reason: "No valid approval evidence matches this operation and scope.",
        requiresHumanApproval: true,
        positions: [3],
        soleWitnessPosition: 3,
      },
      {
        outcome: "soft-warning",
        reason:
          "The approved item changed; updates remain covered with a soft warning.",
        requiresHumanApproval: false,
        positions: [1],
        soleWitnessPosition: 1,
      },
      {
        outcome: "unverified",
        reason: "Observed item versions are ambiguous.",
        requiresHumanApproval: true,
        positions: [0],
        soleWitnessPosition: 0,
      },
    ],
  );

  // Under a failed scan, every record stays paused with the same reason.
  const reviewFailed = reviewApprovalMinimalEvidence({
    facts: itemAFailed,
    records: combined,
  });
  assertWitnessesMatchDecideApproval(reviewFailed, itemAFailed, combined);
  assert.deepEqual(reviewFailed.reasonGroups, [
    {
      outcome: "paused",
      reason: "The security scan failed; the item is paused.",
      requiresHumanApproval: true,
      positions: [0, 1, 2, 3],
      witnessCount: 4,
      soleWitnessPosition: null,
      matchesNoEvidenceOutcome: true,
      matchesNoEvidenceReason: true,
      matchesNoEvidenceHumanApproval: true,
      matchesNoEvidence: true,
    },
  ]);
});
