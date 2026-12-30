import test from "node:test";
import assert from "node:assert/strict";
import { reportEstimateErrorByTextContent } from "../packages/core/src/estimate-error-by-text-content.ts";

test("empty input returns zero totals and no source groups", () => {
  const result = reportEstimateErrorByTextContent([]);

  assert.deepEqual(result, {
    items: [],
    sampleCount: 0,
    unknownCount: 0,
    totalSignedError: 0,
    totalAbsoluteError: 0,
    meanSignedError: null,
    meanAbsoluteError: null,
    sources: [],
  });
});

test("breaks down uneven groups with opposing errors within one source", () => {
  const result = reportEstimateErrorByTextContent([
    {
      category: "prose",
      observation: {
        id: "synthetic-prose-1",
        context: "abcd", // 4 code points -> 1
        measuredTokens: 2, // signed -1, abs 1
        source: "synthetic:tokenizer-a",
      },
    },
    {
      category: "prose",
      observation: {
        id: "synthetic-prose-2",
        context: "abcd", // 1
        measuredTokens: 2, // signed -1, abs 1
        source: "synthetic:tokenizer-a",
      },
    },
    {
      category: "prose",
      observation: {
        id: "synthetic-prose-3",
        context: "abcd", // 1
        measuredTokens: 2, // signed -1, abs 1
        source: "synthetic:tokenizer-a",
      },
    },
    {
      category: "structured",
      observation: {
        id: "synthetic-structured-1",
        context: "a".repeat(24), // 24 code points -> 6
        measuredTokens: 3, // signed +3, abs 3
        source: "synthetic:tokenizer-a",
      },
    },
    {
      category: "mixed",
      observation: {
        id: "synthetic-mixed-1",
        context: "a".repeat(12), // 12 code points -> 3
        measuredTokens: 1, // signed +2, abs 2
        source: "synthetic:tokenizer-a",
      },
    },
    {
      category: "mixed",
      observation: {
        id: "synthetic-mixed-2",
        context: "abcd", // 1
        measuredTokens: 3, // signed -2, abs 2
        source: "synthetic:tokenizer-a",
      },
    },
  ]);

  assert.equal(result.sampleCount, 6);
  assert.equal(result.unknownCount, 0);
  assert.equal(Object.is(result.totalSignedError, 0), true);
  assert.equal(Object.is(result.meanSignedError, 0), true);
  assert.equal(result.totalAbsoluteError, 10);
  assert.equal(result.meanAbsoluteError, 10 / 6);
  assert.equal(result.items.length, 6);

  assert.equal(result.sources.length, 1);
  const sourceGroup = result.sources[0];
  assert.equal(sourceGroup.source, "synthetic:tokenizer-a");
  assert.equal(sourceGroup.sampleCount, 6);
  assert.equal(sourceGroup.unknownCount, 0);
  assert.equal(Object.is(sourceGroup.totalSignedError, 0), true);
  assert.equal(Object.is(sourceGroup.meanSignedError, 0), true);
  assert.equal(sourceGroup.totalAbsoluteError, 10);
  assert.equal(sourceGroup.meanAbsoluteError, 10 / 6);

  assert.deepEqual(sourceGroup.categories, [
    {
      category: "prose",
      sampleCount: 3,
      unknownCount: 0,
      totalSignedError: -3,
      totalAbsoluteError: 3,
      meanSignedError: -1,
      meanAbsoluteError: 1,
    },
    {
      category: "structured",
      sampleCount: 1,
      unknownCount: 0,
      totalSignedError: 3,
      totalAbsoluteError: 3,
      meanSignedError: 3,
      meanAbsoluteError: 3,
    },
    {
      category: "mixed",
      sampleCount: 2,
      unknownCount: 0,
      totalSignedError: 0,
      totalAbsoluteError: 4,
      meanSignedError: 0,
      meanAbsoluteError: 2,
    },
  ]);
  assert.equal(Object.is(sourceGroup.categories[2].totalSignedError, 0), true);
  assert.equal(Object.is(sourceGroup.categories[2].meanSignedError, 0), true);
});

test("distinguishes genuine zero counts from missing measurements", () => {
  const result = reportEstimateErrorByTextContent([
    {
      category: "prose",
      observation: {
        id: "synthetic-zero-empty",
        context: "", // 0
        measuredTokens: -0, // normalized 0, signed 0, abs 0
        source: "synthetic:zeros",
      },
    },
    {
      category: "prose",
      observation: {
        id: "synthetic-zero-nonempty",
        context: "abcd", // 1
        measuredTokens: 0, // signed +1, abs 1
        source: "synthetic:zeros",
      },
    },
    {
      category: "structured",
      observation: {
        id: "synthetic-null-measurement",
        context: "abcdefgh", // 2
        measuredTokens: null,
        source: "synthetic:zeros",
      },
    },
    {
      category: "structured",
      observation: {
        id: "synthetic-omitted-measurement",
        context: "abcd", // 1
        source: "synthetic:zeros",
      },
    },
    {
      category: "mixed",
      observation: {
        id: "synthetic-mixed-measured-zero",
        context: "abcd", // 1
        measuredTokens: 0, // signed +1, abs 1
        source: "synthetic:zeros",
      },
    },
    {
      category: "mixed",
      observation: {
        id: "synthetic-mixed-undefined",
        context: "abcdefghijkl", // 3
        measuredTokens: undefined,
        source: "synthetic:zeros",
      },
    },
  ]);

  assert.equal(result.sampleCount, 3);
  assert.equal(result.unknownCount, 3);
  assert.equal(result.totalSignedError, 2);
  assert.equal(result.totalAbsoluteError, 2);
  assert.equal(result.meanSignedError, 2 / 3);
  assert.equal(result.meanAbsoluteError, 2 / 3);

  assert.deepEqual(result.sources[0].categories, [
    {
      category: "prose",
      sampleCount: 2,
      unknownCount: 0,
      totalSignedError: 1,
      totalAbsoluteError: 1,
      meanSignedError: 0.5,
      meanAbsoluteError: 0.5,
    },
    {
      category: "structured",
      sampleCount: 0,
      unknownCount: 2,
      totalSignedError: 0,
      totalAbsoluteError: 0,
      meanSignedError: null,
      meanAbsoluteError: null,
    },
    {
      category: "mixed",
      sampleCount: 1,
      unknownCount: 1,
      totalSignedError: 1,
      totalAbsoluteError: 1,
      meanSignedError: 1,
      meanAbsoluteError: 1,
    },
  ]);
  assert.equal(Object.is(result.items[0].measuredTokens, 0), true);
  assert.equal(Object.is(result.items[0].signedError, 0), true);
});

test("keeps different measurement sources separated", () => {
  const result = reportEstimateErrorByTextContent([
    {
      category: "prose",
      observation: {
        id: "synthetic-source-b-prose",
        context: "a".repeat(8), // 2
        measuredTokens: 4, // signed -2, abs 2
        source: "synthetic:source-b",
      },
    },
    {
      category: "prose",
      observation: {
        id: "synthetic-source-a-prose",
        context: "a".repeat(8), // 2
        measuredTokens: 1, // signed +1, abs 1
        source: "synthetic:source-a",
      },
    },
  ]);

  assert.deepEqual(
    result.sources.map((group) => group.source),
    ["synthetic:source-a", "synthetic:source-b"],
  );
  assert.equal(result.sources[0].categories[0].meanSignedError, 1);
  assert.equal(result.sources[1].categories[0].meanSignedError, -2);
});

test("keeps group ordering deterministic regardless of input order and never mutates input", () => {
  const entries = Object.freeze([
    Object.freeze({
      category: "mixed",
      observation: Object.freeze({
        id: "synthetic-mixed",
        context: "abcd",
        measuredTokens: 2,
        source: "synthetic:z",
      }),
    }),
    Object.freeze({
      category: "structured",
      observation: Object.freeze({
        id: "synthetic-structured",
        context: "abcd",
        measuredTokens: 0,
        source: "synthetic:a",
      }),
    }),
    Object.freeze({
      category: "prose",
      observation: Object.freeze({
        id: "synthetic-prose",
        context: "abcd",
        measuredTokens: null,
        source: "synthetic:a",
      }),
    }),
  ]);

  const forward = reportEstimateErrorByTextContent(entries);
  const reverse = reportEstimateErrorByTextContent(
    Object.freeze([...entries].reverse()),
  );

  assert.deepEqual(forward.sources, reverse.sources);
  assert.deepEqual(
    forward.sources.map((group) => group.source),
    ["synthetic:a", "synthetic:z"],
  );
  assert.deepEqual(
    forward.sources[0].categories.map((group) => group.category),
    ["prose", "structured"],
  );
});

test("preserves unicode code-point estimation and never emits item text", () => {
  const proseText = "synthetic-prose-secret-\u{1F600}";
  const structuredText = '{"name":"synthetic_secret_tool","args":{}}';

  const result = reportEstimateErrorByTextContent([
    {
      category: "prose",
      observation: {
        id: "synthetic-unicode-prose",
        context: proseText,
        measuredTokens: 5,
        source: "synthetic:unicode",
      },
    },
    {
      category: "structured",
      observation: {
        id: "synthetic-json-tool",
        context: structuredText,
        measuredTokens: 12,
        source: "synthetic:unicode",
      },
    },
  ]);

  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(proseText), false);
  assert.equal(serialized.includes(structuredText), false);
  assert.equal(serialized.includes("context"), false);
});

test("rejects invalid inputs and unknown categories without echoing context text", () => {
  const privateContext = "synthetic-do-not-echo-context";

  assert.throws(
    () => reportEstimateErrorByTextContent(/** @type {any} */ ("not-an-array")),
    TypeError,
  );

  assert.throws(
    () => reportEstimateErrorByTextContent([/** @type {any} */ (null)]),
    TypeError,
  );

  assert.throws(
    () =>
      reportEstimateErrorByTextContent([
        {
          category: /** @type {any} */ ("binary"),
          observation: {
            id: "synthetic-bad-category",
            context: privateContext,
            measuredTokens: 1,
            source: "synthetic:bad",
          },
        },
      ]),
    (error) => {
      assert.ok(error instanceof TypeError);
      assert.equal(error.message.includes(privateContext), false);
      return true;
    },
  );

  assert.throws(
    () =>
      reportEstimateErrorByTextContent([
        {
          category: "prose",
          observation: {
            id: "synthetic-bad-measured",
            context: privateContext,
            measuredTokens: -1,
            source: "synthetic:bad",
          },
        },
      ]),
    (error) => {
      assert.ok(error instanceof RangeError);
      assert.equal(error.message.includes(privateContext), false);
      return true;
    },
  );
});
