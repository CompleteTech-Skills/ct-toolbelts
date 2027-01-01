import assert from "node:assert/strict";
import test from "node:test";
import { compareApprovalCorrectionContinuity } from "../packages/core/src/approval-correction-continuity.ts";

const ITEM = "tool:site-tools:check_links";
const NAMESAKE = "tool:site-tools:check_links_v2";

function step(operation, version = "v1", itemId = ITEM) {
  return {
    operation,
    facts: {
      operation,
      scope: "belt",
      scopeId: "belt:review",
      setting: "one-time-plus-updates",
      itemId,
      ...(operation === "search" ? {} : { currentVersion: version }),
      ...(operation === "download" || operation === "load"
        ? { isNewItem: false, scan: "passed" }
        : {}),
      evidence: {
        valid: true,
        scope: "belt",
        scopeId: "belt:review",
        setting: "one-time-plus-updates",
        operations: ["search", "download", "load", "unload"],
        itemId,
        approvedVersion: "v1",
      },
    },
  };
}

function history(steps) {
  return { itemId: ITEM, steps };
}

test("approval correction does not restore continuity across loads, unloads, or a replacement download", () => {
  const incomplete = history([
    step("download", "v1"),
    { operation: "load" },
    step("load", "v2"),
    step("unload"),
    step("download", "v2"),
    step("load", "v2"),
  ]);
  const corrected = history([
    step("download", "v1"),
    step("load", "v2"),
    step("load", "v2"),
    step("unload"),
    step("download", "v2"),
    step("load", "v2"),
  ]);

  const result = compareApprovalCorrectionContinuity(incomplete, corrected);
  assert.deepEqual(result.correction.review, {
    previous: [1],
    next: [],
  });
  assert.equal(result.correction.earlierQuestionResolved, null);
  assert.deepEqual(result.previousContinuity, null);
  assert.deepEqual(
    result.nextContinuity.comparisons.map((comparison) => [
      comparison.loadStepIndex,
      comparison.downloadStepIndex,
      comparison.status,
      comparison.interveningUnload,
    ]),
    [
      [1, 0, "discontinuous", false],
      [2, 0, "discontinuous", false],
      [5, 4, "matches", false],
    ],
  );
  assert.deepEqual(result.nextDiscontinuousLoadPositions, [1, 2]);
  assert.equal(result.nextContinuity.steps[1].outcome, "soft-warning");
  assert.equal(result.nextContinuity.steps[1].requiresHumanApproval, false);
});

test("an intervening unload is retained and the most recent download replaces the earlier version", () => {
  const same = history([
    step("download", "v1"),
    step("load", "v1"),
    step("unload", "v1"),
    step("download", "v2"),
    step("load", "v1"),
  ]);
  const result = compareApprovalCorrectionContinuity(same, same);

  assert.deepEqual(
    result.nextContinuity.comparisons.map((comparison) => [
      comparison.downloadStepIndex,
      comparison.loadStepIndex,
      comparison.status,
      comparison.interveningUnload,
    ]),
    [
      [0, 1, "matches", false],
      [3, 4, "discontinuous", false],
    ],
  );
  assert.deepEqual(result.nextDiscontinuousLoadPositions, [4]);
});

test("missing version evidence and a namesake item remain unresolved", () => {
  const blankVersionDownload = step("download", "");
  const missing = history([blankVersionDownload, step("load", "v1")]);
  const namesake = history([
    step("download", "v1", NAMESAKE),
    step("load", "v1"),
  ]);

  const missingResult = compareApprovalCorrectionContinuity(missing, missing);
  assert.equal(
    missingResult.nextContinuity.comparisons[0].status,
    "unresolved",
  );
  assert.equal(missingResult.nextDiscontinuousLoadPositions.length, 0);

  const namesakeResult = compareApprovalCorrectionContinuity(
    namesake,
    namesake,
  );
  assert.equal(
    namesakeResult.nextContinuity.comparisons[0].status,
    "unresolved",
  );
  assert.match(
    namesakeResult.nextContinuity.comparisons[0].reason,
    /different item/i,
  );
  assert.deepEqual(namesakeResult.nextDiscontinuousLoadPositions, []);
});

test("an invalid history cannot produce a positive resolution claim", () => {
  const malformed = history([
    { operation: "download", facts: { operation: "load" } },
    step("load", "v1"),
  ]);
  const corrected = history([step("download", "v1"), step("load", "v1")]);
  const result = compareApprovalCorrectionContinuity(malformed, corrected);

  assert.deepEqual(result.correction.review, { previous: [0], next: [] });
  assert.equal(result.correction.revision, null);
  assert.equal(result.correction.earlierQuestionResolved, null);
  assert.equal(result.previousContinuity, null);
  assert.deepEqual(
    result.nextContinuity.comparisons.map((comparison) => comparison.status),
    ["matches"],
  );
});
