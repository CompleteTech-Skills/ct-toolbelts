import test from "node:test";
import assert from "node:assert/strict";
import { catchUpSessionEvents } from "../packages/core/src/event-consumer-catchup.ts";

const loadEvent = (id = "skill:a", cause = "user", round = 1) => ({
  type: "load",
  item: { kind: "skill", id },
  cause,
  time: "2026-12-31T12:00:00.000Z",
  round,
});

const useEvent = (id = "skill:a", round = 1) => ({
  type: "use",
  item: { kind: "skill", id },
  time: "2026-12-31T12:00:00.000Z",
  round,
});

test("first use snapshots values and later catches an unchanged prefix plus append", async () => {
  const shared = [loadEvent(), useEvent()];
  const events = {
    async refresh() {
      return shared;
    },
  };

  const first = await catchUpSessionEvents({ events });
  assert.equal(first.rebuildRequired, false);
  assert.deepEqual(first.newEvents, shared);
  assert.notEqual(first.checkpoint, shared);
  assert.notEqual(first.checkpoint[0], shared[0]);
  assert.notEqual(first.checkpoint[0].item, shared[0].item);

  shared.push({ type: "round-end", time: shared[0].time, round: 1 });
  const appended = await catchUpSessionEvents({
    events,
    checkpoint: first.checkpoint,
  });
  assert.equal(appended.rebuildRequired, false);
  assert.deepEqual(appended.newEvents, [shared[2]]);
});

test("rewritten cause, round, and item identity in recycled values require rebuild", async (t) => {
  for (const [name, rewrite] of [
    [
      "load cause",
      (event) => {
        event.cause = "automatic";
      },
    ],
    [
      "round",
      (event) => {
        event.round = 2;
      },
    ],
    [
      "item identity",
      (event) => {
        event.item.id = "skill:b";
      },
    ],
  ]) {
    await t.test(name, async () => {
      const shared = [loadEvent()];
      const events = {
        async refresh() {
          return shared;
        },
      };
      const first = await catchUpSessionEvents({ events });
      rewrite(shared[0]);

      const next = await catchUpSessionEvents({
        events,
        checkpoint: first.checkpoint,
      });
      assert.equal(next.rebuildRequired, true);
      assert.deepEqual(next.newEvents, []);
    });
  }
});

test("unload and automatic reload values stay isolated at observation", async () => {
  const shared = [
    {
      type: "unload",
      item: { kind: "skill", id: "skill:a" },
      time: "2026-12-31T12:00:00.000Z",
      round: 1,
    },
    loadEvent("skill:b", "automatic"),
  ];
  const events = {
    async refresh() {
      return shared;
    },
  };
  const first = await catchUpSessionEvents({ events });

  shared[0].item.id = "skill:changed";
  shared[1].cause = "user";
  const next = await catchUpSessionEvents({
    events,
    checkpoint: first.checkpoint,
  });
  assert.equal(next.rebuildRequired, true);
  assert.equal(first.checkpoint[0].item.id, "skill:a");
  assert.equal(first.checkpoint[1].cause, "automatic");
});

test("mutating returned delta does not change the checkpoint used next time", async () => {
  const shared = [loadEvent()];
  const events = {
    async refresh() {
      return shared;
    },
  };
  const first = await catchUpSessionEvents({ events });
  first.newEvents[0].item.id = "skill:caller-change";
  first.newEvents[0].cause = "automatic";

  const next = await catchUpSessionEvents({
    events,
    checkpoint: first.checkpoint,
  });
  assert.equal(next.rebuildRequired, false);
  assert.equal(next.newEvents.length, 0);
  assert.equal(first.checkpoint[0].item.id, "skill:a");
  assert.equal(first.checkpoint[0].cause, "user");
});
