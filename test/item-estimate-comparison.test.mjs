import test from "node:test";
import assert from "node:assert/strict";
import { compareItemEstimates } from "../packages/core/src/item-estimate-comparison.ts";

test("empty data set returns zero counts and no mean error", () => {
  const result = compareItemEstimates([]);

  assert.deepEqual(result, {
    items: [],
    sampleCount: 0,
    unknownCount: 0,
    totalAbsoluteError: 0,
    meanAbsoluteError: null,
  });
});

test("compares synthetic Unicode, short tool, and expanded skill samples without returning text", () => {
  const unicodeContext = "a\u{10437}bcd"; // 5 code points -> estimate 2
  const shortToolContext = "run"; // 3 code points -> estimate 1
  const expandedSkillContext =
    "name: check-links\ndescription: Check links\ninstructions: Verify each link target"; // 80 code points -> estimate 20

  const result = compareItemEstimates([
    {
      id: "synthetic-unicode",
      context: unicodeContext,
      measuredTokens: 3,
      source: "synthetic:unicode",
    },
    {
      id: "synthetic-short-tool",
      context: shortToolContext,
      measuredTokens: 1,
      source: "synthetic:short-tool",
    },
    {
      id: "synthetic-expanded-skill",
      context: expandedSkillContext,
      measuredTokens: 15,
      source: "synthetic:expanded-skill",
    },
  ]);

  assert.equal(result.sampleCount, 3);
  assert.equal(result.unknownCount, 0);
  assert.equal(result.totalAbsoluteError, 6);
  assert.equal(result.meanAbsoluteError, 2);

  assert.deepEqual(result.items, [
    {
      id: "synthetic-unicode",
      source: "synthetic:unicode",
      status: "measured",
      estimatedTokens: 2,
      measuredTokens: 3,
      signedError: -1,
      absoluteError: 1,
    },
    {
      id: "synthetic-short-tool",
      source: "synthetic:short-tool",
      status: "measured",
      estimatedTokens: 1,
      measuredTokens: 1,
      signedError: 0,
      absoluteError: 0,
    },
    {
      id: "synthetic-expanded-skill",
      source: "synthetic:expanded-skill",
      status: "measured",
      estimatedTokens: 20,
      measuredTokens: 15,
      signedError: 5,
      absoluteError: 5,
    },
  ]);

  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(unicodeContext), false);
  assert.equal(serialized.includes(shortToolContext), false);
  assert.equal(serialized.includes(expandedSkillContext), false);
  assert.equal(serialized.includes("context"), false);
});

test("keeps unknown measurements separate from measured zero", () => {
  const result = compareItemEstimates([
    {
      id: "measured-zero",
      context: "abcd",
      measuredTokens: 0,
      source: "synthetic:measured-zero",
    },
    {
      id: "unknown-null",
      context: "abcd",
      measuredTokens: null,
      source: "synthetic:unknown-null",
    },
    {
      id: "unknown-omitted",
      context: "abcd",
      source: "synthetic:unknown-omitted",
    },
  ]);

  assert.equal(result.sampleCount, 1);
  assert.equal(result.unknownCount, 2);
  assert.equal(result.totalAbsoluteError, 1);
  assert.equal(result.meanAbsoluteError, 1);

  assert.deepEqual(result.items, [
    {
      id: "measured-zero",
      source: "synthetic:measured-zero",
      status: "measured",
      estimatedTokens: 1,
      measuredTokens: 0,
      signedError: 1,
      absoluteError: 1,
    },
    {
      id: "unknown-null",
      source: "synthetic:unknown-null",
      status: "unknown",
      estimatedTokens: 1,
      measuredTokens: null,
      signedError: null,
      absoluteError: null,
    },
    {
      id: "unknown-omitted",
      source: "synthetic:unknown-omitted",
      status: "unknown",
      estimatedTokens: 1,
      measuredTokens: null,
      signedError: null,
      absoluteError: null,
    },
  ]);
});

test("all-unknown observations keep sampleCount at zero and meanAbsoluteError null", () => {
  const result = compareItemEstimates([
    {
      id: "only-unknown",
      context: "synthetic sample",
      measuredTokens: undefined,
      source: "synthetic:unknown-only",
    },
  ]);

  assert.equal(result.sampleCount, 0);
  assert.equal(result.unknownCount, 1);
  assert.equal(result.totalAbsoluteError, 0);
  assert.equal(result.meanAbsoluteError, null);
});

test("normalizes negative zero measuredTokens to zero", () => {
  const result = compareItemEstimates([
    {
      id: "empty-negative-zero",
      context: "",
      measuredTokens: -0,
      source: "synthetic:zero",
    },
  ]);

  assert.equal(Object.is(result.items[0].measuredTokens, 0), true);
  assert.equal(Object.is(result.items[0].signedError, 0), true);
  assert.equal(Object.is(result.items[0].absoluteError, 0), true);
});

test("rejects invalid measured token counts without echoing context text", () => {
  const secretText = "do-not-leak-this-context";
  const invalidCounts = [
    -1,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    Number.MAX_SAFE_INTEGER + 1,
    "3",
    true,
  ];

  for (const measuredTokens of invalidCounts) {
    assert.throws(
      () =>
        compareItemEstimates([
          {
            id: "invalid-count",
            context: secretText,
            measuredTokens,
            source: "synthetic:invalid",
          },
        ]),
      (error) => {
        assert.ok(error instanceof RangeError || error instanceof TypeError);
        assert.equal(error.message.includes(secretText), false);
        return true;
      },
    );
  }
});

test("rejects invalid observation fields and non-array input", () => {
  assert.throws(() => compareItemEstimates(null), TypeError);
  assert.throws(
    () =>
      compareItemEstimates([
        { id: "   ", context: "abcd", measuredTokens: 1, source: "synthetic" },
      ]),
    TypeError,
  );
  assert.throws(
    () =>
      compareItemEstimates([
        { id: "item", context: "abcd", measuredTokens: 1, source: "" },
      ]),
    TypeError,
  );
  assert.throws(
    () =>
      compareItemEstimates([
        { id: "item", context: 123, measuredTokens: 1, source: "synthetic" },
      ]),
    TypeError,
  );
});

test("does not mutate the input observations array or entries", () => {
  const entry = Object.freeze({
    id: "frozen",
    context: "abcd",
    measuredTokens: 2,
    source: "synthetic:frozen",
  });
  const observations = Object.freeze([entry]);

  const result = compareItemEstimates(observations);

  assert.equal(result.sampleCount, 1);
  assert.equal(result.items[0].signedError, -1);
  assert.equal(result.items[0].absoluteError, 1);
});
