import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { describeWarningTransition } from "../packages/picker/src/warning-transition-causes.ts";

const options = {
  estimate: true,
  personPresent: true,
  usageBasis: "estimated",
  contextBasis: "user-setting",
};

function score(itemCount, tokens, capacity) {
  const items = Array.from({ length: itemCount }, (_, index) => ({
    kind: "skill",
    tokens: tokens / itemCount,
    loaded: true,
    inContext: true,
    resident: capacity?.free !== undefined,
  }));
  return calculateLoadScore({
    items,
    ...(capacity?.free !== undefined
      ? { freeContext: capacity.free }
      : capacity?.total !== undefined
        ? { totalContext: capacity.total }
        : {}),
  });
}

function textOf(node) {
  return typeof node === "string" ? node : node.children.map(textOf).join(" ");
}

test("compares every changed input when a smaller window raises the warning despite fewer items", () => {
  const result = describeWarningTransition({
    prior: score(20, 10_000, { total: 100_000 }),
    current: score(10, 8_000, { total: 40_000 }),
    options,
  });
  const text = textOf(result.section);
  assert.equal(result.priorWarning.level, "warning");
  assert.equal(result.currentWarning.level, "slow-down");
  assert.match(text, /items fell from 20 to 10/);
  assert.match(text, /tokens fell from 10000 to 8000/);
  assert.match(text, /available space fell from 100000 to 40000/);
  assert.match(text, /warning change is not attributed to one input/);
  assert.match(text, /item sizes are estimated/);
});

test("describes a larger load and more available space together", () => {
  const result = describeWarningTransition({
    prior: score(4, 4_000, { total: 20_000 }),
    current: score(8, 12_000, { total: 100_000 }),
    options,
  });
  const text = textOf(result.section);
  assert.match(text, /items rose from 4 to 8/);
  assert.match(text, /tokens rose from 4000 to 12000/);
  assert.match(text, /available space rose from 20000 to 100000/);
});

test("uses the displayed half-up score level across a threshold", () => {
  const result = describeWarningTransition({
    prior: score(1, 9_776, { total: 100_000 }),
    current: score(1, 9_784, { total: 100_000 }),
    options: { ...options, estimate: false, usageBasis: "reported" },
  });
  assert.equal(result.priorWarning.score, "24.9");
  assert.equal(result.priorWarning.level, "good");
  assert.equal(result.currentWarning.score, "25");
  assert.equal(result.currentWarning.level, "warning");
});

test("marks unknown capacity explicitly while still comparing known load values", () => {
  const result = describeWarningTransition({
    prior: score(2, 1_000, { total: 10_000 }),
    current: score(3, 2_000, undefined),
    options: { ...options, contextBasis: "unknown", contextEstimate: true },
  });
  const text = textOf(result.section);
  assert.equal(result.currentWarning.level, null);
  assert.match(text, /available space is unknown/);
  assert.match(text, /items rose from 2 to 3/);
  assert.match(text, /tokens rose from 1000 to 2000/);
  assert.match(text, /context capacity is unknown/);
});
