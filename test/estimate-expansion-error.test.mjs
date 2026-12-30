import test from "node:test";
import assert from "node:assert/strict";
import { compareExpansionErrors } from "../packages/core/src/estimate-expansion-error.ts";

test("empty observations return zero counts and no mean error", () => {
  const result = compareExpansionErrors([]);

  assert.deepEqual(result, {
    trials: [],
    sampleCount: 0,
    unknownCount: 0,
    totalAbsoluteError: 0,
    meanAbsoluteError: null,
  });
});

test("rounds across four-character boundaries without exposing context", () => {
  const threeChars = "abc"; // 3 code points -> estimate 1
  const fourChars = "abcd"; // 4 code points -> estimate 1
  const fiveChars = "abcde"; // 5 code points -> estimate 2

  const result = compareExpansionErrors([
    {
      trial: "within-boundary",
      stage: "before",
      id: "skill:check",
      source: "synthetic:boundary",
      context: threeChars,
      measuredTokens: 1,
    },
    {
      trial: "within-boundary",
      stage: "after",
      id: "skill:check",
      source: "synthetic:boundary",
      context: fourChars,
      measuredTokens: 2,
    },
    {
      trial: "crosses-boundary",
      stage: "before",
      id: "skill:check",
      source: "synthetic:boundary",
      context: fourChars,
      measuredTokens: 2,
    },
    {
      trial: "crosses-boundary",
      stage: "after",
      id: "skill:check",
      source: "synthetic:boundary",
      context: fiveChars,
      measuredTokens: 2,
    },
  ]);

  assert.equal(result.sampleCount, 2);
  assert.equal(result.unknownCount, 0);
  assert.equal(result.totalAbsoluteError, 2);
  assert.equal(result.meanAbsoluteError, 1);

  assert.deepEqual(result.trials, [
    {
      trial: "within-boundary",
      id: "skill:check",
      source: "synthetic:boundary",
      status: "measured",
      beforeEstimatedTokens: 1,
      afterEstimatedTokens: 1,
      estimatedDeltaTokens: 0,
      beforeMeasuredTokens: 1,
      afterMeasuredTokens: 2,
      measuredDeltaTokens: 1,
      signedError: -1,
      absoluteError: 1,
    },
    {
      trial: "crosses-boundary",
      id: "skill:check",
      source: "synthetic:boundary",
      status: "measured",
      beforeEstimatedTokens: 1,
      afterEstimatedTokens: 2,
      estimatedDeltaTokens: 1,
      beforeMeasuredTokens: 2,
      afterMeasuredTokens: 2,
      measuredDeltaTokens: 0,
      signedError: 1,
      absoluteError: 1,
    },
  ]);

  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(threeChars), false);
  assert.equal(serialized.includes(fourChars), false);
  assert.equal(serialized.includes(fiveChars), false);
  assert.equal(serialized.includes("context"), false);
});

test("handles unchanged text and shrinking text while preserving negative changes", () => {
  const unchanged = "abcd"; // 4 code points -> 1
  const beforeShrink = "a\u{10437}bcdefg"; // 8 code points -> 2
  const afterShrink = "ab"; // 2 code points -> 1

  const result = compareExpansionErrors([
    {
      trial: "unchanged",
      stage: "before",
      id: "skill:same",
      source: "synthetic:unchanged",
      context: unchanged,
      measuredTokens: 2,
    },
    {
      trial: "unchanged",
      stage: "after",
      id: "skill:same",
      source: "synthetic:unchanged",
      context: unchanged,
      measuredTokens: 2,
    },
    {
      trial: "shrinking",
      stage: "after",
      id: "skill:shrink",
      source: "synthetic:shrink",
      context: afterShrink,
      measuredTokens: 1,
    },
    {
      trial: "shrinking",
      stage: "before",
      id: "skill:shrink",
      source: "synthetic:shrink",
      context: beforeShrink,
      measuredTokens: 5,
    },
  ]);

  assert.equal(result.sampleCount, 2);
  assert.equal(result.unknownCount, 0);
  assert.equal(result.totalAbsoluteError, 3);
  assert.equal(result.meanAbsoluteError, 1.5);

  assert.deepEqual(result.trials, [
    {
      trial: "unchanged",
      id: "skill:same",
      source: "synthetic:unchanged",
      status: "measured",
      beforeEstimatedTokens: 1,
      afterEstimatedTokens: 1,
      estimatedDeltaTokens: 0,
      beforeMeasuredTokens: 2,
      afterMeasuredTokens: 2,
      measuredDeltaTokens: 0,
      signedError: 0,
      absoluteError: 0,
    },
    {
      trial: "shrinking",
      id: "skill:shrink",
      source: "synthetic:shrink",
      status: "measured",
      beforeEstimatedTokens: 2,
      afterEstimatedTokens: 1,
      estimatedDeltaTokens: -1,
      beforeMeasuredTokens: 5,
      afterMeasuredTokens: 1,
      measuredDeltaTokens: -4,
      signedError: 3,
      absoluteError: 3,
    },
  ]);
});

test("keeps repeated trials for the same source and item separate", () => {
  const secretBefore = "name: check\ndescription: short"; // 30 -> 8
  const secretAfter = "name: check\ndescription: short\ninstructions: do work"; // 52 -> 13

  const result = compareExpansionErrors([
    {
      trial: "trial-1",
      stage: "before",
      id: "skill:repeat",
      source: "synthetic:repeat",
      context: secretBefore,
      measuredTokens: 7,
    },
    {
      trial: "trial-1",
      stage: "after",
      id: "skill:repeat",
      source: "synthetic:repeat",
      context: secretAfter,
      measuredTokens: 14,
    },
    {
      trial: "trial-2",
      stage: "before",
      id: "skill:repeat",
      source: "synthetic:repeat",
      context: secretBefore,
      measuredTokens: 8,
    },
    {
      trial: "trial-2",
      stage: "after",
      id: "skill:repeat",
      source: "synthetic:repeat",
      context: secretAfter,
      measuredTokens: 11,
    },
  ]);

  assert.equal(result.sampleCount, 2);
  assert.equal(result.unknownCount, 0);
  assert.equal(result.totalAbsoluteError, 4);
  assert.equal(result.meanAbsoluteError, 2);

  assert.equal(result.trials[0].trial, "trial-1");
  assert.equal(result.trials[0].estimatedDeltaTokens, 5);
  assert.equal(result.trials[0].measuredDeltaTokens, 7);
  assert.equal(result.trials[0].signedError, -2);
  assert.equal(result.trials[0].absoluteError, 2);

  assert.equal(result.trials[1].trial, "trial-2");
  assert.equal(result.trials[1].estimatedDeltaTokens, 5);
  assert.equal(result.trials[1].measuredDeltaTokens, 3);
  assert.equal(result.trials[1].signedError, 2);
  assert.equal(result.trials[1].absoluteError, 2);

  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(secretBefore), false);
  assert.equal(serialized.includes(secretAfter), false);
  assert.equal(serialized.includes("context"), false);
});

test("treats missing measured endpoints separately from measured zero", () => {
  const result = compareExpansionErrors([
    {
      trial: "measured-zero",
      stage: "before",
      id: "skill:zero",
      source: "synthetic:zero",
      context: "",
      measuredTokens: -0,
    },
    {
      trial: "measured-zero",
      stage: "after",
      id: "skill:zero",
      source: "synthetic:zero",
      context: "abcd",
      measuredTokens: 0,
    },
    {
      trial: "missing-before",
      stage: "before",
      id: "skill:missing-before",
      source: "synthetic:missing",
      context: "abcd",
      measuredTokens: null,
    },
    {
      trial: "missing-before",
      stage: "after",
      id: "skill:missing-before",
      source: "synthetic:missing",
      context: "abcdefgh",
      measuredTokens: 3,
    },
    {
      trial: "missing-after",
      stage: "before",
      id: "skill:missing-after",
      source: "synthetic:missing",
      context: "abcd",
      measuredTokens: 1,
    },
    {
      trial: "missing-after",
      stage: "after",
      id: "skill:missing-after",
      source: "synthetic:missing",
      context: "abcdefgh",
    },
  ]);

  assert.equal(result.sampleCount, 1);
  assert.equal(result.unknownCount, 2);
  assert.equal(result.totalAbsoluteError, 1);
  assert.equal(result.meanAbsoluteError, 1);

  assert.equal(Object.is(result.trials[0].beforeMeasuredTokens, 0), true);
  assert.equal(Object.is(result.trials[0].afterMeasuredTokens, 0), true);
  assert.equal(Object.is(result.trials[0].measuredDeltaTokens, 0), true);
  assert.deepEqual(result.trials[0], {
    trial: "measured-zero",
    id: "skill:zero",
    source: "synthetic:zero",
    status: "measured",
    beforeEstimatedTokens: 0,
    afterEstimatedTokens: 1,
    estimatedDeltaTokens: 1,
    beforeMeasuredTokens: 0,
    afterMeasuredTokens: 0,
    measuredDeltaTokens: 0,
    signedError: 1,
    absoluteError: 1,
  });

  assert.deepEqual(result.trials[1], {
    trial: "missing-before",
    id: "skill:missing-before",
    source: "synthetic:missing",
    status: "unknown",
    beforeEstimatedTokens: 1,
    afterEstimatedTokens: 2,
    estimatedDeltaTokens: 1,
    beforeMeasuredTokens: null,
    afterMeasuredTokens: 3,
    measuredDeltaTokens: null,
    signedError: null,
    absoluteError: null,
  });

  assert.deepEqual(result.trials[2], {
    trial: "missing-after",
    id: "skill:missing-after",
    source: "synthetic:missing",
    status: "unknown",
    beforeEstimatedTokens: 1,
    afterEstimatedTokens: 2,
    estimatedDeltaTokens: 1,
    beforeMeasuredTokens: 1,
    afterMeasuredTokens: null,
    measuredDeltaTokens: null,
    signedError: null,
    absoluteError: null,
  });
});

test("rejects duplicate, mismatched, and missing paired endpoints without echoing context", () => {
  const secret = "sensitive-skill-body-do-not-leak";

  assert.throws(
    () =>
      compareExpansionErrors([
        {
          trial: "dup",
          stage: "before",
          id: "skill:a",
          source: "synthetic:a",
          context: secret,
          measuredTokens: 1,
        },
        {
          trial: "dup",
          stage: "before",
          id: "skill:a",
          source: "synthetic:a",
          context: secret,
          measuredTokens: 1,
        },
      ]),
    (error) => {
      assert.ok(error instanceof RangeError);
      assert.equal(error.message.includes(secret), false);
      return true;
    },
  );

  assert.throws(
    () =>
      compareExpansionErrors([
        {
          trial: "mismatch-id",
          stage: "before",
          id: "skill:a",
          source: "synthetic:a",
          context: secret,
          measuredTokens: 1,
        },
        {
          trial: "mismatch-id",
          stage: "after",
          id: "skill:b",
          source: "synthetic:a",
          context: secret,
          measuredTokens: 2,
        },
      ]),
    (error) => {
      assert.ok(error instanceof RangeError);
      assert.equal(error.message.includes(secret), false);
      return true;
    },
  );

  assert.throws(
    () =>
      compareExpansionErrors([
        {
          trial: "mismatch-source",
          stage: "before",
          id: "skill:a",
          source: "synthetic:a",
          context: secret,
          measuredTokens: 1,
        },
        {
          trial: "mismatch-source",
          stage: "after",
          id: "skill:a",
          source: "synthetic:b",
          context: secret,
          measuredTokens: 2,
        },
      ]),
    (error) => {
      assert.ok(error instanceof RangeError);
      assert.equal(error.message.includes(secret), false);
      return true;
    },
  );

  assert.throws(
    () =>
      compareExpansionErrors([
        {
          trial: "only-before",
          stage: "before",
          id: "skill:a",
          source: "synthetic:a",
          context: secret,
          measuredTokens: 1,
        },
      ]),
    (error) => {
      assert.ok(error instanceof RangeError);
      assert.equal(error.message.includes(secret), false);
      return true;
    },
  );

  assert.throws(
    () =>
      compareExpansionErrors([
        {
          trial: "only-after",
          stage: "after",
          id: "skill:a",
          source: "synthetic:a",
          context: secret,
          measuredTokens: 2,
        },
      ]),
    (error) => {
      assert.ok(error instanceof RangeError);
      assert.equal(error.message.includes(secret), false);
      return true;
    },
  );
});

test("rejects invalid inputs and does not mutate frozen observations", () => {
  const secret = "hidden-context";

  assert.throws(() => compareExpansionErrors(null), TypeError);
  assert.throws(() => compareExpansionErrors([null]), TypeError);
  assert.throws(
    () =>
      compareExpansionErrors([
        {
          trial: "   ",
          stage: "before",
          id: "skill:a",
          source: "synthetic:a",
          context: secret,
          measuredTokens: 1,
        },
      ]),
    TypeError,
  );
  assert.throws(
    () =>
      compareExpansionErrors([
        {
          trial: "bad-stage",
          stage: "middle",
          id: "skill:a",
          source: "synthetic:a",
          context: secret,
          measuredTokens: 1,
        },
      ]),
    TypeError,
  );
  assert.throws(
    () =>
      compareExpansionErrors([
        {
          trial: "bad-id",
          stage: "before",
          id: "",
          source: "synthetic:a",
          context: secret,
          measuredTokens: 1,
        },
      ]),
    TypeError,
  );
  assert.throws(
    () =>
      compareExpansionErrors([
        {
          trial: "bad-source",
          stage: "before",
          id: "skill:a",
          source: "  ",
          context: secret,
          measuredTokens: 1,
        },
      ]),
    TypeError,
  );
  assert.throws(
    () =>
      compareExpansionErrors([
        {
          trial: "bad-measured",
          stage: "before",
          id: "skill:a",
          source: "synthetic:a",
          context: secret,
          measuredTokens: -1,
        },
        {
          trial: "bad-measured",
          stage: "after",
          id: "skill:a",
          source: "synthetic:a",
          context: secret,
          measuredTokens: 2,
        },
      ]),
    (error) => {
      assert.ok(error instanceof RangeError);
      assert.equal(error.message.includes(secret), false);
      return true;
    },
  );

  const before = Object.freeze({
    trial: "frozen",
    stage: "before",
    id: "skill:frozen",
    source: "synthetic:frozen",
    context: "abcd",
    measuredTokens: 1,
  });
  const after = Object.freeze({
    trial: "frozen",
    stage: "after",
    id: "skill:frozen",
    source: "synthetic:frozen",
    context: "abcdefgh",
    measuredTokens: 3,
  });
  const observations = Object.freeze([before, after]);

  const result = compareExpansionErrors(observations);
  assert.equal(result.sampleCount, 1);
  assert.equal(result.trials[0].signedError, -1);
  assert.equal(result.trials[0].absoluteError, 1);
});

test("all-unknown paired trials keep sampleCount at zero and meanAbsoluteError null", () => {
  const result = compareExpansionErrors([
    {
      trial: "both-unknown",
      stage: "before",
      id: "skill:u",
      source: "synthetic:u",
      context: "abcd",
      measuredTokens: null,
    },
    {
      trial: "both-unknown",
      stage: "after",
      id: "skill:u",
      source: "synthetic:u",
      context: "abcdefgh",
    },
  ]);

  assert.equal(result.sampleCount, 0);
  assert.equal(result.unknownCount, 1);
  assert.equal(result.totalAbsoluteError, 0);
  assert.equal(result.meanAbsoluteError, null);
});
