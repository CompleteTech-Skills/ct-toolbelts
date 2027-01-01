import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { summarizeApprovalRepeatedAttemptAmbiguity } from "../packages/core/src/approval-repeated-attempt-ambiguity.ts";
import { explainApprovalJourneyVersionDiscontinuity } from "../packages/core/src/approval-journey-version-discontinuity.ts";

const VERSION_A = `sha256:${"a".repeat(64)}`;
const VERSION_B = `sha256:${"b".repeat(64)}`;
const SERVER = "site-tools";
const TOOL_NAMES = ["check_links", "scan_page"];

function facts(operation, itemId, version, { evidence = true } = {}) {
  return {
    operation,
    scope: "belt",
    scopeId: "belt:site-review",
    setting: "one-time",
    itemId,
    currentVersion: version,
    isNewItem: false,
    scan: operation === "download" ? "missing" : "passed",
    ...(evidence
      ? {
          evidence: {
            valid: true,
            scope: "belt",
            scopeId: "belt:site-review",
            setting: "one-time",
            operations: [operation],
            itemId,
            approvedVersion: version,
          },
        }
      : {}),
  };
}

function stageItem(operation, itemId, version, options) {
  const suppliedFacts = facts(operation, itemId, version, options);
  return {
    kind: "tool",
    itemId,
    version,
    facts: suppliedFacts,
    decision: decideApproval(suppliedFacts),
  };
}

function step(operation, itemId, version, options) {
  return { operation, facts: facts(operation, itemId, version, options) };
}

function history(order, toolName) {
  const itemId = `${SERVER}/${toolName}`;
  const downloads = order.map((version, index) =>
    stageItem("download", itemId, version, {
      // The latest attempt for each version has no matching approval, keeping
      // aggregate summaries ambiguous while outcomes come from the rule.
      evidence: index !== order.lastIndexOf(version),
    }),
  );
  const loads = [
    stageItem("load", itemId, VERSION_A),
    stageItem("load", itemId, VERSION_B),
  ];
  const summary = summarizeApprovalRepeatedAttemptAmbiguity({
    download: downloads,
    load: loads,
  });
  const journey = explainApprovalJourneyVersionDiscontinuity({
    itemId,
    steps: [
      ...order.map((version) => step("download", itemId, version)),
      step("unload", itemId, order.at(-1)),
      step("load", itemId, VERSION_A),
    ],
  });
  return { itemId, summary, journey };
}

test("aggregate retry ambiguity stays visible while chronology finds the preceding version", () => {
  const histories = [
    ...TOOL_NAMES.map((toolName) =>
      history([VERSION_A, VERSION_B, VERSION_A, VERSION_B], toolName),
    ),
    ...TOOL_NAMES.map((toolName) =>
      history([VERSION_B, VERSION_A, VERSION_B, VERSION_A], toolName),
    ),
  ];
  const [firstToolFirst, secondToolFirst, firstToolSecond, secondToolSecond] =
    histories;

  for (const result of histories) {
    const versionAGroup = result.summary.find(
      (group) => group.itemId === result.itemId && group.version === VERSION_A,
    );
    assert.equal(versionAGroup.classification, "ambiguous-repeats");
    assert.equal(versionAGroup.download.length, 2);
    const versionBGroup = result.summary.find(
      (group) => group.itemId === result.itemId && group.version === VERSION_B,
    );
    assert.equal(versionBGroup.classification, "ambiguous-repeats");
    assert.deepEqual(
      versionAGroup.download.map(({ outcome }) => outcome),
      ["allowed", "approval-required"],
    );
    assert.equal(result.journey.comparisons[0].interveningUnload, true);
  }

  for (const [left, right] of [
    [firstToolFirst, firstToolSecond],
    [secondToolFirst, secondToolSecond],
  ]) {
    assert.deepEqual(
      [...left.summary].sort((a, b) => a.version.localeCompare(b.version)),
      [...right.summary].sort((a, b) => a.version.localeCompare(b.version)),
    );
    assert.equal(left.itemId.split("/")[0], right.itemId.split("/")[0]);
    assert.equal(left.journey.comparisons[0].downloadVersion, VERSION_B);
    assert.equal(left.journey.comparisons[0].status, "discontinuous");
    assert.equal(left.journey.comparisons[0].differs, true);
    assert.equal(right.journey.comparisons[0].downloadVersion, VERSION_A);
    assert.equal(right.journey.comparisons[0].status, "matches");
  }

  assert.notEqual(firstToolFirst.itemId, secondToolFirst.itemId);
  assert.deepEqual(
    histories.slice(0, 2).map(({ itemId }) => itemId),
    [`${SERVER}/check_links`, `${SERVER}/scan_page`],
  );
});

test("missing latest download evidence cannot authorize and blocks fallback to an older version", () => {
  const itemId = `${SERVER}/check_links`;
  const oldDownload = step("download", itemId, VERSION_A);
  const missingEvidenceFacts = facts("download", itemId, VERSION_B, {
    evidence: false,
  });
  const missingDownload = {
    operation: "download",
    facts: missingEvidenceFacts,
  };
  const result = explainApprovalJourneyVersionDiscontinuity({
    itemId,
    steps: [oldDownload, missingDownload, step("load", itemId, VERSION_A)],
  });

  assert.equal(
    decideApproval(missingEvidenceFacts).outcome,
    "approval-required",
  );
  assert.equal(result.steps[1].outcome, "approval-required");
  assert.equal(result.comparisons[0].downloadStepIndex, 1);
  assert.equal(result.comparisons[0].downloadVersion, VERSION_B);
  assert.equal(result.comparisons[0].loadVersion, VERSION_A);
  assert.equal(result.comparisons[0].status, "discontinuous");
  assert.equal(result.firstUnresolvedStep, 1);
});

test("missing download facts and mismatched named-tool identity stay unresolved", () => {
  const itemId = `${SERVER}/scan_page`;
  const missingJourney = explainApprovalJourneyVersionDiscontinuity({
    itemId,
    steps: [{ operation: "download" }, step("load", itemId, VERSION_A)],
  });
  assert.equal(missingJourney.comparisons[0].status, "unresolved");
  assert.equal(missingJourney.comparisons[0].downloadVersion, null);
  assert.equal(missingJourney.steps[0].outcome, "unverified");

  const mismatched = explainApprovalJourneyVersionDiscontinuity({
    itemId,
    steps: [
      step("download", `${SERVER}/check_links`, VERSION_A),
      step("load", itemId, VERSION_A),
    ],
  });
  assert.equal(mismatched.comparisons[0].status, "unresolved");
  assert.equal(mismatched.comparisons[0].downloadVersion, null);
  assert.match(mismatched.comparisons[0].reason, /different item/i);
});
