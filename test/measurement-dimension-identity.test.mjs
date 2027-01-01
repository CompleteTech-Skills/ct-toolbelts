import test from "node:test";
import assert from "node:assert/strict";
import { compareMatchedSourceCohort } from "../packages/core/src/estimate-matched-source-cohort.ts";

const makeRow = (source, id, context, measuredTokens, extra = {}) => ({
  source,
  id,
  context,
  measuredTokens,
  ...extra,
});

test("omitted dimensions pair with omitted and stay distinct from literal default", () => {
  const summaryText = "synthetic summary alpha"; // 23 chars -> 6 tokens
  const expandedText = "synthetic expanded instruction body beta"; // 40 chars -> 10 tokens
  const observations = [
    // Both omitted: paired across source-a and source-b
    makeRow("source-a", "item-1", summaryText, 5),
    makeRow("source-b", "item-1", summaryText, 6),
    // Literally named "default": paired across source-a and source-b, distinct from omitted
    makeRow("source-a", "item-1", expandedText, 9, {
      stage: "default",
      textKind: "default",
    }),
    makeRow("source-b", "item-1", expandedText, 12, {
      stage: "default",
      textKind: "default",
    }),
    // Only source-a has omitted stage with default textKind -> must not pair with both-default or both-omitted
    makeRow("source-a", "item-1", summaryText, 4, {
      textKind: "default",
    }),
    // Only source-b has default stage with omitted textKind -> must not pair with both-default or both-omitted
    makeRow("source-b", "item-1", summaryText, 8, {
      stage: "default",
    }),
  ];

  const result = compareMatchedSourceCohort(observations, [
    "source-a",
    "source-b",
  ]);

  // source-a matched rows:
  //   omitted/omitted: est 6, meas 5 -> signed +1, abs 1
  //   default/default: est 10, meas 9 -> signed +1, abs 1
  // source-a all rows (3 measured, 0 unknown):
  //   omitted/omitted: +1 / 1
  //   default/default: +1 / 1
  //   omitted/default: est 6, meas 4 -> +2 / 2
  //   mean abs = 4/3, mean signed = 4/3
  //
  // source-b matched rows:
  //   omitted/omitted: est 6, meas 6 -> signed 0, abs 0
  //   default/default: est 10, meas 12 -> signed -2, abs 2
  // source-b all rows (3 measured, 0 unknown):
  //   omitted/omitted: 0 / 0
  //   default/default: -2 / 2
  //   default/omitted: est 6, meas 8 -> -2 / 2
  //   mean abs = 4/3, mean signed = -4/3
  assert.deepEqual(result.sources, [
    {
      source: "source-a",
      commonCohort: { itemCount: 2, meanAbsoluteError: 1, meanSignedError: 1 },
      allObservations: {
        sampleCount: 3,
        unknownCount: 0,
        meanAbsoluteError: 4 / 3,
        meanSignedError: 4 / 3,
      },
    },
    {
      source: "source-b",
      commonCohort: { itemCount: 2, meanAbsoluteError: 1, meanSignedError: -1 },
      allObservations: {
        sampleCount: 3,
        unknownCount: 0,
        meanAbsoluteError: 4 / 3,
        meanSignedError: -4 / 3,
      },
    },
  ]);

  assert.deepEqual(result.excluded, [
    { id: "item-1", reason: "missing-measurement" },
    { id: "item-1", reason: "missing-measurement" },
  ]);

  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(summaryText), false);
  assert.equal(serialized.includes(expandedText), false);
  assert.equal(serialized.includes("context"), false);
});

test("same item at summary and expanded stages keeps omitted, default, and independent dimensions separate", () => {
  const summaryText = "abcd"; // 1 token
  const expandedText = "abcdefgh"; // 2 tokens
  const observations = [
    // source-a omits stage/textKind; source-b labels them "default" -> must NOT pair
    makeRow("source-a", "skill-x", summaryText, 1),
    makeRow("source-b", "skill-x", summaryText, 0, {
      stage: "default",
      textKind: "default",
    }),
    // Independent summary stage: matched only when both specify summary + same textKind
    makeRow("source-a", "skill-x", summaryText, 1, {
      stage: "summary",
      textKind: "skill-summary",
    }),
    makeRow("source-b", "skill-x", summaryText, 2, {
      stage: "summary",
      textKind: "skill-summary",
    }),
    // Expanded stage: source-a specifies stage only, source-b specifies stage + textKind -> must NOT pair
    makeRow("source-a", "skill-x", expandedText, 2, { stage: "expanded" }),
    makeRow("source-b", "skill-x", expandedText, 5, {
      stage: "expanded",
      textKind: "skill-instruction",
    }),
  ];

  const result = compareMatchedSourceCohort(observations, [
    "source-b",
    "source-a",
  ]);
  const reordered = compareMatchedSourceCohort([...observations].reverse(), [
    "source-a",
    "source-b",
  ]);

  assert.deepEqual(result, reordered);
  assert.deepEqual(result.sources, [
    {
      source: "source-a",
      commonCohort: { itemCount: 1, meanAbsoluteError: 0, meanSignedError: 0 },
      allObservations: {
        sampleCount: 3,
        unknownCount: 0,
        meanAbsoluteError: 0,
        meanSignedError: 0,
      },
    },
    {
      source: "source-b",
      commonCohort: { itemCount: 1, meanAbsoluteError: 1, meanSignedError: -1 },
      allObservations: {
        sampleCount: 3,
        unknownCount: 0,
        meanAbsoluteError: 5 / 3,
        meanSignedError: -1,
      },
    },
  ]);
  assert.deepEqual(result.excluded, [
    { id: "skill-x", reason: "missing-measurement" },
    { id: "skill-x", reason: "missing-measurement" },
    { id: "skill-x", reason: "missing-measurement" },
    { id: "skill-x", reason: "missing-measurement" },
  ]);
});

test("sentinel-like literal labels do not collide with omitted dimensions", () => {
  const text = "abcd"; // 1 token
  for (const label of [
    "missing",
    "present:missing",
    "present:default",
    "absent",
  ]) {
    const result = compareMatchedSourceCohort(
      [
        makeRow("a", "item", text, 1),
        makeRow("b", "item", text, 2, { stage: label, textKind: label }),
      ],
      ["a", "b"],
    );

    assert.deepEqual(
      result.sources.map((entry) => entry.commonCohort),
      [
        { itemCount: 0, meanAbsoluteError: null, meanSignedError: null },
        { itemCount: 0, meanAbsoluteError: null, meanSignedError: null },
      ],
    );
    assert.deepEqual(result.excluded, [
      { id: "item", reason: "missing-measurement" },
      { id: "item", reason: "missing-measurement" },
    ]);
  }
});

test("handles repeated samples, exclusion priorities, unknown counts, and measured zero", () => {
  const body = "synthetic secret payload"; // 24 chars -> 6 tokens
  const changedBody = "synthetic changed payload text"; // 30 chars -> 8 tokens
  const observations = [
    // Measured zero on both omitted dimensions -> included in commonCohort
    makeRow("a", "zero-omitted", body, 0),
    makeRow("b", "zero-omitted", body, 6),
    // Unknown count on literal default -> excluded, tracked in allObservations.unknownCount
    makeRow("a", "unknown-default", body, null, {
      stage: "default",
      textKind: "default",
    }),
    makeRow("b", "unknown-default", body, undefined, {
      stage: "default",
      textKind: "default",
    }),
    // Repeated omitted sample from same source -> ambiguous-repeat
    makeRow("a", "repeat-omitted", body, 5),
    makeRow("a", "repeat-omitted", body, 7),
    makeRow("b", "repeat-omitted", body, 6),
    // Repeat + changed text + missing measurement -> ambiguous-repeat takes priority
    makeRow("a", "priority", body, 6, {
      stage: "summary",
      textKind: "default",
    }),
    makeRow("a", "priority", changedBody, 8, {
      stage: "summary",
      textKind: "default",
    }),
    makeRow("b", "priority", body, null, {
      stage: "summary",
      textKind: "default",
    }),
    // Changed text + missing measurement -> changed-text takes priority
    makeRow("a", "changed-vs-missing", body, 6, { stage: "expanded" }),
    makeRow("b", "changed-vs-missing", changedBody, null, {
      stage: "expanded",
    }),
  ];

  const result = compareMatchedSourceCohort(observations, ["a", "b"]);

  assert.deepEqual(result.sources, [
    {
      source: "a",
      commonCohort: { itemCount: 1, meanAbsoluteError: 6, meanSignedError: 6 },
      allObservations: {
        sampleCount: 6,
        unknownCount: 1,
        meanAbsoluteError: 8 / 6,
        meanSignedError: 1,
      },
    },
    {
      source: "b",
      commonCohort: { itemCount: 1, meanAbsoluteError: 0, meanSignedError: 0 },
      allObservations: {
        sampleCount: 2,
        unknownCount: 3,
        meanAbsoluteError: 0,
        meanSignedError: 0,
      },
    },
  ]);

  assert.deepEqual(result.excluded, [
    { id: "changed-vs-missing", reason: "changed-text" },
    { id: "priority", reason: "ambiguous-repeat" },
    { id: "repeat-omitted", reason: "ambiguous-repeat" },
    { id: "unknown-default", reason: "missing-measurement" },
  ]);

  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(body), false);
  assert.equal(serialized.includes(changedBody), false);
  assert.equal(serialized.includes("context"), false);
});

test("rejects blank or non-string explicit stage and textKind labels", () => {
  const invalidValues = ["", "   ", "\t\n", null, 42];
  for (const invalid of invalidValues) {
    assert.throws(
      () =>
        compareMatchedSourceCohort(
          [
            makeRow("a", "item", "abcd", 1, { stage: invalid }),
            makeRow("b", "item", "abcd", 1),
          ],
          ["a", "b"],
        ),
      {
        name: "TypeError",
        message: "Observation stage must be a non-empty string",
      },
    );

    assert.throws(
      () =>
        compareMatchedSourceCohort(
          [
            makeRow("a", "item", "abcd", 1, { textKind: invalid }),
            makeRow("b", "item", "abcd", 1),
          ],
          ["a", "b"],
        ),
      {
        name: "TypeError",
        message: "Observation textKind must be a non-empty string",
      },
    );
  }
});
