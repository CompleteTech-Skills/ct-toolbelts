import assert from "node:assert/strict";
import test from "node:test";
import { estimateLineEndingEffects } from "../packages/core/src/estimate-line-ending-effects.ts";

test("compares complete matched items and keeps code points separate from rounded estimates", () => {
  const result = estimateLineEndingEffects([
    { id: "absorbed", lfText: "abc\ndef", crlfText: "abc\r\ndef" },
    { id: "rounded-up", lfText: "abc\n", crlfText: "abc\r\n" },
    { id: "supplementary", lfText: "😀\nx", crlfText: "😀\r\nx" },
  ]);

  assert.deepEqual(result.items, [
    {
      id: "absorbed",
      lineBreakCount: 1,
      lfCodePoints: 7,
      crlfCodePoints: 8,
      codePointDifference: 1,
      lfEstimatedTokens: 2,
      crlfEstimatedTokens: 2,
      estimatedTokenDifference: 0,
      estimateBasis: "synthetic",
    },
    {
      id: "rounded-up",
      lineBreakCount: 1,
      lfCodePoints: 4,
      crlfCodePoints: 5,
      codePointDifference: 1,
      lfEstimatedTokens: 1,
      crlfEstimatedTokens: 2,
      estimatedTokenDifference: 1,
      estimateBasis: "synthetic",
    },
    {
      id: "supplementary",
      lineBreakCount: 1,
      lfCodePoints: 3,
      crlfCodePoints: 4,
      codePointDifference: 1,
      lfEstimatedTokens: 1,
      crlfEstimatedTokens: 1,
      estimatedTokenDifference: 0,
      estimateBasis: "synthetic",
    },
  ]);
  assert.deepEqual(result.totals, {
    itemCount: 3,
    lfCodePoints: 14,
    crlfCodePoints: 17,
    codePointDifference: 3,
    lfEstimatedTokens: 4,
    crlfEstimatedTokens: 5,
    estimatedTokenDifference: 1,
  });
  assert.equal(JSON.stringify(result).includes("abc"), false);
});

test("counts empty lines and allows empty complete items", () => {
  const result = estimateLineEndingEffects([
    { id: "empty", lfText: "", crlfText: "" },
    { id: "blank-lines", lfText: "\n\n\n", crlfText: "\r\n\r\n\r\n" },
  ]);
  assert.deepEqual(
    result.items.map((item) => item.lineBreakCount),
    [0, 3],
  );
  assert.deepEqual(
    result.items.map((item) => item.codePointDifference),
    [0, 3],
  );
  assert.deepEqual(
    result.items.map((item) => item.estimatedTokenDifference),
    [0, 1],
  );
});

test("rejects mixed endings, missing final newline, and unrelated edits distinctly", () => {
  assert.throws(
    () =>
      estimateLineEndingEffects([
        { id: "mixed", lfText: "a\r\nb\n", crlfText: "a\r\nb\r\n" },
      ]),
    /LF text must use LF line endings only/,
  );
  assert.throws(
    () =>
      estimateLineEndingEffects([
        { id: "final", lfText: "a\nb\n", crlfText: "a\r\nb" },
      ]),
    /missing final newline/,
  );
  assert.throws(
    () =>
      estimateLineEndingEffects([
        { id: "edit", lfText: "a\nb", crlfText: "a\r\nc" },
      ]),
    /unrelated text edits/,
  );
});
