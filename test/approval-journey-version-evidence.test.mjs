import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { explainApprovalOperationGaps } from "../packages/core/src/approval-operation-gaps.ts";
import { explainApprovalVersionCoverage } from "../packages/core/src/approval-version-coverage.ts";

const ITEM = "github.com/example-org/skills/writer";
const OTHER_ITEM = "github.com/example-org/skills/reader";
const VERSION_1 = "a".repeat(40);
const VERSION_2 = "b".repeat(40);
const SETTINGS = ["one-time", "one-time-plus-updates", "never-ask"];
const FIRST_OPERATIONS = ["search", "download", "load", "unload"];

function evidence(setting, overrides = {}) {
  return {
    valid: true,
    scope: "belt",
    scopeId: "belt:example",
    setting,
    operations: ["search", "download", "load", "unload"],
    itemId: ITEM,
    approvedVersion: VERSION_1,
    ...(setting === "never-ask"
      ? { observedVersions: [{ itemId: ITEM, version: VERSION_1 }] }
      : {}),
    ...overrides,
  };
}

function facts(operation, setting, overrides = {}) {
  const base = {
    operation,
    scope: "belt",
    scopeId: "belt:example",
    setting,
    evidence: evidence(setting),
  };
  if (operation === "search") {
    return { ...base, itemId: ITEM, ...overrides };
  }
  return {
    ...base,
    itemId: ITEM,
    currentVersion: VERSION_2,
    isNewItem: false,
    scan: "passed",
    ...overrides,
  };
}

test("operation journeys and version coverage agree with decideApproval", async (t) => {
  for (const setting of SETTINGS) {
    await t.test(setting, async (settingTest) => {
      for (const firstOperation of FIRST_OPERATIONS) {
        await settingTest.test(firstOperation, () => {
          const firstFacts = facts(firstOperation, setting, {
            evidence: undefined,
          });
          const laterFacts = facts("load", setting);
          const expectedLater = decideApproval(laterFacts);
          const journey = explainApprovalOperationGaps({
            itemId: ITEM,
            steps: [
              { operation: firstOperation, facts: firstFacts },
              { operation: "load", facts: laterFacts },
            ],
          });
          const coverage = explainApprovalVersionCoverage(laterFacts);

          assert.deepEqual(journey.steps[0], {
            index: 0,
            operation: firstOperation,
            ...decideApproval(firstFacts),
            status: "unresolved",
          });
          assert.equal(journey.firstUnresolvedStep, 0);
          assert.equal(journey.steps[0].outcome, "approval-required");
          assert.equal(
            journey.steps[0].reason,
            "No valid approval evidence matches this operation and scope.",
          );
          assert.equal(journey.steps[0].requiresHumanApproval, true);
          assert.deepEqual(coverage.decision, expectedLater);
          assert.deepEqual(journey.steps[1], {
            index: 1,
            operation: "load",
            ...expectedLater,
            status: "hypothetical",
          });
          assert.deepEqual(
            coverage.matchingHistoryVersions,
            setting === "never-ask" ? [VERSION_1] : [],
          );
          assert.equal(coverage.explicitApprovalVersion, VERSION_1);
        });
      }
    });
  }
});

test("explicit, history-only, new-member, scope and version cases retain decision reasons", async (t) => {
  const cases = [
    {
      name: "one-time exact explicit version",
      setting: "one-time",
      overrides: { currentVersion: VERSION_1 },
      outcome: "allowed",
      reason: "The exact approved version matches.",
      explicit: VERSION_1,
      history: [],
    },
    {
      name: "one-time changed explicit version",
      setting: "one-time",
      overrides: {},
      outcome: "approval-required",
      reason: "This version differs from the exact approved version.",
      explicit: VERSION_1,
      history: [],
    },
    {
      name: "updates changed explicit version",
      setting: "one-time-plus-updates",
      overrides: {},
      outcome: "soft-warning",
      reason:
        "The approved item changed; updates remain covered with a soft warning.",
      explicit: VERSION_1,
      history: [],
    },
    {
      name: "never-ask history only changed version",
      setting: "never-ask",
      overrides: {
        evidence: evidence("never-ask", {
          approvedVersion: undefined,
          observedVersions: [{ itemId: ITEM, version: VERSION_1 }],
        }),
      },
      outcome: "soft-warning",
      reason:
        "The approved item changed; updates remain covered with a soft warning.",
      explicit: null,
      history: [VERSION_1],
    },
  ];

  for (const scenario of cases) {
    await t.test(scenario.name, () => {
      const input = facts("load", scenario.setting, scenario.overrides);
      const decision = decideApproval(input);
      const coverage = explainApprovalVersionCoverage(input);
      assert.deepEqual(coverage.decision, decision);
      assert.equal(decision.outcome, scenario.outcome);
      assert.equal(decision.reason, scenario.reason);
      assert.equal(
        decision.requiresHumanApproval,
        scenario.outcome === "approval-required",
      );
      assert.equal(coverage.explicitApprovalVersion, scenario.explicit);
      assert.deepEqual(coverage.matchingHistoryVersions, scenario.history);
    });
  }

  for (const setting of ["one-time", "one-time-plus-updates", "never-ask"]) {
    await t.test(`${setting} new belt member`, () => {
      const input = facts("load", setting, {
        isNewItem: true,
        evidence: evidence(setting, {
          itemId: OTHER_ITEM,
          ...(setting === "never-ask"
            ? { observedVersions: [{ itemId: OTHER_ITEM, version: VERSION_1 }] }
            : {}),
        }),
      });
      const decision = decideApproval(input);
      const coverage = explainApprovalVersionCoverage(input);
      assert.deepEqual(coverage.decision, decision);
      assert.equal(
        decision.outcome,
        setting === "never-ask" ? "allowed" : "approval-required",
      );
      assert.equal(decision.requiresHumanApproval, setting !== "never-ask");
      assert.equal(
        decision.reason,
        setting === "never-ask"
          ? "The matching scope approval covers this new item."
          : "No valid approval evidence matches this operation and scope.",
      );
      assert.equal(coverage.explicitApprovalVersion, null);
    });

    await t.test(`${setting} different scope`, () => {
      const input = facts("load", setting, {
        evidence: evidence(setting, { scopeId: "belt:other" }),
      });
      const decision = decideApproval(input);
      assert.deepEqual(
        explainApprovalVersionCoverage(input).decision,
        decision,
      );
      assert.equal(decision.outcome, "approval-required");
      assert.equal(
        decision.reason,
        "No valid approval evidence matches this operation and scope.",
      );
      assert.equal(decision.requiresHumanApproval, true);
    });
  }
});

test("never-ask load coverage permits download separately from explicit listing", async (t) => {
  for (const [label, operations, scan, expectedOutcome, expectedReason] of [
    [
      "load-listed only",
      ["load"],
      "passed",
      "soft-warning",
      "The approved item changed; updates remain covered with a soft warning.",
    ],
    [
      "download explicitly listed",
      ["load", "download"],
      "passed",
      "soft-warning",
      "The approved item changed; updates remain covered with a soft warning.",
    ],
    [
      "load-listed with disabled scan",
      ["load"],
      "disabled",
      "approval-required",
      "This unscanned version needs explicit approval.",
    ],
    [
      "download-listed with disabled scan",
      ["load", "download"],
      "disabled",
      "approval-required",
      "This unscanned version needs explicit approval.",
    ],
  ]) {
    await t.test(label, () => {
      const input = facts("download", "never-ask", {
        scan,
        evidence: evidence("never-ask", {
          operations,
          approvedVersion: VERSION_1,
          observedVersions: [{ itemId: ITEM, version: VERSION_1 }],
        }),
      });
      const coverage = explainApprovalVersionCoverage(input);
      assert.deepEqual(coverage.decision, decideApproval(input));
      assert.equal(coverage.decision.outcome, expectedOutcome);
      assert.equal(coverage.decision.reason, expectedReason);
      assert.equal(
        coverage.decision.requiresHumanApproval,
        expectedOutcome === "approval-required",
      );
      assert.equal(
        coverage.operationExplicitlyListed,
        operations.includes("download"),
      );
      assert.deepEqual(coverage.matchingHistoryVersions, [VERSION_1]);
    });
  }
});

test("a failed download or load scan pauses under every setting", async (t) => {
  for (const setting of SETTINGS) {
    await t.test(setting, async (settingTest) => {
      for (const operation of ["download", "load"]) {
        await settingTest.test(operation, () => {
          const failedFacts = facts(operation, setting, { scan: "failed" });
          const laterFacts = facts("unload", setting);
          const journey = explainApprovalOperationGaps({
            itemId: ITEM,
            steps: [
              { operation, facts: failedFacts },
              { operation: "unload", facts: laterFacts },
            ],
          });
          assert.deepEqual(journey.steps[0], {
            index: 0,
            operation,
            ...decideApproval(failedFacts),
            status: "unresolved",
          });
          assert.equal(journey.steps[0].outcome, "paused");
          assert.equal(
            journey.steps[0].reason,
            "The security scan failed; the item is paused.",
          );
          assert.equal(journey.steps[0].requiresHumanApproval, true);
          assert.equal(journey.firstUnresolvedStep, 0);
          assert.equal(journey.steps[1].status, "hypothetical");
          assert.deepEqual(
            explainApprovalVersionCoverage(failedFacts).decision,
            decideApproval(failedFacts),
          );
        });
      }
    });
  }
});
