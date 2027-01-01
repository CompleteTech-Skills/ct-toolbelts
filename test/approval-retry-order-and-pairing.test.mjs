import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { summarizeApprovalRepeatedAttemptAmbiguity } from "../packages/core/src/approval-repeated-attempt-ambiguity.ts";
import { explainApprovalJourneyVersionDiscontinuity } from "../packages/core/src/approval-journey-version-discontinuity.ts";

const VERSION_A = `sha256:${"a".repeat(64)}`;
const VERSION_B = `sha256:${"b".repeat(64)}`;
const SUBJECTS = ["site-tools/check_links", "skill:check_links"];

function facts(
  operation,
  itemId,
  version,
  setting = "one-time",
  evidence = true,
  approvedVersion = VERSION_A,
) {
  return {
    operation,
    scope: itemId.startsWith("skill:") ? "skill" : "belt",
    scopeId: itemId.startsWith("skill:") ? itemId : "belt:review",
    setting,
    itemId,
    currentVersion: version,
    isNewItem: false,
    scan: operation === "download" ? "missing" : "passed",
    ...(evidence
      ? {
          evidence: {
            valid: true,
            scope: itemId.startsWith("skill:") ? "skill" : "belt",
            scopeId: itemId.startsWith("skill:") ? itemId : "belt:review",
            setting,
            operations: ["download", "load", "unload"],
            itemId,
            approvedVersion,
          },
        }
      : {}),
  };
}

function stage(
  operation,
  itemId,
  version,
  setting = "one-time",
  evidence = true,
) {
  const suppliedFacts = facts(
    operation,
    itemId,
    version,
    setting,
    evidence,
    version,
  );
  return {
    kind: itemId.startsWith("skill:") ? "skill" : "tool",
    itemId,
    version,
    facts: suppliedFacts,
    decision: decideApproval(suppliedFacts),
  };
}

function journeyStep(
  operation,
  itemId,
  version,
  setting = "one-time",
  evidence = true,
) {
  return {
    operation,
    facts: facts(operation, itemId, version, setting, evidence),
  };
}

function orderedHistory(itemId, order) {
  const attempts = order.map((version, index) =>
    stage(
      "download",
      itemId,
      version,
      "one-time",
      index !== order.lastIndexOf(version),
    ),
  );
  const summary = summarizeApprovalRepeatedAttemptAmbiguity({
    download: attempts,
    load: [stage("load", itemId, VERSION_A), stage("load", itemId, VERSION_B)],
  });
  const journey = explainApprovalJourneyVersionDiscontinuity({
    itemId,
    steps: [
      ...order.map((version) => journeyStep("download", itemId, version)),
      journeyStep("unload", itemId, order.at(-1)),
      journeyStep("load", itemId, VERSION_B),
    ],
  });
  return { itemId, summary, journey };
}

test("equal retry outcome counts cannot replace ordered approval pairing", async (t) => {
  for (const itemId of SUBJECTS) {
    await t.test(itemId, () => {
      const earlierA = orderedHistory(itemId, [
        VERSION_A,
        VERSION_B,
        VERSION_A,
        VERSION_B,
      ]);
      const earlierB = orderedHistory(itemId, [
        VERSION_B,
        VERSION_A,
        VERSION_B,
        VERSION_A,
      ]);

      assert.deepEqual(
        earlierA.summary
          .map(({ version, classification, download, load }) => ({
            version,
            classification,
            download,
            load,
          }))
          .sort((left, right) => left.version.localeCompare(right.version)),
        earlierB.summary
          .map(({ version, classification, download, load }) => ({
            version,
            classification,
            download,
            load,
          }))
          .sort((left, right) => left.version.localeCompare(right.version)),
      );
      for (const group of earlierA.summary) {
        assert.equal(group.classification, "ambiguous-repeats");
        assert.equal(
          group.download.reduce((total, count) => total + count.attempts, 0),
          2,
        );
        assert.equal(
          group.load.reduce((total, count) => total + count.attempts, 0),
          1,
        );
      }

      const comparisonA = earlierA.journey.comparisons[0];
      const comparisonB = earlierB.journey.comparisons[0];
      assert.equal(comparisonA.interveningUnload, true);
      assert.equal(comparisonB.interveningUnload, true);
      assert.equal(comparisonA.downloadVersion, VERSION_B);
      assert.equal(comparisonA.status, "matches");
      assert.equal(comparisonB.downloadVersion, VERSION_A);
      assert.equal(comparisonB.status, "discontinuous");
      assert.equal(comparisonB.differs, true);
      assert.equal(comparisonA.loadStepIndex, comparisonB.loadStepIndex);
    });
  }
});

test("individual decisions retain setting-specific version changes and unresolved tails", async (t) => {
  const itemId = SUBJECTS[0];
  for (const [setting, expectedOutcome, expectedStatus] of [
    ["one-time", "approval-required", "unresolved"],
    ["one-time-plus-updates", "soft-warning", "completed"],
    ["never-ask", "soft-warning", "completed"],
  ]) {
    await t.test(`changed version under ${setting}`, () => {
      const downloadFacts = facts("download", itemId, VERSION_A, setting);
      const loadFacts = facts("load", itemId, VERSION_B, setting);
      assert.equal(decideApproval(downloadFacts).outcome, "allowed");
      assert.equal(decideApproval(loadFacts).outcome, expectedOutcome);

      const journey = explainApprovalJourneyVersionDiscontinuity({
        itemId,
        steps: [
          journeyStep("download", itemId, VERSION_A, setting),
          journeyStep("load", itemId, VERSION_B, setting),
        ],
      });
      assert.equal(journey.steps[1].outcome, expectedOutcome);
      assert.equal(journey.steps[1].status, expectedStatus);
      assert.equal(journey.comparisons[0].status, "discontinuous");
    });
  }

  await t.test(
    "missing latest facts do not fall back and later steps are hypothetical",
    () => {
      const result = explainApprovalJourneyVersionDiscontinuity({
        itemId,
        steps: [
          journeyStep("download", itemId, VERSION_A),
          { operation: "download" },
          journeyStep("unload", itemId, VERSION_A),
          journeyStep("load", itemId, VERSION_A),
        ],
      });
      assert.equal(result.firstUnresolvedStep, 1);
      assert.deepEqual(
        result.steps.map(({ outcome, status }) => [outcome, status]),
        [
          ["allowed", "completed"],
          ["unverified", "unresolved"],
          ["allowed", "hypothetical"],
          ["allowed", "hypothetical"],
        ],
      );
      assert.equal(result.comparisons[0].downloadStepIndex, 1);
      assert.equal(result.comparisons[0].downloadVersion, null);
      assert.equal(result.comparisons[0].status, "unresolved");
      assert.equal(result.comparisons[0].interveningUnload, true);
    },
  );
});
