import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { reviewApprovalMinimalEvidence } from "../packages/core/src/approval-minimal-evidence-review.ts";
import { explainApprovalOperationGaps } from "../packages/core/src/approval-operation-gaps.ts";

const operations = ["search", "download", "load", "unload"];
const settings = ["one-time", "one-time-plus-updates", "never-ask"];
const scopeId = "belt:synthetic-review";

function version(digit) {
  return `sha256:${digit.repeat(64)}`;
}

function record(
  setting,
  itemId,
  approvedVersion,
  recordsOperations = operations,
) {
  return {
    valid: true,
    scope: "belt",
    scopeId,
    setting,
    operations: recordsOperations,
    ...(setting === "never-ask"
      ? {
          observedVersions: [{ itemId, version: approvedVersion }],
        }
      : { itemId, approvedVersion }),
  };
}

function facts(
  operation,
  setting,
  itemId,
  currentVersion,
  evidence,
  overrides = {},
) {
  return {
    operation,
    scope: "belt",
    scopeId,
    setting,
    ...(operation === "search"
      ? { itemId, currentVersion, isNewItem: overrides.isNewItem ?? false }
      : {
          itemId,
          currentVersion,
          isNewItem: overrides.isNewItem ?? false,
          scan: operation === "download" ? "missing" : "passed",
        }),
    ...(evidence === undefined ? {} : { evidence }),
    ...overrides,
  };
}

function sameDecision(actual, expected, label) {
  assert.deepEqual(
    {
      outcome: actual.outcome,
      reason: actual.reason,
      requiresHumanApproval: actual.requiresHumanApproval,
    },
    {
      outcome: expected.outcome,
      reason: expected.reason,
      requiresHumanApproval: expected.requiresHumanApproval,
    },
    label,
  );
}

test("minimal evidence witnesses agree with each operation at the journey stop", async (t) => {
  for (const [settingIndex, setting] of settings.entries()) {
    await t.test(setting, async (settingTest) => {
      const itemId = `server:synthetic-${settingIndex}/tool:lookup-${settingIndex}`;
      const siblingId = `server:synthetic-${settingIndex}/tool:format-${settingIndex}`;
      const approvedVersion = version(String(settingIndex + 1));
      const changedVersion = version(String(settingIndex + 4));
      const otherVersion = version(String(settingIndex + 7));
      const records = [
        record(setting, itemId, approvedVersion),
        record(setting, itemId, otherVersion, ["search"]),
        undefined,
      ];

      for (const operation of operations) {
        await settingTest.test(
          `${operation} checks every record against its journey`,
          () => {
            const operationFacts = facts(
              operation,
              setting,
              itemId,
              changedVersion,
              undefined,
            );
            const review = reviewApprovalMinimalEvidence({
              facts: operationFacts,
              records,
            });
            assert.equal(review.informationalOnly, true);
            assert.equal(review.grantsPermission, false);
            assert.equal(review.selectsWinningSetting, false);
            assert.equal(review.evaluations.length, records.length);

            for (const [position, evidence] of records.entries()) {
              const stepFacts = facts(
                operation,
                setting,
                itemId,
                changedVersion,
                evidence,
              );
              const journey = explainApprovalOperationGaps({
                itemId,
                steps: [{ operation, facts: stepFacts }],
              });
              sameDecision(
                review.evaluations[position].decision,
                decideApproval(stepFacts),
                `${setting} ${operation} record ${position}`,
              );
              sameDecision(
                review.evaluations[position].decision,
                journey.steps[0],
                `${setting} ${operation} journey record ${position}`,
              );
              assert.equal(
                journey.firstUnresolvedStep,
                journey.steps[0].requiresHumanApproval ? 0 : null,
              );
            }
          },
        );
      }

      await settingTest.test(
        "changed approved item and new sibling follow this setting",
        () => {
          const changedFacts = facts(
            "load",
            setting,
            itemId,
            changedVersion,
            record(setting, itemId, approvedVersion),
          );
          const changed = decideApproval(changedFacts);
          assert.equal(
            changed.outcome,
            setting === "one-time" ? "approval-required" : "soft-warning",
          );

          const siblingRecord =
            setting === "never-ask"
              ? record(setting, siblingId, otherVersion)
              : record(setting, itemId, approvedVersion);
          const siblingFacts = facts(
            "load",
            setting,
            siblingId,
            otherVersion,
            siblingRecord,
            { isNewItem: true },
          );
          const sibling = decideApproval(siblingFacts);
          assert.equal(
            sibling.outcome,
            setting === "never-ask" ? "allowed" : "approval-required",
          );
        },
      );
    });
  }
});

test("a missing operation record stops the journey even when later evidence is complete", () => {
  const itemId = "server:synthetic-final/tool:distinct-name";
  const currentVersion = version("9");
  const complete = record("one-time-plus-updates", itemId, currentVersion);
  const steps = operations.map((operation, index) => ({
    operation,
    facts: facts(
      operation,
      "one-time-plus-updates",
      itemId,
      currentVersion,
      index === 0 ? undefined : complete,
    ),
  }));
  const review = reviewApprovalMinimalEvidence({
    facts: steps[1].facts,
    records: [undefined, complete],
  });
  const journey = explainApprovalOperationGaps({ itemId, steps });

  assert.equal(review.evaluations[0].present, false);
  assert.equal(review.evaluations[0].decision.outcome, "approval-required");
  sameDecision(
    review.evaluations[1].decision,
    decideApproval(steps[1].facts),
    "complete witness is evaluated individually",
  );
  assert.equal(journey.firstUnresolvedStep, 0);
  assert.deepEqual(
    journey.steps.map(({ status }) => status),
    ["unresolved", "hypothetical", "hypothetical", "hypothetical"],
  );
  assert.equal(journey.steps[1].outcome, "allowed");
  sameDecision(
    review.evaluations[1].decision,
    journey.steps[1],
    "later journey decision remains hypothetical",
  );
});
