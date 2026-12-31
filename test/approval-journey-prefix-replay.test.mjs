import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { explainApprovalOperationGaps } from "../packages/core/src/approval-operation-gaps.ts";

const itemId = "skill:writer";
const scopeId = "belt:alpha";
const operations = ["search", "download", "load", "unload"];

function evidence(setting, coveredOperations, overrides = {}) {
  return {
    valid: true,
    scope: "belt",
    scopeId,
    setting,
    operations: coveredOperations,
    itemId,
    approvedVersion: "v1",
    ...overrides,
  };
}

function facts(operation, setting, overrides = {}) {
  return {
    scope: "belt",
    scopeId,
    setting,
    operation,
    itemId,
    currentVersion: "v1",
    isNewItem: false,
    scan: "passed",
    evidence: evidence(setting, operations),
    ...overrides,
  };
}

function step(operation, setting, overrides = {}) {
  return { operation, facts: facts(operation, setting, overrides) };
}

function assertMatchesDecisions(report, steps) {
  assert.equal(report.steps.length, steps.length);
  for (let index = 0; index < steps.length; index += 1) {
    const { operation, facts: inputFacts } = steps[index];
    const actual = report.steps[index];
    assert.equal(actual.index, index);
    assert.equal(actual.operation, operation);
    if (inputFacts === undefined) {
      assert.equal(actual.outcome, "unverified");
      assert.equal(
        actual.reason,
        `Facts for the requested ${operation} operation are missing.`,
      );
    } else {
      const expected = decideApproval(inputFacts);
      assert.deepEqual(
        {
          outcome: actual.outcome,
          reason: actual.reason,
          requiresHumanApproval: actual.requiresHumanApproval,
        },
        expected,
      );
    }
  }
}

function assertEveryPrefixMatchesReplay(steps) {
  const replay = explainApprovalOperationGaps({ itemId, steps });
  assertMatchesDecisions(replay, steps);
  for (let length = 1; length <= steps.length; length += 1) {
    const prefixSteps = steps.slice(0, length);
    const prefix = explainApprovalOperationGaps({ itemId, steps: prefixSteps });
    const replayProjection = replay.steps.slice(0, length);
    assert.deepEqual(prefix.steps, replayProjection, `prefix length ${length}`);
    assert.equal(
      prefix.firstUnresolvedStep,
      replayProjection.find(({ status }) => status === "unresolved")?.index ??
        null,
    );
  }
  return replay;
}

test("each belt setting preserves prefix decisions, gaps, and reasons against full replay", async (t) => {
  for (const setting of ["one-time", "one-time-plus-updates", "never-ask"]) {
    await t.test(setting, () => {
      const steps = [
        step("search", setting),
        step("download", setting, {
          scan: "missing",
          evidence: evidence(setting, ["search", "load", "unload"], {
            valid: false,
          }),
        }),
        step("load", setting, {
          evidence: evidence(setting, ["search", "load", "unload"]),
        }),
        step("download", setting, {
          scan: "missing",
          evidence: evidence(
            setting,
            ["search", "download", "load", "unload"],
            {
              observedVersions:
                setting === "never-ask"
                  ? [{ itemId, version: "v1" }]
                  : undefined,
            },
          ),
        }),
      ];

      const report = assertEveryPrefixMatchesReplay(steps);
      assert.equal(report.firstUnresolvedStep, 1);
      assert.deepEqual(
        report.steps.map(({ outcome, status }) => [outcome, status]),
        [
          ["allowed", "completed"],
          ["approval-required", "unresolved"],
          ["allowed", "hypothetical"],
          ["allowed", "hypothetical"],
        ],
      );
      assert.equal(
        report.steps[1].reason,
        "No valid approval evidence matches this operation and scope.",
      );
      assert.equal(
        report.steps[2].reason,
        decideApproval(steps[2].facts).reason,
      );
      assert.equal(
        report.steps[3].reason,
        decideApproval(steps[3].facts).reason,
      );

      const originalSnapshot = structuredClone(report);
      const correctedSteps = steps.map((entry, index) =>
        index === 1
          ? step("download", setting, {
              scan: "missing",
              evidence: evidence(setting, [
                "search",
                "download",
                "load",
                "unload",
              ]),
            })
          : entry,
      );
      const corrected = explainApprovalOperationGaps({
        itemId,
        steps: correctedSteps,
      });
      assert.equal(corrected.firstUnresolvedStep, null);
      assert.equal(corrected.steps[1].outcome, "allowed");
      assert.deepEqual(report, originalSnapshot);
      assert.equal(report.steps[1].outcome, "approval-required");
    });
  }
});

test("a failed load pauses before unload, whose independent decision stays hypothetical", () => {
  const steps = [
    step("search", "one-time-plus-updates"),
    step("load", "one-time-plus-updates", {
      scan: "failed",
      evidence: evidence("one-time-plus-updates", ["search", "load", "unload"]),
    }),
    step("unload", "one-time-plus-updates", {
      evidence: evidence("one-time-plus-updates", ["search", "load", "unload"]),
    }),
  ];
  const report = assertEveryPrefixMatchesReplay(steps);
  assert.equal(report.firstUnresolvedStep, 1);
  assert.deepEqual(
    report.steps.map(({ outcome, status }) => [outcome, status]),
    [
      ["allowed", "completed"],
      ["paused", "unresolved"],
      ["allowed", "hypothetical"],
    ],
  );
  assert.equal(report.steps[1].reason, decideApproval(steps[1].facts).reason);
  assert.equal(report.steps[2].reason, decideApproval(steps[2].facts).reason);
});

test("missing facts keep the first position unresolved while later covered operations stay hypothetical", () => {
  const steps = [
    step("download", "one-time-plus-updates", {
      scan: "missing",
      evidence: evidence("one-time-plus-updates", ["load"]),
    }),
    step("load", "one-time-plus-updates", {
      evidence: evidence("one-time-plus-updates", ["load"]),
    }),
    { operation: "unload" },
  ];
  const report = assertEveryPrefixMatchesReplay(steps);
  assert.equal(report.firstUnresolvedStep, 0);
  assert.deepEqual(
    report.steps.map(({ outcome, status }) => [outcome, status]),
    [
      ["approval-required", "unresolved"],
      ["allowed", "hypothetical"],
      ["unverified", "hypothetical"],
    ],
  );
  assert.equal(
    report.steps[2].reason,
    "Facts for the requested unload operation are missing.",
  );
});
