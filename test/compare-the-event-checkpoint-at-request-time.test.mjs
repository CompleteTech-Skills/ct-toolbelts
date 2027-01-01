import test from "node:test";
import assert from "node:assert/strict";
import { catchUpSessionEvents } from "../packages/core/src/event-consumer-catchup.ts";

function history() {
  const time = "2026-12-30T12:00:00.000Z";
  const item = (kind = "skill") => ({ kind, id: "example" });
  return [
    { type: "load", item: item(), cause: "user", time, round: 1 },
    { type: "use", item: item(), time, round: 1 },
    { type: "unload", item: item(), time, round: 1 },
    { type: "round-end", time, round: 1 },
    { type: "load", item: item(), cause: "automatic", time, round: 2 },
    { type: "round-end", time, round: 2 },
    { type: "load", item: item("tool"), cause: "user", time, round: 3 },
    { type: "use", item: item("tool"), time, round: 3 },
  ];
}

function assertCheckpoint(result, full) {
  assert.deepEqual(result.checkpoint, full);
  assert.ok(Object.isFrozen(result));
  assert.ok(Object.isFrozen(result.checkpoint));
  assert.ok(Object.isFrozen(result.newEvents));
  for (const event of result.checkpoint) {
    assert.ok(Object.isFrozen(event));
    if (event.item) assert.ok(Object.isFrozen(event.item));
  }
}

function assertAppend(result, prior, full) {
  assertCheckpoint(result, full);
  assert.equal(result.rebuildRequired, false);
  assert.deepEqual(result.newEvents, full.slice(prior.length));
  assert.deepEqual([...prior, ...result.newEvents], full);
}

function assertRebuild(result, full) {
  assertCheckpoint(result, full);
  assert.equal(result.rebuildRequired, true);
  assert.deepEqual(result.newEvents, []);
}

test("overlapping readers resume at their own round even when the later read finishes first", async () => {
  const earlier = Promise.withResolvers();
  const later = Promise.withResolvers();
  const checkpoint = history().slice(0, 4);
  const options = { checkpoint, events: { refresh: () => earlier.promise } };
  const first = catchUpSessionEvents(options);

  checkpoint.push(...history().slice(4, 6));
  options.events = { refresh: () => later.promise };
  const second = catchUpSessionEvents(options);

  later.resolve(history());
  const secondResult = await second;
  earlier.resolve(history().slice(0, 6));
  const firstResult = await first;

  assertAppend(firstResult, history().slice(0, 4), history().slice(0, 6));
  assertAppend(secondResult, history().slice(0, 6), history());
  firstResult.newEvents[0].item.id = "edited";
  assertCheckpoint(firstResult, history().slice(0, 6));
  assert.deepEqual(checkpoint, history().slice(0, 6));
});

test("same-time corrections still break the prefix if refresh edits the caller's values", async (t) => {
  for (const [name, correct] of [
    ["load cause", (load) => (load.cause = "user")],
    ["item kind", (load) => (load.item.kind = "tool")],
    ["item id", (load) => (load.item.id = "another")],
  ]) {
    await t.test(name, async () => {
      const checkpoint = history().slice(0, 6);
      const events = {
        async refresh() {
          correct(checkpoint[4]);
          const current = history();
          correct(current[4]);
          return current;
        },
      };
      const result = await catchUpSessionEvents({ events, checkpoint });
      const expected = history();
      correct(expected[4]);
      assertRebuild(result, expected);
    });
  }
});

test("shortening the caller's sequence cannot hide a truncated refresh", async () => {
  const read = Promise.withResolvers();
  const checkpoint = history();
  const pending = catchUpSessionEvents({
    checkpoint,
    events: { refresh: () => read.promise },
  });
  checkpoint.length = 4;
  read.resolve(history().slice(0, 6));
  assertRebuild(await pending, history().slice(0, 6));
});

test("a missing prior position breaks the prefix even if filled during refresh", async () => {
  const checkpoint = history().slice(0, 6);
  delete checkpoint[2];
  const events = {
    async refresh() {
      checkpoint[2] = history()[2];
      return history();
    },
  };
  assertRebuild(await catchUpSessionEvents({ events, checkpoint }), history());
});

test("a failed read leaves the checkpoint intact and retry uses its own starting history", async () => {
  const failed = Promise.withResolvers();
  const retry = Promise.withResolvers();
  const checkpoint = history().slice(0, 4);
  const options = { checkpoint, events: { refresh: () => failed.promise } };
  const pending = catchUpSessionEvents(options);
  const error = new Error("read failed");
  failed.reject(error);
  await assert.rejects(pending, (reason) => reason === error);
  assert.deepEqual(checkpoint, history().slice(0, 4));

  checkpoint.push(...history().slice(4, 6));
  options.events = { refresh: () => retry.promise };
  const retried = catchUpSessionEvents(options);
  options.checkpoint = history().slice(0, 3);
  retry.resolve(history());
  assertAppend(await retried, history().slice(0, 6), history());
});
