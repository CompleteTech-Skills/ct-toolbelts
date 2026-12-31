import test from "node:test";
import assert from "node:assert/strict";
import { summarizeEstimateRunningErrorEnvelope } from "../packages/core/src/estimate-running-error-envelope.ts";

const sample = (id, context, measuredTokens, source = "synthetic:fixture") => ({
  id,
  context,
  measuredTokens,
  source,
});

test("fixture sources with equal final totals retain different intermediate peaks", () => {
  const result = summarizeEstimateRunningErrorEnvelope([
    sample("spike-first", "a", 0, "synthetic:spiky"),
    sample("spike-second", "b", 2, "synthetic:spiky"),
    sample("steady-first", "a", 1, "synthetic:steady"),
    sample("steady-second", "b", 1, "synthetic:steady"),
  ]);

  assert.deepEqual(result, [
    {
      source: "synthetic:spiky",
      evidence: "fixture",
      stretches: [
        {
          points: [
            {
              id: "spike-first",
              estimatedTokens: 1,
              measuredTokens: 0,
              cumulativeEstimatedTokens: 1,
              cumulativeMeasuredTokens: 0,
              signedDifference: 1,
            },
            {
              id: "spike-second",
              estimatedTokens: 1,
              measuredTokens: 2,
              cumulativeEstimatedTokens: 2,
              cumulativeMeasuredTokens: 2,
              signedDifference: 0,
            },
          ],
          finalSignedDifference: 0,
        },
      ],
      largestCumulativeOverestimate: {
        id: "spike-first",
        tokens: 1,
        signedDifference: 1,
        stretchIndex: 0,
        itemIndex: 0,
      },
      largestCumulativeUnderestimate: null,
      finalSignedDifference: 0,
    },
    {
      source: "synthetic:steady",
      evidence: "fixture",
      stretches: [
        {
          points: [
            {
              id: "steady-first",
              estimatedTokens: 1,
              measuredTokens: 1,
              cumulativeEstimatedTokens: 1,
              cumulativeMeasuredTokens: 1,
              signedDifference: 0,
            },
            {
              id: "steady-second",
              estimatedTokens: 1,
              measuredTokens: 1,
              cumulativeEstimatedTokens: 2,
              cumulativeMeasuredTokens: 2,
              signedDifference: 0,
            },
          ],
          finalSignedDifference: 0,
        },
      ],
      largestCumulativeOverestimate: null,
      largestCumulativeUnderestimate: null,
      finalSignedDifference: 0,
    },
  ]);
});

test("rounds every item before accumulating the estimate", () => {
  const result = summarizeEstimateRunningErrorEnvelope([
    sample("first", "a", 0),
    sample("second", "b", 0),
  ]);

  assert.equal(result[0].stretches[0].points[1].cumulativeEstimatedTokens, 2);
  assert.equal(result[0].finalSignedDifference, 2);
});

test("measured zero is included and unknown observations split measured stretches", () => {
  const result = summarizeEstimateRunningErrorEnvelope([
    sample("before-unknown", "a", 0, "synthetic:split"),
    sample("unknown", "a", null, "synthetic:split"),
    sample("after-unknown", "a", 2, "synthetic:split"),
    {
      id: "trailing-unknown",
      context: "a",
      source: "synthetic:split",
    },
  ])[0];

  assert.equal(result.stretches.length, 2);
  assert.equal(result.stretches[0].points[0].measuredTokens, 0);
  assert.equal(result.stretches[0].finalSignedDifference, 1);
  assert.equal(result.stretches[1].points[0].cumulativeEstimatedTokens, 1);
  assert.equal(result.stretches[1].points[0].cumulativeMeasuredTokens, 2);
  assert.equal(result.stretches[1].finalSignedDifference, -1);
  assert.equal(result.finalSignedDifference, null);
});

test("peak ties keep the first occurrence and report both directions", () => {
  const result = summarizeEstimateRunningErrorEnvelope([
    sample("over-first", "a", 0),
    sample("over-tie", "a", 1),
    sample("under-first", "a", 4),
    sample("under-tie", "a", 1),
  ])[0];

  assert.deepEqual(result.largestCumulativeOverestimate, {
    id: "over-first",
    tokens: 1,
    signedDifference: 1,
    stretchIndex: 0,
    itemIndex: 0,
  });
  assert.deepEqual(result.largestCumulativeUnderestimate, {
    id: "under-first",
    tokens: 2,
    signedDifference: -2,
    stretchIndex: 0,
    itemIndex: 2,
  });
  assert.equal(result.finalSignedDifference, -2);
});

test("separates source order and omits context text from the report", () => {
  const privateText = "private fixture context";
  const result = summarizeEstimateRunningErrorEnvelope([
    sample("a1", privateText, 1, "synthetic:a"),
    sample("b1", "b", 0, "synthetic:b"),
    sample("a2", "a", 1, "synthetic:a"),
  ]);

  assert.deepEqual(
    result.map((series) => series.source),
    ["synthetic:a", "synthetic:b"],
  );
  assert.deepEqual(
    result[0].stretches[0].points.map((point) => point.id),
    ["a1", "a2"],
  );
  assert.equal(JSON.stringify(result).includes(privateText), false);
});
