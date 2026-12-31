import test from "node:test";
import assert from "node:assert/strict";
import { alignEstimateObservations } from "../packages/core/src/estimate-observation-alignment.ts";

// All fixtures in this file are synthetic and make no claim about real accuracy.
const context = (source, id, observationId, value) => ({
  source,
  items: [{ id, observationId, context: value }],
});
const count = (source, id, observationId, measuredTokens) => ({
  source,
  id,
  observationId,
  measuredTokens,
});

test("aligns out-of-order context snapshots and counts exactly", () => {
  const result = alignEstimateObservations(
    [
      context("agent-a", "tool", "snapshot-2", "expanded context"),
      context("agent-a", "tool", "snapshot-1", "short summary"),
    ],
    [
      count("agent-a", "tool", "snapshot-1", 0),
      count("agent-a", "tool", "snapshot-2", 5),
    ],
  );

  assert.deepEqual(
    result.comparison.items.map(
      ({ source, id, observationId, status, measuredTokens }) => [
        source,
        id,
        observationId,
        status,
        measuredTokens,
      ],
    ),
    [
      ["agent-a", "tool", "snapshot-1", "measured", 0],
      ["agent-a", "tool", "snapshot-2", "measured", 5],
    ],
  );
  assert.equal(result.comparison.sampleCount, 2);
  assert.deepEqual(result.unmatchedContexts, []);
  assert.deepEqual(result.unmatchedMeasurements, []);
});

test("keeps reused item names from different agents separate", () => {
  const result = alignEstimateObservations(
    [
      context("agent-b", "shared", "run-1", "bbbb"),
      context("agent-a", "shared", "run-1", "aaaa"),
    ],
    [
      count("agent-a", "shared", "run-1", 1),
      count("agent-b", "shared", "run-1", 2),
    ],
  );

  assert.deepEqual(
    result.comparison.items.map(({ source, measuredTokens }) => [
      source,
      measuredTokens,
    ]),
    [
      ["agent-a", 1],
      ["agent-b", 2],
    ],
  );
  assert.equal(result.comparison.sampleCount, 2);
});

test("keeps changed tool definitions under distinct observation identities", () => {
  const result = alignEstimateObservations(
    [
      context("agent-a", "tool", "definition-v1", "old schema"),
      context("agent-a", "tool", "definition-v2", "new schema"),
    ],
    [
      count("agent-a", "tool", "definition-v2", 3),
      count("agent-a", "tool", "definition-v1", 2),
    ],
  );

  assert.equal(result.comparison.sampleCount, 2);
  assert.deepEqual(
    result.comparison.items.map(({ source, id, observationId }) => [
      source,
      id,
      observationId,
    ]),
    [
      ["agent-a", "tool", "definition-v1"],
      ["agent-a", "tool", "definition-v2"],
    ],
  );
  assert.deepEqual(result.unmatchedContexts, []);
  assert.deepEqual(result.unmatchedMeasurements, []);
});

test("reports unmatched, ambiguous, and missing pairs separately", () => {
  const result = alignEstimateObservations(
    [
      context("synthetic", "context-only", "one", "unmatched context"),
      {
        source: "synthetic",
        items: [
          { id: "duplicate", observationId: "two", context: "first" },
          { id: "duplicate", observationId: "two", context: "second" },
        ],
      },
      context("synthetic", "missing-count", "three", "known context"),
    ],
    [
      count("synthetic", "count-only", "four", 8),
      count("synthetic", "duplicate", "two", 7),
      count("synthetic", "missing-count", "three", null),
    ],
  );

  assert.equal(result.comparison.sampleCount, 0);
  assert.equal(result.comparison.unknownCount, 1);
  assert.deepEqual(result.unmatchedContexts, [
    { source: "synthetic", id: "context-only", observationId: "one" },
  ]);
  assert.deepEqual(result.unmatchedMeasurements, [
    { source: "synthetic", id: "count-only", observationId: "four" },
  ]);
  assert.deepEqual(result.ambiguousPairs, [
    {
      source: "synthetic",
      id: "duplicate",
      observationId: "two",
      contextCount: 2,
      measurementCount: 1,
    },
  ]);
  assert.deepEqual(result.missingMeasurements, [
    { source: "synthetic", id: "missing-count", observationId: "three" },
  ]);
});

test("excludes duplicate observations so they cannot inflate sample counts", () => {
  const result = alignEstimateObservations(
    [
      context("synthetic", "item", "same", "abcd"),
      context("synthetic", "item", "same", "abcd"),
    ],
    [count("synthetic", "item", "same", 1)],
  );

  assert.equal(result.comparison.sampleCount, 0);
  assert.equal(result.ambiguousPairs[0].contextCount, 2);
});

test("uses per-item Unicode code point rounding and omits raw contexts", () => {
  const privateContext = "a😀bc"; // 4 code points, estimated as 1 token.
  const result = alignEstimateObservations(
    [context("synthetic", "unicode", "observation", privateContext)],
    [count("synthetic", "unicode", "observation", 0)],
  );

  assert.equal(result.comparison.items[0].estimatedTokens, 1);
  assert.equal(result.comparison.items[0].measuredTokens, 0);
  assert.equal(result.comparison.sampleCount, 1);
  assert.equal(JSON.stringify(result).includes(privateContext), false);
});

test("reports equivalent output for reversed delivery order", () => {
  const snapshots = [
    context("agent-a", "z", "one", "abcdefgh"),
    context("agent-b", "a", "two", "abcd"),
  ];
  const measurements = [
    count("agent-a", "z", "one", 2),
    count("agent-b", "a", "two", 1),
  ];

  assert.deepEqual(
    alignEstimateObservations(snapshots, measurements),
    alignEstimateObservations(
      [...snapshots].reverse(),
      [...measurements].reverse(),
    ),
  );
});
