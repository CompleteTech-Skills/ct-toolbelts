import test from "node:test";
import assert from "node:assert/strict";
import { catchUpSessionEvents } from "../packages/core/src/event-consumer-catchup.ts";

const SAME_TIME = "2026-12-31T12:00:00.000Z";

function item(kind, id) {
  return { kind, id };
}

function fullHistory() {
  return [
    {
      type: "load",
      item: item("skill", "skill:a"),
      cause: "user",
      time: SAME_TIME,
      round: 1,
    },
    {
      type: "use",
      item: item("skill", "skill:a"),
      time: SAME_TIME,
      round: 1,
    },
    {
      type: "unload",
      item: item("skill", "skill:a"),
      time: SAME_TIME,
      round: 1,
    },
    {
      type: "round-end",
      time: SAME_TIME,
      round: 1,
    },
    {
      type: "load",
      item: item("skill", "skill:a"),
      cause: "automatic",
      time: SAME_TIME,
      round: 2,
    },
    {
      type: "use",
      item: item("skill", "skill:a"),
      time: SAME_TIME,
      round: 2,
    },
    {
      type: "round-end",
      time: SAME_TIME,
      round: 2,
    },
    {
      type: "load",
      item: item("tool", "tool:b"),
      cause: "user",
      time: SAME_TIME,
      round: 3,
    },
    {
      type: "use",
      item: item("tool", "tool:b"),
      time: SAME_TIME,
      round: 3,
    },
  ];
}

function assertOnlyEstablishedFields(events) {
  for (const event of events) {
    if (event.type === "round-end") {
      assert.deepEqual(Object.keys(event).sort(), ["round", "time", "type"]);
    } else if (event.type === "load") {
      assert.deepEqual(Object.keys(event).sort(), [
        "cause",
        "item",
        "round",
        "time",
        "type",
      ]);
      assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
    } else {
      assert.deepEqual(Object.keys(event).sort(), [
        "item",
        "round",
        "time",
        "type",
      ]);
      assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
    }
  }
}

test("rejects incomplete refreshed histories by position and succeeds on retry from original frozen checkpoint", async (t) => {
  const initialEvents = fullHistory().slice(0, 4);
  const initialResult = await catchUpSessionEvents({
    events: {
      async refresh() {
        return initialEvents;
      },
    },
  });
  assert.equal(initialResult.rebuildRequired, false);
  assert.ok(Object.isFrozen(initialResult.checkpoint));
  const frozenCheckpoint = initialResult.checkpoint;
  const boundaryIndex = frozenCheckpoint.length; // index 4 (first new event after round 1 end)

  const cases = [
    ["at the beginning", 0],
    ["at the previous boundary", boundaryIndex],
    ["after a later round end", 7], // after round-end at index 6
  ];

  for (const [label, missingIndex] of cases) {
    await t.test(label, async () => {
      const sparse = fullHistory();
      delete sparse[missingIndex];

      let returned = false;
      const failingReader = {
        async refresh() {
          return sparse;
        },
      };

      await assert.rejects(
        async () => {
          await catchUpSessionEvents({
            events: failingReader,
            checkpoint: frozenCheckpoint,
          });
          returned = true;
        },
        (error) => {
          assert.ok(error instanceof TypeError);
          assert.match(error.message, new RegExp(`\\b${missingIndex}\\b`));
          return true;
        },
      );
      assert.equal(returned, false);
      assert.deepEqual(frozenCheckpoint, initialEvents);

      const complete = fullHistory();
      const retry = await catchUpSessionEvents({
        events: {
          async refresh() {
            return complete;
          },
        },
        checkpoint: frozenCheckpoint,
      });

      assert.equal(retry.rebuildRequired, false);
      assert.deepEqual(retry.checkpoint, complete);
      assert.deepEqual(retry.newEvents, complete.slice(boundaryIndex));
      assertOnlyEstablishedFields(retry.checkpoint);
      assertOnlyEstablishedFields(retry.newEvents);
      assert.ok(Object.isFrozen(retry));
      assert.ok(Object.isFrozen(retry.checkpoint));
      assert.ok(Object.isFrozen(retry.newEvents));
    });
  }
});

test("rejects trailing sparse hole and explicit undefined or null entries in the new suffix", async (t) => {
  const base = await catchUpSessionEvents({
    events: {
      async refresh() {
        return fullHistory().slice(0, 4);
      },
    },
  });

  await t.test("trailing hole via length extension", async () => {
    const extended = fullHistory().slice(0, 6);
    extended.length = 7;
    await assert.rejects(
      catchUpSessionEvents({
        events: {
          async refresh() {
            return extended;
          },
        },
        checkpoint: base.checkpoint,
      }),
      (error) => {
        assert.ok(error instanceof TypeError);
        assert.match(error.message, /\b6\b/);
        return true;
      },
    );
  });

  await t.test("explicit undefined entry", async () => {
    const withUndefined = fullHistory();
    withUndefined[5] = undefined;
    await assert.rejects(
      catchUpSessionEvents({
        events: {
          async refresh() {
            return withUndefined;
          },
        },
        checkpoint: base.checkpoint,
      }),
      (error) => {
        assert.ok(error instanceof TypeError);
        assert.match(error.message, /\b5\b/);
        return true;
      },
    );
  });

  await t.test("explicit null entry", async () => {
    const withNull = fullHistory();
    withNull[8] = null;
    await assert.rejects(
      catchUpSessionEvents({
        events: {
          async refresh() {
            return withNull;
          },
        },
        checkpoint: base.checkpoint,
      }),
      (error) => {
        assert.ok(error instanceof TypeError);
        assert.match(error.message, /\b8\b/);
        return true;
      },
    );
  });
});

test("preserves rebuild behavior for a damaged prior checkpoint followed by a complete refresh", async () => {
  const damaged = fullHistory().slice(0, 4);
  delete damaged[2];
  const complete = fullHistory();

  const result = await catchUpSessionEvents({
    events: {
      async refresh() {
        return complete;
      },
    },
    checkpoint: damaged,
  });

  assert.equal(result.rebuildRequired, true);
  assert.deepEqual(result.newEvents, []);
  assert.deepEqual(result.checkpoint, complete);
  assertOnlyEstablishedFields(result.checkpoint);
  assert.ok(Object.isFrozen(result));
  assert.ok(Object.isFrozen(result.checkpoint));
});

test("handles user vs automatic load, first use, unload, round boundaries with equal timestamps, independence, and field filtering", async () => {
  const rawPrior = fullHistory().slice(0, 4);
  const prior = await catchUpSessionEvents({
    events: {
      async refresh() {
        return rawPrior;
      },
    },
  });

  const rawFull = fullHistory().map((event) => ({
    ...event,
    ...(event.item ? { item: { ...event.item, extraItem: "strip-me" } } : {}),
    extraField: "conversation-text-must-not-appear",
  }));

  const result = await catchUpSessionEvents({
    events: {
      async refresh() {
        return rawFull;
      },
    },
    checkpoint: prior.checkpoint,
  });

  assert.equal(result.rebuildRequired, false);
  assert.equal(result.checkpoint.length, 9);
  assert.equal(result.newEvents.length, 5);
  assert.equal(result.checkpoint[0].cause, "user");
  assert.equal(result.checkpoint[4].cause, "automatic");
  assert.equal(result.checkpoint[1].type, "use");
  assert.equal(result.checkpoint[2].type, "unload");
  assert.equal(result.checkpoint[3].type, "round-end");
  assert.equal(result.checkpoint[6].type, "round-end");
  assert.equal(result.newEvents[0].cause, "automatic");
  assert.equal(result.newEvents[0].round, 2);
  assert.equal(result.newEvents[1].type, "use");
  assert.equal(result.newEvents[2].type, "round-end");
  assert.equal(result.newEvents[3].cause, "user");
  assert.equal(result.newEvents[3].round, 3);
  assert.equal(result.newEvents[4].type, "use");
  assert.equal(result.newEvents[4].round, 3);

  assertOnlyEstablishedFields(result.checkpoint);
  assertOnlyEstablishedFields(result.newEvents);

  // Independence from reader array/objects and between checkpoint and newEvents
  rawFull[4].cause = "user";
  rawFull[4].item.id = "mutated-input";
  assert.equal(result.checkpoint[4].cause, "automatic");
  assert.equal(result.checkpoint[4].item.id, "skill:a");
  assert.equal(result.newEvents[0].cause, "automatic");
  assert.equal(result.newEvents[0].item.id, "skill:a");

  result.newEvents[0].cause = "user";
  result.newEvents[0].item.id = "mutated-delta";
  assert.equal(result.checkpoint[4].cause, "automatic");
  assert.equal(result.checkpoint[4].item.id, "skill:a");
  assert.ok(Object.isFrozen(result.checkpoint[4]));
  assert.ok(Object.isFrozen(result.checkpoint[4].item));
  assert.notEqual(result.checkpoint[4], result.newEvents[0]);
  assert.notEqual(result.checkpoint[4].item, result.newEvents[0].item);
});
