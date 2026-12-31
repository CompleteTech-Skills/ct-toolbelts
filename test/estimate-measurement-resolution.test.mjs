import test from "node:test";
import assert from "node:assert/strict";
import { reportEstimateMeasurementResolution } from "../packages/core/src/estimate-measurement-resolution.ts";

test("groups distinct items tied within one four-character band", () => {
  const result = reportEstimateMeasurementResolution([
    {
      id: "synthetic-short",
      source: "synthetic:tokenizer",
      context: "abcd",
      measuredTokens: 1,
    },
    {
      id: "synthetic-long",
      source: "synthetic:tokenizer",
      context: "wxyz",
      measuredTokens: 3,
    },
  ]);

  assert.deepEqual(result, {
    observationCount: 2,
    knownCount: 2,
    unknownCount: 0,
    groups: [
      {
        source: "synthetic:tokenizer",
        estimatedTokens: 1,
        itemCount: 2,
        knownCount: 2,
        unknownCount: 0,
        measuredRange: { min: 1, max: 3 },
        measurementsDisagree: true,
        distinctItemsDisagree: true,
        items: [
          {
            id: "synthetic-long",
            knownCount: 1,
            unknownCount: 0,
            measuredRange: { min: 3, max: 3 },
            measurementsDisagree: false,
          },
          {
            id: "synthetic-short",
            knownCount: 1,
            unknownCount: 0,
            measuredRange: { min: 1, max: 1 },
            measurementsDisagree: false,
          },
        ],
      },
    ],
  });
});

test("keeps neighboring estimate bands and measurement sources separate", () => {
  const result = reportEstimateMeasurementResolution([
    {
      id: "synthetic-a",
      source: "synthetic:a",
      context: "abcd",
      measuredTokens: 2,
    },
    {
      id: "synthetic-b",
      source: "synthetic:a",
      context: "abcde",
      measuredTokens: 9,
    },
    {
      id: "synthetic-c",
      source: "synthetic:a",
      context: "12345678",
      measuredTokens: 9,
    },
    {
      id: "synthetic-d",
      source: "synthetic:b",
      context: "12345678",
      measuredTokens: 1,
    },
    {
      id: "synthetic-e",
      source: "synthetic:b",
      context: "abcdefgh",
      measuredTokens: 4,
    },
  ]);

  assert.deepEqual(
    result.groups.map(
      ({ source, estimatedTokens, itemCount, measuredRange }) => ({
        source,
        estimatedTokens,
        itemCount,
        measuredRange,
      }),
    ),
    [
      {
        source: "synthetic:a",
        estimatedTokens: 2,
        itemCount: 2,
        measuredRange: { min: 9, max: 9 },
      },
      {
        source: "synthetic:b",
        estimatedTokens: 2,
        itemCount: 2,
        measuredRange: { min: 1, max: 4 },
      },
    ],
  );
});

test("does not treat repeated observations of one item as distinct-item evidence", () => {
  const result = reportEstimateMeasurementResolution([
    {
      id: "synthetic-repeat",
      source: "synthetic:repeat",
      context: "abcd",
      measuredTokens: 1,
    },
    {
      id: "synthetic-repeat",
      source: "synthetic:repeat",
      context: "abcd",
      measuredTokens: 5,
    },
    {
      id: "synthetic-unknown",
      source: "synthetic:repeat",
      context: "wxyz",
      measuredTokens: null,
    },
  ]);

  assert.equal(result.groups.length, 1);
  assert.deepEqual(result.groups[0], {
    source: "synthetic:repeat",
    estimatedTokens: 1,
    itemCount: 2,
    knownCount: 2,
    unknownCount: 1,
    measuredRange: { min: 1, max: 5 },
    measurementsDisagree: true,
    distinctItemsDisagree: false,
    items: [
      {
        id: "synthetic-repeat",
        knownCount: 2,
        unknownCount: 0,
        measuredRange: { min: 1, max: 5 },
        measurementsDisagree: true,
      },
      {
        id: "synthetic-unknown",
        knownCount: 0,
        unknownCount: 1,
        measuredRange: null,
        measurementsDisagree: false,
      },
    ],
  });
});

test("equal measurements, missing data, and measured zero remain distinct", () => {
  const result = reportEstimateMeasurementResolution([
    {
      id: "synthetic-zero",
      source: "synthetic:zero",
      context: "",
      measuredTokens: 0,
    },
    {
      id: "synthetic-same",
      source: "synthetic:zero",
      context: "",
      measuredTokens: 0,
    },
    {
      id: "synthetic-missing",
      source: "synthetic:zero",
      context: "",
      measuredTokens: undefined,
    },
  ]);

  assert.deepEqual(result, {
    observationCount: 3,
    knownCount: 2,
    unknownCount: 1,
    groups: [
      {
        source: "synthetic:zero",
        estimatedTokens: 0,
        itemCount: 3,
        knownCount: 2,
        unknownCount: 1,
        measuredRange: { min: 0, max: 0 },
        measurementsDisagree: false,
        distinctItemsDisagree: false,
        items: [
          {
            id: "synthetic-missing",
            knownCount: 0,
            unknownCount: 1,
            measuredRange: null,
            measurementsDisagree: false,
          },
          {
            id: "synthetic-same",
            knownCount: 1,
            unknownCount: 0,
            measuredRange: { min: 0, max: 0 },
            measurementsDisagree: false,
          },
          {
            id: "synthetic-zero",
            knownCount: 1,
            unknownCount: 0,
            measuredRange: { min: 0, max: 0 },
            measurementsDisagree: false,
          },
        ],
      },
    ],
  });
});

test("omits groups containing only one distinct item and never returns context text", () => {
  const secretText = "synthetic private-looking text";
  const result = reportEstimateMeasurementResolution([
    {
      id: "synthetic-single",
      source: "synthetic:single",
      context: secretText,
      measuredTokens: 7,
    },
    {
      id: "synthetic-single",
      source: "synthetic:single",
      context: secretText,
      measuredTokens: 7,
    },
  ]);

  assert.deepEqual(result.groups, []);
  assert.equal(JSON.stringify(result).includes(secretText), false);
});
