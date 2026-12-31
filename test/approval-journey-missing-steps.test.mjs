import test from "node:test";
import assert from "node:assert/strict";
import { explainApprovalOperationGaps } from "../packages/core/src/approval-operation-gaps.ts";

const itemId = "skill:writer";
const baseEvidence = Object.freeze({
  valid: true,
  scope: "belt",
  scopeId: "belt:alpha",
  setting: "one-time-plus-updates",
  operations: Object.freeze(["search", "download", "load", "unload"]),
  itemId,
  approvedVersion: "v1",
});

function facts(operation, overrides = {}) {
  return {
    scope: "belt",
    scopeId: "belt:alpha",
    setting: "one-time-plus-updates",
    operation,
    itemId,
    currentVersion: "v1",
    isNewItem: false,
    scan: "passed",
    evidence: baseEvidence,
    ...overrides,
  };
}

function step(operation, overrides = {}) {
  return { operation, facts: facts(operation, overrides) };
}

function deepFreeze(value) {
  if (value === null || typeof value !== "object") {
    return value;
  }
  for (const key of Object.keys(value)) {
    deepFreeze(value[key]);
  }
  return Object.freeze(value);
}

test("sparse array hole at first step matches JSON round trip and rejects with TypeError naming index 0", () => {
  // eslint-disable-next-line no-sparse-arrays
  const withHole = [, step("download"), step("load")];
  assert.equal(Object.hasOwn(withHole, 0), false);

  const roundTripped = JSON.parse(JSON.stringify(withHole));
  assert.equal(roundTripped[0], null);

  for (const [label, steps] of [
    ["hole", withHole],
    ["json-null", roundTripped],
  ]) {
    assert.throws(
      () => explainApprovalOperationGaps({ itemId, steps }),
      (error) => {
        assert.ok(
          error instanceof TypeError,
          `${label} should throw TypeError`,
        );
        assert.match(
          error.message,
          /\b0\b/,
          `${label} should identify index 0`,
        );
        return true;
      },
    );
  }
});

test("sparse array hole in middle step matches JSON round trip and rejects with TypeError naming its index", () => {
  // eslint-disable-next-line no-sparse-arrays
  const withHole = [step("search"), , step("load"), step("unload")];
  assert.equal(Object.hasOwn(withHole, 1), false);

  const roundTripped = JSON.parse(JSON.stringify(withHole));
  assert.equal(roundTripped[1], null);

  for (const [label, steps] of [
    ["hole", withHole],
    ["json-null", roundTripped],
  ]) {
    assert.throws(
      () => explainApprovalOperationGaps({ itemId, steps }),
      (error) => {
        assert.ok(
          error instanceof TypeError,
          `${label} should throw TypeError`,
        );
        assert.match(
          error.message,
          /\b1\b/,
          `${label} should identify index 1`,
        );
        return true;
      },
    );
  }
});

test("undefined entry or unrecognized operation rejects with TypeError naming the step index", () => {
  const cases = [
    ["explicit undefined at 0", [undefined, step("load")], /\b0\b/],
    ["null at 2", [step("search"), step("download"), null], /\b2\b/],
    [
      "missing operation at 1",
      [step("search"), { facts: facts("download") }],
      /\b1\b/,
    ],
    [
      "unknown operation at 1",
      [step("search"), { operation: "publish", facts: facts("load") }],
      /\b1\b/,
    ],
    ["non-object entry at 1", [step("search"), "download"], /\b1\b/],
  ];

  for (const [label, steps, indexPattern] of cases) {
    assert.throws(
      () => explainApprovalOperationGaps({ itemId, steps }),
      (error) => {
        assert.ok(
          error instanceof TypeError,
          `${label} should throw TypeError`,
        );
        assert.match(
          error.message,
          indexPattern,
          `${label} should identify its step index`,
        );
        return true;
      },
    );
  }
});

test("known operation with missing or null facts at first step keeps position unresolved and later steps hypothetical", () => {
  for (const [label, firstStep] of [
    ["omitted facts", { operation: "search" }],
    ["undefined facts", { operation: "search", facts: undefined }],
    ["null facts", { operation: "search", facts: null }],
  ]) {
    const result = explainApprovalOperationGaps({
      itemId,
      steps: [firstStep, step("download", { scan: "failed" }), step("load")],
    });

    assert.equal(result.firstUnresolvedStep, 0, label);
    assert.deepEqual(
      result.steps.map(({ index, operation, outcome, status }) => [
        index,
        operation,
        outcome,
        status,
      ]),
      [
        [0, "search", "unverified", "unresolved"],
        [1, "download", "paused", "hypothetical"],
        [2, "load", "allowed", "hypothetical"],
      ],
      label,
    );
    assert.match(result.steps[0].reason, /missing/i, label);
    assert.match(result.steps[1].reason, /scan failed/i, label);
  }
});

test("known operation with missing or null facts in middle step preserves later failed scan pause", () => {
  for (const [label, middleStep] of [
    ["omitted facts", { operation: "download" }],
    ["null facts", { operation: "download", facts: null }],
  ]) {
    const result = explainApprovalOperationGaps({
      itemId,
      steps: [
        step("search"),
        middleStep,
        step("load", { scan: "failed" }),
        step("unload"),
      ],
    });

    assert.equal(result.firstUnresolvedStep, 1, label);
    assert.deepEqual(
      result.steps.map(({ index, operation, outcome, status }) => [
        index,
        operation,
        outcome,
        status,
      ]),
      [
        [0, "search", "allowed", "completed"],
        [1, "download", "unverified", "unresolved"],
        [2, "load", "paused", "hypothetical"],
        [3, "unload", "allowed", "hypothetical"],
      ],
      label,
    );
    assert.match(result.steps[1].reason, /missing/i, label);
    assert.match(result.steps[2].reason, /scan failed/i, label);
  }
});

test("deeply frozen valid inputs remain immutable and delegate to decideApproval", () => {
  const input = deepFreeze({
    itemId,
    steps: [
      step("search"),
      step("download", { scan: "missing" }),
      step("load", { currentVersion: "v2" }),
      step("unload"),
    ],
  });

  const result = explainApprovalOperationGaps(input);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.steps), true);
  assert.equal(result.firstUnresolvedStep, null);
  assert.deepEqual(
    result.steps.map(({ index, operation, outcome, status }) => [
      index,
      operation,
      outcome,
      status,
    ]),
    [
      [0, "search", "allowed", "completed"],
      [1, "download", "allowed", "completed"],
      [2, "load", "soft-warning", "completed"],
      [3, "unload", "allowed", "completed"],
    ],
  );
  for (const entry of result.steps) {
    assert.equal(Object.isFrozen(entry), true);
  }
});
