import test from "node:test";
import assert from "node:assert/strict";
import { summarizeBalancedEstimateErrors } from "../packages/core/src/estimate-balanced-errors.ts";

test("shows equal and opposite item errors when paired totals cancel", () => {
  const result = summarizeBalancedEstimateErrors([
    {
      id: "synthetic-over",
      context: "abcdefgh",
      measuredTokens: 1,
      source: "synthetic:cancel-pair",
    },
    {
      id: "synthetic-under",
      context: "abcd",
      measuredTokens: 2,
      source: "synthetic:cancel-pair",
    },
  ]);

  assert.deepEqual(result, {
    paired: {
      itemCount: 2,
      estimatedTokens: 3,
      measuredTokens: 3,
      netError: 0,
      overestimatedTokens: 1,
      underestimatedTokens: 1,
    },
    unmeasured: { itemCount: 0, estimatedTokens: 0 },
    largestAbsoluteMisses: [
      { id: "synthetic-over", signedError: 1, absoluteError: 1 },
      { id: "synthetic-under", signedError: -1, absoluteError: 1 },
    ],
  });
});

test("counts a measured zero as paired and reports unknown coverage separately", () => {
  const result = summarizeBalancedEstimateErrors([
    {
      id: "synthetic-zero",
      context: "abcd",
      measuredTokens: 0,
      source: "synthetic:zero-and-unknown",
    },
    {
      id: "synthetic-unknown",
      context: "abcdefgh",
      measuredTokens: null,
      source: "synthetic:zero-and-unknown",
    },
  ]);

  assert.deepEqual(result, {
    paired: {
      itemCount: 1,
      estimatedTokens: 1,
      measuredTokens: 0,
      netError: 1,
      overestimatedTokens: 1,
      underestimatedTokens: 0,
    },
    unmeasured: { itemCount: 1, estimatedTokens: 2 },
    largestAbsoluteMisses: [
      { id: "synthetic-zero", signedError: 1, absoluteError: 1 },
    ],
  });
});

test("returns zero paired totals and preserves coverage when every measurement is unknown", () => {
  const result = summarizeBalancedEstimateErrors([
    {
      id: "synthetic-unknown-a",
      context: "a",
      source: "synthetic:unknown-only",
    },
    {
      id: "synthetic-unknown-b",
      context: "abcdefgh",
      measuredTokens: undefined,
      source: "synthetic:unknown-only",
    },
  ]);

  assert.deepEqual(result, {
    paired: {
      itemCount: 0,
      estimatedTokens: 0,
      measuredTokens: 0,
      netError: 0,
      overestimatedTokens: 0,
      underestimatedTokens: 0,
    },
    unmeasured: { itemCount: 2, estimatedTokens: 3 },
    largestAbsoluteMisses: [],
  });
});

test("reports every tied largest miss and uses each short Unicode item's rounded estimate", () => {
  const result = summarizeBalancedEstimateErrors([
    {
      id: "synthetic-unicode-a",
      context: "a𐐷bc",
      measuredTokens: 0,
      source: "synthetic:unicode-ties",
    },
    {
      id: "synthetic-unicode-b",
      context: "é🙂x",
      measuredTokens: 2,
      source: "synthetic:unicode-ties",
    },
    {
      id: "synthetic-smaller",
      context: "xy",
      measuredTokens: 1,
      source: "synthetic:unicode-ties",
    },
  ]);

  assert.deepEqual(result.paired, {
    itemCount: 3,
    estimatedTokens: 3,
    measuredTokens: 3,
    netError: 0,
    overestimatedTokens: 1,
    underestimatedTokens: 1,
  });
  assert.deepEqual(result.largestAbsoluteMisses, [
    { id: "synthetic-unicode-a", signedError: 1, absoluteError: 1 },
    { id: "synthetic-unicode-b", signedError: -1, absoluteError: 1 },
  ]);
});

test("does not return supplied context text", () => {
  const context = "synthetic secret context text";
  const result = summarizeBalancedEstimateErrors([
    {
      id: "synthetic-redacted",
      context,
      measuredTokens: 1,
      source: "synthetic:redaction",
    },
  ]);

  assert.equal(JSON.stringify(result).includes(context), false);
  assert.equal(JSON.stringify(result).includes("context"), false);
});
