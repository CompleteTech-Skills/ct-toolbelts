import test from "node:test";
import assert from "node:assert/strict";
import { estimateRoundingContribution } from "../packages/core/src/estimate-rounding-contribution.ts";

test("uses last current context for repeated IDs and separates rounding from signed error", () => {
  // Synthetic inputs exercise arithmetic only; they are not tokenizer evidence.
  const firstText = "old";
  const expandedText = "a🧭bcde"; // 6 code points -> 2 estimated tokens
  const otherText = "xy"; // 2 code points -> 1 estimated token

  const result = estimateRoundingContribution([
    { id: "expanded", context: firstText, measuredTokens: 1 },
    { id: "other", context: otherText, measuredTokens: 2 },
    { id: "expanded", context: expandedText, measuredTokens: 4 },
  ]);

  assert.deepEqual(result, {
    itemCount: 2,
    totalCodePoints: 8,
    perItemRoundedTotal: 3,
    combinedRoundedTotal: 2,
    roundingDifference: 1,
    measuredItemCount: 2,
    unknownItemCount: 0,
    measuredTokensTotal: 6,
    signedError: -3,
    remainingSignedError: -4,
  });
  assert.equal(
    result.roundingDifference + result.remainingSignedError,
    result.signedError,
  );
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(firstText), false);
  assert.equal(serialized.includes(expandedText), false);
  assert.equal(serialized.includes(otherText), false);
  assert.equal(serialized.includes("context"), false);
});

test("all four length remainders contribute the expected separate rounding", () => {
  // Synthetic code point lengths cover every remainder modulo four.
  for (const length of [4, 5, 6, 7]) {
    const context = "x".repeat(length);
    const result = estimateRoundingContribution([
      { id: `synthetic-${length}`, context },
    ]);
    assert.equal(result.totalCodePoints, length);
    assert.equal(result.perItemRoundedTotal, Math.ceil(length / 4));
    assert.equal(result.combinedRoundedTotal, Math.ceil(length / 4));
    assert.equal(result.roundingDifference, 0);
  }

  const separated = estimateRoundingContribution([
    { id: "synthetic-a", context: "x" },
    { id: "synthetic-b", context: "xx" },
    { id: "synthetic-c", context: "xxx" },
    { id: "synthetic-d", context: "xxxx" },
  ]);
  assert.equal(separated.totalCodePoints, 10);
  assert.equal(separated.perItemRoundedTotal, 4);
  assert.equal(separated.combinedRoundedTotal, 3);
  assert.equal(separated.roundingDifference, 1);
});

test("handles empty items and supplementary characters as code points", () => {
  const result = estimateRoundingContribution([
    { id: "synthetic-empty", context: "" },
    { id: "synthetic-emoji", context: "🧭" },
  ]);

  assert.equal(result.itemCount, 2);
  assert.equal(result.totalCodePoints, 1);
  assert.equal(result.perItemRoundedTotal, 1);
  assert.equal(result.combinedRoundedTotal, 1);
  assert.equal(result.roundingDifference, 0);
  assert.equal(result.unknownItemCount, 2);
  assert.equal(result.signedError, null);
});

test("keeps incomplete measured comparison unknown and reports measurement coverage", () => {
  // Synthetic measurements demonstrate completeness handling, not accuracy.
  const result = estimateRoundingContribution([
    { id: "synthetic-known", context: "abcde", measuredTokens: 1 },
    { id: "synthetic-missing", context: "xyz", measuredTokens: null },
  ]);

  assert.equal(result.measuredItemCount, 1);
  assert.equal(result.unknownItemCount, 1);
  assert.equal(result.measuredTokensTotal, null);
  assert.equal(result.signedError, null);
  assert.equal(result.remainingSignedError, null);
});

test("treats measured zero as a complete supplied measurement", () => {
  // Synthetic zero is an explicit measurement, distinct from an unknown value.
  const result = estimateRoundingContribution([
    { id: "synthetic-zero", context: "abcd", measuredTokens: 0 },
  ]);

  assert.equal(result.measuredItemCount, 1);
  assert.equal(result.unknownItemCount, 0);
  assert.equal(result.measuredTokensTotal, 0);
  assert.equal(result.signedError, 1);
  assert.equal(result.remainingSignedError, 1);
});
