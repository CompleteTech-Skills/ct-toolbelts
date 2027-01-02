import test from "node:test";
import assert from "node:assert/strict";
import { compareExpansionErrors } from "../packages/core/src/estimate-expansion-error.ts";
import { compareItemEstimates } from "../packages/core/src/item-estimate-comparison.ts";
import { comparePairedIncrementErrors } from "../packages/core/src/estimate-paired-increment-error.ts";

const MAX_SAFE = Number.MAX_SAFE_INTEGER;
const MAX_SAFE_BIG = BigInt(MAX_SAFE);
const MIN_SAFE_BIG = -MAX_SAFE_BIG;

function oracleEstimateBig(context) {
  let codePoints = 0n;
  for (const _ of context) {
    codePoints += 1n;
  }
  return (codePoints + 3n) / 4n;
}

function oracleCompare(observations) {
  const pairs = new Map();
  for (const obs of observations) {
    let pair = pairs.get(obs.trial);
    if (pair === undefined) {
      pair = { trial: obs.trial, id: obs.id, source: obs.source };
      pairs.set(obs.trial, pair);
    }
    pair[obs.stage] = obs;
  }

  let sampleCount = 0;
  let unknownCount = 0;
  let totalAbs = 0n;
  const trials = [];

  for (const pair of pairs.values()) {
    const beforeEst = oracleEstimateBig(pair.before.context);
    const afterEst = oracleEstimateBig(pair.after.context);
    const estDelta = afterEst - beforeEst;
    const beforeMeas =
      pair.before.measuredTokens === null ||
      pair.before.measuredTokens === undefined
        ? null
        : BigInt(pair.before.measuredTokens);
    const afterMeas =
      pair.after.measuredTokens === null ||
      pair.after.measuredTokens === undefined
        ? null
        : BigInt(pair.after.measuredTokens);

    if (beforeMeas === null || afterMeas === null) {
      unknownCount += 1;
      trials.push({
        trial: pair.trial,
        status: "unknown",
        beforeEstimatedTokens: Number(beforeEst),
        afterEstimatedTokens: Number(afterEst),
        estimatedDeltaTokens: Number(estDelta),
        beforeMeasuredTokens: beforeMeas === null ? null : Number(beforeMeas),
        afterMeasuredTokens: afterMeas === null ? null : Number(afterMeas),
        measuredDeltaTokens: null,
        signedError: null,
        absoluteError: null,
      });
      continue;
    }

    const measDelta = afterMeas - beforeMeas;
    const signedError = estDelta - measDelta;
    if (signedError > MAX_SAFE_BIG || signedError < MIN_SAFE_BIG) {
      return { overflow: "signed", exactSignedError: signedError };
    }
    const absError = signedError < 0n ? -signedError : signedError;
    if (totalAbs + absError > MAX_SAFE_BIG) {
      return {
        overflow: "total",
        exactTotalAbsoluteError: totalAbs + absError,
      };
    }
    totalAbs += absError;
    sampleCount += 1;
    trials.push({
      trial: pair.trial,
      status: "measured",
      beforeEstimatedTokens: Number(beforeEst),
      afterEstimatedTokens: Number(afterEst),
      estimatedDeltaTokens: Number(estDelta),
      beforeMeasuredTokens: Number(beforeMeas),
      afterMeasuredTokens: Number(afterMeas),
      measuredDeltaTokens: Number(measDelta),
      signedError: Number(signedError),
      absoluteError: Number(absError),
    });
  }

  return {
    overflow: null,
    trials,
    sampleCount,
    unknownCount,
    totalAbsoluteError: Number(totalAbs),
    meanAbsoluteError:
      sampleCount === 0 ? null : Number(totalAbs) / sampleCount,
  };
}

function assertDoesNotExposeContext(value, secrets) {
  const text = value instanceof Error ? value.message : JSON.stringify(value);
  assert.equal(text.includes("context"), false);
  for (const secret of secrets) {
    if (secret.length > 0) {
      assert.equal(text.includes(secret), false);
    }
  }
}

test("allows exact safe-integer boundaries matching BigInt oracle", () => {
  const halfCeil = Math.ceil(MAX_SAFE / 2); // 4503599627370496
  const halfFloor = Math.floor(MAX_SAFE / 2); // 4503599627370495

  const cases = [
    {
      name: "positive MAX_SAFE_INTEGER signedError",
      observations: [
        {
          trial: "pos-max",
          stage: "before",
          id: "skill:pos",
          source: "synthetic:boundary",
          context: "",
          measuredTokens: MAX_SAFE,
        },
        {
          trial: "pos-max",
          stage: "after",
          id: "skill:pos",
          source: "synthetic:boundary",
          context: "",
          measuredTokens: 0,
        },
      ],
    },
    {
      name: "negative MIN_SAFE_INTEGER signedError",
      observations: [
        {
          trial: "neg-max",
          stage: "before",
          id: "skill:neg",
          source: "synthetic:boundary",
          context: "",
          measuredTokens: 0,
        },
        {
          trial: "neg-max",
          stage: "after",
          id: "skill:neg",
          source: "synthetic:boundary",
          context: "",
          measuredTokens: MAX_SAFE,
        },
      ],
    },
    {
      name: "two trials summing to exactly MAX_SAFE_INTEGER",
      observations: [
        {
          trial: "sum-1",
          stage: "before",
          id: "tool:sum",
          source: "synthetic:boundary",
          context: "",
          measuredTokens: halfCeil,
        },
        {
          trial: "sum-1",
          stage: "after",
          id: "tool:sum",
          source: "synthetic:boundary",
          context: "",
          measuredTokens: 0,
        },
        {
          trial: "sum-2",
          stage: "before",
          id: "tool:sum",
          source: "synthetic:boundary",
          context: "",
          measuredTokens: 0,
        },
        {
          trial: "sum-2",
          stage: "after",
          id: "tool:sum",
          source: "synthetic:boundary",
          context: "",
          measuredTokens: halfFloor,
        },
      ],
    },
  ];

  for (const { name, observations } of cases) {
    const expected = oracleCompare(observations);
    assert.equal(expected.overflow, null, name);

    const actual = compareExpansionErrors(observations);
    assert.equal(actual.sampleCount, expected.sampleCount, name);
    assert.equal(actual.unknownCount, expected.unknownCount, name);
    assert.equal(actual.totalAbsoluteError, expected.totalAbsoluteError, name);
    assert.equal(actual.meanAbsoluteError, expected.meanAbsoluteError, name);
    assert.equal(Number.isSafeInteger(actual.totalAbsoluteError), true, name);
    for (let i = 0; i < expected.trials.length; i += 1) {
      assert.equal(
        Number.isSafeInteger(actual.trials[i].signedError),
        true,
        name,
      );
      assert.equal(
        actual.trials[i].signedError,
        expected.trials[i].signedError,
        name,
      );
      assert.equal(
        actual.trials[i].absoluteError,
        expected.trials[i].absoluteError,
        name,
      );
    }
  }
});

test("rejects opposing endpoint errors whose signed error overflows safe integers", () => {
  const secretBefore = "synthetic-opposing-before-secret";
  const secretAfter = "synthetic-opposing-after-secret-expanded";

  const positiveOverflowOne = [
    {
      trial: "opp-pos-1",
      stage: "before",
      id: "skill:opp",
      source: "synthetic:opposing",
      context: "",
      measuredTokens: MAX_SAFE,
    },
    {
      trial: "opp-pos-1",
      stage: "after",
      id: "skill:opp",
      source: "synthetic:opposing",
      context: "abcd",
      measuredTokens: 0,
    },
  ];

  const positiveOverflowTwo = [
    {
      trial: "opp-pos-2",
      stage: "before",
      id: "skill:opp",
      source: "synthetic:opposing",
      context: "",
      measuredTokens: MAX_SAFE,
    },
    {
      trial: "opp-pos-2",
      stage: "after",
      id: "skill:opp",
      source: "synthetic:opposing",
      context: "abcdefgh",
      measuredTokens: 0,
    },
  ];

  const negativeOverflow = [
    {
      trial: "opp-neg",
      stage: "before",
      id: "tool:opp",
      source: "synthetic:opposing",
      context: "abcd",
      measuredTokens: 0,
    },
    {
      trial: "opp-neg",
      stage: "after",
      id: "tool:opp",
      source: "synthetic:opposing",
      context: "",
      measuredTokens: MAX_SAFE,
    },
  ];

  const positiveOverflowWithSecrets = [
    {
      trial: "opp-secret",
      stage: "after",
      id: "skill:secret",
      source: "synthetic:opposing",
      context: secretAfter,
      measuredTokens: 0,
    },
    {
      trial: "opp-secret",
      stage: "before",
      id: "skill:secret",
      source: "synthetic:opposing",
      context: secretBefore,
      measuredTokens: MAX_SAFE,
    },
  ];

  for (const observations of [
    positiveOverflowOne,
    positiveOverflowTwo,
    negativeOverflow,
    positiveOverflowWithSecrets,
  ]) {
    // Both snapshots are individually valid under compareItemEstimates.
    const before = observations
      .filter((o) => o.stage === "before")
      .map(({ id, source, context, measuredTokens }) => ({
        id,
        source,
        context,
        measuredTokens,
      }));
    const after = observations
      .filter((o) => o.stage === "after")
      .map(({ id, source, context, measuredTokens }) => ({
        id,
        source,
        context,
        measuredTokens,
      }));
    assert.doesNotThrow(() => compareItemEstimates(before));
    assert.doesNotThrow(() => compareItemEstimates(after));

    const expected = oracleCompare(observations);
    assert.equal(expected.overflow, "signed");

    assert.throws(
      () => compareExpansionErrors(observations),
      (error) => {
        assert.ok(error instanceof RangeError);
        assertDoesNotExposeContext(error, [
          secretBefore,
          secretAfter,
          "abcd",
          "abcdefgh",
        ]);
        return true;
      },
    );
  }
});

test("rejects multiple trials with individually safe snapshots whose total overflows", () => {
  const halfCeil = Math.ceil(MAX_SAFE / 2); // 4503599627370496; 2 * halfCeil = MAX_SAFE + 1
  const secret1 = "synthetic-trial-one-hidden-body";
  const secret2 = "synthetic-trial-two-hidden-body";

  const observations = [
    {
      trial: "t1",
      stage: "before",
      id: "skill:one",
      source: "synthetic:multi",
      context: "",
      measuredTokens: halfCeil,
    },
    {
      trial: "t1",
      stage: "after",
      id: "skill:one",
      source: "synthetic:multi",
      context: "",
      measuredTokens: 0,
    },
    {
      trial: "t2",
      stage: "after",
      id: "tool:two",
      source: "synthetic:multi",
      context: "",
      measuredTokens: halfCeil,
    },
    {
      trial: "t2",
      stage: "before",
      id: "tool:two",
      source: "synthetic:multi",
      context: "",
      measuredTokens: 0,
    },
  ];

  const reorderedWithContext = [
    {
      trial: "t2",
      stage: "after",
      id: "tool:two",
      source: "synthetic:multi",
      context: secret2,
      measuredTokens: halfCeil + 1000,
    },
    {
      trial: "t1",
      stage: "before",
      id: "skill:one",
      source: "synthetic:multi",
      context: secret1,
      measuredTokens: halfCeil + 1000,
    },
    {
      trial: "t2",
      stage: "before",
      id: "tool:two",
      source: "synthetic:multi",
      context: secret2,
      measuredTokens: 0,
    },
    {
      trial: "t1",
      stage: "after",
      id: "skill:one",
      source: "synthetic:multi",
      context: secret1,
      measuredTokens: 0,
    },
  ];

  for (const list of [observations, reorderedWithContext]) {
    const before = list
      .filter((o) => o.stage === "before")
      .map(({ id, source, context, measuredTokens }) => ({
        id,
        source,
        context,
        measuredTokens,
      }));
    const after = list
      .filter((o) => o.stage === "after")
      .map(({ id, source, context, measuredTokens }) => ({
        id,
        source,
        context,
        measuredTokens,
      }));
    assert.doesNotThrow(() => compareItemEstimates(before));
    assert.doesNotThrow(() => compareItemEstimates(after));

    const expected = oracleCompare(list);
    assert.equal(expected.overflow, "total");

    assert.throws(
      () => compareExpansionErrors(list),
      (error) => {
        assert.ok(error instanceof RangeError);
        assertDoesNotExposeContext(error, [secret1, secret2]);
        return true;
      },
    );
  }
});

test("handles reordered pairs, shrinkage, zero readings, Unicode, and missing measurements", () => {
  const unicodeBefore = "a\u{10437}bc"; // 4 code points -> 1
  const unicodeAfter = "😀😀😀😀😀"; // 5 code points -> 2
  const shrinkBefore = "synthetic-shrink-before-twenty-four-chars"; // 41 code points -> 11
  const shrinkAfter = "yz"; // 2 code points -> 1 (avoids colliding with "absoluteError")
  const missingContext = "secret-missing-context-value";

  const observations = Object.freeze([
    Object.freeze({
      trial: "shrink",
      stage: "after",
      id: "skill:shrink",
      source: "synthetic:ordinary",
      context: shrinkAfter,
      measuredTokens: 1,
    }),
    Object.freeze({
      trial: "zero-pair",
      stage: "before",
      id: "tool:zero",
      source: "synthetic:ordinary",
      context: "",
      measuredTokens: -0,
    }),
    Object.freeze({
      trial: "unicode-grow",
      stage: "after",
      id: "skill:unicode",
      source: "synthetic:ordinary",
      context: unicodeAfter,
      measuredTokens: 4,
    }),
    Object.freeze({
      trial: "missing-before",
      stage: "before",
      id: "skill:missing",
      source: "synthetic:ordinary",
      context: missingContext,
      measuredTokens: null,
    }),
    Object.freeze({
      trial: "shrink",
      stage: "before",
      id: "skill:shrink",
      source: "synthetic:ordinary",
      context: shrinkBefore,
      measuredTokens: 5,
    }),
    Object.freeze({
      trial: "missing-after",
      stage: "before",
      id: "tool:missing",
      source: "synthetic:ordinary",
      context: missingContext,
      measuredTokens: MAX_SAFE,
    }),
    Object.freeze({
      trial: "unicode-grow",
      stage: "before",
      id: "skill:unicode",
      source: "synthetic:ordinary",
      context: unicodeBefore,
      measuredTokens: 1,
    }),
    Object.freeze({
      trial: "zero-pair",
      stage: "after",
      id: "tool:zero",
      source: "synthetic:ordinary",
      context: "",
      measuredTokens: 0,
    }),
    Object.freeze({
      trial: "missing-before",
      stage: "after",
      id: "skill:missing",
      source: "synthetic:ordinary",
      context: missingContext,
      measuredTokens: MAX_SAFE,
    }),
    Object.freeze({
      trial: "missing-after",
      stage: "after",
      id: "tool:missing",
      source: "synthetic:ordinary",
      context: missingContext,
    }),
  ]);

  const expected = oracleCompare(observations);
  assert.equal(expected.overflow, null);

  const actual = compareExpansionErrors(observations);
  assert.equal(actual.sampleCount, expected.sampleCount);
  assert.equal(actual.unknownCount, expected.unknownCount);
  assert.equal(actual.totalAbsoluteError, expected.totalAbsoluteError);
  assert.equal(actual.meanAbsoluteError, expected.meanAbsoluteError);
  assert.deepEqual(
    actual.trials.map((t) => ({
      trial: t.trial,
      status: t.status,
      beforeEstimatedTokens: t.beforeEstimatedTokens,
      afterEstimatedTokens: t.afterEstimatedTokens,
      estimatedDeltaTokens: t.estimatedDeltaTokens,
      beforeMeasuredTokens: t.beforeMeasuredTokens,
      afterMeasuredTokens: t.afterMeasuredTokens,
      measuredDeltaTokens: t.measuredDeltaTokens,
      signedError: t.signedError,
      absoluteError: t.absoluteError,
    })),
    expected.trials,
  );

  // Measured zero is normalized to +0.
  const zeroTrial = actual.trials.find((t) => t.trial === "zero-pair");
  assert.equal(Object.is(zeroTrial.beforeMeasuredTokens, 0), true);
  assert.equal(Object.is(zeroTrial.afterMeasuredTokens, 0), true);
  assert.equal(Object.is(zeroTrial.measuredDeltaTokens, 0), true);
  assert.equal(Object.is(zeroTrial.signedError, 0), true);

  // Trial order matches first appearance in input.
  assert.deepEqual(
    actual.trials.map((t) => t.trial),
    ["shrink", "zero-pair", "unicode-grow", "missing-before", "missing-after"],
  );

  assertDoesNotExposeContext(actual, [
    unicodeBefore,
    unicodeAfter,
    shrinkBefore,
    shrinkAfter,
    missingContext,
  ]);
});

test("agrees with revision-aware paired comparison on ordinary cases", () => {
  const observations = [
    {
      trial: "grow-boundary",
      stage: "before",
      id: "skill:a",
      source: "synthetic:paired-check",
      context: "abcd",
      measuredTokens: 1,
    },
    {
      trial: "grow-boundary",
      stage: "after",
      id: "skill:a",
      source: "synthetic:paired-check",
      context: "abcde",
      measuredTokens: 3,
    },
    {
      trial: "shrink-unicode",
      stage: "after",
      id: "skill:b",
      source: "synthetic:paired-check",
      context: "😀😀",
      measuredTokens: 1,
    },
    {
      trial: "shrink-unicode",
      stage: "before",
      id: "skill:b",
      source: "synthetic:paired-check",
      context: "😀😀😀😀😀😀😀😀😀",
      measuredTokens: 4,
    },
    {
      trial: "zero",
      stage: "before",
      id: "tool:z",
      source: "synthetic:paired-check",
      context: "",
      measuredTokens: 0,
    },
    {
      trial: "zero",
      stage: "after",
      id: "tool:z",
      source: "synthetic:paired-check",
      context: "",
      measuredTokens: 0,
    },
    {
      trial: "unknown-after",
      stage: "before",
      id: "skill:u",
      source: "synthetic:paired-check",
      context: "abcdefgh",
      measuredTokens: 2,
    },
    {
      trial: "unknown-after",
      stage: "after",
      id: "skill:u",
      source: "synthetic:paired-check",
      context: "abcdefghijkl",
      measuredTokens: null,
    },
  ];

  const expansion = compareExpansionErrors(observations);
  const revisionAware = comparePairedIncrementErrors(
    observations.map((obs) => ({ ...obs, revision: "rev-1" })),
  );

  assert.equal(expansion.sampleCount, revisionAware.sampleCount);
  assert.equal(expansion.unknownCount, revisionAware.unknownMeasurementCount);
  assert.equal(expansion.totalAbsoluteError, revisionAware.totalAbsoluteError);
  assert.equal(expansion.meanAbsoluteError, revisionAware.meanAbsoluteError);

  const expansionMeasured = expansion.trials.filter(
    (t) => t.status === "measured",
  );
  assert.equal(expansionMeasured.length, revisionAware.measured.length);
  for (let i = 0; i < expansionMeasured.length; i += 1) {
    const a = expansionMeasured[i];
    const b = revisionAware.measured[i];
    assert.equal(a.trial, b.trial);
    assert.equal(a.id, b.id);
    assert.equal(a.source, b.source);
    assert.equal(a.beforeEstimatedTokens, b.beforeEstimatedTokens);
    assert.equal(a.afterEstimatedTokens, b.afterEstimatedTokens);
    assert.equal(a.estimatedDeltaTokens, b.estimatedDeltaTokens);
    assert.equal(a.beforeMeasuredTokens, b.beforeMeasuredTokens);
    assert.equal(a.afterMeasuredTokens, b.afterMeasuredTokens);
    assert.equal(a.measuredDeltaTokens, b.measuredDeltaTokens);
    assert.equal(a.signedError, b.signedError);
    assert.equal(a.absoluteError, b.absoluteError);
  }

  const expansionUnknown = expansion.trials.filter(
    (t) => t.status === "unknown",
  );
  assert.equal(
    expansionUnknown.length,
    revisionAware.unknownMeasurements.length,
  );
  for (let i = 0; i < expansionUnknown.length; i += 1) {
    const a = expansionUnknown[i];
    const b = revisionAware.unknownMeasurements[i];
    assert.equal(a.trial, b.trial);
    assert.equal(a.beforeEstimatedTokens, b.beforeEstimatedTokens);
    assert.equal(a.afterEstimatedTokens, b.afterEstimatedTokens);
    assert.equal(a.estimatedDeltaTokens, b.estimatedDeltaTokens);
    assert.equal(a.beforeMeasuredTokens, b.beforeMeasuredTokens);
    assert.equal(a.afterMeasuredTokens, b.afterMeasuredTokens);
  }

  assertDoesNotExposeContext(expansion, [
    "abcd",
    "abcde",
    "😀😀",
    "😀😀😀😀😀😀😀😀😀",
    "abcdefgh",
    "abcdefghijkl",
  ]);
});
