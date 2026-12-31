import test from "node:test";
import assert from "node:assert/strict";
import { summarizeEstimateRepeatSampleWeight } from "../packages/core/src/estimate-repeat-sample-weight.ts";

test("empty observations return null averages and empty source list", () => {
  const result = summarizeEstimateRepeatSampleWeight([]);

  assert.deepEqual(result, {
    measuredCount: 0,
    missingCount: 0,
    distinctItemCount: 0,
    distinctMeasuredItemCount: 0,
    unknownOnlyItemCount: 0,
    observationWeighted: {
      meanSignedError: null,
      meanAbsoluteError: null,
    },
    itemEqualWeighted: {
      meanSignedError: null,
      meanAbsoluteError: null,
    },
    weightShift: {
      meanSignedError: null,
      meanAbsoluteError: null,
    },
    sources: [],
  });
});

test("contrasts observation-weighted and equal-item-weighted averages under unequal repeat counts", () => {
  // Synthetic fixture: tool-a is sampled 3 times with signed error -2,
  // tool-b is sampled once with signed error +6.
  // Observation-weighted:
  //   meanSignedError   = (-2 - 2 - 2 + 6) / 4 = 0
  //   meanAbsoluteError = (2 + 2 + 2 + 6) / 4 = 3
  // Item-equal-weighted:
  //   meanSignedError   = (-2 + 6) / 2 = +2
  //   meanAbsoluteError = (2 + 6) / 2 = 4
  const result = summarizeEstimateRepeatSampleWeight([
    {
      id: "synthetic-tool-a",
      context: "abcd", // 4 code points -> 1
      measuredTokens: 3, // signed -2, abs 2
      source: "synthetic:alpha",
    },
    {
      id: "synthetic-tool-a",
      context: "abcd", // 1
      measuredTokens: 3, // signed -2, abs 2
      source: "synthetic:alpha",
    },
    {
      id: "synthetic-tool-a",
      context: "abcd", // 1
      measuredTokens: 3, // signed -2, abs 2
      source: "synthetic:alpha",
    },
    {
      id: "synthetic-tool-b",
      context: "a".repeat(28), // 28 code points -> 7
      measuredTokens: 1, // signed +6, abs 6
      source: "synthetic:alpha",
    },
  ]);

  assert.equal(result.measuredCount, 4);
  assert.equal(result.missingCount, 0);
  assert.equal(result.distinctItemCount, 2);
  assert.equal(result.distinctMeasuredItemCount, 2);
  assert.equal(result.unknownOnlyItemCount, 0);

  assert.equal(Object.is(result.observationWeighted.meanSignedError, 0), true);
  assert.equal(result.observationWeighted.meanAbsoluteError, 3);
  assert.equal(result.itemEqualWeighted.meanSignedError, 2);
  assert.equal(result.itemEqualWeighted.meanAbsoluteError, 4);
  assert.equal(result.weightShift.meanSignedError, 2);
  assert.equal(result.weightShift.meanAbsoluteError, 1);

  assert.deepEqual(result.sources, [
    {
      source: "synthetic:alpha",
      measuredCount: 4,
      missingCount: 0,
      distinctItemCount: 2,
      distinctMeasuredItemCount: 2,
      unknownOnlyItemCount: 0,
      observationWeighted: {
        meanSignedError: 0,
        meanAbsoluteError: 3,
      },
      itemEqualWeighted: {
        meanSignedError: 2,
        meanAbsoluteError: 4,
      },
      weightShift: {
        meanSignedError: 2,
        meanAbsoluteError: 1,
      },
      items: [
        {
          id: "synthetic-tool-a",
          measuredCount: 3,
          missingCount: 0,
          meanSignedError: -2,
          meanAbsoluteError: 2,
        },
        {
          id: "synthetic-tool-b",
          measuredCount: 1,
          missingCount: 0,
          meanSignedError: 6,
          meanAbsoluteError: 6,
        },
      ],
    },
  ]);
});

test("keeps identical item IDs separate across different sources", () => {
  // Synthetic fixture: same item id appears in two sources with opposite bias.
  const result = summarizeEstimateRepeatSampleWeight([
    {
      id: "synthetic-shared-id",
      context: "abcd", // 1
      measuredTokens: 3, // signed -2, abs 2
      source: "synthetic:source-a",
    },
    {
      id: "synthetic-shared-id",
      context: "abcd", // 1
      measuredTokens: 3, // signed -2, abs 2
      source: "synthetic:source-a",
    },
    {
      id: "synthetic-shared-id",
      context: "a".repeat(20), // 5
      measuredTokens: 1, // signed +4, abs 4
      source: "synthetic:source-b",
    },
  ]);

  assert.equal(result.measuredCount, 3);
  assert.equal(result.missingCount, 0);
  assert.equal(result.distinctItemCount, 2);
  assert.equal(result.distinctMeasuredItemCount, 2);
  assert.equal(result.unknownOnlyItemCount, 0);

  // Overall observation-weighted: (-2 - 2 + 4) / 3 = 0, (2 + 2 + 4) / 3 = 8/3
  assert.equal(Object.is(result.observationWeighted.meanSignedError, 0), true);
  assert.equal(result.observationWeighted.meanAbsoluteError, 8 / 3);

  // Overall item-equal-weighted across 2 distinct (source, id) items:
  //   meanSignedError   = (-2 + 4) / 2 = 1
  //   meanAbsoluteError = (2 + 4) / 2 = 3
  assert.equal(result.itemEqualWeighted.meanSignedError, 1);
  assert.equal(result.itemEqualWeighted.meanAbsoluteError, 3);
  assert.equal(result.weightShift.meanSignedError, 1);
  assert.equal(result.weightShift.meanAbsoluteError, 3 - 8 / 3);

  assert.deepEqual(
    result.sources.map((s) => ({
      source: s.source,
      distinctItemCount: s.distinctItemCount,
      obsSigned: s.observationWeighted.meanSignedError,
      obsAbs: s.observationWeighted.meanAbsoluteError,
      eqSigned: s.itemEqualWeighted.meanSignedError,
      eqAbs: s.itemEqualWeighted.meanAbsoluteError,
    })),
    [
      {
        source: "synthetic:source-a",
        distinctItemCount: 1,
        obsSigned: -2,
        obsAbs: 2,
        eqSigned: -2,
        eqAbs: 2,
      },
      {
        source: "synthetic:source-b",
        distinctItemCount: 1,
        obsSigned: 4,
        obsAbs: 4,
        eqSigned: 4,
        eqAbs: 4,
      },
    ],
  );
});

test("distinguishes measured zero and negative zero from missing observations", () => {
  // Synthetic fixture: includes measuredTokens: 0, -0, null, and undefined.
  const result = summarizeEstimateRepeatSampleWeight([
    {
      id: "synthetic-zero",
      context: "abcd", // 1
      measuredTokens: 0, // signed +1, abs 1
      source: "synthetic:zero",
    },
    {
      id: "synthetic-neg-zero",
      context: "", // 0
      measuredTokens: -0, // signed 0, abs 0
      source: "synthetic:zero",
    },
    {
      id: "synthetic-zero",
      context: "abcd", // 1
      measuredTokens: null,
      source: "synthetic:zero",
    },
    {
      id: "synthetic-unknown-only",
      context: "abcdefgh", // 2
      measuredTokens: undefined,
      source: "synthetic:zero",
    },
  ]);

  assert.equal(result.measuredCount, 2);
  assert.equal(result.missingCount, 2);
  assert.equal(result.distinctItemCount, 3);
  assert.equal(result.distinctMeasuredItemCount, 2);
  assert.equal(result.unknownOnlyItemCount, 1);

  assert.equal(result.observationWeighted.meanSignedError, 0.5);
  assert.equal(result.observationWeighted.meanAbsoluteError, 0.5);
  assert.equal(result.itemEqualWeighted.meanSignedError, 0.5);
  assert.equal(result.itemEqualWeighted.meanAbsoluteError, 0.5);
  assert.equal(Object.is(result.weightShift.meanSignedError, 0), true);
  assert.equal(Object.is(result.weightShift.meanAbsoluteError, 0), true);

  assert.deepEqual(result.sources[0].items, [
    {
      id: "synthetic-neg-zero",
      measuredCount: 1,
      missingCount: 0,
      meanSignedError: 0,
      meanAbsoluteError: 0,
    },
    {
      id: "synthetic-unknown-only",
      measuredCount: 0,
      missingCount: 1,
      meanSignedError: null,
      meanAbsoluteError: null,
    },
    {
      id: "synthetic-zero",
      measuredCount: 1,
      missingCount: 1,
      meanSignedError: 1,
      meanAbsoluteError: 1,
    },
  ]);
  assert.equal(Object.is(result.sources[0].items[0].meanSignedError, 0), true);
});

test("keeps unknown-only items and sources out of averages", () => {
  // Synthetic fixture: a source whose observations all lack measuredTokens.
  const result = summarizeEstimateRepeatSampleWeight([
    {
      id: "synthetic-unmeasured-1",
      context: "abcd",
      measuredTokens: null,
      source: "synthetic:unknown-only-source",
    },
    {
      id: "synthetic-unmeasured-1",
      context: "abcdefgh",
      source: "synthetic:unknown-only-source",
    },
    {
      id: "synthetic-unmeasured-2",
      context: "abcdefghijkl",
      measuredTokens: undefined,
      source: "synthetic:unknown-only-source",
    },
  ]);

  assert.equal(result.measuredCount, 0);
  assert.equal(result.missingCount, 3);
  assert.equal(result.distinctItemCount, 2);
  assert.equal(result.distinctMeasuredItemCount, 0);
  assert.equal(result.unknownOnlyItemCount, 2);

  assert.deepEqual(result.observationWeighted, {
    meanSignedError: null,
    meanAbsoluteError: null,
  });
  assert.deepEqual(result.itemEqualWeighted, {
    meanSignedError: null,
    meanAbsoluteError: null,
  });
  assert.deepEqual(result.weightShift, {
    meanSignedError: null,
    meanAbsoluteError: null,
  });

  assert.deepEqual(result.sources, [
    {
      source: "synthetic:unknown-only-source",
      measuredCount: 0,
      missingCount: 3,
      distinctItemCount: 2,
      distinctMeasuredItemCount: 0,
      unknownOnlyItemCount: 2,
      observationWeighted: {
        meanSignedError: null,
        meanAbsoluteError: null,
      },
      itemEqualWeighted: {
        meanSignedError: null,
        meanAbsoluteError: null,
      },
      weightShift: {
        meanSignedError: null,
        meanAbsoluteError: null,
      },
      items: [
        {
          id: "synthetic-unmeasured-1",
          measuredCount: 0,
          missingCount: 2,
          meanSignedError: null,
          meanAbsoluteError: null,
        },
        {
          id: "synthetic-unmeasured-2",
          measuredCount: 0,
          missingCount: 1,
          meanSignedError: null,
          meanAbsoluteError: null,
        },
      ],
    },
  ]);
});

test("produces identical output for reversed input order", () => {
  // Synthetic fixture with multiple sources, repeated items, and missing values.
  const observations = Object.freeze([
    Object.freeze({
      id: "synthetic-z",
      context: "a".repeat(16), // 4
      measuredTokens: 1, // +3
      source: "synthetic:b",
    }),
    Object.freeze({
      id: "synthetic-a",
      context: "abcd", // 1
      measuredTokens: 5, // -4
      source: "synthetic:a",
    }),
    Object.freeze({
      id: "synthetic-a",
      context: "abcd", // 1
      measuredTokens: 3, // -2
      source: "synthetic:a",
    }),
    Object.freeze({
      id: "synthetic-m",
      context: "abcdefgh", // 2
      measuredTokens: null,
      source: "synthetic:a",
    }),
    Object.freeze({
      id: "synthetic-a",
      context: "a".repeat(12), // 3
      measuredTokens: 0, // +3
      source: "synthetic:b",
    }),
  ]);

  const forward = summarizeEstimateRepeatSampleWeight(observations);
  const reverse = summarizeEstimateRepeatSampleWeight(
    Object.freeze([...observations].reverse()),
  );

  assert.deepEqual(forward, reverse);
});

test("keeps per-item character rounding across Unicode and returns no context text", () => {
  // Synthetic fixture containing astral and CJK code points.
  const astralContext = "a\u{10437}b\u{1F600}c"; // 5 code points -> ceil(5/4) = 2
  const cjkContext = "工具定義測試"; // 6 code points -> ceil(6/4) = 2

  const result = summarizeEstimateRepeatSampleWeight([
    {
      id: "synthetic-astral",
      context: astralContext,
      measuredTokens: 1, // signed +1, abs 1
      source: "synthetic:unicode",
    },
    {
      id: "synthetic-cjk",
      context: cjkContext,
      measuredTokens: 4, // signed -2, abs 2
      source: "synthetic:unicode",
    },
  ]);

  assert.equal(result.sources[0].items[0].meanSignedError, 1);
  assert.equal(result.sources[0].items[1].meanSignedError, -2);

  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(astralContext), false);
  assert.equal(serialized.includes(cjkContext), false);
  assert.equal(serialized.includes("context"), false);
});

test("propagates validation errors without leaking context text", () => {
  const secretContext = "synthetic-private-context-value";

  assert.throws(() => summarizeEstimateRepeatSampleWeight(null), TypeError);
  assert.throws(
    () =>
      summarizeEstimateRepeatSampleWeight([
        {
          id: "synthetic-invalid",
          context: secretContext,
          measuredTokens: -1,
          source: "synthetic:invalid",
        },
      ]),
    (error) => {
      assert.ok(error instanceof RangeError);
      assert.equal(error.message.includes(secretContext), false);
      return true;
    },
  );
});
