import test from "node:test";
import assert from "node:assert/strict";
import { explainApprovalIncompleteStepReport } from "../packages/core/src/approval-incomplete-step-report.ts";
import { explainApprovalOperationGaps } from "../packages/core/src/approval-operation-gaps.ts";

const itemId = "skill:writer";
const allOperations = ["search", "download", "load", "unload"];
const baseEvidence = {
  valid: true,
  scope: "belt",
  scopeId: "belt:alpha",
  setting: "one-time-plus-updates",
  operations: allOperations,
  itemId,
  approvedVersion: "v1",
};

function makeUnversionedSearchFacts(overrides = {}) {
  return {
    scope: "belt",
    scopeId: "belt:alpha",
    setting: "one-time-plus-updates",
    operation: "search",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId: "belt:alpha",
      setting: "one-time-plus-updates",
      operations: allOperations,
    },
    ...overrides,
  };
}

function makeVersionedFacts(operation, overrides = {}) {
  return {
    scope: "belt",
    scopeId: "belt:alpha",
    setting: "one-time-plus-updates",
    operation,
    itemId,
    currentVersion: "v1",
    isNewItem: false,
    scan: "passed",
    evidence: { ...baseEvidence },
    ...overrides,
  };
}

function makeInitialBrokenSteps() {
  const steps = new Array(5);
  steps[0] = {
    operation: "search",
    facts: makeUnversionedSearchFacts(),
  };
  // Position 1 is explicitly omitted (undefined).
  steps[1] = undefined;
  // Position 2 has a mismatched operation between step and supplied facts.
  steps[2] = {
    operation: "load",
    facts: makeVersionedFacts("download"),
  };
  // Position 3 is intentionally left as a sparse array hole.
  steps[4] = {
    operation: "unload",
    facts: makeVersionedFacts("unload"),
  };
  return steps;
}

function repairForPosition(position) {
  if (position === 1) {
    // Structurally valid, but still identifies the wrong item.
    return {
      operation: "download",
      facts: makeVersionedFacts("download", { itemId: "skill:other" }),
    };
  }
  if (position === 2) {
    // Structurally valid updated version, initially missing load approval evidence.
    return {
      operation: "load",
      facts: makeVersionedFacts("load", {
        currentVersion: "v2",
        evidence: {
          ...baseEvidence,
          operations: ["search", "download", "unload"],
        },
      }),
    };
  }
  // Position 3: later repeated download of the approved version.
  return {
    operation: "download",
    facts: makeVersionedFacts("download", { currentVersion: "v1" }),
  };
}

function deepFreeze(value) {
  if (value === null || typeof value !== "object") return value;
  for (const key of Object.keys(value)) {
    deepFreeze(value[key]);
  }
  return Object.freeze(value);
}

function snapshotReport(report) {
  return {
    itemId: report.itemId,
    invalidPositions: [...report.invalidPositions],
    unresolved: report.unresolved,
    firstUnresolvedStep: report.gaps ? report.gaps.firstUnresolvedStep : null,
    steps: report.gaps
      ? report.gaps.steps.map(
          ({
            index,
            operation,
            outcome,
            status,
            requiresHumanApproval,
            reason,
          }) => ({
            index,
            operation,
            outcome,
            status,
            requiresHumanApproval,
            reason,
          }),
        )
      : null,
  };
}

function permutations(values) {
  if (values.length <= 1) return [values];
  const result = [];
  for (let i = 0; i < values.length; i += 1) {
    const rest = [...values.slice(0, i), ...values.slice(i + 1)];
    for (const tail of permutations(rest)) {
      result.push([values[i], ...tail]);
    }
  }
  return result;
}

test("all repair orders keep original invalid positions and return no partial gaps until the final structural repair", async (t) => {
  const brokenPositions = [1, 2, 3];

  for (const order of permutations(brokenPositions)) {
    await t.test(`repair order [${order.join(", ")}]`, () => {
      const steps = makeInitialBrokenSteps();
      const recorded = [];

      const initialReport = deepFreeze(
        explainApprovalIncompleteStepReport({ itemId, steps }),
      );
      assert.deepEqual(initialReport.invalidPositions, [1, 2, 3]);
      assert.equal(initialReport.unresolved, true);
      assert.equal(initialReport.gaps, null);
      recorded.push({
        report: initialReport,
        snapshot: snapshotReport(initialReport),
      });

      const remaining = new Set(brokenPositions);
      for (let i = 0; i < order.length; i += 1) {
        const position = order[i];
        steps[position] = repairForPosition(position);
        remaining.delete(position);

        const report = deepFreeze(
          explainApprovalIncompleteStepReport({ itemId, steps }),
        );
        const expectedInvalid = [...remaining].sort((a, b) => a - b);

        assert.deepEqual(report.invalidPositions, expectedInvalid);
        assert.equal(report.unresolved, true);

        if (expectedInvalid.length > 0) {
          assert.equal(report.gaps, null);
        } else {
          const directGaps = explainApprovalOperationGaps({ itemId, steps });
          assert.deepEqual(report.gaps, directGaps);
          assert.equal(report.gaps.firstUnresolvedStep, 1);
          assert.deepEqual(
            report.gaps.steps.map(({ operation, outcome, status }) => [
              operation,
              outcome,
              status,
            ]),
            [
              ["search", "allowed", "completed"],
              ["download", "unverified", "unresolved"],
              ["load", "approval-required", "hypothetical"],
              ["download", "allowed", "hypothetical"],
              ["unload", "allowed", "hypothetical"],
            ],
          );
        }

        recorded.push({ report, snapshot: snapshotReport(report) });
      }

      // Verify every earlier frozen report stayed unchanged after later repairs.
      for (const { report, snapshot } of recorded) {
        assert.equal(Object.isFrozen(report), true);
        assert.equal(Object.isFrozen(report.invalidPositions), true);
        assert.deepEqual(snapshotReport(report), snapshot);
      }
    });
  }
});

test("correcting evidence after structural repair shifts hypothetical rows while keeping earlier frozen reports intact", () => {
  const steps = makeInitialBrokenSteps();
  const brokenReport = deepFreeze(
    explainApprovalIncompleteStepReport({ itemId, steps }),
  );
  const brokenSnapshot = snapshotReport(brokenReport);

  // Finish all structural repairs; step 1 still names the wrong item and step 2 lacks load evidence.
  steps[1] = repairForPosition(1);
  steps[2] = repairForPosition(2);
  steps[3] = repairForPosition(3);

  const stageAReport = deepFreeze(
    explainApprovalIncompleteStepReport({ itemId, steps }),
  );
  const stageAGaps = explainApprovalOperationGaps({ itemId, steps });
  assert.deepEqual(stageAReport.invalidPositions, []);
  assert.equal(stageAReport.unresolved, true);
  assert.deepEqual(stageAReport.gaps, stageAGaps);
  assert.equal(stageAReport.gaps.firstUnresolvedStep, 1);
  assert.match(stageAReport.gaps.steps[1].reason, /different item/i);
  assert.deepEqual(
    stageAReport.gaps.steps.map(({ operation, outcome, status }) => [
      operation,
      outcome,
      status,
    ]),
    [
      ["search", "allowed", "completed"],
      ["download", "unverified", "unresolved"],
      ["load", "approval-required", "hypothetical"],
      ["download", "allowed", "hypothetical"],
      ["unload", "allowed", "hypothetical"],
    ],
  );
  const stageASnapshot = snapshotReport(stageAReport);

  // Stage B: fix the wrong item on step 1; step 2 becomes the unresolved step,
  // leaving the repeated download and unload hypothetical.
  steps[1] = {
    operation: "download",
    facts: makeVersionedFacts("download", { itemId }),
  };

  const stageBReport = deepFreeze(
    explainApprovalIncompleteStepReport({ itemId, steps }),
  );
  const stageBGaps = explainApprovalOperationGaps({ itemId, steps });
  assert.deepEqual(stageBReport.invalidPositions, []);
  assert.equal(stageBReport.unresolved, true);
  assert.deepEqual(stageBReport.gaps, stageBGaps);
  assert.equal(stageBReport.gaps.firstUnresolvedStep, 2);
  assert.deepEqual(
    stageBReport.gaps.steps.map(({ operation, outcome, status }) => [
      operation,
      outcome,
      status,
    ]),
    [
      ["search", "allowed", "completed"],
      ["download", "allowed", "completed"],
      ["load", "approval-required", "unresolved"],
      ["download", "allowed", "hypothetical"],
      ["unload", "allowed", "hypothetical"],
    ],
  );
  const stageBSnapshot = snapshotReport(stageBReport);

  // Stage C: supply load approval evidence for step 2; the updated version yields a
  // soft warning and the later repeated download and unload are no longer hypothetical.
  steps[2] = {
    operation: "load",
    facts: makeVersionedFacts("load", {
      currentVersion: "v2",
      evidence: { ...baseEvidence },
    }),
  };

  const stageCReport = deepFreeze(
    explainApprovalIncompleteStepReport({ itemId, steps }),
  );
  const stageCGaps = explainApprovalOperationGaps({ itemId, steps });
  assert.deepEqual(stageCReport.invalidPositions, []);
  assert.equal(stageCReport.unresolved, false);
  assert.deepEqual(stageCReport.gaps, stageCGaps);
  assert.equal(stageCReport.gaps.firstUnresolvedStep, null);
  assert.match(stageCReport.gaps.steps[2].reason, /changed/i);
  assert.deepEqual(
    stageCReport.gaps.steps.map(({ operation, outcome, status }) => [
      operation,
      outcome,
      status,
    ]),
    [
      ["search", "allowed", "completed"],
      ["download", "allowed", "completed"],
      ["load", "soft-warning", "completed"],
      ["download", "allowed", "completed"],
      ["unload", "allowed", "completed"],
    ],
  );

  // Mutate caller-owned input objects afterward and confirm every frozen report and reason is intact.
  steps[0].facts.evidence.operations.length = 0;
  steps[1].facts.itemId = "skill:mutated";
  steps[2].facts.currentVersion = "v999";

  assert.deepEqual(snapshotReport(brokenReport), brokenSnapshot);
  assert.deepEqual(snapshotReport(stageAReport), stageASnapshot);
  assert.deepEqual(snapshotReport(stageBReport), stageBSnapshot);
  assert.equal(
    stageAReport.gaps.steps[1].reason,
    stageASnapshot.steps[1].reason,
  );
  assert.equal(
    stageBReport.gaps.steps[2].reason,
    stageBSnapshot.steps[2].reason,
  );
  assert.equal(stageCReport.gaps.steps[2].outcome, "soft-warning");
  assert.equal(
    stageCReport.gaps.steps[2].reason,
    "The approved item changed; updates remain covered with a soft warning.",
  );
});
