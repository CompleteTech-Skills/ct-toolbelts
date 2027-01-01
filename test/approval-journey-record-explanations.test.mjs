import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { explainApprovalOperationGaps } from "../packages/core/src/approval-operation-gaps.ts";
import { reviewApprovalOperationRecordCoverage } from "../packages/core/src/approval-operation-record-coverage.ts";

const ALL_OPERATIONS = Object.freeze(["search", "download", "load", "unload"]);
const SCOPE = "belt";
const SCOPE_ID = "belt:release-tools";
const UPDATED_MEMBER = "github.com/example-org/skills/site-check";
const NEW_MEMBER = "github.com/example-org/skills/link-audit";
const V1 = "1".repeat(40);
const V2 = "2".repeat(40);

function deepFreeze(value) {
  if (value === null || typeof value !== "object") {
    return value;
  }
  for (const key of Object.keys(value)) {
    deepFreeze(value[key]);
  }
  return Object.freeze(value);
}

function makeFacts(operation, overrides = {}) {
  if (operation === "search") {
    return deepFreeze({
      operation: "search",
      scope: SCOPE,
      scopeId: SCOPE_ID,
      setting: "one-time-plus-updates",
      ...overrides,
    });
  }
  return deepFreeze({
    operation,
    scope: SCOPE,
    scopeId: SCOPE_ID,
    setting: "one-time-plus-updates",
    itemId: UPDATED_MEMBER,
    currentVersion: V1,
    isNewItem: false,
    scan: "passed",
    ...overrides,
  });
}

function makeSteps(overridesByOperation = {}) {
  return deepFreeze(
    ALL_OPERATIONS.map((operation) => ({
      operation,
      facts: makeFacts(operation, overridesByOperation[operation] ?? {}),
    })),
  );
}

function makeRecord(overrides = {}) {
  return deepFreeze({
    valid: true,
    scope: SCOPE,
    scopeId: SCOPE_ID,
    setting: "one-time-plus-updates",
    operations: [...ALL_OPERATIONS],
    itemId: UPDATED_MEMBER,
    approvedVersion: V1,
    ...overrides,
  });
}

function independentFirstUnresolved(steps, record) {
  const decisions = steps.map((step) =>
    decideApproval({
      ...step.facts,
      ...(record !== undefined ? { evidence: record } : {}),
    }),
  );
  const firstUnresolved = decisions.findIndex(
    (decision) => decision.requiresHumanApproval,
  );
  return {
    decisions,
    firstUnresolvedStep: firstUnresolved === -1 ? null : firstUnresolved,
  };
}

function assertCoverageAndJourneyAgree(itemId, steps, records, patterns = []) {
  const coverage = reviewApprovalOperationRecordCoverage({
    itemId,
    steps,
    records,
    patterns,
  });

  assert.equal(Object.isFrozen(coverage), true);
  assert.equal(coverage.informationalOnly, true);
  assert.equal(coverage.grantsPermission, false);
  assert.equal(coverage.selectsWinningSetting, false);
  assert.equal(coverage.combinesRecords, false);
  assert.equal(coverage.itemId, itemId);
  assert.equal(coverage.recordCount, records.length);

  const journeys = [];
  for (let recordIndex = 0; recordIndex < records.length; recordIndex += 1) {
    const record = records[recordIndex];
    const independent = independentFirstUnresolved(steps, record);
    const journeySteps = deepFreeze(
      steps.map((step) => ({
        operation: step.operation,
        facts: {
          ...step.facts,
          ...(record !== undefined ? { evidence: record } : {}),
        },
      })),
    );
    const journey = explainApprovalOperationGaps({
      itemId,
      steps: journeySteps,
    });

    assert.equal(Object.isFrozen(journey), true);
    assert.equal(journey.itemId, itemId);
    assert.equal(journey.firstUnresolvedStep, independent.firstUnresolvedStep);
    assert.equal(journey.steps.length, steps.length);

    for (let stepIndex = 0; stepIndex < steps.length; stepIndex += 1) {
      const cell = coverage.steps[stepIndex].review.evaluations[recordIndex];
      const expected = independent.decisions[stepIndex];
      const actual = journey.steps[stepIndex];

      assert.equal(cell.position, recordIndex);
      assert.equal(cell.present, record !== undefined);
      assert.deepEqual(cell.decision, expected);

      assert.equal(actual.index, stepIndex);
      assert.equal(actual.operation, steps[stepIndex].operation);
      assert.equal(actual.outcome, expected.outcome);
      assert.equal(actual.reason, expected.reason);
      assert.equal(
        actual.requiresHumanApproval,
        expected.requiresHumanApproval,
      );

      const expectedStatus =
        independent.firstUnresolvedStep !== null &&
        stepIndex > independent.firstUnresolvedStep
          ? "hypothetical"
          : expected.requiresHumanApproval
            ? "unresolved"
            : "completed";
      assert.equal(actual.status, expectedStatus);
    }

    journeys.push(journey);
  }

  return { coverage, journeys };
}

test("replays records covering different operations and an absent record through coverage and journey views", () => {
  const steps = makeSteps();
  const records = deepFreeze([
    makeRecord({ operations: ["search", "download", "load", "unload"] }),
    makeRecord({ operations: ["search", "unload"] }),
    makeRecord({ operations: ["download"] }),
    makeRecord({ operations: ["load"] }),
    makeRecord({ operations: ["search", "load", "unload"] }),
    undefined,
  ]);
  const patterns = deepFreeze([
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
      label: "search-and-unload-allowed",
      outcomes: {
        search: "allowed",
        unload: "allowed",
      },
    },
  ]);

  const { coverage, journeys } = assertCoverageAndJourneyAgree(
    UPDATED_MEMBER,
    steps,
    records,
    patterns,
  );

  // Only position 0 satisfies all four operations jointly.
  assert.deepEqual(coverage.patterns[0].matchingRecordPositions, [0]);
  assert.deepEqual(coverage.patterns[0].partialMatchPositions, [1, 2, 3, 4]);
  assert.equal(journeys[0].firstUnresolvedStep, null);
  assert.deepEqual(
    journeys[0].steps.map((step) => step.status),
    ["completed", "completed", "completed", "completed"],
  );

  // Positions 0, 1, and 4 all match search+unload allowed, yet only position 0 finishes the journey.
  assert.deepEqual(coverage.patterns[1].matchingRecordPositions, [0, 1, 4]);
  assert.equal(journeys[1].firstUnresolvedStep, 1);
  assert.deepEqual(
    journeys[1].steps.map((step) => step.status),
    ["completed", "unresolved", "hypothetical", "hypothetical"],
  );
  assert.equal(journeys[1].steps[3].outcome, "allowed");

  // Single-operation records never complete the journey on their own.
  assert.equal(journeys[2].firstUnresolvedStep, 0);
  assert.equal(journeys[2].steps[1].outcome, "allowed");
  assert.equal(journeys[2].steps[1].status, "hypothetical");
  assert.equal(journeys[3].firstUnresolvedStep, 0);
  assert.equal(journeys[3].steps[2].outcome, "allowed");
  assert.equal(journeys[3].steps[2].status, "hypothetical");

  // Absent record (position 5) stops at step 0 and matches noEvidence at every operation.
  assert.equal(journeys[5].firstUnresolvedStep, 0);
  assert.deepEqual(
    journeys[5].steps.map((step) => step.status),
    ["unresolved", "hypothetical", "hypothetical", "hypothetical"],
  );
  for (const step of coverage.steps) {
    assert.equal(step.review.evaluations[5].present, false);
    assert.equal(step.review.evaluations[5].matchesNoEvidence, true);
  }
});

test("distinguishes hypothetical later steps from completed ones even when individual decisions agree", () => {
  const steps = makeSteps();
  const records = deepFreeze([
    makeRecord({ operations: ["search", "download", "load", "unload"] }),
    makeRecord({ operations: ["search", "load", "unload"] }),
  ]);

  const { journeys } = assertCoverageAndJourneyAgree(
    UPDATED_MEMBER,
    steps,
    records,
    deepFreeze([
      {
        label: "search-load-unload-allowed",
        outcomes: {
          search: "allowed",
          load: "allowed",
          unload: "allowed",
        },
      },
    ]),
  );

  const [completedJourney, blockedJourney] = journeys;
  assert.equal(completedJourney.firstUnresolvedStep, null);
  assert.equal(blockedJourney.firstUnresolvedStep, 1);

  for (const index of [0, 2, 3]) {
    assert.equal(
      blockedJourney.steps[index].outcome,
      completedJourney.steps[index].outcome,
    );
    assert.equal(
      blockedJourney.steps[index].reason,
      completedJourney.steps[index].reason,
    );
    assert.equal(
      blockedJourney.steps[index].requiresHumanApproval,
      completedJourney.steps[index].requiresHumanApproval,
    );
  }

  assert.equal(completedJourney.steps[2].status, "completed");
  assert.equal(completedJourney.steps[3].status, "completed");
  assert.equal(blockedJourney.steps[2].status, "hypothetical");
  assert.equal(blockedJourney.steps[3].status, "hypothetical");
});

test("handles an updated member followed by a new member in separate journeys across settings", () => {
  const cases = [
    {
      setting: "one-time",
      updatedItemRecord: makeRecord({
        setting: "one-time",
        itemId: UPDATED_MEMBER,
        approvedVersion: V1,
      }),
      newItemRecord: makeRecord({
        setting: "one-time",
        itemId: NEW_MEMBER,
        approvedVersion: V1,
      }),
      expectedUpdatedFirstUnresolved: 1,
      expectedUpdatedVersionOutcome: "approval-required",
      expectedNewFirstUnresolved: 1,
      expectedNewVersionOutcome: "approval-required",
    },
    {
      setting: "one-time-plus-updates",
      updatedItemRecord: makeRecord({
        setting: "one-time-plus-updates",
        itemId: UPDATED_MEMBER,
        approvedVersion: V1,
      }),
      newItemRecord: makeRecord({
        setting: "one-time-plus-updates",
        itemId: NEW_MEMBER,
        approvedVersion: V1,
      }),
      expectedUpdatedFirstUnresolved: null,
      expectedUpdatedVersionOutcome: "soft-warning",
      expectedNewFirstUnresolved: 1,
      expectedNewVersionOutcome: "approval-required",
    },
    {
      setting: "never-ask",
      updatedItemRecord: makeRecord({
        setting: "never-ask",
        itemId: undefined,
        approvedVersion: undefined,
        observedVersions: [{ itemId: UPDATED_MEMBER, version: V1 }],
      }),
      newItemRecord: makeRecord({
        setting: "never-ask",
        itemId: undefined,
        approvedVersion: undefined,
        observedVersions: [{ itemId: UPDATED_MEMBER, version: V1 }],
      }),
      expectedUpdatedFirstUnresolved: null,
      expectedUpdatedVersionOutcome: "soft-warning",
      expectedNewFirstUnresolved: null,
      expectedNewVersionOutcome: "allowed",
    },
  ];

  for (const scenario of cases) {
    const updatedSteps = makeSteps({
      search: { setting: scenario.setting, itemId: UPDATED_MEMBER },
      download: {
        setting: scenario.setting,
        itemId: UPDATED_MEMBER,
        currentVersion: V2,
        isNewItem: false,
      },
      load: {
        setting: scenario.setting,
        itemId: UPDATED_MEMBER,
        currentVersion: V2,
        isNewItem: false,
      },
      unload: {
        setting: scenario.setting,
        itemId: UPDATED_MEMBER,
        currentVersion: V2,
        isNewItem: false,
      },
    });
    const newSteps = makeSteps({
      search: { setting: scenario.setting, itemId: NEW_MEMBER },
      download: {
        setting: scenario.setting,
        itemId: NEW_MEMBER,
        currentVersion: V2,
        isNewItem: true,
      },
      load: {
        setting: scenario.setting,
        itemId: NEW_MEMBER,
        currentVersion: V2,
        isNewItem: true,
      },
      unload: {
        setting: scenario.setting,
        itemId: NEW_MEMBER,
        currentVersion: V2,
        isNewItem: true,
      },
    });

    const updatedResult = assertCoverageAndJourneyAgree(
      UPDATED_MEMBER,
      updatedSteps,
      deepFreeze([scenario.updatedItemRecord, undefined]),
      deepFreeze([
        {
          label: "updated-version-outcomes",
          outcomes: {
            download: scenario.expectedUpdatedVersionOutcome,
            load: scenario.expectedUpdatedVersionOutcome,
          },
        },
      ]),
    );
    const newResult = assertCoverageAndJourneyAgree(
      NEW_MEMBER,
      newSteps,
      deepFreeze([scenario.newItemRecord, undefined]),
      deepFreeze([
        {
          label: "new-member-outcomes",
          outcomes: {
            download: scenario.expectedNewVersionOutcome,
            load: scenario.expectedNewVersionOutcome,
          },
        },
      ]),
    );

    assert.deepEqual(
      updatedResult.coverage.patterns[0].matchingRecordPositions,
      scenario.expectedUpdatedVersionOutcome === "approval-required"
        ? [0, 1]
        : [0],
      scenario.setting,
    );
    assert.deepEqual(
      updatedResult.coverage.patterns[0].indistinguishableSteps,
      scenario.expectedUpdatedVersionOutcome === "approval-required"
        ? ["download", "load"]
        : [],
      scenario.setting,
    );
    assert.equal(
      updatedResult.journeys[0].firstUnresolvedStep,
      scenario.expectedUpdatedFirstUnresolved,
      scenario.setting,
    );
    assert.equal(
      updatedResult.journeys[0].steps[1].outcome,
      scenario.expectedUpdatedVersionOutcome,
      scenario.setting,
    );

    assert.deepEqual(
      newResult.coverage.patterns[0].matchingRecordPositions,
      scenario.expectedNewVersionOutcome === "approval-required" ? [0, 1] : [0],
      scenario.setting,
    );
    assert.deepEqual(
      newResult.coverage.patterns[0].indistinguishableSteps,
      scenario.expectedNewVersionOutcome === "approval-required"
        ? ["download", "load"]
        : [],
      scenario.setting,
    );
    assert.equal(
      newResult.journeys[0].firstUnresolvedStep,
      scenario.expectedNewFirstUnresolved,
      scenario.setting,
    );
    assert.equal(
      newResult.journeys[0].steps[1].outcome,
      scenario.expectedNewVersionOutcome,
      scenario.setting,
    );

    if (scenario.expectedNewFirstUnresolved !== null) {
      assert.equal(newResult.journeys[0].steps[3].outcome, "allowed");
      assert.equal(newResult.journeys[0].steps[3].status, "hypothetical");
    } else {
      assert.equal(newResult.journeys[0].steps[3].status, "completed");
    }
  }
});

test("stops journeys on failed scan or unavailable evidence and marks later matching steps hypothetical", () => {
  const validRecord = makeRecord();
  const invalidRecord = makeRecord({ valid: false });
  const records = deepFreeze([validRecord, invalidRecord, undefined]);

  for (const scanState of ["failed", "ambiguous", "invalid"]) {
    const expectedVersionOutcome =
      scanState === "failed" ? "paused" : "unverified";
    const steps = makeSteps({
      download: { scan: scanState },
      load: { scan: "passed" },
    });

    const { coverage, journeys } = assertCoverageAndJourneyAgree(
      UPDATED_MEMBER,
      steps,
      records,
      deepFreeze([
        {
          label: `${scanState}-at-download`,
          outcomes: {
            search: "allowed",
            download: expectedVersionOutcome,
            load: "allowed",
            unload: "allowed",
          },
        },
      ]),
    );

    // The valid record explains the full pattern of individual outcomes,
    // including the failed/unavailable stop at download, without allowing progress.
    assert.deepEqual(coverage.patterns[0].matchingRecordPositions, [0]);
    assert.equal(coverage.patterns[0].hasUnresolvedOutcome, true);

    assert.equal(journeys[0].firstUnresolvedStep, 1);
    assert.deepEqual(
      journeys[0].steps.map((step) => step.status),
      ["completed", "unresolved", "hypothetical", "hypothetical"],
    );
    assert.equal(journeys[0].steps[1].outcome, expectedVersionOutcome);
    assert.equal(journeys[0].steps[2].outcome, "allowed");
    assert.equal(journeys[0].steps[3].outcome, "allowed");

    // Invalid evidence and absent record both stop at search (index 0)
    // and never turn load/unload into completed steps.
    for (const recordIndex of [1, 2]) {
      assert.equal(journeys[recordIndex].firstUnresolvedStep, 0);
      assert.equal(journeys[recordIndex].steps[0].outcome, "approval-required");
      assert.equal(
        journeys[recordIndex].steps[1].outcome,
        expectedVersionOutcome,
      );
      assert.deepEqual(
        journeys[recordIndex].steps.map((step) => step.status),
        ["unresolved", "hypothetical", "hypothetical", "hypothetical"],
      );
    }
  }
});

test("stays pure and repeatable with deep-frozen inputs and never grants permissions", () => {
  const steps = makeSteps();
  const records = deepFreeze([
    makeRecord({ operations: ["search", "load"] }),
    makeRecord({ valid: false }),
    undefined,
  ]);
  const patterns = deepFreeze([
    {
      label: "search-and-load",
      outcomes: {
        search: "allowed",
        load: "allowed",
      },
    },
  ]);

  const first = assertCoverageAndJourneyAgree(
    UPDATED_MEMBER,
    steps,
    records,
    patterns,
  );
  const second = assertCoverageAndJourneyAgree(
    UPDATED_MEMBER,
    steps,
    records,
    patterns,
  );

  assert.deepEqual(first.coverage, second.coverage);
  assert.deepEqual(first.journeys, second.journeys);
});
