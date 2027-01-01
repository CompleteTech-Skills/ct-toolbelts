import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { explainApprovalOperationGaps } from "../packages/core/src/approval-operation-gaps.ts";
import { summarizeApprovalRepeatedAttemptAmbiguity } from "../packages/core/src/approval-repeated-attempt-ambiguity.ts";

const VERSION = `sha256:${"a".repeat(64)}`;
const SCOPE_ID = "belt:synthetic-retry-review";
const TOOL_ALPHA = "server-alpha/check_links";
const TOOL_BETA = "server-beta/check_links";

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const entry of Object.values(value)) {
      deepFreeze(entry);
    }
  }
  return value;
}

function makeFacts(
  itemId,
  operation,
  {
    evidenceOperations = ["download", "load", "unload"],
    includeEvidence = true,
  } = {},
) {
  const base = {
    operation,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: "one-time",
    itemId,
    currentVersion: VERSION,
    isNewItem: false,
    scan: operation === "download" ? "missing" : "passed",
  };
  if (!includeEvidence) return deepFreeze(base);
  return deepFreeze({
    ...base,
    evidence: {
      valid: true,
      scope: "belt",
      scopeId: SCOPE_ID,
      setting: "one-time",
      operations: evidenceOperations,
      itemId,
      approvedVersion: VERSION,
    },
  });
}

function makeStageItem(itemId, operation, options) {
  const facts = makeFacts(itemId, operation, options);
  return deepFreeze({
    kind: "tool",
    itemId,
    version: VERSION,
    facts,
    decision: decideApproval(facts),
  });
}

function plainCounts(counts) {
  return counts.map(({ outcome, attempts, unmatchedAttempts }) => ({
    outcome,
    attempts,
    unmatchedAttempts,
  }));
}

function findGroup(groups, itemId) {
  const matches = groups.filter(
    (group) =>
      group.kind === "tool" &&
      group.itemId === itemId &&
      group.version === VERSION,
  );
  assert.equal(matches.length, 1, `expected exactly one group for ${itemId}`);
  return matches[0];
}

for (const itemId of [TOOL_ALPHA, TOOL_BETA]) {
  test(`${itemId}: varying which download repeat needs a question keeps summaries ambiguous and locates the stop`, async (t) => {
    const allowedDownload = makeStageItem(itemId, "download");
    const questionedDownload = makeStageItem(itemId, "download", {
      includeEvidence: false,
    });
    const allowedLoad = makeStageItem(itemId, "load");

    const questionFirstOrder = deepFreeze({
      download: [questionedDownload, allowedDownload],
      load: [allowedLoad],
    });
    const questionSecondOrder = deepFreeze({
      download: [allowedDownload, questionedDownload],
      load: [allowedLoad],
    });

    const summaryFirst =
      summarizeApprovalRepeatedAttemptAmbiguity(questionFirstOrder);
    const summarySecond =
      summarizeApprovalRepeatedAttemptAmbiguity(questionSecondOrder);

    assert.deepEqual(summaryFirst, summarySecond);
    assert.equal(Object.isFrozen(summaryFirst), true);

    const group = findGroup(summaryFirst, itemId);
    assert.equal(group.classification, "ambiguous-repeats");
    assert.equal(group.unmatchedAttempts, 1);
    assert.deepEqual(plainCounts(group.download), [
      { outcome: "allowed", attempts: 1, unmatchedAttempts: null },
      { outcome: "approval-required", attempts: 1, unmatchedAttempts: null },
    ]);
    assert.deepEqual(plainCounts(group.load), [
      { outcome: "allowed", attempts: 1, unmatchedAttempts: null },
    ]);

    const questionFirstFacts = [
      { operation: "download", facts: questionedDownload.facts },
      { operation: "download", facts: allowedDownload.facts },
      { operation: "load" },
      { operation: "unload", facts: makeFacts(itemId, "unload") },
    ];
    const questionSecondFacts = [
      { operation: "download", facts: allowedDownload.facts },
      { operation: "download", facts: questionedDownload.facts },
      { operation: "load" },
      { operation: "unload", facts: makeFacts(itemId, "unload") },
    ];
    const beforeFirst = structuredClone(questionFirstFacts);
    const beforeSecond = structuredClone(questionSecondFacts);

    await t.test("first repeat needs approval", () => {
      const review = explainApprovalOperationGaps({
        itemId,
        steps: questionFirstFacts,
      });
      assert.equal(Object.isFrozen(review), true);
      assert.equal(review.firstUnresolvedStep, 0);
      assert.deepEqual(
        review.steps.map(
          ({ operation, outcome, status, requiresHumanApproval }) => ({
            operation,
            outcome,
            status,
            requiresHumanApproval,
          }),
        ),
        [
          {
            operation: "download",
            outcome: "approval-required",
            status: "unresolved",
            requiresHumanApproval: true,
          },
          {
            operation: "download",
            outcome: "allowed",
            status: "hypothetical",
            requiresHumanApproval: false,
          },
          {
            operation: "load",
            outcome: "unverified",
            status: "hypothetical",
            requiresHumanApproval: true,
          },
          {
            operation: "unload",
            outcome: "allowed",
            status: "hypothetical",
            requiresHumanApproval: false,
          },
        ],
      );
      assert.match(review.steps[2].reason, /missing/i);
    });

    await t.test("second repeat needs approval", () => {
      const review = explainApprovalOperationGaps({
        itemId,
        steps: questionSecondFacts,
      });
      assert.equal(review.firstUnresolvedStep, 1);
      assert.deepEqual(
        review.steps.map(
          ({ operation, outcome, status, requiresHumanApproval }) => ({
            operation,
            outcome,
            status,
            requiresHumanApproval,
          }),
        ),
        [
          {
            operation: "download",
            outcome: "allowed",
            status: "completed",
            requiresHumanApproval: false,
          },
          {
            operation: "download",
            outcome: "approval-required",
            status: "unresolved",
            requiresHumanApproval: true,
          },
          {
            operation: "load",
            outcome: "unverified",
            status: "hypothetical",
            requiresHumanApproval: true,
          },
          {
            operation: "unload",
            outcome: "allowed",
            status: "hypothetical",
            requiresHumanApproval: false,
          },
        ],
      );
    });

    assert.deepEqual(questionFirstFacts, beforeFirst);
    assert.deepEqual(questionSecondFacts, beforeSecond);
  });

  test(`${itemId}: identical allowed download repeats remain interchangeable and cannot hide a missing load decision`, async (t) => {
    const firstDownload = makeStageItem(itemId, "download");
    const secondDownload = makeStageItem(itemId, "download");
    const allowedLoad = makeStageItem(itemId, "load");

    const summary = summarizeApprovalRepeatedAttemptAmbiguity(
      deepFreeze({
        download: [firstDownload, secondDownload],
        load: [allowedLoad],
      }),
    );
    const group = findGroup(summary, itemId);
    assert.equal(group.classification, "interchangeable-repeats");
    assert.equal(group.unmatchedAttempts, 1);
    assert.deepEqual(plainCounts(group.download), [
      { outcome: "allowed", attempts: 2, unmatchedAttempts: 1 },
    ]);
    assert.deepEqual(plainCounts(group.load), [
      { outcome: "allowed", attempts: 1, unmatchedAttempts: 0 },
    ]);

    await t.test("missing load facts stop the ordered review at load", () => {
      const review = explainApprovalOperationGaps({
        itemId,
        steps: [
          { operation: "download", facts: firstDownload.facts },
          { operation: "download", facts: secondDownload.facts },
          { operation: "load" },
          { operation: "unload", facts: makeFacts(itemId, "unload") },
        ],
      });
      assert.equal(review.firstUnresolvedStep, 2);
      assert.deepEqual(
        review.steps.map(({ operation, outcome, status }) => [
          operation,
          outcome,
          status,
        ]),
        [
          ["download", "allowed", "completed"],
          ["download", "allowed", "completed"],
          ["load", "unverified", "unresolved"],
          ["unload", "allowed", "hypothetical"],
        ],
      );
    });

    await t.test(
      "download-only evidence still leaves load requiring approval",
      () => {
        const downloadOnlyLoadFacts = makeFacts(itemId, "load", {
          evidenceOperations: ["download", "unload"],
        });
        const review = explainApprovalOperationGaps({
          itemId,
          steps: [
            { operation: "download", facts: firstDownload.facts },
            { operation: "download", facts: secondDownload.facts },
            { operation: "load", facts: downloadOnlyLoadFacts },
            { operation: "unload", facts: makeFacts(itemId, "unload") },
          ],
        });
        assert.equal(review.firstUnresolvedStep, 2);
        assert.deepEqual(
          review.steps.map(({ operation, outcome, status }) => [
            operation,
            outcome,
            status,
          ]),
          [
            ["download", "allowed", "completed"],
            ["download", "allowed", "completed"],
            ["load", "approval-required", "unresolved"],
            ["unload", "allowed", "hypothetical"],
          ],
        );
      },
    );
  });

  test(`${itemId}: an unmatched load stage leaves every download attempt unmatched`, () => {
    const allowedDownload = makeStageItem(itemId, "download");
    const questionedDownload = makeStageItem(itemId, "download", {
      includeEvidence: false,
    });

    const summary = summarizeApprovalRepeatedAttemptAmbiguity(
      deepFreeze({
        download: [allowedDownload, questionedDownload],
        load: [],
      }),
    );
    const group = findGroup(summary, itemId);
    assert.equal(group.classification, "unmatched");
    assert.equal(group.unmatchedAttempts, 2);
    assert.deepEqual(plainCounts(group.download), [
      { outcome: "allowed", attempts: 1, unmatchedAttempts: 1 },
      { outcome: "approval-required", attempts: 1, unmatchedAttempts: 1 },
    ]);
    assert.deepEqual(plainCounts(group.load), []);

    const review = explainApprovalOperationGaps({
      itemId,
      steps: [
        { operation: "download", facts: allowedDownload.facts },
        { operation: "download", facts: allowedDownload.facts },
        { operation: "load" },
      ],
    });
    assert.equal(review.firstUnresolvedStep, 2);
    assert.equal(review.steps[2].outcome, "unverified");
    assert.equal(review.steps[2].status, "unresolved");
  });
}

test("same-named tools on different servers remain isolated across summaries and ordered reviews", () => {
  const alphaAllowed = makeStageItem(TOOL_ALPHA, "download");
  const alphaQuestioned = makeStageItem(TOOL_ALPHA, "download", {
    includeEvidence: false,
  });
  const alphaLoad = makeStageItem(TOOL_ALPHA, "load");

  const betaAllowedFirst = makeStageItem(TOOL_BETA, "download");
  const betaAllowedSecond = makeStageItem(TOOL_BETA, "download");

  const summary = summarizeApprovalRepeatedAttemptAmbiguity(
    deepFreeze({
      download: [
        alphaAllowed,
        alphaQuestioned,
        betaAllowedFirst,
        betaAllowedSecond,
      ],
      load: [alphaLoad],
    }),
  );

  assert.equal(summary.length, 2);

  const alphaGroup = findGroup(summary, TOOL_ALPHA);
  assert.equal(alphaGroup.classification, "ambiguous-repeats");
  assert.equal(alphaGroup.unmatchedAttempts, 1);
  assert.deepEqual(plainCounts(alphaGroup.download), [
    { outcome: "allowed", attempts: 1, unmatchedAttempts: null },
    { outcome: "approval-required", attempts: 1, unmatchedAttempts: null },
  ]);
  assert.deepEqual(plainCounts(alphaGroup.load), [
    { outcome: "allowed", attempts: 1, unmatchedAttempts: null },
  ]);

  const betaGroup = findGroup(summary, TOOL_BETA);
  assert.equal(betaGroup.classification, "unmatched");
  assert.equal(betaGroup.unmatchedAttempts, 2);
  assert.deepEqual(plainCounts(betaGroup.download), [
    { outcome: "allowed", attempts: 2, unmatchedAttempts: 2 },
  ]);
  assert.deepEqual(plainCounts(betaGroup.load), []);

  const crossServerReview = explainApprovalOperationGaps({
    itemId: TOOL_BETA,
    steps: [
      { operation: "download", facts: betaAllowedFirst.facts },
      { operation: "load", facts: alphaLoad.facts },
      { operation: "unload", facts: makeFacts(TOOL_BETA, "unload") },
    ],
  });
  assert.equal(crossServerReview.firstUnresolvedStep, 1);
  assert.deepEqual(
    crossServerReview.steps.map(({ operation, outcome, status }) => [
      operation,
      outcome,
      status,
    ]),
    [
      ["download", "allowed", "completed"],
      ["load", "unverified", "unresolved"],
      ["unload", "allowed", "hypothetical"],
    ],
  );
  assert.match(crossServerReview.steps[1].reason, /different item/i);
});
