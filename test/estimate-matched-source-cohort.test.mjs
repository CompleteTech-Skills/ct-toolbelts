import test from "node:test";
import assert from "node:assert/strict";
import { compareMatchedSourceCohort } from "../packages/core/src/estimate-matched-source-cohort.ts";

const row = (source, id, context, measuredTokens, extra = {}) => ({
  source,
  id,
  context,
  measuredTokens,
  ...extra,
});

test("reports common and full-sample means when uneven coverage reverses ranking", () => {
  const observations = [
    row("source-a", "shared", "abcd", 0),
    row("source-b", "shared", "abcd", 1),
    ...Array.from({ length: 4 }, (_, index) =>
      row("source-a", `a-perfect-${index}`, "abcd", 1),
    ),
    ...Array.from({ length: 4 }, (_, index) =>
      row("source-b", `b-miss-${index}`, "abcd", 0),
    ),
  ];

  const result = compareMatchedSourceCohort(observations, [
    "source-a",
    "source-b",
  ]);

  assert.deepEqual(result.sources, [
    {
      source: "source-a",
      commonCohort: { itemCount: 1, meanAbsoluteError: 1, meanSignedError: 1 },
      allObservations: {
        sampleCount: 5,
        unknownCount: 0,
        meanAbsoluteError: 0.2,
        meanSignedError: 0.2,
      },
    },
    {
      source: "source-b",
      commonCohort: { itemCount: 1, meanAbsoluteError: 0, meanSignedError: 0 },
      allObservations: {
        sampleCount: 5,
        unknownCount: 0,
        meanAbsoluteError: 0.8,
        meanSignedError: 0.8,
      },
    },
  ]);
  assert.deepEqual(
    result.excluded.map(({ id, reason }) => [id, reason]),
    [
      ["a-perfect-0", "missing-measurement"],
      ["a-perfect-1", "missing-measurement"],
      ["a-perfect-2", "missing-measurement"],
      ["a-perfect-3", "missing-measurement"],
      ["b-miss-0", "missing-measurement"],
      ["b-miss-1", "missing-measurement"],
      ["b-miss-2", "missing-measurement"],
      ["b-miss-3", "missing-measurement"],
    ],
  );
});

test("separates missing measurements, changed text, and ambiguous repeats", () => {
  const result = compareMatchedSourceCohort(
    [
      row("a", "missing", "abcd", 1),
      row("b", "missing", "abcd", null),
      row("a", "changed", "abcd", 1),
      row("b", "changed", "abcde", 1),
      row("a", "repeat", "abcd", 1),
      row("a", "repeat", "abcd", 1),
      row("b", "repeat", "abcd", 1),
    ],
    ["a", "b"],
  );

  assert.deepEqual(result.excluded, [
    { id: "changed", reason: "changed-text" },
    { id: "missing", reason: "missing-measurement" },
    { id: "repeat", reason: "ambiguous-repeat" },
  ]);
  assert.deepEqual(
    result.sources.map(({ commonCohort }) => commonCohort),
    [
      { itemCount: 0, meanAbsoluteError: null, meanSignedError: null },
      { itemCount: 0, meanAbsoluteError: null, meanSignedError: null },
    ],
  );
});

test("includes measured zero in the cohort and returns an empty cohort when none is shared", () => {
  const zero = compareMatchedSourceCohort(
    [row("a", "zero", "abcd", 0), row("b", "zero", "abcd", 1)],
    ["a", "b"],
  );
  assert.deepEqual(zero.sources[0].commonCohort, {
    itemCount: 1,
    meanAbsoluteError: 1,
    meanSignedError: 1,
  });

  const empty = compareMatchedSourceCohort(
    [row("a", "only-a", "abcd", 1), row("b", "only-b", "abcd", 1)],
    ["a", "b"],
  );
  assert.deepEqual(
    empty.sources.map(({ commonCohort }) => commonCohort),
    [
      { itemCount: 0, meanAbsoluteError: null, meanSignedError: null },
      { itemCount: 0, meanAbsoluteError: null, meanSignedError: null },
    ],
  );
});

test("does not return context text", () => {
  const text = "synthetic private body";
  const result = compareMatchedSourceCohort(
    [row("a", "item", text, 1), row("b", "item", text, 2)],
    ["a", "b"],
  );
  assert.equal(JSON.stringify(result).includes(text), false);
  assert.equal(JSON.stringify(result).includes("context"), false);
});
