import test from "node:test";
import assert from "node:assert/strict";
import {
  appendFile,
  mkdir,
  mkdtemp,
  open,
  readFile,
  realpath,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSessionEvents } from "../packages/core/src/session-events.ts";
import { getEventConsumerRoundWatermarks } from "../packages/core/src/event-consumer-round-watermarks.ts";

async function createStore(t, sessionId) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "event-consumer-round-watermarks-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const locks = new Map();
  const ops = [];
  const files = {
    async mkdir(path) {
      await mkdir(path, { recursive: true });
    },
    async read(path) {
      ops.push("read");
      try {
        return await readFile(path, "utf8");
      } catch (error) {
        if (error?.code === "ENOENT") return null;
        throw error;
      }
    },
    async append(path, text) {
      ops.push("append");
      await appendFile(path, text, "utf8");
    },
    async truncate(path, byteLength) {
      ops.push("truncate");
      const handle = await open(path, "r+");
      try {
        await handle.truncate(byteLength);
      } finally {
        await handle.close();
      }
    },
    async withLock(path, action) {
      const previous = locks.get(path) ?? Promise.resolve();
      let release;
      const current = new Promise((resolve) => {
        release = resolve;
      });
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
  let tick = 0;
  const now = () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++));
  return {
    ops,
    open: () => openSessionEvents({ root, sessionId, files, now }),
  };
}

const item = { kind: "skill", id: "watermark-item" };

test("independent positions share only round ends both consumers reached", async (t) => {
  const { open, ops } = await createStore(t, "independent");
  const writer = await open();
  await writer.record({ type: "load", item, cause: "user" });
  await writer.record({ type: "use", item });
  const boundary1 = await writer.record({ type: "round-end" });
  const earlyReader = await open();
  const earlyPosition = earlyReader.list().length;
  await writer.record({ type: "round-end" }); // Empty round 2.
  const reloadedItem = { kind: "skill", id: "automatic-reload" };
  await writer.record({ type: "load", item: reloadedItem, cause: "automatic" });
  await writer.record({ type: "use", item: reloadedItem });
  const beforeBoundary3 = [...writer.list()];

  const lateReader = await open();
  await lateReader.refresh();
  await writer.record({ type: "round-end" });
  const nextItem = { kind: "skill", id: "after-boundary" };
  await writer.record({ type: "load", item: nextItem, cause: "automatic" });
  await writer.record({ type: "use", item: nextItem });
  const fullHistory = writer.list();

  const result = getEventConsumerRoundWatermarks({
    history: fullHistory,
    positions: {
      early: { eventCount: earlyPosition },
      late: { eventCount: beforeBoundary3.length },
    },
  });
  assert.equal(result.lastRoundFullySeenByAll, 1);
  assert.deepEqual(result.consumers.early, {
    remainingCompletedRounds: [],
    partialPosition: null,
  });
  assert.deepEqual(result.consumers.late, {
    remainingCompletedRounds: [2],
    partialPosition: { round: 3, eventCount: 2 },
  });
  assert.equal(boundary1.type, "round-end");
  assert.equal(ops.filter((op) => op === "append").length, 9);
});

test("refreshes expose automatic reload and count an empty round at its boundary", async (t) => {
  const { open } = await createStore(t, "refreshes");
  const writer = await open();
  await writer.record({ type: "load", item, cause: "user" });
  await writer.record({ type: "round-end" });
  await writer.record({ type: "round-end" }); // Empty round 2.
  const consumer = await open();
  assert.equal((await consumer.refresh()).length, 3);
  assert.equal((await consumer.refresh()).length, 3);

  await writer.record({ type: "load", item, cause: "automatic" });
  const beforeBoundary = await consumer.refresh();
  const partial = getEventConsumerRoundWatermarks({
    history: beforeBoundary,
    positions: { consumer: { eventCount: beforeBoundary.length } },
  });
  assert.equal(partial.lastRoundFullySeenByAll, 2);
  assert.deepEqual(partial.consumers.consumer, {
    remainingCompletedRounds: [],
    partialPosition: { round: 3, eventCount: 1 },
  });

  await writer.record({ type: "round-end" });
  const afterBoundary = await consumer.refresh();
  const completed = getEventConsumerRoundWatermarks({
    history: afterBoundary,
    positions: { consumer: { eventCount: afterBoundary.length } },
  });
  assert.equal(completed.lastRoundFullySeenByAll, 3);
  assert.deepEqual(completed.consumers.consumer, {
    remainingCompletedRounds: [],
    partialPosition: null,
  });
});

test("bounds a consumer ahead of supplied history and validates offsets", () => {
  const history = [
    { type: "round-end", round: 1, time: "2026-01-01T00:00:00.000Z" },
    { type: "round-end", round: 2, time: "2026-01-01T00:00:01.000Z" },
  ];
  const result = getEventConsumerRoundWatermarks({
    history,
    positions: { ahead: { eventCount: 20 }, behind: { eventCount: 1 } },
  });
  assert.equal(result.lastRoundFullySeenByAll, 1);
  assert.deepEqual(result.consumers.ahead, {
    remainingCompletedRounds: [2],
    partialPosition: null,
  });
  assert.throws(
    () =>
      getEventConsumerRoundWatermarks({
        history,
        positions: { invalid: { eventCount: -1 } },
      }),
    /Invalid event consumer position/u,
  );
});
