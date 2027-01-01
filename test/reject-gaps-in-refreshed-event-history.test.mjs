import test from "node:test";
import assert from "node:assert/strict";
import { catchUpSessionEvents } from "../packages/core/src/event-consumer-catchup.ts";

const time = "2026-12-30T12:00:00.000Z";
const item = (kind = "skill", id = "example") => ({ kind, id });

function history() {
  return [
    { type: "load", item: item("skill", "s1"), cause: "user", time, round: 1 },
    { type: "use", item: item("skill", "s1"), time, round: 1 },
    { type: "unload", item: item("skill", "s1"), time, round: 1 },
    { type: "round-end", time, round: 1 },
    {
      type: "load",
      item: item("skill", "s1"),
      cause: "automatic",
      time,
      round: 2,
    },
    { type: "use", item: item("skill", "s1"), time, round: 2 },
    { type: "unload", item: item("skill", "s1"), time, round: 2 },
    { type: "round-end", time, round: 2 },
    { type: "load", item: item("tool", "t1"), cause: "user", time, round: 3 },
    { type: "use", item: item("tool", "t1"), time, round: 3 },
  ];
}

function cloneEvents(events) {
  return events.map((event) =>
    event.type === "round-end"
      ? { ...event }
      : { ...event, item: { ...event.item } },
  );
}

function withSparseHole(events, index) {
  const copy = cloneEvents(events);
  delete copy[index];
  return copy;
}

function withUndefinedAt(events, index) {
  const copy = cloneEvents(events);
  copy[index] = undefined;
  return copy;
}

function assertFrozenCheckpoint(result, expected) {
  assert.deepEqual(result.checkpoint, expected);
  assert.ok(Object.isFrozen(result));
  assert.ok(Object.isFrozen(result.checkpoint));
  assert.ok(Object.isFrozen(result.newEvents));
  for (let index = 0; index < result.checkpoint.length; index++) {
    assert.ok(index in result.checkpoint);
    const event = result.checkpoint[index];
    assert.ok(Object.isFrozen(event));
    if (event.item) assert.ok(Object.isFrozen(event.item));
  }
}

function assertAppend(result, prior, expected) {
  assertFrozenCheckpoint(result, expected);
  assert.equal(result.rebuildRequired, false);
  assert.deepEqual(result.newEvents, expected.slice(prior.length));
  assert.deepEqual([...prior, ...result.newEvents], expected);
}

function assertRebuild(result, expected) {
  assertFrozenCheckpoint(result, expected);
  assert.equal(result.rebuildRequired, true);
  assert.deepEqual(result.newEvents, []);
}

test("rejects a gap in the first poll and allows a later complete refresh", async (t) => {
  const full = history().slice(0, 4);

  for (const [name, makeIncomplete] of [
    ["sparse hole", (list) => withSparseHole(list, 1)],
    ["undefined slot", (list) => withUndefinedAt(list, 1)],
  ]) {
    await t.test(name, async () => {
      let polled = makeIncomplete(full);
      const events = {
        async refresh() {
          return polled;
        },
      };

      await assert.rejects(
        catchUpSessionEvents({ events }),
        /Refreshed session event history contains a gap/,
      );

      polled = cloneEvents(full);
      const recovered = await catchUpSessionEvents({ events });
      assertAppend(recovered, [], full);
    });
  }
});

test("rejects a gap inside the known prefix and resumes from the same checkpoint after restore", async () => {
  const full = history();
  const initial = full.slice(0, 4);
  let polled = cloneEvents(initial);
  const events = {
    async refresh() {
      return polled;
    },
  };

  const first = await catchUpSessionEvents({ events });
  const checkpoint = first.checkpoint;
  assertAppend(first, [], initial);

  polled = withSparseHole(full, 2);
  await assert.rejects(
    catchUpSessionEvents({ events, checkpoint }),
    /Refreshed session event history contains a gap/,
  );
  assert.deepEqual(checkpoint, initial);

  polled = cloneEvents(full);
  const recovered = await catchUpSessionEvents({ events, checkpoint });
  assertAppend(recovered, initial, full);
  assert.deepEqual(
    recovered.newEvents.map((event) =>
      event.type === "load"
        ? `${event.type}:${event.cause}:${event.round}`
        : `${event.type}:${event.round}`,
    ),
    [
      "load:automatic:2",
      "use:2",
      "unload:2",
      "round-end:2",
      "load:user:3",
      "use:3",
    ],
  );
});

test("rejects appended gaps immediately before and after a round end until restored", async (t) => {
  const full = history();
  const initial = full.slice(0, 4);
  // Index 6 is the unload immediately before round-end at index 7.
  // Index 8 is the user load immediately after round-end at index 7.
  for (const [name, gapIndex] of [
    ["immediately before round-end", 6],
    ["immediately after round-end", 8],
  ]) {
    await t.test(name, async () => {
      let polled = cloneEvents(initial);
      const events = {
        async refresh() {
          return polled;
        },
      };
      const first = await catchUpSessionEvents({ events });
      const checkpoint = first.checkpoint;

      polled = withSparseHole(full, gapIndex);
      await assert.rejects(
        catchUpSessionEvents({ events, checkpoint }),
        /Refreshed session event history contains a gap/,
      );
      assert.deepEqual(checkpoint, initial);

      polled = cloneEvents(full);
      const recovered = await catchUpSessionEvents({ events, checkpoint });
      assertAppend(recovered, initial, full);
      assert.deepEqual(recovered.newEvents, full.slice(initial.length));
    });
  }
});

test("rejects a refreshed gap even when the prior checkpoint is incomplete", async () => {
  const full = history();
  const checkpoint = withSparseHole(full.slice(0, 4), 1);
  const events = {
    async refresh() {
      return withSparseHole(full, 6);
    },
  };
  await assert.rejects(
    catchUpSessionEvents({ events, checkpoint }),
    /Refreshed session event history contains a gap/,
  );
});

test("preserves rebuild behavior for shorter, replaced, and incomplete prior histories", async (t) => {
  const full = history();

  await t.test("shorter history", async () => {
    const shorter = full.slice(0, 3);
    const result = await catchUpSessionEvents({
      events: {
        async refresh() {
          return cloneEvents(shorter);
        },
      },
      checkpoint: full.slice(0, 6),
    });
    assertRebuild(result, shorter);
  });

  await t.test("replaced history at equal length", async () => {
    const checkpoint = full.slice(0, 6);
    const replaced = cloneEvents(checkpoint);
    replaced[4].cause = "user";
    const result = await catchUpSessionEvents({
      events: {
        async refresh() {
          return replaced;
        },
      },
      checkpoint,
    });
    assertRebuild(result, replaced);
  });

  await t.test(
    "incomplete prior checkpoint with complete refresh",
    async () => {
      const checkpoint = withSparseHole(full.slice(0, 6), 2);
      const result = await catchUpSessionEvents({
        events: {
          async refresh() {
            return cloneEvents(full);
          },
        },
        checkpoint,
      });
      assertRebuild(result, full);
    },
  );
});

test("keeps copies independent when the reader reuses array and event objects", async () => {
  const shared = history().slice(0, 4);
  const events = {
    async refresh() {
      return shared;
    },
  };

  const first = await catchUpSessionEvents({ events });
  const initialSnapshot = cloneEvents(shared);
  assertAppend(first, [], initialSnapshot);

  // Mutate the reader's reused objects after the first catch-up.
  shared[0].item.id = "reused-id";
  shared[0].cause = "automatic";
  shared.push(
    {
      type: "load",
      item: item("skill", "s2"),
      cause: "automatic",
      time,
      round: 2,
    },
    { type: "use", item: item("skill", "s2"), time, round: 2 },
  );

  // First result stays unchanged despite reader reuse.
  assertFrozenCheckpoint(first, initialSnapshot);
  assert.deepEqual(first.newEvents, initialSnapshot);

  // Next poll sees the mutated prefix and rebuilds with independent copies.
  const nextExpected = cloneEvents(shared);
  const next = await catchUpSessionEvents({
    events,
    checkpoint: first.checkpoint,
  });
  assertRebuild(next, nextExpected);

  // Mutating the reader's objects again does not affect the second result.
  shared[0].item.id = "mutated-again";
  shared[4].item.id = "changed-s2";
  assertFrozenCheckpoint(next, nextExpected);
  assert.notEqual(next.checkpoint, shared);
  assert.notEqual(next.checkpoint[0], shared[0]);
  assert.notEqual(next.checkpoint[0].item, shared[0].item);
});
