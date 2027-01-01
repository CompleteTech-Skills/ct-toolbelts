import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { reviewApprovalOperationRecordCoverage } from "../packages/core/src/approval-operation-record-coverage.ts";

const ITEM = "github.com/example-org/skills/example";
const OTHER_ITEM = "github.com/example-org/skills/other";
const CURRENT = "a".repeat(40);
const PREVIOUS = "b".repeat(40);
const ALL_OPERATIONS = ["search", "download", "load", "unload"];

function freeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

function makeFacts(operation, overrides = {}) {
  if (operation === "search") {
    return freeze({
      operation: "search",
      scope: "belt",
      scopeId: "belt:example",
      setting: "one-time-plus-updates",
      ...overrides,
    });
  }
  return freeze({
    operation,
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

function makeSteps(overridesByOp = {}) {
  return freeze(
    ALL_OPERATIONS.map((operation) => ({
      operation,
      facts: makeFacts(operation, overridesByOp[operation] ?? {}),
    })),
  );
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

function evaluateIndividual(stepFacts, records, position) {
  const noEvidence = decideApproval(stepFacts);
  if (!Object.hasOwn(records, position)) {
    return {
      noEvidence,
      decision: {
        outcome: "unverified",
        reason: "The evidence record slot is missing.",
        requiresHumanApproval: true,
      },
      matchesNoEvidenceOutcome: noEvidence.outcome === "unverified",
      matchesFullNoEvidence:
        noEvidence.outcome === "unverified" &&
        noEvidence.reason === "The evidence record slot is missing." &&
        noEvidence.requiresHumanApproval === true,
    };
  }
  const record = records[position];
  const decision = decideApproval({
    ...stepFacts,
    ...(record !== undefined ? { evidence: record } : {}),
  });
  return {
    noEvidence,
    decision,
    matchesNoEvidenceOutcome: decision.outcome === noEvidence.outcome,
    matchesFullNoEvidence:
      decision.outcome === noEvidence.outcome &&
      decision.reason === noEvidence.reason &&
      decision.requiresHumanApproval === noEvidence.requiresHumanApproval,
  };
}

function assertPatternViewsMatchEvaluations(report, steps, records, pattern) {
  assert.equal(report.informationalOnly, true);
  assert.equal(report.grantsPermission, false);
  assert.equal(report.selectsWinningSetting, false);
  assert.equal(report.combinesRecords, false);

  for (const row of pattern.perOperation) {
    const step = steps.find(
      (candidate) => candidate.operation === row.operation,
    );
    const reportedStep = report.steps.find(
      (candidate) => candidate.operation === row.operation,
    );
    assert.ok(step, `missing input step for ${row.operation}`);
    assert.ok(reportedStep, `missing reported step for ${row.operation}`);

    const expectedFiltered = [];
    const expectedBaseline = [];
    for (let position = 0; position < records.length; position += 1) {
      const individual = evaluateIndividual(step.facts, records, position);
      if (individual.matchesNoEvidenceOutcome) {
        expectedBaseline.push(position);
        if (individual.decision.outcome === row.expectedOutcome) {
          expectedFiltered.push(position);
        }
      }
    }

    assert.deepEqual(
      reportedStep.indistinguishableFromNoEvidence,
      expectedBaseline,
      `step baseline mismatch for ${row.operation}`,
    );
    assert.deepEqual(
      row.indistinguishableFromNoEvidencePositions,
      expectedFiltered,
      `perOperation indistinguishable positions mismatch for ${row.operation} (${row.expectedOutcome})`,
    );
    assert.deepEqual(
      pattern.perOperationIndistinguishablePositions[row.operation],
      expectedFiltered,
      `keyed indistinguishable positions mismatch for ${row.operation} (${row.expectedOutcome})`,
    );
    assert.deepEqual(
      pattern.perOperationIndistinguishablePositions[row.operation],
      row.indistinguishableFromNoEvidencePositions,
    );
  }
}

test("derives both indistinguishable views from filtered positions for search, download, load and unload", () => {
  const steps = makeSteps({
    search: { setting: "one-time" },
    download: { setting: "one-time" },
    load: { setting: "one-time" },
    unload: { setting: "one-time" },
  });

  // 0: allowed for all four operations (differs from no-evidence approval-required)
  // 1: undefined (matches no-evidence approval-required)
  // 2: sparse missing slot (unverified, does NOT match no-evidence approval-required)
  // 3: wrong itemId (approval-required, matches no-evidence outcome)
  // 4: wrong version (approval-required under one-time, matches no-evidence outcome)
  const records = [
    makeRecord({
      setting: "one-time",
      operations: ["search", "download", "load", "unload"],
    }),
    undefined,
    ,
    makeRecord({
      setting: "one-time",
      itemId: OTHER_ITEM,
      operations: ["search", "download", "load", "unload"],
    }),
    makeRecord({
      setting: "one-time",
      approvedVersion: PREVIOUS,
      operations: ["search", "download", "load", "unload"],
    }),
  ];

  const report = reviewApprovalOperationRecordCoverage({
    itemId: ITEM,
    steps,
    records,
    patterns: [
      {
        label: "all-allowed",
        outcomes: {
          search: "allowed",
          download: "allowed",
          load: "allowed",
          unload: "allowed",
        },
      },
      {
        label: "all-approval-required",
        outcomes: {
          search: "approval-required",
          download: "approval-required",
          load: "approval-required",
          unload: "approval-required",
        },
      },
    ],
  });

  const [allowedPattern, requiredPattern] = report.patterns;
  assertPatternViewsMatchEvaluations(report, steps, records, allowedPattern);
  assertPatternViewsMatchEvaluations(report, steps, records, requiredPattern);

  // Opposite-outcome patterns share the same step baseline but filter differently.
  for (const op of ALL_OPERATIONS) {
    const allowedRow = allowedPattern.perOperation.find(
      (entry) => entry.operation === op,
    );
    const requiredRow = requiredPattern.perOperation.find(
      (entry) => entry.operation === op,
    );
    assert.deepEqual(allowedRow.indistinguishableFromNoEvidencePositions, []);
    assert.deepEqual(
      allowedPattern.perOperationIndistinguishablePositions[op],
      [],
    );
    const step = steps.find((candidate) => candidate.operation === op);
    const expectedAllowedPositions = [];
    for (let position = 0; position < records.length; position += 1) {
      if (
        evaluateIndividual(step.facts, records, position).decision.outcome ===
        "allowed"
      ) {
        expectedAllowedPositions.push(position);
      }
    }
    assert.deepEqual(allowedRow.matchingPositions, expectedAllowedPositions);

    assert.equal(requiredRow.expectedMatchesNoEvidence, true);
    assert.equal(allowedRow.expectedMatchesNoEvidence, false);
    assert.deepEqual(
      requiredRow.indistinguishableFromNoEvidencePositions,
      requiredPattern.perOperationIndistinguishablePositions[op],
    );
  }
});

test("keeps outcome equality separate from full decision equality on changed version and mismatched identity", () => {
  const steps = makeSteps({
    load: { setting: "one-time" },
  });
  const records = freeze([
    undefined,
    makeRecord({
      setting: "one-time",
      itemId: OTHER_ITEM,
      operations: ["load"],
    }),
    makeRecord({
      setting: "one-time",
      approvedVersion: PREVIOUS,
      operations: ["load"],
    }),
    makeRecord({
      setting: "one-time",
      operations: ["load"],
    }),
  ]);

  const report = reviewApprovalOperationRecordCoverage({
    itemId: ITEM,
    steps,
    records,
    patterns: [
      { label: "load-allowed", outcomes: { load: "allowed" } },
      {
        label: "load-approval-required",
        outcomes: { load: "approval-required" },
      },
    ],
  });

  const loadStep = report.steps.find((entry) => entry.operation === "load");
  assert.equal(loadStep.noEvidence.outcome, "approval-required");

  // Index 1 (mismatched identity) matches the full no-evidence decision,
  // while index 2 (changed version) shares only the outcome and differs in reason.
  const noEvidenceEval = evaluateIndividual(steps[2].facts, records, 0);
  const mismatchEval = evaluateIndividual(steps[2].facts, records, 1);
  const versionEval = evaluateIndividual(steps[2].facts, records, 2);
  assert.equal(mismatchEval.decision.outcome, noEvidenceEval.decision.outcome);
  assert.equal(mismatchEval.matchesFullNoEvidence, true);
  assert.equal(versionEval.decision.outcome, noEvidenceEval.decision.outcome);
  assert.notEqual(versionEval.decision.reason, noEvidenceEval.decision.reason);
  assert.equal(versionEval.matchesFullNoEvidence, false);

  // Reason groups distinguish full decision equality from outcome equality.
  const matchingReasonGroup = loadStep.review.reasonGroups.find(
    (group) => group.reason === noEvidenceEval.decision.reason,
  );
  const versionReasonGroup = loadStep.review.reasonGroups.find(
    (group) => group.reason === versionEval.decision.reason,
  );
  assert.equal(matchingReasonGroup.matchesNoEvidence, true);
  assert.deepEqual(matchingReasonGroup.positions, [0, 1]);
  assert.equal(versionReasonGroup.matchesNoEvidenceOutcome, true);
  assert.equal(versionReasonGroup.matchesNoEvidenceReason, false);
  assert.equal(versionReasonGroup.matchesNoEvidence, false);
  assert.deepEqual(versionReasonGroup.positions, [2]);

  // Step retains unfiltered baseline; opposite patterns filter properly.
  assert.deepEqual(loadStep.indistinguishableFromNoEvidence, [0, 1, 2]);
  assert.deepEqual(
    report.patterns[0].perOperationIndistinguishablePositions.load,
    [],
  );
  assert.deepEqual(
    report.patterns[1].perOperationIndistinguishablePositions.load,
    [0, 1, 2],
  );
  assertPatternViewsMatchEvaluations(
    report,
    steps,
    records,
    report.patterns[0],
  );
  assertPatternViewsMatchEvaluations(
    report,
    steps,
    records,
    report.patterns[1],
  );
});

test("handles failed scan status, partial matches, and preserves original indexes", () => {
  const steps = makeSteps({
    load: { setting: "never-ask", scan: "failed" },
    unload: { setting: "one-time-plus-updates" },
  });
  const records = [
    makeRecord({
      setting: "never-ask",
      operations: ["load"],
    }),
    ,
    makeRecord({
      setting: "one-time-plus-updates",
      operations: ["unload"],
    }),
    makeRecord({
      setting: "one-time-plus-updates",
      operations: ["search", "download"],
    }),
  ];

  const report = reviewApprovalOperationRecordCoverage({
    itemId: ITEM,
    steps,
    records,
    patterns: [
      {
        label: "joint-allowed",
        outcomes: {
          search: "allowed",
          download: "allowed",
          load: "allowed",
          unload: "allowed",
        },
      },
      {
        label: "load-paused-unload-allowed",
        outcomes: {
          load: "paused",
          unload: "allowed",
        },
      },
    ],
  });

  const [jointAllowed, pausedLoad] = report.patterns;

  // Partial matches across separate records never become a joint match.
  assert.deepEqual(jointAllowed.matchingRecordPositions, []);
  assert.equal(jointAllowed.hasFullMatch, false);
  assert.deepEqual(jointAllowed.partialMatchPositions, [2, 3]);
  assert.deepEqual(
    jointAllowed.perOperationIndistinguishablePositions.load,
    [],
  );

  // Under a failed scan, load pauses even with a never-ask record (index 0).
  const loadStep = report.steps.find((entry) => entry.operation === "load");
  assert.equal(loadStep.noEvidence.outcome, "paused");
  assert.deepEqual(loadStep.indistinguishableFromNoEvidence, [0, 2, 3]);
  assert.deepEqual(
    pausedLoad.perOperationIndistinguishablePositions.load,
    [0, 2, 3],
  );
  assert.deepEqual(
    pausedLoad.perOperation.find((entry) => entry.operation === "load")
      .indistinguishableFromNoEvidencePositions,
    [0, 2, 3],
  );
  assert.deepEqual(pausedLoad.matchingRecordPositions, [2]);
  assert.deepEqual(pausedLoad.partialMatchPositions, [0, 3]);

  assertPatternViewsMatchEvaluations(report, steps, records, jointAllowed);
  assertPatternViewsMatchEvaluations(report, steps, records, pausedLoad);
});

test("returns immutable lists and objects for step baseline and pattern views", () => {
  const steps = makeSteps({
    load: { setting: "one-time" },
  });
  const records = freeze([
    makeRecord({ setting: "one-time", operations: ["load"] }),
    undefined,
  ]);
  const report = reviewApprovalOperationRecordCoverage({
    itemId: ITEM,
    steps,
    records,
    patterns: [
      { label: "allowed", outcomes: { load: "allowed" } },
      { label: "required", outcomes: { load: "approval-required" } },
    ],
  });

  assert.equal(Object.isFrozen(report), true);
  assert.equal(Object.isFrozen(report.steps), true);
  assert.equal(Object.isFrozen(report.patterns), true);

  for (const step of report.steps) {
    assert.equal(Object.isFrozen(step), true);
    assert.equal(Object.isFrozen(step.indistinguishableFromNoEvidence), true);
    assert.throws(() => {
      step.indistinguishableFromNoEvidence.push(99);
    }, TypeError);
  }

  for (const pattern of report.patterns) {
    assert.equal(Object.isFrozen(pattern), true);
    assert.equal(Object.isFrozen(pattern.matchingRecordPositions), true);
    assert.equal(Object.isFrozen(pattern.partialMatchPositions), true);
    assert.equal(
      Object.isFrozen(pattern.perOperationIndistinguishablePositions),
      true,
    );
    for (const row of pattern.perOperation) {
      assert.equal(Object.isFrozen(row), true);
      assert.equal(
        Object.isFrozen(row.indistinguishableFromNoEvidencePositions),
        true,
      );
      const keyed =
        pattern.perOperationIndistinguishablePositions[row.operation];
      assert.equal(Object.isFrozen(keyed), true);
      assert.throws(() => {
        keyed.push(99);
      }, TypeError);
      assert.throws(() => {
        row.indistinguishableFromNoEvidencePositions.push(99);
      }, TypeError);
    }
  }
});
