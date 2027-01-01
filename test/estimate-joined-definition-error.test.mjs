import assert from "node:assert/strict";
import test from "node:test";
import { compareJoinedDefinitionError } from "../packages/core/src/estimate-joined-definition-error.ts";

test("separates piece aggregation difference from joined estimate error", () => {
  const result = compareJoinedDefinitionError({
    id: "tool-a",
    source: "synthetic:fixture-a",
    fragments: [
      { text: "repeat", measuredTokens: 3 },
      { text: "repeat", measuredTokens: 3 },
    ],
    joinedMeasuredTokens: 5,
  });

  assert.deepEqual(result, {
    id: "tool-a",
    source: "synthetic:fixture-a",
    evidence: "fixture",
    fragmentCount: 2,
    measuredFragmentCount: 2,
    estimatedJoinedTokens: 3,
    summedFragmentTokens: 6,
    joinedMeasuredTokens: 5,
    aggregationDifference: 1,
    estimateError: -2,
  });
});

test("joins empty fragments and Unicode splits in the supplied order", () => {
  const result = compareJoinedDefinitionError({
    id: "split-text",
    source: "measured:source-a",
    fragments: [
      { text: "🧭", measuredTokens: 1 },
      { text: "", measuredTokens: 0 },
      { text: "é中", measuredTokens: 2 },
    ],
    joinedMeasuredTokens: 1,
  });

  assert.equal(result.estimatedJoinedTokens, 1);
  assert.equal(result.summedFragmentTokens, 3);
  assert.equal(result.aggregationDifference, 2);
  assert.equal(result.estimateError, 0);
  assert.equal(result.evidence, "supplied");
  assert.equal("fragments" in result, false);
});

test("keeps opposing piece errors from changing the aggregation difference", () => {
  const result = compareJoinedDefinitionError({
    id: "opposing",
    source: "synthetic:opposing-errors",
    fragments: [
      { text: "abc", measuredTokens: 2 },
      { text: "def", measuredTokens: 0 },
    ],
    joinedMeasuredTokens: 1,
  });

  assert.equal(result.summedFragmentTokens, 2);
  assert.equal(result.aggregationDifference, 1);
  assert.equal(result.estimateError, 1);
});

test("keeps comparisons unknown when any required measured count is missing", () => {
  const missingPiece = compareJoinedDefinitionError({
    id: "missing-piece",
    source: "synthetic:partial",
    fragments: [{ text: "abc", measuredTokens: 1 }, { text: "def" }],
    joinedMeasuredTokens: 2,
  });
  assert.equal(missingPiece.summedFragmentTokens, null);
  assert.equal(missingPiece.aggregationDifference, null);
  assert.equal(missingPiece.estimateError, 0);
  assert.equal(missingPiece.measuredFragmentCount, 1);

  const missingJoined = compareJoinedDefinitionError({
    id: "missing-joined",
    source: "synthetic:partial",
    fragments: [{ text: "abc", measuredTokens: 1 }],
  });
  assert.equal(missingJoined.summedFragmentTokens, 1);
  assert.equal(missingJoined.aggregationDifference, null);
  assert.equal(missingJoined.joinedMeasuredTokens, null);
  assert.equal(missingJoined.estimateError, null);
});
