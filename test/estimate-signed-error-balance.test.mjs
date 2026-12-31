import test from "node:test";
import assert from "node:assert/strict";
import { summarizeEstimateSignedErrorBalance } from "../packages/core/src/estimate-signed-error-balance.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";

test("empty observations return zero totals and reconcile cleanly", () => {
  const result = summarizeEstimateSignedErrorBalance([]);

  assert.deepEqual(result, {
    sampleCount: 0,
    unknownCount: 0,
    estimatedTokens: 0,
    measuredTokens: 0,
    unmeasuredEstimatedTokens: 0,
    overestimatedTokens: 0,
    underestimatedTokens: 0,
    netError: 0,
    totalAbsoluteError: 0,
    sourceNetAbsoluteErrorSum: 0,
    withinSourceCancelledError: 0,
    betweenSourceCancelledError: 0,
    totalCancelledError: 0,
    reconciles: true,
    sources: [],
  });
});

test("balanced overall total with consistently biased sources puts all cancellation between sources", () => {
  // Synthetic fixture: source A always overestimates by +3; source B always underestimates by -3.
  const result = summarizeEstimateSignedErrorBalance([
    {
      id: "synthetic-over-1",
      context: "a".repeat(16), // 4
      measuredTokens: 1, // +3
      source: "synthetic:source-over",
    },
    {
      id: "synthetic-over-2",
      context: "a".repeat(20), // 5
      measuredTokens: 2, // +3
      source: "synthetic:source-over",
    },
    {
      id: "synthetic-under-1",
      context: "a".repeat(8), // 2
      measuredTokens: 5, // -3
      source: "synthetic:source-under",
    },
    {
      id: "synthetic-under-2",
      context: "a".repeat(4), // 1
      measuredTokens: 4, // -3
      source: "synthetic:source-under",
    },
  ]);

  assert.deepEqual(result, {
    sampleCount: 4,
    unknownCount: 0,
    estimatedTokens: 12,
    measuredTokens: 12,
    unmeasuredEstimatedTokens: 0,
    overestimatedTokens: 6,
    underestimatedTokens: 6,
    netError: 0,
    totalAbsoluteError: 12,
    sourceNetAbsoluteErrorSum: 12,
    withinSourceCancelledError: 0,
    betweenSourceCancelledError: 12,
    totalCancelledError: 12,
    reconciles: true,
    sources: [
      {
        source: "synthetic:source-over",
        sampleCount: 2,
        unknownCount: 0,
        overestimatedTokens: 6,
        underestimatedTokens: 0,
        netError: 6,
        totalAbsoluteError: 6,
        withinSourceCancelledError: 0,
      },
      {
        source: "synthetic:source-under",
        sampleCount: 2,
        unknownCount: 0,
        overestimatedTokens: 0,
        underestimatedTokens: 6,
        netError: -6,
        totalAbsoluteError: 6,
        withinSourceCancelledError: 0,
      },
    ],
  });
  assert.equal(
    Math.abs(result.netError) +
      result.withinSourceCancelledError +
      result.betweenSourceCancelledError,
    result.totalAbsoluteError,
  );
  assert.equal(
    result.withinSourceCancelledError + result.betweenSourceCancelledError,
    result.totalAbsoluteError - Math.abs(result.netError),
  );
});

test("separates partial cancellation within sources from partial cancellation between sources", () => {
  // Synthetic fixture:
  // source-alpha: +5 and -2 -> over 5, under 2, net +3, abs 7, within-cancelled 4
  // source-beta:  +1 and -6 -> over 1, under 6, net -5, abs 7, within-cancelled 2
  // aggregate: over 6, under 8, net -2, abs 14, sourceNetAbsSum 8, within 6, between 6
  const result = summarizeEstimateSignedErrorBalance([
    {
      id: "synthetic-a-over",
      context: "a".repeat(24), // 6
      measuredTokens: 1, // +5
      source: "synthetic:alpha",
    },
    {
      id: "synthetic-a-under",
      context: "abcd", // 1
      measuredTokens: 3, // -2
      source: "synthetic:alpha",
    },
    {
      id: "synthetic-b-over",
      context: "a".repeat(12), // 3
      measuredTokens: 2, // +1
      source: "synthetic:beta",
    },
    {
      id: "synthetic-b-under",
      context: "abcd", // 1
      measuredTokens: 7, // -6
      source: "synthetic:beta",
    },
  ]);

  assert.equal(result.sampleCount, 4);
  assert.equal(result.unknownCount, 0);
  assert.equal(result.overestimatedTokens, 6);
  assert.equal(result.underestimatedTokens, 8);
  assert.equal(result.netError, -2);
  assert.equal(result.totalAbsoluteError, 14);
  assert.equal(result.sourceNetAbsoluteErrorSum, 8);
  assert.equal(result.withinSourceCancelledError, 6);
  assert.equal(result.betweenSourceCancelledError, 6);
  assert.equal(result.totalCancelledError, 12);
  assert.equal(result.reconciles, true);

  assert.equal(
    Math.abs(result.netError) +
      result.withinSourceCancelledError +
      result.betweenSourceCancelledError,
    result.totalAbsoluteError,
  );

  assert.deepEqual(result.sources, [
    {
      source: "synthetic:alpha",
      sampleCount: 2,
      unknownCount: 0,
      overestimatedTokens: 5,
      underestimatedTokens: 2,
      netError: 3,
      totalAbsoluteError: 7,
      withinSourceCancelledError: 4,
    },
    {
      source: "synthetic:beta",
      sampleCount: 2,
      unknownCount: 0,
      overestimatedTokens: 1,
      underestimatedTokens: 6,
      netError: -5,
      totalAbsoluteError: 7,
      withinSourceCancelledError: 2,
    },
  ]);
});

test("treats measured zero as paired, tracks missing measurements separately, and normalizes negative zero", () => {
  const result = summarizeEstimateSignedErrorBalance([
    {
      id: "synthetic-measured-zero",
      context: "abcdefgh", // 2
      measuredTokens: 0, // +2
      source: "synthetic:zero-and-missing",
    },
    {
      id: "synthetic-empty-neg-zero",
      context: "", // 0
      measuredTokens: -0, // 0
      source: "synthetic:zero-exact",
    },
    {
      id: "synthetic-missing-null",
      context: "a".repeat(12), // 3
      measuredTokens: null,
      source: "synthetic:zero-and-missing",
    },
    {
      id: "synthetic-missing-omitted",
      context: "abcd", // 1
      source: "synthetic:missing-only",
    },
  ]);

  assert.equal(result.sampleCount, 2);
  assert.equal(result.unknownCount, 2);
  assert.equal(result.estimatedTokens, 2);
  assert.equal(result.measuredTokens, 0);
  assert.equal(result.unmeasuredEstimatedTokens, 4);
  assert.equal(result.overestimatedTokens, 2);
  assert.equal(result.underestimatedTokens, 0);
  assert.equal(result.netError, 2);
  assert.equal(result.totalAbsoluteError, 2);
  assert.equal(result.withinSourceCancelledError, 0);
  assert.equal(result.betweenSourceCancelledError, 0);
  assert.equal(result.reconciles, true);

  assert.deepEqual(result.sources, [
    {
      source: "synthetic:missing-only",
      sampleCount: 0,
      unknownCount: 1,
      overestimatedTokens: 0,
      underestimatedTokens: 0,
      netError: 0,
      totalAbsoluteError: 0,
      withinSourceCancelledError: 0,
    },
    {
      source: "synthetic:zero-and-missing",
      sampleCount: 1,
      unknownCount: 1,
      overestimatedTokens: 2,
      underestimatedTokens: 0,
      netError: 2,
      totalAbsoluteError: 2,
      withinSourceCancelledError: 0,
    },
    {
      source: "synthetic:zero-exact",
      sampleCount: 1,
      unknownCount: 0,
      overestimatedTokens: 0,
      underestimatedTokens: 0,
      netError: 0,
      totalAbsoluteError: 0,
      withinSourceCancelledError: 0,
    },
  ]);

  assert.equal(Object.is(result.sources[2].netError, 0), true);
  assert.equal(Object.is(result.sources[2].totalAbsoluteError, 0), true);
});

test("produces identical reports regardless of observation order", () => {
  const observations = [
    Object.freeze({
      id: "synthetic-z1",
      context: "a".repeat(20), // 5
      measuredTokens: 2, // +3
      source: "synthetic:z",
    }),
    Object.freeze({
      id: "synthetic-a1",
      context: "abcd", // 1
      measuredTokens: 4, // -3
      source: "synthetic:a",
    }),
    Object.freeze({
      id: "synthetic-m1",
      context: "abcdefgh", // 2
      measuredTokens: null,
      source: "synthetic:m",
    }),
    Object.freeze({
      id: "synthetic-z2",
      context: "abcd", // 1
      measuredTokens: 2, // -1
      source: "synthetic:z",
    }),
  ];

  const forward = summarizeEstimateSignedErrorBalance(
    Object.freeze([...observations]),
  );
  const reverse = summarizeEstimateSignedErrorBalance(
    Object.freeze([...observations].reverse()),
  );
  const rotated = summarizeEstimateSignedErrorBalance(
    Object.freeze([
      observations[2],
      observations[3],
      observations[0],
      observations[1],
    ]),
  );

  assert.deepEqual(forward, reverse);
  assert.deepEqual(forward, rotated);
  assert.deepEqual(
    forward.sources.map((s) => s.source),
    ["synthetic:a", "synthetic:m", "synthetic:z"],
  );
  assert.equal(forward.reconciles, true);
});

test("preserves existing per-item estimator behavior and never returns context text", () => {
  const secretContext = "synthetic-private-context-payload-\u{1F600}";
  // estimateItemSize counts Unicode code points: 35 / 4 rounded up = 9
  const expectedEstimate = estimateItemSize(secretContext);
  assert.equal(expectedEstimate, 9);

  const result = summarizeEstimateSignedErrorBalance([
    {
      id: "synthetic-redacted",
      context: secretContext,
      measuredTokens: 7,
      source: "synthetic:redaction",
    },
  ]);

  assert.equal(result.estimatedTokens, expectedEstimate);
  assert.equal(result.overestimatedTokens, 2);
  assert.equal(result.netError, 2);
  assert.equal(result.reconciles, true);

  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(secretContext), false);
  assert.equal(serialized.includes("context"), false);
});

test("rejects invalid observations without echoing context text", () => {
  const privateContext = "synthetic-do-not-echo";

  assert.throws(
    () =>
      summarizeEstimateSignedErrorBalance([
        {
          id: "synthetic-invalid",
          context: privateContext,
          measuredTokens: -1,
          source: "synthetic:invalid",
        },
      ]),
    (error) => {
      assert.ok(error instanceof RangeError);
      assert.equal(error.message.includes(privateContext), false);
      return true;
    },
  );
});
