import test from "node:test";
import assert from "node:assert/strict";
import { compareWholeDeliveryEstimate } from "../packages/core/src/estimate-whole-delivery-comparison.ts";

test("compares a complete delivery after a summary is replaced by instructions", () => {
  const result = compareWholeDeliveryEstimate({
    source: "synthetic:matched-delivery",
    items: [
      { id: "skill:guide", context: "short summary" },
      { id: "tool:lookup", context: "tool definition" },
      { id: "skill:guide", context: "full instructions" },
    ],
    measuredTokens: 8,
  });

  assert.deepEqual(result, {
    source: "synthetic:matched-delivery",
    itemCount: 2,
    status: "measured",
    estimatedTokens: 9,
    measuredTokens: 8,
    signedError: 1,
    absoluteError: 1,
  });
  assert.equal(JSON.stringify(result).includes("full instructions"), false);
});

test("rounds each Unicode item separately and counts multiple tiny tools", () => {
  const result = compareWholeDeliveryEstimate({
    source: "synthetic:tiny-tools",
    items: [
      { id: "tool:a", context: "a" },
      { id: "tool:b", context: "😀bc" },
      { id: "tool:c", context: "tool" },
    ],
    measuredTokens: 0,
  });

  assert.equal(result.itemCount, 3);
  assert.equal(result.estimatedTokens, 3);
  assert.equal(result.measuredTokens, 0);
  assert.equal(result.signedError, 3);
  assert.equal(result.absoluteError, 3);
});

test("compares only the definitions looked up in a partial code-mode delivery", () => {
  const result = compareWholeDeliveryEstimate({
    source: "synthetic:code-mode-snapshot",
    items: [
      { id: "tool:alpha", context: "alpha definition" },
      { id: "tool:gamma", context: "gamma definition" },
    ],
    measuredTokens: 11,
  });

  assert.equal(result.itemCount, 2);
  assert.equal(result.estimatedTokens, 8);
  assert.equal(result.measuredTokens, 11);
  assert.equal(result.signedError, -3);
  assert.equal(result.absoluteError, 3);
});

test("keeps a missing delivery observation distinct from a measured zero", () => {
  const input = {
    source: "synthetic:unobserved-delivery",
    items: [{ id: "tool:one", context: "abcd" }],
  };
  const missing = compareWholeDeliveryEstimate(input);
  const zero = compareWholeDeliveryEstimate({ ...input, measuredTokens: 0 });

  assert.deepEqual(missing, {
    source: "synthetic:unobserved-delivery",
    itemCount: 1,
    status: "unknown",
    estimatedTokens: 1,
    measuredTokens: null,
    signedError: null,
    absoluteError: null,
  });
  assert.equal(zero.status, "measured");
  assert.equal(zero.measuredTokens, 0);
  assert.equal(zero.signedError, 1);
});

test("repeated delivered identities use the final context", () => {
  const result = compareWholeDeliveryEstimate({
    source: "synthetic:repeated-identity",
    items: [
      { id: "tool:repeat", context: "old text" },
      { id: "tool:repeat", context: "abcd" },
    ],
    measuredTokens: 1,
  });

  assert.equal(result.itemCount, 1);
  assert.equal(result.estimatedTokens, 1);
  assert.equal(result.signedError, 0);
});

test("validates source, item identities, texts, and measured total", () => {
  assert.throws(
    () => compareWholeDeliveryEstimate({ source: " ", items: [] }),
    /source/i,
  );
  assert.throws(
    () =>
      compareWholeDeliveryEstimate({
        source: "synthetic",
        items: [{ id: " ", context: "x" }],
      }),
    /id/i,
  );
  assert.throws(
    () =>
      compareWholeDeliveryEstimate({
        source: "synthetic",
        items: [{ id: "x", context: 1 }],
      }),
    /context/i,
  );
  assert.throws(
    () =>
      compareWholeDeliveryEstimate({
        source: "synthetic",
        items: [],
        measuredTokens: -1,
      }),
    /measuredTokens/i,
  );
});
