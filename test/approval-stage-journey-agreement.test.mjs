import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { compareApprovalDownloadLoadStages } from "../packages/core/src/approval-download-load-stages.ts";
import { explainApprovalOperationGaps } from "../packages/core/src/approval-operation-gaps.ts";

const revision1 =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";
const revision2 =
  "sha256:2222222222222222222222222222222222222222222222222222222222222222";
const scopeId = "belt:writing";

function evidence(setting, itemId, approvedVersion, operations) {
  return {
    valid: true,
    scope: "belt",
    scopeId,
    setting,
    operations,
    ...(setting === "never-ask" ? {} : { itemId, approvedVersion }),
  };
}

function facts(itemId, version, operation, overrides = {}) {
  const setting = overrides.setting ?? "one-time-plus-updates";
  return {
    scope: "belt",
    scopeId,
    setting,
    operation,
    itemId,
    currentVersion: version,
    isNewItem: false,
    scan: operation === "download" ? "missing" : "passed",
    evidence: evidence(setting, itemId, revision1, [
      "search",
      "download",
      "load",
    ]),
    ...overrides,
  };
}

function stage(kind, itemId, version, operation, stageFacts) {
  return {
    kind,
    itemId,
    version,
    facts: stageFacts,
    decision: decideApproval(stageFacts),
  };
}

function assertSameDecision(actual, direct, label) {
  assert.deepEqual(
    {
      outcome: actual.outcome,
      reason: actual.reason,
      requiresHumanApproval: actual.requiresHumanApproval,
    },
    direct,
    label,
  );
}

test("stage comparison and ordered journey agree while unresolved steps stay hypothetical", () => {
  const items = [
    { kind: "skill", itemId: "skill:writer" },
    { kind: "tool", itemId: "server:docs/tool:search" },
  ];
  const download = items.map(({ kind, itemId }) =>
    stage(
      kind,
      itemId,
      revision1,
      "download",
      facts(itemId, revision1, "download", {
        evidence: undefined,
      }),
    ),
  );
  const load = items.map(({ kind, itemId }) =>
    stage(kind, itemId, revision1, "load", facts(itemId, revision1, "load")),
  );
  const comparison = compareApprovalDownloadLoadStages({ download, load });

  assert.deepEqual(
    comparison.map(({ kind, itemId, version, match }) => [
      kind,
      itemId,
      version,
      match,
    ]),
    items.map(({ kind, itemId }) => [kind, itemId, revision1, "paired"]),
  );

  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    const searchFacts = facts(item.itemId, revision1, "search", {
      evidence: undefined,
      currentVersion: undefined,
      isNewItem: undefined,
      scan: undefined,
    });
    const journey = explainApprovalOperationGaps({
      itemId: item.itemId,
      steps: [
        { operation: "search", facts: searchFacts },
        { operation: "download", facts: download[index].facts },
        { operation: "load", facts: load[index].facts },
      ],
    });
    const row = comparison[index];

    assertSameDecision(
      row.download,
      decideApproval(download[index].facts),
      `${item.itemId} download`,
    );
    assertSameDecision(
      row.load,
      decideApproval(load[index].facts),
      `${item.itemId} load`,
    );
    assertSameDecision(
      journey.steps[0],
      decideApproval(searchFacts),
      `${item.itemId} search`,
    );
    assertSameDecision(
      journey.steps[1],
      row.download,
      `${item.itemId} journey download`,
    );
    assertSameDecision(
      journey.steps[2],
      row.load,
      `${item.itemId} journey load`,
    );
    assert.deepEqual(
      journey.steps.map(({ outcome, status }) => [outcome, status]),
      [
        ["approval-required", "unresolved"],
        ["approval-required", "hypothetical"],
        ["allowed", "hypothetical"],
      ],
      item.itemId,
    );
    assert.equal(journey.firstUnresolvedStep, 0);
  }
});

test("an update between download and load is an exact-revision mismatch and a hypothetical warning", () => {
  const itemId = "skill:writer";
  const downloadFacts = facts(itemId, revision1, "download");
  const loadFacts = facts(itemId, revision2, "load");
  const comparison = compareApprovalDownloadLoadStages({
    download: [stage("skill", itemId, revision1, "download", downloadFacts)],
    load: [stage("skill", itemId, revision2, "load", loadFacts)],
  });
  const journey = explainApprovalOperationGaps({
    itemId,
    steps: [
      {
        operation: "search",
        facts: facts(itemId, revision1, "search", { evidence: undefined }),
      },
      { operation: "download", facts: downloadFacts },
      { operation: "load", facts: loadFacts },
    ],
  });

  assert.deepEqual(
    comparison.map(({ version, match }) => [version, match]),
    [
      [revision1, "download-only"],
      [revision2, "load-only"],
    ],
  );
  assert.equal(comparison[0].download.outcome, "allowed");
  assert.equal(comparison[1].load.outcome, "soft-warning");
  assert.equal(journey.steps[2].outcome, comparison[1].load.outcome);
  assert.equal(journey.steps[2].reason, comparison[1].load.reason);
  assert.equal(journey.steps[2].status, "hypothetical");
});

test("new belt members follow continuing settings and a failed scan remains paused", () => {
  for (const [setting, expected] of [
    ["one-time-plus-updates", "approval-required"],
    ["never-ask", "allowed"],
  ]) {
    const itemId = `skill:new-${setting}`;
    const newFacts = facts(itemId, revision1, "load", {
      setting,
      isNewItem: true,
      evidence: evidence(setting, "skill:existing", revision1, ["load"]),
    });
    const journey = explainApprovalOperationGaps({
      itemId,
      steps: [{ operation: "load", facts: newFacts }],
    });
    const direct = decideApproval(newFacts);
    assertSameDecision(journey.steps[0], direct, `${setting} new member`);
    assert.equal(journey.steps[0].outcome, expected, setting);
    assert.equal(
      journey.steps[0].status,
      expected === "allowed" ? "completed" : "unresolved",
    );
  }

  const itemId = "skill:paused";
  const failedFacts = facts(itemId, revision1, "download", {
    scan: "failed",
    evidence: evidence("never-ask", itemId, revision1, ["load"]),
  });
  const comparison = compareApprovalDownloadLoadStages({
    download: [stage("skill", itemId, revision1, "download", failedFacts)],
    load: [],
  });
  const journey = explainApprovalOperationGaps({
    itemId,
    steps: [
      { operation: "download", facts: failedFacts },
      {
        operation: "load",
        facts: facts(itemId, revision1, "load", {
          scan: "failed",
          setting: "never-ask",
        }),
      },
    ],
  });

  assert.equal(comparison[0].download.outcome, "paused");
  assert.equal(journey.steps[0].outcome, comparison[0].download.outcome);
  assert.equal(journey.steps[0].status, "unresolved");
  assert.equal(journey.steps[1].outcome, "paused");
  assert.equal(journey.steps[1].status, "hypothetical");
});
