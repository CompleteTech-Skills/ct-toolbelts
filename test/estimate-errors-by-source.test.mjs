import test from "node:test";
import assert from "node:assert/strict";
import { reportEstimateErrorsBySource } from "../packages/core/src/estimate-errors-by-source.ts";

test("empty observations return empty totals and no source groups", () => {
  const result = reportEstimateErrorsBySource([]);

  assert.deepEqual(result, {
    items: [],
    sampleCount: 0,
    unknownCount: 0,
    totalAbsoluteError: 0,
    meanAbsoluteError: null,
    sources: [],
  });
});

test("separates uneven groups with opposite signed errors alongside pooled total", () => {
  const result = reportEstimateErrorsBySource([
    {
      id: "synthetic-under-1",
      context: "abcd", // 4 code points -> 1
      measuredTokens: 2, // signed -1, abs 1
      source: "synthetic:under",
    },
    {
      id: "synthetic-over-1",
      context: "a".repeat(40), // 40 code points -> 10
      measuredTokens: 1, // signed +9, abs 9
      source: "synthetic:over",
    },
    {
      id: "synthetic-under-2",
      context: "abcd", // 1
      measuredTokens: 2, // signed -1, abs 1
      source: "synthetic:under",
    },
    {
      id: "synthetic-under-3",
      context: "abcd", // 1
      measuredTokens: 2, // signed -1, abs 1
      source: "synthetic:under",
    },
  ]);

  assert.equal(result.sampleCount, 4);
  assert.equal(result.unknownCount, 0);
  assert.equal(result.totalAbsoluteError, 12);
  assert.equal(result.meanAbsoluteError, 3);
  assert.equal(result.items.length, 4);

  assert.deepEqual(result.sources, [
    {
      source: "synthetic:over",
      sampleCount: 1,
      unknownCount: 0,
      totalSignedError: 9,
      totalAbsoluteError: 9,
      meanSignedError: 9,
      meanAbsoluteError: 9,
    },
    {
      source: "synthetic:under",
      sampleCount: 3,
      unknownCount: 0,
      totalSignedError: -3,
      totalAbsoluteError: 3,
      meanSignedError: -1,
      meanAbsoluteError: 1,
    },
  ]);
});

test("keeps cancelling signed errors inside one source visible via meanAbsoluteError", () => {
  const result = reportEstimateErrorsBySource([
    {
      id: "synthetic-plus",
      context: "a".repeat(12), // 3
      measuredTokens: 1, // signed +2, abs 2
      source: "synthetic:mixed",
    },
    {
      id: "synthetic-minus",
      context: "abcd", // 1
      measuredTokens: 3, // signed -2, abs 2
      source: "synthetic:mixed",
    },
  ]);

  assert.equal(result.sources.length, 1);
  assert.equal(Object.is(result.sources[0].totalSignedError, 0), true);
  assert.equal(Object.is(result.sources[0].meanSignedError, 0), true);
  assert.equal(result.sources[0].totalAbsoluteError, 4);
  assert.equal(result.sources[0].meanAbsoluteError, 2);
});

test("keeps repeated item names as separate observations", () => {
  const result = reportEstimateErrorsBySource([
    {
      id: "synthetic-repeated-tool",
      context: "abcd", // 1
      measuredTokens: 1, // signed 0, abs 0
      source: "synthetic:alpha",
    },
    {
      id: "synthetic-repeated-tool",
      context: "abcdefgh", // 2
      measuredTokens: 4, // signed -2, abs 2
      source: "synthetic:alpha",
    },
    {
      id: "synthetic-repeated-tool",
      context: "abcdefghijkl", // 3
      measuredTokens: 1, // signed +2, abs 2
      source: "synthetic:beta",
    },
  ]);

  assert.equal(result.sampleCount, 3);
  assert.equal(result.items.length, 3);
  assert.deepEqual(result.sources, [
    {
      source: "synthetic:alpha",
      sampleCount: 2,
      unknownCount: 0,
      totalSignedError: -2,
      totalAbsoluteError: 2,
      meanSignedError: -1,
      meanAbsoluteError: 1,
    },
    {
      source: "synthetic:beta",
      sampleCount: 1,
      unknownCount: 0,
      totalSignedError: 2,
      totalAbsoluteError: 2,
      meanSignedError: 2,
      meanAbsoluteError: 2,
    },
  ]);
});

test("handles Unicode context and source names without leaking context text", () => {
  const astralContext = "a\u{10437}b\u{1F600}c"; // 5 code points -> estimate 2
  const cjkContext = "工具定義測試"; // 6 code points -> estimate 2

  const result = reportEstimateErrorsBySource([
    {
      id: "synthetic-unicode-cjk",
      context: cjkContext,
      measuredTokens: 3, // signed -1, abs 1
      source: "synthetic:日本語",
    },
    {
      id: "synthetic-unicode-astral",
      context: astralContext,
      measuredTokens: 1, // signed +1, abs 1
      source: "synthetic:ascii",
    },
  ]);

  assert.deepEqual(
    result.sources.map((group) => group.source),
    ["synthetic:ascii", "synthetic:日本語"],
  );
  assert.equal(result.sources[0].meanSignedError, 1);
  assert.equal(result.sources[1].meanSignedError, -1);

  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(astralContext), false);
  assert.equal(serialized.includes(cjkContext), false);
  assert.equal(serialized.includes("context"), false);
});

test("distinguishes measured zero from unknown observations per source", () => {
  const result = reportEstimateErrorsBySource([
    {
      id: "synthetic-unknown-null",
      context: "abcd",
      measuredTokens: null,
      source: "synthetic:unknown-only",
    },
    {
      id: "synthetic-unknown-omitted",
      context: "abcd",
      source: "synthetic:unknown-only",
    },
    {
      id: "synthetic-measured-zero",
      context: "abcd", // 1
      measuredTokens: 0, // signed +1, abs 1
      source: "synthetic:with-zero",
    },
    {
      id: "synthetic-mixed-unknown",
      context: "abcdefgh", // 2
      measuredTokens: undefined,
      source: "synthetic:with-zero",
    },
    {
      id: "synthetic-negative-zero",
      context: "", // 0
      measuredTokens: -0, // signed 0, abs 0
      source: "synthetic:negative-zero",
    },
  ]);

  assert.equal(result.sampleCount, 2);
  assert.equal(result.unknownCount, 3);
  assert.equal(result.totalAbsoluteError, 1);
  assert.equal(result.meanAbsoluteError, 0.5);

  assert.deepEqual(result.sources, [
    {
      source: "synthetic:negative-zero",
      sampleCount: 1,
      unknownCount: 0,
      totalSignedError: 0,
      totalAbsoluteError: 0,
      meanSignedError: 0,
      meanAbsoluteError: 0,
    },
    {
      source: "synthetic:unknown-only",
      sampleCount: 0,
      unknownCount: 2,
      totalSignedError: 0,
      totalAbsoluteError: 0,
      meanSignedError: null,
      meanAbsoluteError: null,
    },
    {
      source: "synthetic:with-zero",
      sampleCount: 1,
      unknownCount: 1,
      totalSignedError: 1,
      totalAbsoluteError: 1,
      meanSignedError: 1,
      meanAbsoluteError: 1,
    },
  ]);
  assert.equal(Object.is(result.sources[0].meanSignedError, 0), true);
});

test("keeps group ordering deterministic regardless of input order", () => {
  const first = Object.freeze({
    id: "synthetic-1",
    context: "abcd",
    measuredTokens: 2,
    source: "synthetic:z",
  });
  const second = Object.freeze({
    id: "synthetic-2",
    context: "abcd",
    measuredTokens: 0,
    source: "synthetic:a",
  });
  const third = Object.freeze({
    id: "synthetic-3",
    context: "abcd",
    measuredTokens: null,
    source: "synthetic:m",
  });

  const forward = reportEstimateErrorsBySource(
    Object.freeze([first, second, third]),
  );
  const reverse = reportEstimateErrorsBySource(
    Object.freeze([third, second, first]),
  );

  assert.deepEqual(forward.sources, reverse.sources);
  assert.deepEqual(
    forward.sources.map((group) => group.source),
    ["synthetic:a", "synthetic:m", "synthetic:z"],
  );
});

test("rejects invalid observations without echoing context text", () => {
  const privateContext = "synthetic-do-not-echo-context";

  assert.throws(
    () =>
      reportEstimateErrorsBySource([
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
