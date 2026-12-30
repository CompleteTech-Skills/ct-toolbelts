import test from "node:test";
import assert from "node:assert/strict";
import { measureEstimateWindowError } from "../packages/core/src/estimate-window-error.ts";

const SOURCE = "synthetic:window-fixture";

test("empty snapshot list returns zero counts and null extrema", () => {
  const result = measureEstimateWindowError([]);

  assert.deepEqual(result, {
    source: null,
    snapshotCount: 0,
    completeCount: 0,
    incompleteCount: 0,
    snapshots: [],
    maxOverestimate: null,
    maxUnderestimate: null,
  });
});

test("tracks expansion, replacement, and removal without returning context text", () => {
  const skillSummary = "name: a\ndescription: d"; // 22 chars -> est 6
  const skillExpanded = "name: a\ndescription: d\ninstructions: full body text"; // 51 chars -> est 13
  const toolDef = "tool: check"; // 11 chars -> est 3

  const result = measureEstimateWindowError([
    {
      id: "snap-1",
      items: [
        {
          id: "skill-a",
          context: skillSummary,
          measuredTokens: 4,
          source: SOURCE,
        },
      ],
    },
    {
      id: "snap-2",
      items: [
        // Repeated observation replaces prior size.
        {
          id: "skill-a",
          context: skillExpanded,
          measuredTokens: 9,
          source: SOURCE,
        },
        {
          id: "tool-b",
          context: toolDef,
          measuredTokens: 5,
          source: SOURCE,
        },
      ],
    },
    {
      id: "snap-3",
      items: [
        // skill-a leaves the working set and stops contributing.
        {
          id: "tool-b",
          context: toolDef,
          measuredTokens: 8,
          source: SOURCE,
        },
      ],
    },
  ]);

  assert.equal(result.source, SOURCE);
  assert.equal(result.snapshotCount, 3);
  assert.equal(result.completeCount, 3);
  assert.equal(result.incompleteCount, 0);

  assert.deepEqual(result.snapshots, [
    {
      snapshotId: "snap-1",
      status: "complete",
      itemCount: 1,
      totalEstimatedTokens: 6,
      totalMeasuredTokens: 4,
      totalSignedError: 2,
    },
    {
      snapshotId: "snap-2",
      status: "complete",
      itemCount: 2,
      totalEstimatedTokens: 16,
      totalMeasuredTokens: 14,
      totalSignedError: 2,
    },
    {
      snapshotId: "snap-3",
      status: "complete",
      itemCount: 1,
      totalEstimatedTokens: 3,
      totalMeasuredTokens: 8,
      totalSignedError: -5,
    },
  ]);

  // Tie between snap-1 (+2) and snap-2 (+2) keeps the first snapshot.
  assert.deepEqual(result.maxOverestimate, {
    snapshotId: "snap-1",
    itemCount: 1,
    totalEstimatedTokens: 6,
    totalMeasuredTokens: 4,
    totalSignedError: 2,
  });

  assert.deepEqual(result.maxUnderestimate, {
    snapshotId: "snap-3",
    itemCount: 1,
    totalEstimatedTokens: 3,
    totalMeasuredTokens: 8,
    totalSignedError: -5,
  });

  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(skillSummary), false);
  assert.equal(serialized.includes(skillExpanded), false);
  assert.equal(serialized.includes(toolDef), false);
  assert.equal(serialized.includes("context"), false);
});

test("repeated item id within the same snapshot replaces the earlier entry", () => {
  const result = measureEstimateWindowError([
    {
      id: "snap-dup",
      items: [
        {
          id: "item-1",
          context: "abcd", // est 1
          measuredTokens: 10,
          source: SOURCE,
        },
        {
          id: "item-1",
          context: "abcdefgh", // est 2
          measuredTokens: 1,
          source: SOURCE,
        },
      ],
    },
  ]);

  assert.deepEqual(result.snapshots, [
    {
      snapshotId: "snap-dup",
      status: "complete",
      itemCount: 1,
      totalEstimatedTokens: 2,
      totalMeasuredTokens: 1,
      totalSignedError: 1,
    },
  ]);
});

test("opposite errors inside a snapshot cancel in the total", () => {
  const result = measureEstimateWindowError([
    {
      id: "snap-cancel",
      items: [
        {
          id: "over",
          context: "a".repeat(20), // est 5
          measuredTokens: 2, // +3
          source: SOURCE,
        },
        {
          id: "under",
          context: "b".repeat(8), // est 2
          measuredTokens: 5, // -3
          source: SOURCE,
        },
      ],
    },
  ]);

  assert.equal(result.completeCount, 1);
  assert.equal(result.snapshots[0].totalEstimatedTokens, 7);
  assert.equal(result.snapshots[0].totalMeasuredTokens, 7);
  assert.equal(result.snapshots[0].totalSignedError, 0);
  assert.equal(result.maxOverestimate, null);
  assert.equal(result.maxUnderestimate, null);
});

test("breaks ties deterministically by keeping the first snapshot", () => {
  const result = measureEstimateWindowError([
    {
      id: "over-first",
      items: [
        {
          id: "x",
          context: "a".repeat(12), // est 3
          measuredTokens: 0,
          source: SOURCE,
        },
      ],
    },
    {
      id: "over-second",
      items: [
        {
          id: "x",
          context: "a".repeat(20), // est 5
          measuredTokens: 2,
          source: SOURCE,
        },
      ],
    },
    {
      id: "under-first",
      items: [
        {
          id: "x",
          context: "abcd", // est 1
          measuredTokens: 5,
          source: SOURCE,
        },
      ],
    },
    {
      id: "under-second",
      items: [
        {
          id: "x",
          context: "abcd", // est 1
          measuredTokens: 5,
          source: SOURCE,
        },
      ],
    },
  ]);

  assert.equal(result.maxOverestimate?.snapshotId, "over-first");
  assert.equal(result.maxOverestimate?.totalSignedError, 3);
  assert.equal(result.maxUnderestimate?.snapshotId, "under-first");
  assert.equal(result.maxUnderestimate?.totalSignedError, -4);
});

test("counts zero measurements as complete and incomplete snapshots separately", () => {
  const result = measureEstimateWindowError([
    {
      id: "snap-zero",
      items: [
        {
          id: "empty-item",
          context: "",
          measuredTokens: -0,
          source: SOURCE,
        },
      ],
    },
    {
      id: "snap-missing",
      items: [
        {
          id: "known",
          context: "abcd", // est 1
          measuredTokens: 0,
          source: SOURCE,
        },
        {
          id: "missing-null",
          context: "abcdefgh", // est 2
          measuredTokens: null,
          source: SOURCE,
        },
        {
          id: "missing-omitted",
          context: "abcd", // est 1
          source: SOURCE,
        },
      ],
    },
    {
      id: "snap-recovered",
      items: [
        {
          id: "known",
          context: "abcd", // est 1
          measuredTokens: 0,
          source: SOURCE,
        },
      ],
    },
  ]);

  assert.equal(result.snapshotCount, 3);
  assert.equal(result.completeCount, 2);
  assert.equal(result.incompleteCount, 1);

  assert.equal(result.snapshots[0].status, "complete");
  assert.equal(Object.is(result.snapshots[0].totalMeasuredTokens, 0), true);
  assert.equal(Object.is(result.snapshots[0].totalSignedError, 0), true);

  assert.deepEqual(result.snapshots[1], {
    snapshotId: "snap-missing",
    status: "incomplete",
    itemCount: 3,
    unknownCount: 2,
    totalEstimatedTokens: 4,
    totalMeasuredTokens: null,
    totalSignedError: null,
  });

  assert.deepEqual(result.maxOverestimate, {
    snapshotId: "snap-recovered",
    itemCount: 1,
    totalEstimatedTokens: 1,
    totalMeasuredTokens: 0,
    totalSignedError: 1,
  });
  assert.equal(result.maxUnderestimate, null);
});

test("all-incomplete snapshots yield null extrema", () => {
  const result = measureEstimateWindowError([
    {
      id: "only-missing",
      items: [
        {
          id: "item",
          context: "synthetic",
          source: SOURCE,
        },
      ],
    },
  ]);

  assert.equal(result.completeCount, 0);
  assert.equal(result.incompleteCount, 1);
  assert.equal(result.maxOverestimate, null);
  assert.equal(result.maxUnderestimate, null);
});

test("rejects mixed measurement sources without echoing context text", () => {
  const secret = "do-not-leak-context";
  assert.throws(
    () =>
      measureEstimateWindowError([
        {
          id: "snap-1",
          items: [
            {
              id: "item-1",
              context: secret,
              measuredTokens: 1,
              source: "synthetic:source-a",
            },
          ],
        },
        {
          id: "snap-2",
          items: [
            {
              id: "item-2",
              context: secret,
              measuredTokens: 1,
              source: "synthetic:source-b",
            },
          ],
        },
      ]),
    (error) => {
      assert.ok(error instanceof RangeError);
      assert.equal(error.message.includes(secret), false);
      return true;
    },
  );
});

test("rejects invalid inputs and duplicate snapshot ids", () => {
  assert.throws(() => measureEstimateWindowError(null), TypeError);
  assert.throws(() => measureEstimateWindowError([null]), TypeError);
  assert.throws(
    () => measureEstimateWindowError([{ id: "  ", items: [] }]),
    TypeError,
  );
  assert.throws(
    () => measureEstimateWindowError([{ id: "snap", items: null }]),
    TypeError,
  );
  assert.throws(
    () =>
      measureEstimateWindowError([
        { id: "dup", items: [] },
        { id: "dup", items: [] },
      ]),
    RangeError,
  );
});

test("does not mutate frozen snapshot inputs", () => {
  const item = Object.freeze({
    id: "frozen-item",
    context: "abcd",
    measuredTokens: 2,
    source: SOURCE,
  });
  const snapshot = Object.freeze({
    id: "frozen-snap",
    items: Object.freeze([item]),
  });
  const snapshots = Object.freeze([snapshot]);

  const result = measureEstimateWindowError(snapshots);

  assert.equal(result.completeCount, 1);
  assert.equal(result.maxUnderestimate?.totalSignedError, -1);
});
