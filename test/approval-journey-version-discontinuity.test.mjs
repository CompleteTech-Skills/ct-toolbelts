import test from "node:test";
import assert from "node:assert/strict";
import { explainApprovalJourneyVersionDiscontinuity } from "../packages/core/src/approval-journey-version-discontinuity.ts";

const itemId = "skill:writer";
const commitA = "1111111111111111111111111111111111111111";
const commitB = "2222222222222222222222222222222222222222";
const fpA =
  "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const fpB =
  "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

function makeEvidence(overrides = {}) {
  return {
    valid: true,
    scope: "belt",
    scopeId: "belt:alpha",
    setting: "one-time-plus-updates",
    operations: ["search", "download", "load", "unload"],
    itemId,
    approvedVersion: commitA,
    ...overrides,
  };
}

function makeFacts(operation, overrides = {}) {
  const { evidence: evidenceOverrides, ...rest } = overrides;
  return {
    scope: "belt",
    scopeId: "belt:alpha",
    setting: "one-time-plus-updates",
    operation,
    itemId,
    currentVersion: commitA,
    isNewItem: false,
    scan: operation === "download" ? "missing" : "passed",
    evidence: makeEvidence(evidenceOverrides),
    ...rest,
  };
}

function step(operation, overrides = {}) {
  return { operation, facts: makeFacts(operation, overrides) };
}

test("repeated download followed by load compares against the latest download", () => {
  const result = explainApprovalJourneyVersionDiscontinuity({
    itemId,
    steps: [
      step("download", { currentVersion: commitA }),
      step("download", { currentVersion: commitB }),
      step("load", { currentVersion: commitB }),
    ],
  });

  assert.equal(result.hasDiscontinuity, false);
  assert.equal(result.hasUnresolvedComparison, false);
  assert.equal(result.firstUnresolvedStep, null);
  assert.deepEqual(
    result.steps.map(({ operation, outcome, status }) => [
      operation,
      outcome,
      status,
    ]),
    [
      ["download", "allowed", "completed"],
      ["download", "soft-warning", "completed"],
      ["load", "soft-warning", "completed"],
    ],
  );
  assert.equal(result.comparisons.length, 1);
  assert.deepEqual(result.comparisons[0], {
    itemId,
    downloadStepIndex: 1,
    loadStepIndex: 2,
    downloadStatus: "completed",
    loadStatus: "completed",
    downloadVersion: commitB,
    loadVersion: commitB,
    downloadOutcome: "soft-warning",
    loadOutcome: "soft-warning",
    status: "matches",
    differs: false,
    interveningUnload: false,
    reason: `Load version ${commitB} matches download version.`,
  });
});

test("returning to a previous commit reports discontinuity while keeping settled update decisions", () => {
  const result = explainApprovalJourneyVersionDiscontinuity({
    itemId,
    steps: [
      step("download", { currentVersion: commitB }),
      step("load", { currentVersion: commitA }),
    ],
  });

  assert.equal(result.hasDiscontinuity, true);
  assert.equal(result.hasUnresolvedComparison, false);
  assert.equal(result.firstUnresolvedStep, null);
  assert.deepEqual(
    result.steps.map(({ operation, outcome, status }) => [
      operation,
      outcome,
      status,
    ]),
    [
      ["download", "soft-warning", "completed"],
      ["load", "allowed", "completed"],
    ],
  );
  assert.equal(result.comparisons[0].downloadStepIndex, 0);
  assert.equal(result.comparisons[0].loadStepIndex, 1);
  assert.equal(result.comparisons[0].itemId, itemId);
  assert.equal(result.comparisons[0].downloadVersion, commitB);
  assert.equal(result.comparisons[0].loadVersion, commitA);
  assert.equal(result.comparisons[0].status, "discontinuous");
  assert.equal(result.comparisons[0].differs, true);
});

test("changed named-tool fingerprint is detected across download and load", () => {
  const toolItemId = "site-tools/check_links";
  const result = explainApprovalJourneyVersionDiscontinuity({
    itemId: toolItemId,
    steps: [
      step("download", {
        itemId: toolItemId,
        currentVersion: fpA,
        evidence: { itemId: toolItemId, approvedVersion: fpA },
      }),
      step("load", {
        itemId: toolItemId,
        currentVersion: fpB,
        evidence: { itemId: toolItemId, approvedVersion: fpA },
      }),
    ],
  });

  assert.equal(result.hasDiscontinuity, true);
  assert.equal(result.firstUnresolvedStep, null);
  assert.deepEqual(
    result.steps.map(({ outcome, status }) => [outcome, status]),
    [
      ["allowed", "completed"],
      ["soft-warning", "completed"],
    ],
  );
  assert.equal(result.comparisons[0].itemId, toolItemId);
  assert.equal(result.comparisons[0].downloadVersion, fpA);
  assert.equal(result.comparisons[0].loadVersion, fpB);
  assert.equal(result.comparisons[0].status, "discontinuous");
});

test("failed scan evidence pauses the step and retains hypothetical load comparison", () => {
  const result = explainApprovalJourneyVersionDiscontinuity({
    itemId,
    steps: [
      step("download", { currentVersion: commitA, scan: "failed" }),
      step("load", { currentVersion: commitB, scan: "passed" }),
    ],
  });

  assert.equal(result.firstUnresolvedStep, 0);
  assert.equal(result.hasDiscontinuity, true);
  assert.deepEqual(
    result.steps.map(({ operation, outcome, status }) => [
      operation,
      outcome,
      status,
    ]),
    [
      ["download", "paused", "unresolved"],
      ["load", "soft-warning", "hypothetical"],
    ],
  );
  assert.equal(result.comparisons[0].downloadStepIndex, 0);
  assert.equal(result.comparisons[0].loadStepIndex, 1);
  assert.equal(result.comparisons[0].downloadStatus, "unresolved");
  assert.equal(result.comparisons[0].loadStatus, "hypothetical");
  assert.equal(result.comparisons[0].downloadOutcome, "paused");
  assert.equal(result.comparisons[0].loadOutcome, "soft-warning");
  assert.equal(result.comparisons[0].downloadVersion, commitA);
  assert.equal(result.comparisons[0].loadVersion, commitB);
  assert.equal(result.comparisons[0].status, "discontinuous");
});

test("intervening unload preserves comparison against the earlier download", () => {
  const result = explainApprovalJourneyVersionDiscontinuity({
    itemId,
    steps: [
      step("download", { currentVersion: commitA }),
      step("unload", { currentVersion: commitA }),
      step("load", { currentVersion: commitB }),
    ],
  });

  assert.equal(result.hasDiscontinuity, true);
  assert.equal(result.comparisons.length, 1);
  assert.equal(result.comparisons[0].downloadStepIndex, 0);
  assert.equal(result.comparisons[0].loadStepIndex, 2);
  assert.equal(result.comparisons[0].interveningUnload, true);
  assert.equal(result.comparisons[0].downloadVersion, commitA);
  assert.equal(result.comparisons[0].loadVersion, commitB);
  assert.equal(result.comparisons[0].status, "discontinuous");
});

test("itemless search never supplies a version for a subsequent load", () => {
  const result = explainApprovalJourneyVersionDiscontinuity({
    itemId,
    steps: [
      {
        operation: "search",
        facts: {
          scope: "belt",
          scopeId: "belt:alpha",
          setting: "one-time-plus-updates",
          operation: "search",
          currentVersion: commitA,
          evidence: makeEvidence(),
        },
      },
      step("load", { currentVersion: commitB }),
    ],
  });

  assert.equal(result.hasDiscontinuity, false);
  assert.equal(result.hasUnresolvedComparison, true);
  assert.equal(result.comparisons.length, 1);
  assert.equal(result.comparisons[0].downloadStepIndex, null);
  assert.equal(result.comparisons[0].downloadVersion, null);
  assert.equal(result.comparisons[0].loadVersion, commitB);
  assert.equal(result.comparisons[0].status, "unresolved");
  assert.equal(result.comparisons[0].differs, null);
  assert.match(result.comparisons[0].reason, /no preceding download/i);
});

test("missing or mismatched facts remain unresolved and do not fall back to older downloads", () => {
  const cases = [
    {
      name: "missing download facts",
      steps: [
        step("download", { currentVersion: commitA }),
        { operation: "download" },
        step("load", { currentVersion: commitA }),
      ],
      expectedDownloadIndex: 1,
      expectedDownloadVersion: null,
      expectedLoadVersion: commitA,
    },
    {
      name: "mismatched download itemId",
      steps: [
        step("download", { itemId: "skill:other", currentVersion: commitA }),
        step("load", { currentVersion: commitA }),
      ],
      expectedDownloadIndex: 0,
      expectedDownloadVersion: null,
      expectedLoadVersion: commitA,
    },
    {
      name: "mismatched load operation",
      steps: [
        step("download", { currentVersion: commitA }),
        { operation: "load", facts: makeFacts("download") },
      ],
      expectedDownloadIndex: 0,
      expectedDownloadVersion: commitA,
      expectedLoadVersion: null,
    },
    {
      name: "blank load version",
      steps: [
        step("download", { currentVersion: commitA }),
        step("load", { currentVersion: "   " }),
      ],
      expectedDownloadIndex: 0,
      expectedDownloadVersion: commitA,
      expectedLoadVersion: null,
    },
  ];

  for (const scenario of cases) {
    const result = explainApprovalJourneyVersionDiscontinuity({
      itemId,
      steps: scenario.steps,
    });
    assert.equal(result.hasUnresolvedComparison, true, scenario.name);
    assert.equal(result.hasDiscontinuity, false, scenario.name);
    assert.equal(
      result.comparisons[0].downloadStepIndex,
      scenario.expectedDownloadIndex,
      scenario.name,
    );
    assert.equal(
      result.comparisons[0].downloadVersion,
      scenario.expectedDownloadVersion,
      scenario.name,
    );
    assert.equal(
      result.comparisons[0].loadVersion,
      scenario.expectedLoadVersion,
      scenario.name,
    );
    assert.equal(result.comparisons[0].status, "unresolved", scenario.name);
    assert.equal(result.comparisons[0].differs, null, scenario.name);
  }
});

test("settled update choices under one-time, one-time-plus-updates, and never-ask are preserved", async (t) => {
  const scenarios = [
    ["one-time", "approval-required", "unresolved"],
    ["one-time-plus-updates", "soft-warning", "completed"],
    ["never-ask", "soft-warning", "completed"],
  ];

  for (const [setting, expectedLoadOutcome, expectedLoadStatus] of scenarios) {
    await t.test(setting, () => {
      const evidence = makeEvidence({ setting, approvedVersion: commitA });
      const result = explainApprovalJourneyVersionDiscontinuity({
        itemId,
        steps: [
          step("download", { setting, currentVersion: commitA, evidence }),
          step("load", { setting, currentVersion: commitB, evidence }),
        ],
      });

      assert.equal(result.steps[0].outcome, "allowed");
      assert.equal(result.steps[1].outcome, expectedLoadOutcome);
      assert.equal(result.steps[1].status, expectedLoadStatus);
      assert.equal(result.comparisons[0].status, "discontinuous");
      assert.equal(result.comparisons[0].loadOutcome, expectedLoadOutcome);
      assert.equal(result.comparisons[0].loadStatus, expectedLoadStatus);
    });
  }
});

test("returns frozen read-only data without mutating inputs", () => {
  const input = {
    itemId,
    steps: [
      step("download", { currentVersion: commitA }),
      step("load", { currentVersion: commitB }),
    ],
  };
  const snapshot = structuredClone(input);

  const result = explainApprovalJourneyVersionDiscontinuity(input);

  assert.deepEqual(input, snapshot);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.comparisons), true);
  assert.equal(Object.isFrozen(result.comparisons[0]), true);
  assert.equal(Object.isFrozen(result.steps), true);
});
