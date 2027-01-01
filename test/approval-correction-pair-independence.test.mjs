import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { previewApprovalOperationCorrectionDetailed } from "../packages/core/src/approval-operation-correction-preview.ts";

function deepFreeze(value) {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) {
    return value;
  }
  for (const nested of Object.values(value)) {
    deepFreeze(nested);
  }
  return Object.freeze(value);
}

function cloneFrozen(value) {
  return deepFreeze(structuredClone(value));
}

function matchesCorrection(factsRow, correction) {
  return (
    factsRow.scope === correction.scope &&
    factsRow.scopeId === correction.scopeId &&
    (correction.evidence.setting === "never-ask" ||
      factsRow.itemId === correction.identity)
  );
}

function applyCorrection(facts, correction) {
  return deepFreeze(
    facts.map((factsRow) =>
      matchesCorrection(factsRow, correction)
        ? {
            ...structuredClone(factsRow),
            evidence: structuredClone(correction.evidence),
          }
        : structuredClone(factsRow),
    ),
  );
}

function expectedDetailedChanges(facts, correction) {
  const expected = [];
  for (const [inputIndex, factsRow] of facts.entries()) {
    const before = decideApproval(factsRow);
    const after = decideApproval(
      matchesCorrection(factsRow, correction)
        ? { ...factsRow, evidence: correction.evidence }
        : factsRow,
    );
    if (
      before.outcome !== after.outcome ||
      before.requiresHumanApproval !== after.requiresHumanApproval
    ) {
      expected.push({
        inputIndex,
        currentVersion: factsRow.currentVersion,
        operation: factsRow.operation,
        itemId: factsRow.itemId ?? correction.identity,
        previousOutcome: before.outcome,
        proposedOutcome: after.outcome,
        previousRequiresHumanApproval: before.requiresHumanApproval,
        proposedRequiresHumanApproval: after.requiresHumanApproval,
      });
    }
  }
  return expected;
}

function expectedDiff(beforeFacts, afterFacts) {
  const changes = [];
  for (let inputIndex = 0; inputIndex < beforeFacts.length; inputIndex += 1) {
    const before = decideApproval(beforeFacts[inputIndex]);
    const after = decideApproval(afterFacts[inputIndex]);
    if (
      before.outcome !== after.outcome ||
      before.requiresHumanApproval !== after.requiresHumanApproval
    ) {
      changes.push({
        inputIndex,
        currentVersion: beforeFacts[inputIndex].currentVersion,
        operation: beforeFacts[inputIndex].operation,
        itemId: beforeFacts[inputIndex].itemId,
        previousOutcome: before.outcome,
        proposedOutcome: after.outcome,
        previousRequiresHumanApproval: before.requiresHumanApproval,
        proposedRequiresHumanApproval: after.requiresHumanApproval,
      });
    }
  }
  return changes;
}

function assertPreviewFrozen(preview) {
  assert.equal(Object.isFrozen(preview), true);
  for (const entry of preview) {
    assert.equal(Object.isFrozen(entry), true);
  }
}

function assertScopeDecisionsUnchanged(
  beforeFacts,
  afterFacts,
  scope,
  scopeId,
) {
  for (let index = 0; index < beforeFacts.length; index += 1) {
    if (
      beforeFacts[index].scope === scope &&
      beforeFacts[index].scopeId === scopeId
    ) {
      assert.deepEqual(
        decideApproval(afterFacts[index]),
        decideApproval(beforeFacts[index]),
      );
    }
  }
}

test("two scoped corrections sharing an item id are order-independent with repeated rows and stable previews", () => {
  const sharedItem = "github.com/example/skills/shared";
  const otherItem = "github.com/example/skills/other";
  const beltScope = "belt";
  const beltScopeId = "belt:proposed-alpha";
  const providerScope = "provider";
  const providerScopeId = "provider:proposed-alpha";

  const makeEvidence = ({
    scope,
    scopeId,
    itemId = sharedItem,
    setting = "one-time",
    operations,
    approvedVersion,
  }) =>
    deepFreeze({
      valid: true,
      scope,
      scopeId,
      setting,
      operations,
      itemId,
      approvedVersion,
    });

  const makeRow = ({
    operation,
    scope,
    scopeId,
    itemId = sharedItem,
    setting = "one-time",
    currentVersion = "v1",
    isNewItem = false,
    scan = "passed",
    evidence,
  }) => ({
    operation,
    scope,
    scopeId,
    setting,
    itemId,
    currentVersion,
    isNewItem,
    scan,
    evidence,
  });

  const beltInitial = makeEvidence({
    scope: beltScope,
    scopeId: beltScopeId,
    operations: ["load", "unload"],
    approvedVersion: "v2",
  });
  const beltMatchingV1 = makeEvidence({
    scope: beltScope,
    scopeId: beltScopeId,
    operations: ["load"],
    approvedVersion: "v1",
  });
  const providerInitial = makeEvidence({
    scope: providerScope,
    scopeId: providerScopeId,
    operations: ["download"],
    approvedVersion: "v1",
  });

  const baseFacts = deepFreeze([
    // 0-1: repeated load rows restored from v2 back to v1
    makeRow({
      operation: "load",
      scope: beltScope,
      scopeId: beltScopeId,
      currentVersion: "v1",
      evidence: beltInitial,
    }),
    makeRow({
      operation: "load",
      scope: beltScope,
      scopeId: beltScopeId,
      currentVersion: "v1",
      evidence: beltInitial,
    }),
    // 2: row matching old v2 loses approval when v1 is restored
    makeRow({
      operation: "load",
      scope: beltScope,
      scopeId: beltScopeId,
      currentVersion: "v2",
      evidence: beltInitial,
    }),
    // 3: unchanged question already matching replacement evidence
    makeRow({
      operation: "load",
      scope: beltScope,
      scopeId: beltScopeId,
      currentVersion: "v1",
      evidence: beltMatchingV1,
    }),
    // 4: operation absent from belt replacement evidence
    makeRow({
      operation: "unload",
      scope: beltScope,
      scopeId: beltScopeId,
      currentVersion: "v1",
      evidence: beltInitial,
    }),
    // 5: missing scan check on load remains unverified
    makeRow({
      operation: "load",
      scope: beltScope,
      scopeId: beltScopeId,
      currentVersion: "v1",
      scan: "missing",
      evidence: beltInitial,
    }),
    // 6: failed scan check on load remains paused
    makeRow({
      operation: "load",
      scope: beltScope,
      scopeId: beltScopeId,
      currentVersion: "v1",
      scan: "failed",
      evidence: beltInitial,
    }),
    // 7: provider download matching replacement v2
    makeRow({
      operation: "download",
      scope: providerScope,
      scopeId: providerScopeId,
      currentVersion: "v2",
      evidence: providerInitial,
    }),
    // 8: missing scan check before download is permitted once approved
    makeRow({
      operation: "download",
      scope: providerScope,
      scopeId: providerScopeId,
      currentVersion: "v2",
      scan: "missing",
      evidence: providerInitial,
    }),
    // 9: repeated load row in provider scope sharing the same itemId
    makeRow({
      operation: "load",
      scope: providerScope,
      scopeId: providerScopeId,
      currentVersion: "v2",
      evidence: providerInitial,
    }),
    // 10: provider download row at v1 loses approval when moved to v2
    makeRow({
      operation: "download",
      scope: providerScope,
      scopeId: providerScopeId,
      currentVersion: "v1",
      evidence: providerInitial,
    }),
    // 11: failed scan check on download stays paused
    makeRow({
      operation: "download",
      scope: providerScope,
      scopeId: providerScopeId,
      currentVersion: "v2",
      scan: "failed",
      evidence: providerInitial,
    }),
    // 12: operation absent from both old and new provider evidence
    makeRow({
      operation: "unload",
      scope: providerScope,
      scopeId: providerScopeId,
      currentVersion: "v1",
      evidence: providerInitial,
    }),
    // 13: different item in the same belt remains untouched
    makeRow({
      operation: "load",
      scope: beltScope,
      scopeId: beltScopeId,
      itemId: otherItem,
      currentVersion: "v1",
      evidence: makeEvidence({
        scope: beltScope,
        scopeId: beltScopeId,
        itemId: otherItem,
        operations: ["load"],
        approvedVersion: "v2",
      }),
    }),
  ]);

  const beltCorrection = deepFreeze({
    scope: beltScope,
    scopeId: beltScopeId,
    identity: sharedItem,
    evidence: makeEvidence({
      scope: beltScope,
      scopeId: beltScopeId,
      operations: ["load"],
      approvedVersion: "v1",
    }),
  });
  const providerCorrection = deepFreeze({
    scope: providerScope,
    scopeId: providerScopeId,
    identity: sharedItem,
    evidence: makeEvidence({
      scope: providerScope,
      scopeId: providerScopeId,
      operations: ["download", "load"],
      approvedVersion: "v2",
    }),
  });

  // Order 1: belt correction then provider correction
  const copyAB = cloneFrozen(baseFacts);
  const previewABFirst = previewApprovalOperationCorrectionDetailed({
    facts: copyAB,
    ...beltCorrection,
  });
  const previewABFirstSnapshot = structuredClone(previewABFirst);
  assertPreviewFrozen(previewABFirst);
  assert.deepEqual(
    previewABFirst,
    expectedDetailedChanges(copyAB, beltCorrection),
  );

  const afterA = applyCorrection(copyAB, beltCorrection);
  assertScopeDecisionsUnchanged(copyAB, afterA, providerScope, providerScopeId);
  assert.equal(decideApproval(afterA[5]).outcome, "unverified");
  assert.equal(decideApproval(afterA[6]).outcome, "paused");
  assert.equal(decideApproval(afterA[13]).outcome, "approval-required");

  const previewABSecond = previewApprovalOperationCorrectionDetailed({
    facts: afterA,
    ...providerCorrection,
  });
  const previewABSecondSnapshot = structuredClone(previewABSecond);
  assertPreviewFrozen(previewABSecond);
  assert.deepEqual(
    previewABSecond,
    expectedDetailedChanges(afterA, providerCorrection),
  );
  const afterAB = applyCorrection(afterA, providerCorrection);

  // Order 2: provider correction then belt correction
  const copyBA = cloneFrozen(baseFacts);
  const previewBAFirst = previewApprovalOperationCorrectionDetailed({
    facts: copyBA,
    ...providerCorrection,
  });
  const previewBAFirstSnapshot = structuredClone(previewBAFirst);
  assertPreviewFrozen(previewBAFirst);
  assert.deepEqual(
    previewBAFirst,
    expectedDetailedChanges(copyBA, providerCorrection),
  );

  const afterB = applyCorrection(copyBA, providerCorrection);
  assertScopeDecisionsUnchanged(copyBA, afterB, beltScope, beltScopeId);
  assert.equal(decideApproval(afterB[11]).outcome, "paused");
  assert.equal(decideApproval(afterB[12]).outcome, "approval-required");

  const previewBASecond = previewApprovalOperationCorrectionDetailed({
    facts: afterB,
    ...beltCorrection,
  });
  const previewBASecondSnapshot = structuredClone(previewBASecond);
  assertPreviewFrozen(previewBASecond);
  assert.deepEqual(
    previewBASecond,
    expectedDetailedChanges(afterB, beltCorrection),
  );
  const afterBA = applyCorrection(afterB, beltCorrection);

  // Cross-order independence and final consistency with decideApproval
  assert.deepEqual(previewABFirst, previewBASecond);
  assert.deepEqual(previewBAFirst, previewABSecond);
  assert.deepEqual(afterAB, afterBA);
  assert.deepEqual(
    expectedDiff(baseFacts, afterAB),
    expectedDiff(baseFacts, afterBA),
  );
  assert.deepEqual(
    expectedDiff(baseFacts, afterAB).map(({ inputIndex }) => inputIndex),
    [0, 1, 2, 4, 7, 8, 9, 10],
  );
  assert.deepEqual(
    previewABFirst.map(({ inputIndex }) => inputIndex),
    [0, 1, 2, 4],
  );
  assert.deepEqual(
    previewBAFirst.map(({ inputIndex }) => inputIndex),
    [7, 8, 9, 10],
  );

  // Old previews remain stable after subsequent operations
  assert.deepEqual(previewABFirst, previewABFirstSnapshot);
  assert.deepEqual(previewABSecond, previewABSecondSnapshot);
  assert.deepEqual(previewBAFirst, previewBAFirstSnapshot);
  assert.deepEqual(previewBASecond, previewBASecondSnapshot);
});

test("soft-warning restore and never-ask absent operation stay scoped across orders", () => {
  const sharedItem = "server-a/lookup";
  const beltScope = "belt";
  const beltScopeId = "belt:proposed-beta";
  const orgScope = "organization";
  const orgScopeId = "org:proposed-beta";

  const beltOld = deepFreeze({
    valid: true,
    scope: beltScope,
    scopeId: beltScopeId,
    setting: "one-time-plus-updates",
    operations: ["load"],
    itemId: sharedItem,
    approvedVersion: "v2",
  });
  const orgOld = deepFreeze({
    valid: true,
    scope: orgScope,
    scopeId: orgScopeId,
    setting: "never-ask",
    operations: ["load", "unload"],
    observedVersions: [{ itemId: sharedItem, version: "v1" }],
  });

  const baseFacts = deepFreeze([
    // 0: soft-warning restored to allowed when approvedVersion returns to v1
    {
      operation: "load",
      scope: beltScope,
      scopeId: beltScopeId,
      setting: "one-time-plus-updates",
      itemId: sharedItem,
      currentVersion: "v1",
      isNewItem: false,
      scan: "passed",
      evidence: beltOld,
    },
    // 1: repeated row at v2 moves from allowed to soft-warning
    {
      operation: "load",
      scope: beltScope,
      scopeId: beltScopeId,
      setting: "one-time-plus-updates",
      itemId: sharedItem,
      currentVersion: "v2",
      isNewItem: false,
      scan: "passed",
      evidence: beltOld,
    },
    // 2: failed scan remains paused under one-time-plus-updates
    {
      operation: "load",
      scope: beltScope,
      scopeId: beltScopeId,
      setting: "one-time-plus-updates",
      itemId: sharedItem,
      currentVersion: "v1",
      isNewItem: false,
      scan: "failed",
      evidence: beltOld,
    },
    // 3: never-ask row whose unload operation is removed by replacement
    {
      operation: "unload",
      scope: orgScope,
      scopeId: orgScopeId,
      setting: "never-ask",
      itemId: sharedItem,
      currentVersion: "v1",
      isNewItem: false,
      scan: "passed",
      evidence: orgOld,
    },
    // 4: never-ask load row already allowed stays unchanged
    {
      operation: "load",
      scope: orgScope,
      scopeId: orgScopeId,
      setting: "never-ask",
      itemId: sharedItem,
      currentVersion: "v1",
      isNewItem: false,
      scan: "passed",
      evidence: orgOld,
    },
    // 5: never-ask load row with missing scan stays unverified
    {
      operation: "load",
      scope: orgScope,
      scopeId: orgScopeId,
      setting: "never-ask",
      itemId: sharedItem,
      currentVersion: "v1",
      isNewItem: false,
      scan: "missing",
      evidence: orgOld,
    },
    // 6: never-ask load row with failed scan stays paused
    {
      operation: "load",
      scope: orgScope,
      scopeId: orgScopeId,
      setting: "never-ask",
      itemId: sharedItem,
      currentVersion: "v1",
      isNewItem: false,
      scan: "failed",
      evidence: orgOld,
    },
  ]);

  const beltCorrection = deepFreeze({
    scope: beltScope,
    scopeId: beltScopeId,
    identity: sharedItem,
    evidence: deepFreeze({
      valid: true,
      scope: beltScope,
      scopeId: beltScopeId,
      setting: "one-time-plus-updates",
      operations: ["load"],
      itemId: sharedItem,
      approvedVersion: "v1",
    }),
  });
  const orgCorrection = deepFreeze({
    scope: orgScope,
    scopeId: orgScopeId,
    identity: sharedItem,
    evidence: deepFreeze({
      valid: true,
      scope: orgScope,
      scopeId: orgScopeId,
      setting: "never-ask",
      operations: ["load"],
      observedVersions: [{ itemId: sharedItem, version: "v1" }],
    }),
  });

  const beltFirstPreview = previewApprovalOperationCorrectionDetailed({
    facts: cloneFrozen(baseFacts),
    ...beltCorrection,
  });
  const beltFirstSnapshot = structuredClone(beltFirstPreview);
  const afterBelt = applyCorrection(cloneFrozen(baseFacts), beltCorrection);
  const orgSecondPreview = previewApprovalOperationCorrectionDetailed({
    facts: afterBelt,
    ...orgCorrection,
  });
  const afterBeltThenOrg = applyCorrection(afterBelt, orgCorrection);

  const orgFirstPreview = previewApprovalOperationCorrectionDetailed({
    facts: cloneFrozen(baseFacts),
    ...orgCorrection,
  });
  const orgFirstSnapshot = structuredClone(orgFirstPreview);
  const afterOrg = applyCorrection(cloneFrozen(baseFacts), orgCorrection);
  const beltSecondPreview = previewApprovalOperationCorrectionDetailed({
    facts: afterOrg,
    ...beltCorrection,
  });
  const afterOrgThenBelt = applyCorrection(afterOrg, beltCorrection);

  assertScopeDecisionsUnchanged(baseFacts, afterBelt, orgScope, orgScopeId);
  assertScopeDecisionsUnchanged(baseFacts, afterOrg, beltScope, beltScopeId);
  assert.deepEqual(beltFirstPreview, beltSecondPreview);
  assert.deepEqual(orgFirstPreview, orgSecondPreview);
  assert.deepEqual(
    beltFirstPreview,
    expectedDetailedChanges(baseFacts, beltCorrection),
  );
  assert.deepEqual(
    orgFirstPreview,
    expectedDetailedChanges(baseFacts, orgCorrection),
  );
  assert.deepEqual(afterBeltThenOrg, afterOrgThenBelt);
  assert.deepEqual(
    expectedDiff(baseFacts, afterBeltThenOrg).map(
      ({ inputIndex }) => inputIndex,
    ),
    [0, 1, 3],
  );
  assert.equal(decideApproval(afterBeltThenOrg[0]).outcome, "allowed");
  assert.equal(decideApproval(afterBeltThenOrg[1]).outcome, "soft-warning");
  assert.equal(
    decideApproval(afterBeltThenOrg[3]).outcome,
    "approval-required",
  );
  assert.deepEqual(beltFirstPreview, beltFirstSnapshot);
  assert.deepEqual(orgFirstPreview, orgFirstSnapshot);
});

test("same-belt independent item corrections match decideApproval and reject mismatched scope", () => {
  const scope = "belt";
  const scopeId = "belt:proposed-gamma";
  const itemA = "server-a/lookup";
  const itemB = "server-b/lookup";

  const row = (itemId, operation, currentVersion, evidence) => ({
    operation,
    scope,
    scopeId,
    setting: "one-time",
    itemId,
    currentVersion,
    isNewItem: false,
    scan: "passed",
    evidence,
  });
  const evidence = (itemId, operations, approvedVersion) =>
    deepFreeze({
      valid: true,
      scope,
      scopeId,
      setting: "one-time",
      operations,
      itemId,
      approvedVersion,
    });

  const baseFacts = deepFreeze([
    row(itemA, "load", "v1", undefined),
    row(itemA, "load", "v1", undefined),
    row(itemB, "download", "v2", evidence(itemB, ["download"], "v1")),
    row(itemB, "unload", "v2", evidence(itemB, ["unload"], "v2")),
  ]);

  const correctionA = deepFreeze({
    scope,
    scopeId,
    identity: itemA,
    evidence: evidence(itemA, ["load"], "v1"),
  });
  const correctionB = deepFreeze({
    scope,
    scopeId,
    identity: itemB,
    evidence: evidence(itemB, ["download"], "v2"),
  });

  const previewA = previewApprovalOperationCorrectionDetailed({
    facts: cloneFrozen(baseFacts),
    ...correctionA,
  });
  const afterA = applyCorrection(cloneFrozen(baseFacts), correctionA);
  const previewBOnA = previewApprovalOperationCorrectionDetailed({
    facts: afterA,
    ...correctionB,
  });
  const afterAB = applyCorrection(afterA, correctionB);

  const previewB = previewApprovalOperationCorrectionDetailed({
    facts: cloneFrozen(baseFacts),
    ...correctionB,
  });
  const afterB = applyCorrection(cloneFrozen(baseFacts), correctionB);
  const previewAOnB = previewApprovalOperationCorrectionDetailed({
    facts: afterB,
    ...correctionA,
  });
  const afterBA = applyCorrection(afterB, correctionA);

  assert.deepEqual(previewA, previewAOnB);
  assert.deepEqual(previewB, previewBOnA);
  assert.deepEqual(afterAB, afterBA);
  assert.deepEqual(
    expectedDiff(baseFacts, afterAB),
    expectedDiff(baseFacts, afterBA),
  );
  assert.deepEqual(
    previewA.map(({ inputIndex }) => inputIndex),
    [0, 1],
  );
  assert.deepEqual(
    previewB.map(({ inputIndex }) => inputIndex),
    [2, 3],
  );

  // Refused correction has no effect on existing facts or previews
  assert.throws(
    () =>
      previewApprovalOperationCorrectionDetailed({
        facts: baseFacts,
        scope: "provider",
        scopeId,
        identity: itemA,
        evidence: correctionA.evidence,
      }),
    TypeError,
  );
  assert.deepEqual(
    previewApprovalOperationCorrectionDetailed({
      facts: baseFacts,
      ...correctionA,
    }),
    previewA,
  );
});
