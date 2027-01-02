import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { explainApprovalOperationGaps } from "../packages/core/src/approval-operation-gaps.ts";
import { explainApprovalJourneyVersionDiscontinuity } from "../packages/core/src/approval-journey-version-discontinuity.ts";

const VERSION_A = "1111111111111111111111111111111111111111";
const VERSION_B = "2222222222222222222222222222222222222222";
const VERSION_C = "3333333333333333333333333333333333333333";

function makeJourney(itemId, scope, retryKind, earlierVersion) {
  const scopeId = scope === "skill" ? itemId : "belt:recovery";
  const evidence = {
    valid: true,
    scope,
    scopeId,
    setting: "one-time-plus-updates",
    operations: ["search", "download", "load", "unload"],
    itemId,
    approvedVersion: VERSION_A,
  };
  const facts = (operation, currentVersion, overrides = {}) => ({
    scope,
    scopeId,
    setting: "one-time-plus-updates",
    operation,
    itemId,
    currentVersion,
    isNewItem: false,
    scan: operation === "download" ? "missing" : "passed",
    evidence,
    ...overrides,
  });

  const steps = [
    { operation: "download", facts: facts("download", earlierVersion) },
    { operation: "unload", facts: facts("unload", earlierVersion) },
  ];
  if (retryKind === "missing") {
    steps.push({ operation: "download" });
  } else if (retryKind === "mismatched") {
    steps.push({
      operation: "download",
      facts: facts("download", VERSION_B, { itemId: `${itemId}:other` }),
    });
  } else {
    steps.push({ operation: "download", facts: facts("download", VERSION_B) });
  }

  steps.push(
    // This unresolved step makes the later, matching load hypothetical.
    { operation: "unload" },
    { operation: "load", facts: facts("load", VERSION_B) },
  );
  return { itemId, steps };
}

function assertDecisionsMatch(input, explained) {
  let firstNeedsPerson = null;
  input.steps.forEach((entry, index) => {
    const expected = !entry.facts
      ? {
          outcome: "unverified",
          reason: `Facts for the requested ${entry.operation} operation are missing.`,
          requiresHumanApproval: true,
        }
      : entry.facts.operation !== entry.operation
        ? {
            outcome: "unverified",
            reason: "Supplied facts do not match the requested operation.",
            requiresHumanApproval: true,
          }
        : entry.operation !== "search" && entry.facts.itemId !== input.itemId
          ? {
              outcome: "unverified",
              reason: "Supplied facts identify a different item.",
              requiresHumanApproval: true,
            }
          : decideApproval(entry.facts);
    if (expected.requiresHumanApproval && firstNeedsPerson === null) {
      firstNeedsPerson = index;
    }
    const status =
      firstNeedsPerson !== null && index > firstNeedsPerson
        ? "hypothetical"
        : expected.requiresHumanApproval
          ? "unresolved"
          : "completed";
    assert.deepEqual(explained.steps[index], {
      index,
      operation: entry.operation,
      ...expected,
      status,
    });
  });
  assert.equal(explained.firstUnresolvedStep, firstNeedsPerson);
}

test("download retries after unload compare against the latest attempt for skills and named tools", async (t) => {
  const identities = [
    { label: "skill", itemId: "skill:writer", scope: "skill" },
    {
      label: "named tool",
      itemId: "site-tools/check_links",
      scope: "belt",
    },
  ];
  const retryCases = [
    { kind: "matching", retryKind: "matching" },
    { kind: "missing", retryKind: "missing" },
    { kind: "mismatched", retryKind: "mismatched" },
  ];

  for (const identity of identities) {
    await t.test(identity.label, async (identityTest) => {
      for (const retryCase of retryCases) {
        await identityTest.test(retryCase.kind, () => {
          const original = makeJourney(
            identity.itemId,
            identity.scope,
            retryCase.retryKind,
            VERSION_A,
          );
          const revised = makeJourney(
            identity.itemId,
            identity.scope,
            retryCase.retryKind,
            VERSION_C,
          );
          const result = explainApprovalJourneyVersionDiscontinuity(original);
          const revisedResult =
            explainApprovalJourneyVersionDiscontinuity(revised);
          const gaps = explainApprovalOperationGaps(original);

          assertDecisionsMatch(original, result);
          assert.deepEqual(result.steps, gaps.steps);
          assert.deepEqual(revisedResult.comparisons, result.comparisons);
          assert.equal(result.comparisons.length, 1);
          assert.equal(result.comparisons[0].downloadStepIndex, 2);
          assert.equal(result.comparisons[0].loadStepIndex, 4);
          assert.equal(result.comparisons[0].interveningUnload, true);
          assert.equal(
            result.firstUnresolvedStep,
            retryCase.kind === "matching" ? 3 : 2,
          );
          assert.equal(result.steps[4].status, "hypothetical");
          assert.equal(result.comparisons[0].loadVersion, VERSION_B);
          assert.equal(result.comparisons[0].loadStatus, "hypothetical");

          if (retryCase.kind === "matching") {
            assert.equal(result.comparisons[0].downloadVersion, VERSION_B);
            assert.equal(result.comparisons[0].status, "matches");
            assert.equal(result.comparisons[0].differs, false);
            assert.match(result.steps[3].reason, /facts.*missing/i);
          } else {
            assert.equal(result.comparisons[0].downloadVersion, null);
            assert.equal(result.comparisons[0].status, "unresolved");
            assert.equal(result.comparisons[0].differs, null);
            assert.match(
              result.comparisons[0].reason,
              retryCase.kind === "missing"
                ? /Download step facts are missing\./
                : /Download step facts identify a different item\./,
            );
            assert.match(result.steps[2].reason, /facts|different item/i);
          }
        });
      }
    });
  }
});
