import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { reviewApprovalMinimalEvidence } from "../packages/core/src/approval-minimal-evidence-review.ts";

const ITEM = "github.com/example-org/skills/repeated-record";
const OTHER_ITEM = "github.com/example-org/skills/other-record";
const CURRENT = "a".repeat(40);
const PREVIOUS = "b".repeat(40);
const NEXT = "c".repeat(40);
const BELT_SCOPE_ID = "belt:repeated-record";
const OPERATIONS = ["search", "download", "load", "unload"];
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

function cloneRecord(record) {
  return JSON.parse(JSON.stringify(record));
}

function makeFacts(overrides = {}) {
  const operation = overrides.operation ?? "load";
  if (operation === "search") {
    return deepFreeze({
      operation: "search",
      scope: "belt",
      scopeId: BELT_SCOPE_ID,
      setting: "one-time-plus-updates",
      ...overrides,
    });
  }
  return deepFreeze({
    operation,
    scope: "belt",
    scopeId: BELT_SCOPE_ID,
    setting: "one-time-plus-updates",
    itemId: ITEM,
    currentVersion: CURRENT,
    isNewItem: false,
    scan: "passed",
    ...overrides,
  });
}

function makeRecord(overrides = {}) {
  const base = {
    valid: true,
    scope: "belt",
    scopeId: BELT_SCOPE_ID,
    setting: "one-time-plus-updates",
    operations: ["load"],
    itemId: ITEM,
    approvedVersion: CURRENT,
    ...overrides,
  };
  for (const key of Object.keys(base)) {
    if (base[key] === undefined) delete base[key];
  }
  return deepFreeze(base);
}

function buildCopyVariants(record, count = 3) {
  const serialized = JSON.stringify(record);
  return [
    {
      name: "repeated references",
      records: Array.from({ length: count }, () => record),
    },
    {
      name: "independent equal copies",
      records: Array.from({ length: count }, () => structuredClone(record)),
    },
    {
      name: "serialized JSON copies",
      records: Array.from({ length: count }, () => JSON.parse(serialized)),
    },
  ];
}

function oracleReview(facts, records) {
  const noEvidence = decideApproval(facts);
  const grouped = {
    allowed: [],
    "approval-required": [],
    "soft-warning": [],
    paused: [],
    unverified: [],
  };
  const groupedByReason = new Map();
  const rows = [];

  for (let position = 0; position < records.length; position += 1) {
    const slotExists = Object.hasOwn(records, position);
    if (!slotExists) {
      const decision = {
        outcome: "unverified",
        reason: "The evidence record slot is missing.",
        requiresHumanApproval: true,
      };
      grouped[decision.outcome].push(position);
      addReason(groupedByReason, decision, position);
      rows.push({ position, present: false, decision });
      continue;
    }

    const record = records[position];
    const present = record !== undefined;
    const decision = decideApproval(
      present ? { ...facts, evidence: record } : { ...facts },
    );
    grouped[decision.outcome].push(position);
    addReason(groupedByReason, decision, position);
    rows.push({ position, present, decision });
  }

  const essentialPositions = [];
  const redundantPositions = [];
  const evaluations = rows.map((row) => {
    const soleWitnessForOutcome = grouped[row.decision.outcome].length === 1;
    if (soleWitnessForOutcome) essentialPositions.push(row.position);
    else redundantPositions.push(row.position);
    return {
      position: row.position,
      present: row.present,
      decision: row.decision,
      matchesNoEvidence: row.decision.outcome === noEvidence.outcome,
      soleWitnessForOutcome,
    };
  });

  const outcomeGroups = [];
  const reasonGroups = [];
  for (const outcome of OUTCOME_ORDER) {
    const positions = grouped[outcome];
    if (positions.length === 0) continue;
    outcomeGroups.push({
      outcome,
      positions,
      witnessCount: positions.length,
      soleWitnessPosition: positions.length === 1 ? positions[0] : null,
      matchesNoEvidence: outcome === noEvidence.outcome,
    });
    const byReason = groupedByReason.get(outcome);
    if (!byReason) continue;
    const sorted = Array.from(byReason.values()).sort((a, b) => {
      if (a.reason < b.reason) return -1;
      if (a.reason > b.reason) return 1;
      if (a.requiresHumanApproval === b.requiresHumanApproval) return 0;
      return a.requiresHumanApproval ? 1 : -1;
    });
    for (const bucket of sorted) {
      const matchesNoEvidenceOutcome = outcome === noEvidence.outcome;
      const matchesNoEvidenceReason = bucket.reason === noEvidence.reason;
      const matchesNoEvidenceHumanApproval =
        bucket.requiresHumanApproval === noEvidence.requiresHumanApproval;
      reasonGroups.push({
        outcome,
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

  return {
    informationalOnly: true,
    grantsPermission: false,
    selectsWinningSetting: false,
    noEvidence,
    evaluations,
    byOutcome: grouped,
    outcomeGroups,
    reasonGroups,
    essentialPositions,
    redundantPositions,
    hasMultipleOutcomes: outcomeGroups.length > 1,
    recordCount: records.length,
  };
}

function addReason(map, decision, position) {
  let byReason = map.get(decision.outcome);
  if (!byReason) {
    byReason = new Map();
    map.set(decision.outcome, byReason);
  }
  const key = `${decision.requiresHumanApproval ? "1" : "0"}\0${decision.reason}`;
  let bucket = byReason.get(key);
  if (!bucket) {
    bucket = {
      reason: decision.reason,
      requiresHumanApproval: decision.requiresHumanApproval,
      positions: [],
    };
    byReason.set(key, bucket);
  }
  bucket.positions.push(position);
}

function assertMatchesOracle(facts, records) {
  const factsBefore = JSON.stringify(facts);
  const recordsBefore = [];
  for (let index = 0; index < records.length; index += 1) {
    recordsBefore.push(
      Object.hasOwn(records, index)
        ? records[index] === undefined
          ? "__UNDEFINED__"
          : JSON.stringify(records[index])
        : "__HOLE__",
    );
  }

  const review = reviewApprovalMinimalEvidence({ facts, records });
  const expected = oracleReview(facts, records);

  assert.deepEqual(review, expected);
  assert.equal(review.informationalOnly, true);
  assert.equal(review.grantsPermission, false);
  assert.equal(review.selectsWinningSetting, false);
  assert.equal(Object.isFrozen(review), true);
  assert.equal(Object.isFrozen(review.evaluations), true);
  assert.equal(Object.isFrozen(review.byOutcome), true);
  assert.equal(Object.isFrozen(review.outcomeGroups), true);
  assert.equal(Object.isFrozen(review.reasonGroups), true);
  assert.equal(Object.isFrozen(review.essentialPositions), true);
  assert.equal(Object.isFrozen(review.redundantPositions), true);

  assert.equal(JSON.stringify(facts), factsBefore);
  for (let index = 0; index < records.length; index += 1) {
    const after = Object.hasOwn(records, index)
      ? records[index] === undefined
        ? "__UNDEFINED__"
        : JSON.stringify(records[index])
      : "__HOLE__";
    assert.equal(after, recordsBefore[index]);
  }

  return review;
}

test("treats repeated references, equal copies, and serialized copies identically", () => {
  const facts = makeFacts({
    operation: "load",
    setting: "never-ask",
    isNewItem: false,
  });
  const baseRecord = makeRecord({
    setting: "never-ask",
    operations: ["load"],
    itemId: undefined,
    approvedVersion: undefined,
    observedVersions: [{ itemId: ITEM, version: CURRENT }],
  });

  const reviews = buildCopyVariants(baseRecord, 3).map(({ name, records }) => {
    const review = assertMatchesOracle(facts, records);
    assert.equal(review.noEvidence.outcome, "approval-required", name);
    assert.deepEqual(review.byOutcome.allowed, [0, 1, 2], name);
    assert.deepEqual(review.essentialPositions, [], name);
    assert.deepEqual(review.redundantPositions, [0, 1, 2], name);
    assert.equal(review.outcomeGroups.length, 1, name);
    assert.equal(review.outcomeGroups[0].witnessCount, 3, name);
    assert.equal(review.outcomeGroups[0].soleWitnessPosition, null, name);
    assert.equal(review.outcomeGroups[0].matchesNoEvidence, false, name);
    assert.equal(review.hasMultipleOutcomes, false, name);
    return review;
  });

  assert.deepEqual(reviews[0], reviews[1]);
  assert.deepEqual(reviews[1], reviews[2]);
});

test("isolates changing one copy's operation across repeated record forms", () => {
  const facts = makeFacts({
    operation: "load",
    setting: "one-time",
    isNewItem: false,
  });
  const exactLoad = makeRecord({
    setting: "one-time",
    operations: ["load"],
    approvedVersion: CURRENT,
  });

  for (const { name, records } of buildCopyVariants(exactLoad, 3)) {
    const modified = [...records];
    modified[1] = { ...cloneRecord(modified[1]), operations: ["unload"] };

    const review = assertMatchesOracle(facts, modified);
    assert.deepEqual(review.byOutcome.allowed, [0, 2], name);
    assert.deepEqual(review.byOutcome["approval-required"], [1], name);
    assert.deepEqual(review.essentialPositions, [1], name);
    assert.deepEqual(review.redundantPositions, [0, 2], name);
    assert.equal(review.evaluations[1].soleWitnessForOutcome, true, name);
    assert.equal(review.evaluations[1].matchesNoEvidence, true, name);

    const noEvidenceGroup = review.outcomeGroups.find(
      (g) => g.outcome === "approval-required",
    );
    assert.ok(noEvidenceGroup, name);
    assert.equal(noEvidenceGroup.soleWitnessPosition, 1, name);
    assert.equal(noEvidenceGroup.matchesNoEvidence, true, name);

    const noEvidenceReasonGroup = review.reasonGroups.find(
      (g) => g.outcome === "approval-required",
    );
    assert.ok(noEvidenceReasonGroup, name);
    assert.equal(noEvidenceReasonGroup.matchesNoEvidence, true, name);
    assert.equal(noEvidenceReasonGroup.soleWitnessPosition, 1, name);
  }
});

test("mutating an independent or serialized copy leaves the original record untouched", () => {
  const facts = makeFacts({
    operation: "load",
    setting: "never-ask",
    isNewItem: false,
  });
  const original = {
    valid: true,
    scope: "belt",
    scopeId: BELT_SCOPE_ID,
    setting: "never-ask",
    operations: ["load"],
    observedVersions: [{ itemId: ITEM, version: CURRENT }],
  };
  const equalCopy = structuredClone(original);
  const serializedCopy = JSON.parse(JSON.stringify(original));

  equalCopy.operations[0] = "search";
  serializedCopy.observedVersions[0].version = PREVIOUS;

  const review = assertMatchesOracle(facts, [
    original,
    equalCopy,
    serializedCopy,
  ]);
  assert.deepEqual(original.operations, ["load"]);
  assert.equal(original.observedVersions[0].version, CURRENT);
  assert.deepEqual(review.byOutcome.allowed, [0]);
  assert.deepEqual(review.byOutcome["approval-required"], [1]);
  assert.deepEqual(review.byOutcome["soft-warning"], [2]);
  assert.deepEqual(review.essentialPositions, [0, 1, 2]);
  assert.deepEqual(review.redundantPositions, []);
  assert.equal(review.hasMultipleOutcomes, true);
});

test("tracks disappearance of the last soft-warning witness when observed version changes", () => {
  const facts = makeFacts({
    operation: "load",
    setting: "never-ask",
    isNewItem: false,
  });
  const warningRecord = makeRecord({
    setting: "never-ask",
    operations: ["load"],
    itemId: undefined,
    approvedVersion: undefined,
    observedVersions: [{ itemId: ITEM, version: PREVIOUS }],
  });

  // Step 1: two identical warning witnesses are redundant.
  const twoWarnings = buildCopyVariants(warningRecord, 2)[1].records;
  const firstReview = assertMatchesOracle(facts, twoWarnings);
  assert.deepEqual(firstReview.byOutcome["soft-warning"], [0, 1]);
  assert.deepEqual(firstReview.essentialPositions, []);
  assert.deepEqual(firstReview.redundantPositions, [0, 1]);
  assert.equal(firstReview.outcomeGroups[0].soleWitnessPosition, null);

  // Step 2: update one copy to the current version; the remaining copy becomes sole warning witness.
  const oneWarning = [
    cloneRecord(twoWarnings[0]),
    {
      ...cloneRecord(twoWarnings[1]),
      observedVersions: [{ itemId: ITEM, version: CURRENT }],
    },
  ];
  const secondReview = assertMatchesOracle(facts, oneWarning);
  assert.deepEqual(secondReview.byOutcome["soft-warning"], [0]);
  assert.deepEqual(secondReview.byOutcome.allowed, [1]);
  assert.deepEqual(secondReview.essentialPositions, [0, 1]);
  assert.deepEqual(secondReview.redundantPositions, []);
  const warningGroup = secondReview.outcomeGroups.find(
    (g) => g.outcome === "soft-warning",
  );
  assert.ok(warningGroup);
  assert.equal(warningGroup.soleWitnessPosition, 0);
  assert.equal(warningGroup.matchesNoEvidence, false);

  // Step 3: update the last warning witness; the soft-warning group disappears completely.
  const noWarning = [
    {
      ...cloneRecord(oneWarning[0]),
      observedVersions: [{ itemId: ITEM, version: CURRENT }],
    },
    oneWarning[1],
  ];
  const thirdReview = assertMatchesOracle(facts, noWarning);
  assert.deepEqual(thirdReview.byOutcome["soft-warning"], []);
  assert.deepEqual(thirdReview.byOutcome.allowed, [0, 1]);
  assert.equal(
    thirdReview.outcomeGroups.some((g) => g.outcome === "soft-warning"),
    false,
  );
  assert.equal(
    thirdReview.reasonGroups.some((g) => g.outcome === "soft-warning"),
    false,
  );
  assert.deepEqual(thirdReview.essentialPositions, []);
  assert.deepEqual(thirdReview.redundantPositions, [0, 1]);
  assert.equal(thirdReview.hasMultipleOutcomes, false);
});

test("covers all four operations with exact versions, updates, and repeated copies", () => {
  for (const operation of OPERATIONS) {
    const isVersioned = operation === "download" || operation === "load";
    const factsExact = makeFacts({
      operation,
      setting: "one-time",
      currentVersion: CURRENT,
      isNewItem: false,
      ...(operation === "search" ? {} : { scan: "passed" }),
    });
    const exactRecord = makeRecord({
      setting: "one-time",
      operations: [operation],
      itemId: operation === "search" ? undefined : ITEM,
      approvedVersion: isVersioned ? CURRENT : undefined,
    });

    for (const { name, records } of buildCopyVariants(exactRecord, 2)) {
      const review = assertMatchesOracle(factsExact, records);
      assert.deepEqual(
        review.byOutcome.allowed,
        [0, 1],
        `${operation} ${name}`,
      );
      assert.deepEqual(review.essentialPositions, [], `${operation} ${name}`);
      assert.deepEqual(
        review.redundantPositions,
        [0, 1],
        `${operation} ${name}`,
      );
    }

    // Update record (previous version) behaves differently for versioned vs non-versioned operations.
    const olderRecord = makeRecord({
      setting: "one-time",
      operations: [operation],
      itemId: operation === "search" ? undefined : ITEM,
      approvedVersion: isVersioned ? PREVIOUS : undefined,
    });
    const oneTimeUpdate = assertMatchesOracle(factsExact, [
      cloneRecord(exactRecord),
      cloneRecord(olderRecord),
    ]);
    if (isVersioned) {
      assert.deepEqual(oneTimeUpdate.byOutcome.allowed, [0], operation);
      assert.deepEqual(
        oneTimeUpdate.byOutcome["approval-required"],
        [1],
        operation,
      );
      assert.deepEqual(oneTimeUpdate.essentialPositions, [0, 1], operation);
    } else {
      assert.deepEqual(oneTimeUpdate.byOutcome.allowed, [0, 1], operation);
      assert.deepEqual(oneTimeUpdate.redundantPositions, [0, 1], operation);
    }

    // Under one-time-plus-updates, versioned updates produce a sole soft-warning witness.
    const factsUpdates = makeFacts({
      operation,
      setting: "one-time-plus-updates",
      currentVersion: CURRENT,
      isNewItem: false,
      ...(operation === "search" ? {} : { scan: "passed" }),
    });
    const updatesReview = assertMatchesOracle(factsUpdates, [
      makeRecord({
        setting: "one-time-plus-updates",
        operations: [operation],
        itemId: operation === "search" ? undefined : ITEM,
        approvedVersion: isVersioned ? CURRENT : undefined,
      }),
      makeRecord({
        setting: "one-time-plus-updates",
        operations: [operation],
        itemId: operation === "search" ? undefined : ITEM,
        approvedVersion: isVersioned ? PREVIOUS : undefined,
      }),
    ]);
    if (isVersioned) {
      assert.deepEqual(updatesReview.byOutcome.allowed, [0], operation);
      assert.deepEqual(updatesReview.byOutcome["soft-warning"], [1], operation);
      assert.deepEqual(updatesReview.essentialPositions, [0, 1], operation);
    } else {
      assert.deepEqual(updatesReview.byOutcome.allowed, [0, 1], operation);
      assert.deepEqual(updatesReview.redundantPositions, [0, 1], operation);
    }
  }
});

test("enforces new-member rules and the limited download implication of never ask", () => {
  // Limited download implication: load implies download under never-ask, not unload or search.
  const neverAskLoadOnly = makeRecord({
    setting: "never-ask",
    operations: ["load"],
    itemId: undefined,
    approvedVersion: undefined,
    observedVersions: [{ itemId: ITEM, version: CURRENT }],
  });

  const downloadFacts = makeFacts({
    operation: "download",
    setting: "never-ask",
    isNewItem: false,
  });
  for (const { name, records } of buildCopyVariants(neverAskLoadOnly, 2)) {
    const review = assertMatchesOracle(downloadFacts, records);
    assert.deepEqual(review.byOutcome.allowed, [0, 1], name);
    assert.deepEqual(review.redundantPositions, [0, 1], name);
  }

  // Changing one copy from load to unload removes the download implication for that copy only.
  const splitDownload = [
    cloneRecord(neverAskLoadOnly),
    { ...cloneRecord(neverAskLoadOnly), operations: ["unload"] },
  ];
  const splitReview = assertMatchesOracle(downloadFacts, splitDownload);
  assert.deepEqual(splitReview.byOutcome.allowed, [0]);
  assert.deepEqual(splitReview.byOutcome["approval-required"], [1]);
  assert.deepEqual(splitReview.essentialPositions, [0, 1]);

  // Download implication does not extend to unload or search.
  for (const op of ["unload", "search"]) {
    const review = assertMatchesOracle(
      makeFacts({ operation: op, setting: "never-ask" }),
      [neverAskLoadOnly, cloneRecord(neverAskLoadOnly)],
    );
    assert.deepEqual(review.byOutcome["approval-required"], [0, 1], op);
    assert.equal(review.outcomeGroups[0].matchesNoEvidence, true, op);
  }

  // Download implication does not apply under one-time or one-time-plus-updates.
  for (const setting of ["one-time", "one-time-plus-updates"]) {
    const loadOnly = makeRecord({
      setting,
      operations: ["load"],
      approvedVersion: CURRENT,
    });
    const review = assertMatchesOracle(
      makeFacts({ operation: "download", setting }),
      [loadOnly, cloneRecord(loadOnly)],
    );
    assert.deepEqual(review.byOutcome["approval-required"], [0, 1], setting);
    assert.equal(review.outcomeGroups[0].matchesNoEvidence, true, setting);
  }

  // Disabled scan requires explicit download operation and exact version even under never-ask.
  const disabledDownloadFacts = makeFacts({
    operation: "download",
    setting: "never-ask",
    scan: "disabled",
  });
  const impliedOnly = makeRecord({
    setting: "never-ask",
    operations: ["load"],
    itemId: ITEM,
    approvedVersion: CURRENT,
  });
  const explicitDownload = makeRecord({
    setting: "never-ask",
    operations: ["download"],
    itemId: ITEM,
    approvedVersion: CURRENT,
  });
  const disabledReview = assertMatchesOracle(disabledDownloadFacts, [
    impliedOnly,
    cloneRecord(impliedOnly),
    explicitDownload,
  ]);
  assert.deepEqual(disabledReview.byOutcome["approval-required"], [0, 1]);
  assert.deepEqual(disabledReview.byOutcome.allowed, [2]);
  assert.deepEqual(disabledReview.essentialPositions, [2]);
  assert.deepEqual(disabledReview.redundantPositions, [0, 1]);

  // New member: allowed by scope grant under never-ask, requires explicit approval under one-time-plus-updates.
  const newMemberNeverAsk = assertMatchesOracle(
    makeFacts({ operation: "load", setting: "never-ask", isNewItem: true }),
    [
      makeRecord({
        setting: "never-ask",
        operations: ["load"],
        itemId: undefined,
        approvedVersion: undefined,
      }),
      makeRecord({
        setting: "never-ask",
        operations: ["load"],
        itemId: OTHER_ITEM,
        approvedVersion: PREVIOUS,
      }),
    ],
  );
  assert.deepEqual(newMemberNeverAsk.byOutcome.allowed, [0, 1]);
  assert.deepEqual(newMemberNeverAsk.redundantPositions, [0, 1]);

  const newMemberUpdates = assertMatchesOracle(
    makeFacts({
      operation: "load",
      setting: "one-time-plus-updates",
      isNewItem: true,
    }),
    [
      makeRecord({
        setting: "one-time-plus-updates",
        operations: ["load"],
        itemId: undefined,
        approvedVersion: undefined,
      }),
      makeRecord({
        setting: "one-time-plus-updates",
        operations: ["load"],
        itemId: ITEM,
        approvedVersion: CURRENT,
      }),
    ],
  );
  assert.deepEqual(newMemberUpdates.byOutcome["approval-required"], [0]);
  assert.deepEqual(newMemberUpdates.byOutcome.allowed, [1]);
  assert.deepEqual(newMemberUpdates.essentialPositions, [0, 1]);
});

test("keeps missing, ambiguous, and failed-scan facts unresolved despite repeated records", () => {
  const validRecord = makeRecord({
    setting: "one-time-plus-updates",
    operations: ["load"],
    approvedVersion: CURRENT,
  });
  const copies = buildCopyVariants(validRecord, 2)[1].records;

  const cases = [
    {
      label: "blank scopeId",
      facts: makeFacts({ scopeId: "   " }),
      expected: "unverified",
    },
    {
      label: "missing currentVersion",
      facts: makeFacts({ currentVersion: "" }),
      expected: "unverified",
    },
    {
      label: "ambiguous scan",
      facts: makeFacts({ scan: "ambiguous" }),
      expected: "unverified",
    },
    {
      label: "missing scan on load",
      facts: makeFacts({ operation: "load", scan: "missing" }),
      expected: "unverified",
    },
    {
      label: "failed scan",
      facts: makeFacts({ scan: "failed" }),
      expected: "paused",
    },
    {
      label: "never-ask on individual skill",
      facts: makeFacts({
        scope: "skill",
        scopeId: ITEM,
        setting: "never-ask",
      }),
      expected: "unverified",
    },
  ];

  for (const { label, facts, expected } of cases) {
    const review = assertMatchesOracle(facts, copies);
    assert.deepEqual(review.byOutcome[expected], [0, 1], label);
    assert.deepEqual(review.byOutcome.allowed, [], label);
    assert.deepEqual(review.essentialPositions, [], label);
    assert.deepEqual(review.redundantPositions, [0, 1], label);
  }

  // Sparse missing slot stays unverified and distinct from repeated valid copies.
  const sparse = new Array(3);
  sparse[0] = validRecord;
  sparse[2] = cloneRecord(validRecord);
  const sparseReview = assertMatchesOracle(makeFacts(), sparse);
  assert.deepEqual(sparseReview.byOutcome.allowed, [0, 2]);
  assert.deepEqual(sparseReview.byOutcome.unverified, [1]);
  assert.deepEqual(sparseReview.essentialPositions, [1]);
  assert.deepEqual(sparseReview.redundantPositions, [0, 2]);
  assert.equal(sparseReview.evaluations[1].present, false);
});

test("keeps duplicate records distinct from duplicate observations inside one record", () => {
  const facts = makeFacts({
    operation: "load",
    setting: "never-ask",
    isNewItem: false,
  });

  // Repeated copies each with one observation are allowed and redundant.
  const singleObservation = makeRecord({
    setting: "never-ask",
    operations: ["load"],
    itemId: undefined,
    approvedVersion: undefined,
    observedVersions: [{ itemId: ITEM, version: CURRENT }],
  });
  const duplicateRecordsReview = assertMatchesOracle(
    facts,
    buildCopyVariants(singleObservation, 3)[2].records,
  );
  assert.deepEqual(duplicateRecordsReview.byOutcome.allowed, [0, 1, 2]);
  assert.deepEqual(duplicateRecordsReview.byOutcome.unverified, []);

  // Even identical duplicate observations inside one record remain ambiguous/unverified.
  const identicalDuplicateObservations = makeRecord({
    setting: "never-ask",
    operations: ["load"],
    itemId: undefined,
    approvedVersion: undefined,
    observedVersions: [
      { itemId: ITEM, version: CURRENT },
      { itemId: ITEM, version: CURRENT },
    ],
  });
  const conflictingDuplicateObservations = makeRecord({
    setting: "never-ask",
    operations: ["load"],
    itemId: undefined,
    approvedVersion: undefined,
    observedVersions: [
      { itemId: ITEM, version: PREVIOUS },
      { itemId: ITEM, version: CURRENT },
    ],
  });
  const mixedReview = assertMatchesOracle(facts, [
    singleObservation,
    cloneRecord(singleObservation),
    identicalDuplicateObservations,
    conflictingDuplicateObservations,
  ]);
  assert.deepEqual(mixedReview.byOutcome.allowed, [0, 1]);
  assert.deepEqual(mixedReview.byOutcome.unverified, [2, 3]);
  assert.deepEqual(mixedReview.essentialPositions, []);
  assert.deepEqual(mixedReview.redundantPositions, [0, 1, 2, 3]);
  assert.equal(mixedReview.hasMultipleOutcomes, true);

  // Repairing one duplicate observation to a different itemId resolves only that copy.
  const repairedCopy = {
    ...cloneRecord(identicalDuplicateObservations),
    observedVersions: [
      { itemId: ITEM, version: CURRENT },
      { itemId: OTHER_ITEM, version: NEXT },
    ],
  };
  const repairedReview = assertMatchesOracle(facts, [
    identicalDuplicateObservations,
    repairedCopy,
  ]);
  assert.deepEqual(repairedReview.byOutcome.unverified, [0]);
  assert.deepEqual(repairedReview.byOutcome.allowed, [1]);
  assert.deepEqual(repairedReview.essentialPositions, [0, 1]);
  assert.deepEqual(repairedReview.redundantPositions, []);
});
