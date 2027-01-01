import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { discloseApprovalOperations } from "../packages/core/src/approval-operation-disclosure.ts";
import { explainApprovalVersionCoverage } from "../packages/core/src/approval-version-coverage.ts";
import { discloseApprovalWitnessVersions } from "../packages/core/src/approval-witness-version-disclosure.ts";

const TOOL_ITEM = "tool:example-server/check_links";
const CURRENT = `sha256:${"a".repeat(64)}`;
const SCOPE = "provider";
const SCOPE_ID = "provider:example-tools";
const SETTING = "never-ask";

const DISCLOSURE_STATUS_BY_OUTCOME = Object.freeze({
  allowed: "allowed",
  "approval-required": "approval-required",
  "soft-warning": "update-warning",
  paused: "paused",
  unverified: "uncertain",
});

function freeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

function makeFacts(operation = "download", overrides = {}) {
  return freeze({
    operation,
    scope: SCOPE,
    scopeId: SCOPE_ID,
    setting: SETTING,
    itemId: TOOL_ITEM,
    currentVersion: CURRENT,
    isNewItem: false,
    scan: "passed",
    ...overrides,
  });
}

function makeRecord(overrides = {}) {
  return freeze({
    valid: true,
    scope: SCOPE,
    scopeId: SCOPE_ID,
    setting: SETTING,
    operations: ["download"],
    itemId: TOOL_ITEM,
    approvedVersion: CURRENT,
    ...overrides,
  });
}

function makeDirectDownload() {
  return makeRecord({
    operations: ["download"],
    itemId: TOOL_ITEM,
    approvedVersion: CURRENT,
  });
}

function makeIndirectLoad() {
  return makeRecord({
    operations: ["load"],
    itemId: TOOL_ITEM,
    approvedVersion: CURRENT,
  });
}

function makeIndirectHistoryLoad() {
  return makeRecord({
    operations: ["load"],
    itemId: undefined,
    approvedVersion: undefined,
    observedVersions: [{ itemId: TOOL_ITEM, version: CURRENT }],
  });
}

function makeDirectHistoryDownload() {
  return makeRecord({
    operations: ["download"],
    itemId: undefined,
    approvedVersion: undefined,
    observedVersions: [{ itemId: TOOL_ITEM, version: CURRENT }],
  });
}

function assertMatchesCore(disclosure, facts, records) {
  assert.equal(disclosure.informationalOnly, true);
  assert.equal(disclosure.grantsPermission, false);
  assert.equal(disclosure.selectsWinningRecord, false);
  assert.equal(disclosure.combinesPermissions, false);
  assert.equal(disclosure.recordCount, records.length);
  assert.deepEqual(disclosure.noEvidence, decideApproval(facts));
  assert.equal(disclosure.witnesses.length, records.length);
  assert.equal(Object.isFrozen(disclosure), true);
  assert.equal(Object.isFrozen(disclosure.witnesses), true);
  assert.equal(Object.isFrozen(disclosure.outcomeGroups), true);
  assert.equal(Object.isFrozen(disclosure.mixedOutcomeGroups), true);

  for (let position = 0; position < records.length; position += 1) {
    const witness = disclosure.witnesses[position];
    const slotExists = Object.hasOwn(records, position);
    assert.equal(witness.position, position);
    assert.equal(witness.slotExists, slotExists);

    if (!slotExists) {
      assert.equal(witness.present, false);
      assert.equal(witness.evidenceSource, "missing-record");
      assert.equal(witness.coverage, null);
      assert.equal(witness.explicitApprovalVersion, null);
      assert.deepEqual(witness.matchingHistoryVersions, []);
      assert.equal(witness.operationExplicitlyListed, false);
      assert.equal(witness.decision.outcome, "unverified");
      assert.equal(witness.decision.requiresHumanApproval, true);
      continue;
    }

    const record = records[position];
    const present = record !== undefined;
    const directFacts = present ? { ...facts, evidence: record } : facts;
    const expectedDecision = decideApproval(directFacts);
    const expectedCoverage = explainApprovalVersionCoverage(directFacts);
    const opRows = discloseApprovalOperations({
      [facts.operation]: directFacts,
    });
    const opRow = opRows.find((row) => row.operation === facts.operation);

    assert.equal(witness.present, present);
    assert.deepEqual(witness.decision, expectedDecision);
    assert.deepEqual(witness.coverage, expectedCoverage);
    assert.equal(
      witness.explicitApprovalVersion,
      expectedCoverage.explicitApprovalVersion,
    );
    assert.deepEqual(
      witness.matchingHistoryVersions,
      expectedCoverage.matchingHistoryVersions,
    );
    assert.equal(
      witness.operationExplicitlyListed,
      expectedCoverage.operationExplicitlyListed,
    );
    assert.ok(opRow);
    assert.equal(
      opRow.status,
      DISCLOSURE_STATUS_BY_OUTCOME[expectedDecision.outcome],
    );
    assert.equal(opRow.reason, expectedDecision.reason);
  }
}

test("same named tool and version: direct download vs indirect load, replace with observed history, then withdraw", () => {
  const facts = makeFacts("download");

  // Stage A: both records explicitly approve CURRENT; pos 0 lists download directly,
  // pos 1 covers download indirectly through load under never-ask.
  const initialRecords = freeze([makeDirectDownload(), makeIndirectLoad()]);
  const initial = discloseApprovalWitnessVersions({
    facts,
    records: initialRecords,
  });
  assertMatchesCore(initial, facts, initialRecords);

  assert.equal(initial.hasMixedExplanations, true);
  assert.deepEqual(initial.mixedOutcomeGroups, ["allowed"]);
  assert.equal(initial.outcomeGroups.length, 1);
  assert.equal(initial.outcomeGroups[0].outcome, "allowed");
  assert.deepEqual(initial.outcomeGroups[0].positions, [0, 1]);
  assert.equal(initial.outcomeGroups[0].soleWitnessPosition, null);
  assert.equal(initial.outcomeGroups[0].distinctExplanationCount, 2);
  assert.deepEqual(initial.outcomeGroups[0].evidenceSources, [
    "explicit-approval",
  ]);
  assert.deepEqual(initial.outcomeGroups[0].explicitApprovalVersions, [
    CURRENT,
  ]);
  assert.deepEqual(initial.outcomeGroups[0].matchingHistoryVersions, []);

  assert.equal(initial.witnesses[0].evidenceSource, "explicit-approval");
  assert.equal(initial.witnesses[0].explicitApprovalVersion, CURRENT);
  assert.deepEqual(initial.witnesses[0].matchingHistoryVersions, []);
  assert.equal(initial.witnesses[0].operationExplicitlyListed, true);
  assert.equal(initial.witnesses[0].soleWitnessForOutcome, false);

  assert.equal(initial.witnesses[1].evidenceSource, "explicit-approval");
  assert.equal(initial.witnesses[1].explicitApprovalVersion, CURRENT);
  assert.deepEqual(initial.witnesses[1].matchingHistoryVersions, []);
  assert.equal(initial.witnesses[1].operationExplicitlyListed, false);
  assert.equal(initial.witnesses[1].soleWitnessForOutcome, false);

  // Stage B: replace pos 1 with matching observed history on load.
  // The overall outcome stays allowed at [0, 1], but the explanation at pos 1 shifts.
  const replacedRecords = freeze([
    makeDirectDownload(),
    makeIndirectHistoryLoad(),
  ]);
  const replaced = discloseApprovalWitnessVersions({
    facts,
    records: replacedRecords,
  });
  assertMatchesCore(replaced, facts, replacedRecords);

  assert.equal(replaced.hasMixedExplanations, true);
  assert.deepEqual(replaced.mixedOutcomeGroups, ["allowed"]);
  assert.equal(replaced.outcomeGroups.length, 1);
  assert.equal(replaced.outcomeGroups[0].outcome, "allowed");
  assert.deepEqual(replaced.outcomeGroups[0].positions, [0, 1]);
  assert.equal(replaced.outcomeGroups[0].soleWitnessPosition, null);
  assert.equal(replaced.outcomeGroups[0].distinctExplanationCount, 2);
  assert.deepEqual(replaced.outcomeGroups[0].evidenceSources, [
    "explicit-approval",
    "observed-history",
  ]);
  assert.deepEqual(replaced.outcomeGroups[0].explicitApprovalVersions, [
    CURRENT,
  ]);
  assert.deepEqual(replaced.outcomeGroups[0].matchingHistoryVersions, [
    CURRENT,
  ]);

  assert.equal(replaced.witnesses[0].evidenceSource, "explicit-approval");
  assert.equal(replaced.witnesses[0].explicitApprovalVersion, CURRENT);
  assert.deepEqual(replaced.witnesses[0].matchingHistoryVersions, []);
  assert.equal(replaced.witnesses[0].operationExplicitlyListed, true);
  assert.equal(replaced.witnesses[0].soleWitnessForOutcome, false);

  assert.equal(replaced.witnesses[1].evidenceSource, "observed-history");
  assert.equal(replaced.witnesses[1].explicitApprovalVersion, null);
  assert.deepEqual(replaced.witnesses[1].matchingHistoryVersions, [CURRENT]);
  assert.equal(replaced.witnesses[1].operationExplicitlyListed, false);
  assert.equal(replaced.witnesses[1].soleWitnessForOutcome, false);

  // Stage C: withdraw pos 1; pos 0 becomes the sole allowed witness.
  const withdrawnIndirectRecords = freeze([makeDirectDownload(), undefined]);
  const withdrawnIndirect = discloseApprovalWitnessVersions({
    facts,
    records: withdrawnIndirectRecords,
  });
  assertMatchesCore(withdrawnIndirect, facts, withdrawnIndirectRecords);

  assert.equal(withdrawnIndirect.hasMixedExplanations, false);
  assert.deepEqual(withdrawnIndirect.mixedOutcomeGroups, []);
  assert.equal(withdrawnIndirect.review.hasMultipleOutcomes, true);
  assert.deepEqual(withdrawnIndirect.review.essentialPositions, [0, 1]);

  assert.equal(withdrawnIndirect.witnesses[0].decision.outcome, "allowed");
  assert.equal(withdrawnIndirect.witnesses[0].soleWitnessForOutcome, true);
  assert.equal(withdrawnIndirect.witnesses[0].operationExplicitlyListed, true);
  assert.equal(
    withdrawnIndirect.witnesses[0].evidenceSource,
    "explicit-approval",
  );

  assert.equal(withdrawnIndirect.witnesses[1].present, false);
  assert.equal(withdrawnIndirect.witnesses[1].slotExists, true);
  assert.equal(
    withdrawnIndirect.witnesses[1].decision.outcome,
    "approval-required",
  );
  assert.equal(
    withdrawnIndirect.witnesses[1].evidenceSource,
    "absent-version-evidence",
  );
  assert.equal(withdrawnIndirect.witnesses[1].operationExplicitlyListed, false);
  assert.equal(withdrawnIndirect.witnesses[1].soleWitnessForOutcome, true);

  // Stage D: withdraw pos 0 instead; indirect observed history becomes the sole allowed witness.
  const withdrawnDirectRecords = freeze([undefined, makeIndirectHistoryLoad()]);
  const withdrawnDirect = discloseApprovalWitnessVersions({
    facts,
    records: withdrawnDirectRecords,
  });
  assertMatchesCore(withdrawnDirect, facts, withdrawnDirectRecords);

  assert.equal(withdrawnDirect.hasMixedExplanations, false);
  assert.deepEqual(withdrawnDirect.review.essentialPositions, [0, 1]);
  assert.equal(
    withdrawnDirect.witnesses[0].decision.outcome,
    "approval-required",
  );
  assert.equal(withdrawnDirect.witnesses[1].decision.outcome, "allowed");
  assert.equal(withdrawnDirect.witnesses[1].soleWitnessForOutcome, true);
  assert.equal(withdrawnDirect.witnesses[1].evidenceSource, "observed-history");
  assert.equal(withdrawnDirect.witnesses[1].explicitApprovalVersion, null);
  assert.deepEqual(withdrawnDirect.witnesses[1].matchingHistoryVersions, [
    CURRENT,
  ]);
  assert.equal(withdrawnDirect.witnesses[1].operationExplicitlyListed, false);
});

test("symmetric replacement on the direct download record keeps operationExplicitlyListed distinct", () => {
  const facts = makeFacts("download");
  const replacedDirect = freeze([
    makeDirectHistoryDownload(),
    makeIndirectLoad(),
  ]);
  const disclosure = discloseApprovalWitnessVersions({
    facts,
    records: replacedDirect,
  });
  assertMatchesCore(disclosure, facts, replacedDirect);

  assert.equal(disclosure.hasMixedExplanations, true);
  assert.deepEqual(disclosure.mixedOutcomeGroups, ["allowed"]);
  assert.deepEqual(disclosure.outcomeGroups[0].positions, [0, 1]);

  assert.equal(disclosure.witnesses[0].evidenceSource, "observed-history");
  assert.equal(disclosure.witnesses[0].explicitApprovalVersion, null);
  assert.deepEqual(disclosure.witnesses[0].matchingHistoryVersions, [CURRENT]);
  assert.equal(disclosure.witnesses[0].operationExplicitlyListed, true);

  assert.equal(disclosure.witnesses[1].evidenceSource, "explicit-approval");
  assert.equal(disclosure.witnesses[1].explicitApprovalVersion, CURRENT);
  assert.deepEqual(disclosure.witnesses[1].matchingHistoryVersions, []);
  assert.equal(disclosure.witnesses[1].operationExplicitlyListed, false);

  // Withdraw pos 1: only direct history remains, still explicitly listing download.
  const onlyDirectHistory = freeze([makeDirectHistoryDownload(), undefined]);
  const afterWithdraw = discloseApprovalWitnessVersions({
    facts,
    records: onlyDirectHistory,
  });
  assertMatchesCore(afterWithdraw, facts, onlyDirectHistory);
  assert.equal(afterWithdraw.witnesses[0].decision.outcome, "allowed");
  assert.equal(afterWithdraw.witnesses[0].soleWitnessForOutcome, true);
  assert.equal(afterWithdraw.witnesses[0].operationExplicitlyListed, true);
  assert.equal(
    afterWithdraw.witnesses[1].decision.outcome,
    "approval-required",
  );
});

test("download before local scan (scan: missing) stays allowed through direct and indirect records", () => {
  const facts = makeFacts("download", { scan: "missing" });
  const records = freeze([makeDirectDownload(), makeIndirectHistoryLoad()]);
  const disclosure = discloseApprovalWitnessVersions({ facts, records });
  assertMatchesCore(disclosure, facts, records);

  assert.equal(disclosure.outcomeGroups.length, 1);
  assert.equal(disclosure.outcomeGroups[0].outcome, "allowed");
  assert.equal(disclosure.hasMixedExplanations, true);
  assert.equal(disclosure.witnesses[0].evidenceSource, "explicit-approval");
  assert.equal(disclosure.witnesses[0].operationExplicitlyListed, true);
  assert.equal(disclosure.witnesses[1].evidenceSource, "observed-history");
  assert.equal(disclosure.witnesses[1].operationExplicitlyListed, false);
});

test("search and unload stay independent from direct download and indirect load records", () => {
  const recordSets = [
    freeze([makeDirectDownload(), makeIndirectLoad()]),
    freeze([makeDirectDownload(), makeIndirectHistoryLoad()]),
    freeze([makeDirectDownload(), undefined]),
  ];

  for (const operation of ["search", "unload"]) {
    const facts = makeFacts(operation);
    for (const records of recordSets) {
      const disclosure = discloseApprovalWitnessVersions({ facts, records });
      assertMatchesCore(disclosure, facts, records);
      for (const witness of disclosure.witnesses) {
        assert.equal(witness.decision.outcome, "approval-required");
        assert.equal(witness.operationExplicitlyListed, false);
      }
      assert.deepEqual(
        disclosure.outcomeGroups.map((g) => g.outcome),
        ["approval-required"],
      );
    }
  }

  // Dedicated search and unload records allow only their own operation.
  const searchOnly = makeRecord({
    operations: ["search"],
    itemId: undefined,
    approvedVersion: undefined,
  });
  const unloadOnly = makeRecord({
    operations: ["unload"],
    itemId: TOOL_ITEM,
    approvedVersion: CURRENT,
  });
  const mixed = freeze([
    makeDirectDownload(),
    makeIndirectHistoryLoad(),
    searchOnly,
    unloadOnly,
  ]);

  const searchDisclosure = discloseApprovalWitnessVersions({
    facts: makeFacts("search"),
    records: mixed,
  });
  assertMatchesCore(searchDisclosure, makeFacts("search"), mixed);
  assert.deepEqual(
    searchDisclosure.witnesses.map((w) => w.decision.outcome),
    ["approval-required", "approval-required", "allowed", "approval-required"],
  );
  assert.deepEqual(
    searchDisclosure.witnesses.map((w) => w.operationExplicitlyListed),
    [false, false, true, false],
  );

  const unloadDisclosure = discloseApprovalWitnessVersions({
    facts: makeFacts("unload"),
    records: mixed,
  });
  assertMatchesCore(unloadDisclosure, makeFacts("unload"), mixed);
  assert.deepEqual(
    unloadDisclosure.witnesses.map((w) => w.decision.outcome),
    ["approval-required", "approval-required", "approval-required", "allowed"],
  );
  assert.deepEqual(
    unloadDisclosure.witnesses.map((w) => w.operationExplicitlyListed),
    [false, false, false, true],
  );

  // Side-by-side operation disclosure for the indirect load record shows
  // download and load allowed while search and unload require approval.
  const indirectRecord = makeIndirectLoad();
  const rows = discloseApprovalOperations({
    search: { ...makeFacts("search"), evidence: indirectRecord },
    download: { ...makeFacts("download"), evidence: indirectRecord },
    load: { ...makeFacts("load"), evidence: indirectRecord },
    unload: { ...makeFacts("unload"), evidence: indirectRecord },
  });
  assert.deepEqual(
    rows.map((row) => [row.operation, row.status]),
    [
      ["search", "approval-required"],
      ["download", "allowed"],
      ["load", "allowed"],
      ["unload", "approval-required"],
    ],
  );
});

test("incomplete facts produce unverified outcomes while preserving explanation differences", () => {
  const incompleteCases = [
    makeFacts("download", { currentVersion: "" }),
    makeFacts("download", { scan: "ambiguous" }),
  ];

  for (const facts of incompleteCases) {
    const records = freeze([makeDirectDownload(), makeIndirectHistoryLoad()]);
    const disclosure = discloseApprovalWitnessVersions({ facts, records });
    assertMatchesCore(disclosure, facts, records);

    assert.equal(disclosure.outcomeGroups.length, 1);
    assert.equal(disclosure.outcomeGroups[0].outcome, "unverified");
    assert.equal(disclosure.hasMixedExplanations, true);
    assert.deepEqual(disclosure.mixedOutcomeGroups, ["unverified"]);

    assert.equal(disclosure.witnesses[0].evidenceSource, "explicit-approval");
    assert.equal(disclosure.witnesses[0].explicitApprovalVersion, CURRENT);
    assert.equal(disclosure.witnesses[0].operationExplicitlyListed, true);

    assert.equal(disclosure.witnesses[1].evidenceSource, "observed-history");
    assert.equal(disclosure.witnesses[1].explicitApprovalVersion, null);
    assert.deepEqual(disclosure.witnesses[1].matchingHistoryVersions, [
      CURRENT,
    ]);
    assert.equal(disclosure.witnesses[1].operationExplicitlyListed, false);
  }

  // Sparse missing slot vs explicit undefined record stay distinct.
  const facts = makeFacts("download");
  const sparseRecords = new Array(3);
  sparseRecords[0] = makeDirectDownload();
  sparseRecords[2] = undefined;
  // sparseRecords[1] is intentionally a sparse hole.
  const sparseDisclosure = discloseApprovalWitnessVersions({
    facts,
    records: sparseRecords,
  });
  assertMatchesCore(sparseDisclosure, facts, sparseRecords);

  assert.equal(sparseDisclosure.witnesses[0].decision.outcome, "allowed");
  assert.equal(sparseDisclosure.witnesses[1].slotExists, false);
  assert.equal(sparseDisclosure.witnesses[1].evidenceSource, "missing-record");
  assert.equal(sparseDisclosure.witnesses[1].decision.outcome, "unverified");
  assert.equal(sparseDisclosure.witnesses[2].slotExists, true);
  assert.equal(sparseDisclosure.witnesses[2].present, false);
  assert.equal(
    sparseDisclosure.witnesses[2].evidenceSource,
    "absent-version-evidence",
  );
  assert.equal(
    sparseDisclosure.witnesses[2].decision.outcome,
    "approval-required",
  );
});

test("failed scan pauses download across every witness while keeping search and unload unpaused", () => {
  const pausedFacts = makeFacts("download", { scan: "failed" });

  const initialRecords = freeze([makeDirectDownload(), makeIndirectLoad()]);
  const initial = discloseApprovalWitnessVersions({
    facts: pausedFacts,
    records: initialRecords,
  });
  assertMatchesCore(initial, pausedFacts, initialRecords);
  assert.deepEqual(
    initial.witnesses.map((w) => w.decision.outcome),
    ["paused", "paused"],
  );
  assert.equal(initial.hasMixedExplanations, true);
  assert.deepEqual(initial.mixedOutcomeGroups, ["paused"]);
  assert.equal(initial.witnesses[0].operationExplicitlyListed, true);
  assert.equal(initial.witnesses[1].operationExplicitlyListed, false);

  const replacedRecords = freeze([
    makeDirectDownload(),
    makeIndirectHistoryLoad(),
  ]);
  const replaced = discloseApprovalWitnessVersions({
    facts: pausedFacts,
    records: replacedRecords,
  });
  assertMatchesCore(replaced, pausedFacts, replacedRecords);
  assert.deepEqual(
    replaced.witnesses.map((w) => w.decision.outcome),
    ["paused", "paused"],
  );
  assert.equal(replaced.witnesses[0].evidenceSource, "explicit-approval");
  assert.equal(replaced.witnesses[0].operationExplicitlyListed, true);
  assert.equal(replaced.witnesses[1].evidenceSource, "observed-history");
  assert.equal(replaced.witnesses[1].operationExplicitlyListed, false);

  const withdrawnRecords = freeze([makeDirectDownload(), undefined]);
  const withdrawn = discloseApprovalWitnessVersions({
    facts: pausedFacts,
    records: withdrawnRecords,
  });
  assertMatchesCore(withdrawn, pausedFacts, withdrawnRecords);
  assert.deepEqual(
    withdrawn.witnesses.map((w) => w.decision.outcome),
    ["paused", "paused"],
  );
  assert.equal(
    withdrawn.witnesses[1].evidenceSource,
    "absent-version-evidence",
  );
  assert.equal(withdrawn.witnesses[1].operationExplicitlyListed, false);

  // Search and unload are unversioned and are not paused by scan: "failed".
  for (const operation of ["search", "unload"]) {
    const facts = makeFacts(operation, { scan: "failed" });
    const disclosure = discloseApprovalWitnessVersions({
      facts,
      records: replacedRecords,
    });
    assertMatchesCore(disclosure, facts, replacedRecords);
    assert.deepEqual(
      disclosure.witnesses.map((w) => w.decision.outcome),
      ["approval-required", "approval-required"],
    );
  }
});
