import assert from "node:assert/strict";
import test from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { replayRoundOpeningState } from "../packages/core/src/event-round-opening-state.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const timestamp = "2026-12-31T12:00:00.000Z";

function memoryFiles() {
  const contents = new Map();
  const locks = new Map();
  return {
    async mkdir() {},
    async read(path) {
      return contents.get(path) ?? null;
    },
    async append(path, text) {
      contents.set(path, (contents.get(path) ?? "") + text);
    },
    async truncate(path, length) {
      contents.set(
        path,
        Buffer.from(contents.get(path) ?? "")
          .subarray(0, length)
          .toString(),
      );
    },
    async withLock(path, action) {
      const previous = locks.get(path) ?? Promise.resolve();
      let release;
      const current = new Promise((resolve) => (release = resolve));
      locks.set(path, current);
      await previous;
      try {
        return await action();
      } finally {
        if (locks.get(path) === current) locks.delete(path);
        release();
      }
    },
  };
}

function expectedAt(history, round) {
  let active = new Map();
  let opening = null;
  let completed = false;
  let closing = null;
  let added = new Map();
  let expectedRound = 1;

  for (let position = 0; position < history.length; position++) {
    const event = history[position];
    if (event.round === round && opening === null)
      opening = [...active.values()];
    if (event.type === "load") {
      const key = `${event.item.kind}\0${event.item.id}`;
      if (!active.has(key)) {
        const entry = {
          item: event.item,
          eventPosition: position,
          cause: event.cause,
        };
        active.set(key, entry);
        if (
          event.round === round &&
          !opening.some(
            (prior) => `${prior.item.kind}\0${prior.item.id}` === key,
          ) &&
          !added.has(key)
        )
          added.set(key, entry);
      }
    } else if (event.type === "unload") {
      active.delete(`${event.item.kind}\0${event.item.id}`);
    } else if (event.type === "round-end") {
      if (event.round === round) {
        completed = true;
        closing = [...active.values()];
      }
      expectedRound++;
    }
  }

  if (opening === null && round === expectedRound)
    opening = [...active.values()];
  assert.ok(
    opening,
    `round ${round} should be present in the independent ledger`,
  );
  return {
    round,
    completed,
    opening,
    added: [...added.values()],
    closing: closing ?? [...active.values()],
  };
}

test("chunked catch-up preserves opening load causes across unfinished and empty round tails", async () => {
  const files = memoryFiles();
  const now = () => new Date(timestamp);
  const options = {
    root: join(tmpdir(), "round-opening-unfinished-tail-synthetic"),
    sessionId: "round-opening-unfinished-tail",
    files,
    now,
  };
  const writer = await openSessionEvents(options);
  const consumer = await openSessionEvents(options);
  const automatic = { kind: "skill", id: "automatic-reload" };
  const manual = { kind: "tool", id: "manual-first-use" };
  const tail = { kind: "belt", id: "unfinished-tail" };

  const recordAndCatchUp = async (event) => {
    const stored = await writer.record(event);
    await consumer.refresh();
    const history = consumer.list();
    const last = history.at(-1);
    const lastRound = last?.round ?? 1;
    const roundLimit = last?.type === "round-end" ? lastRound + 1 : lastRound;
    for (let round = 1; round <= roundLimit; round++) {
      const expected = expectedAt(history, round);
      assert.deepEqual(replayRoundOpeningState(history, round), expected);
    }
    return stored;
  };

  await recordAndCatchUp({ type: "load", item: automatic, cause: "user" });
  await recordAndCatchUp({ type: "unload", item: automatic });
  await recordAndCatchUp({ type: "load", item: automatic, cause: "automatic" });
  const beforeFirstBoundary = consumer.list();
  assert.equal(beforeFirstBoundary.at(-1).round, 1);
  assert.equal(
    replayRoundOpeningState(beforeFirstBoundary, 1).completed,
    false,
  );
  await recordAndCatchUp({ type: "round-end" });
  const afterFirstBoundary = consumer.list();
  assert.equal(replayRoundOpeningState(afterFirstBoundary, 1).completed, true);
  assert.deepEqual(replayRoundOpeningState(afterFirstBoundary, 2).opening, [
    { item: automatic, eventPosition: 2, cause: "automatic" },
  ]);

  await recordAndCatchUp({ type: "load", item: manual, cause: "user" });
  const firstUse = await recordAndCatchUp({ type: "use", item: manual });
  assert.equal(firstUse.time, timestamp);
  assert.equal(await writer.record({ type: "use", item: manual }), null);
  await consumer.refresh();
  assert.equal(
    consumer.list().filter((event) => event.type === "use").length,
    1,
  );
  await recordAndCatchUp({ type: "unload", item: manual });
  const beforeSecondBoundary = consumer.list();
  assert.equal(
    replayRoundOpeningState(beforeSecondBoundary, 2).completed,
    false,
  );
  assert.deepEqual(replayRoundOpeningState(beforeSecondBoundary, 2).added, [
    { item: manual, eventPosition: 4, cause: "user" },
  ]);
  await recordAndCatchUp({ type: "round-end" });
  const afterSecondBoundary = consumer.list();
  assert.equal(replayRoundOpeningState(afterSecondBoundary, 2).completed, true);

  await recordAndCatchUp({ type: "load", item: tail, cause: "automatic" });
  const unfinished = consumer.list();
  assert.equal(replayRoundOpeningState(unfinished, 3).completed, false);
  assert.deepEqual(replayRoundOpeningState(unfinished, 3).added, [
    { item: tail, eventPosition: 8, cause: "automatic" },
  ]);

  await recordAndCatchUp({ type: "round-end" });
  const closedWithoutItemEvent = consumer.list();
  assert.equal(
    replayRoundOpeningState(closedWithoutItemEvent, 3).completed,
    true,
  );
  assert.deepEqual(
    replayRoundOpeningState(closedWithoutItemEvent, 3).closing,
    replayRoundOpeningState(closedWithoutItemEvent, 4).opening,
  );
  await recordAndCatchUp({ type: "round-end" });
  const withEmptyRound = consumer.list();
  assert.equal(replayRoundOpeningState(withEmptyRound, 4).completed, true);
  assert.deepEqual(replayRoundOpeningState(withEmptyRound, 4).added, []);

  const checkpoint = consumer.list();
  await consumer.refresh();
  assert.deepEqual(consumer.list(), checkpoint);
  assert.equal(
    consumer.list().filter((event) => event.type === "use").length,
    1,
  );
  assert.equal(
    consumer.list().filter((event) => event.type === "round-end").length,
    4,
  );
});
