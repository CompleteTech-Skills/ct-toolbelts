import test from "node:test";
import assert from "node:assert/strict";
import { compareCumulativeDrift } from "../packages/core/src/estimate-cumulative-drift.ts";

const observation = (id, context, measuredTokens) => ({
  id,
  context,
  measuredTokens,
  source: "synthetic:cumulative-drift",
});

test("keeps active item contributions and reports cancellation in the total", () => {
  const result = compareCumulativeDrift([
    {
      sessionId: "session-a",
      label: "add-over",
      type: "expand",
      observation: observation("a", "abcdefgh", 1),
    },
    {
      sessionId: "session-a",
      label: "add-under",
      type: "expand",
      observation: observation("b", "abcd", 2),
    },
    {
      sessionId: "session-a",
      label: "release-under",
      type: "release",
      id: "b",
    },
  ]);

  assert.deepEqual(
    result.snapshots.map(
      ({ estimatedTokens, measuredTokens, signedDifference }) => ({
        estimatedTokens,
        measuredTokens,
        signedDifference,
      }),
    ),
    [
      { estimatedTokens: 2, measuredTokens: 1, signedDifference: 1 },
      { estimatedTokens: 3, measuredTokens: 3, signedDifference: 0 },
      { estimatedTokens: 2, measuredTokens: 1, signedDifference: 1 },
    ],
  );
  assert.deepEqual(result.intervals, [
    {
      sessionId: "session-a",
      direction: "overestimation",
      startIndex: 0,
      startLabel: "add-over",
      endIndex: 0,
      endLabel: "add-over",
      peakSignedDifference: 1,
      endedAt: { index: 0, label: "add-over" },
    },
    {
      sessionId: "session-a",
      direction: "overestimation",
      startIndex: 2,
      startLabel: "release-under",
      endIndex: 2,
      endLabel: "release-under",
      peakSignedDifference: 1,
      endedAt: { index: 2, label: "release-under" },
    },
  ]);
});

test("replaces an expansion and closes an interval on sign reversal", () => {
  const result = compareCumulativeDrift([
    {
      sessionId: "s",
      label: "over",
      type: "expand",
      observation: observation("item", "abcdefgh", 1),
    },
    {
      sessionId: "s",
      label: "under",
      type: "expand",
      observation: observation("item", "abcdefgh", 3),
    },
    {
      sessionId: "s",
      label: "under-continues",
      type: "expand",
      observation: observation("item", "abcdefghijkl", 5),
    },
  ]);

  assert.deepEqual(
    result.intervals.map(
      ({ direction, startLabel, endLabel, peakSignedDifference }) => ({
        direction,
        startLabel,
        endLabel,
        peakSignedDifference,
      }),
    ),
    [
      {
        direction: "overestimation",
        startLabel: "over",
        endLabel: "over",
        peakSignedDifference: 1,
      },
      {
        direction: "underestimation",
        startLabel: "under",
        endLabel: "under-continues",
        peakSignedDifference: -2,
      },
    ],
  );
});

test("unknown active measurement breaks intervals and measured zero remains measured", () => {
  const result = compareCumulativeDrift([
    {
      sessionId: "s",
      label: "over",
      type: "expand",
      observation: observation("a", "abcdefgh", 1),
    },
    {
      sessionId: "s",
      label: "unknown",
      type: "expand",
      observation: observation("b", "abcd", null),
    },
    {
      sessionId: "s",
      label: "corrected",
      type: "expand",
      observation: observation("b", "abcd", 0),
    },
  ]);

  assert.equal(result.snapshots[1].status, "unknown");
  assert.equal(result.snapshots[1].measuredTokens, null);
  assert.equal(result.snapshots[2].status, "measured");
  assert.equal(result.snapshots[2].measuredTokens, 1);
  assert.deepEqual(
    result.intervals.map(({ startLabel, endLabel }) => [startLabel, endLabel]),
    [
      ["over", "over"],
      ["corrected", "corrected"],
    ],
  );
});

test("keeps drift intervals separate across sessions", () => {
  const result = compareCumulativeDrift([
    {
      sessionId: "first",
      label: "first-over",
      type: "expand",
      observation: observation("a", "abcdefgh", 1),
    },
    {
      sessionId: "second",
      label: "second-under",
      type: "expand",
      observation: observation("a", "abcd", 3),
    },
  ]);

  assert.deepEqual(
    result.intervals.map(({ sessionId, direction }) => [sessionId, direction]),
    [
      ["first", "overestimation"],
      ["second", "underestimation"],
    ],
  );
  assert.equal(JSON.stringify(result).includes("synthetic context"), false);
});
