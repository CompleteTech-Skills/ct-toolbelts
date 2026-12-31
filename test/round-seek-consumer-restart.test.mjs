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
import { catchUpSessionEvents } from "../packages/core/src/event-consumer-catchup.ts";
import { createEventLogRoundSeek } from "../packages/core/src/event-log-round-seek.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

async function createStore(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "round-seek-restart-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const locks = new Map();
  const files = {
    mkdir: (path) => mkdir(path, { recursive: true }),
    async read(path) {
      try {
        return await readFile(path, "utf8");
      } catch (error) {
        if (error?.code === "ENOENT") return null;
        throw error;
      }
    },
    append: (path, text) => appendFile(path, text, "utf8"),
    async truncate(path, byteLength) {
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
  const options = {
    root,
    sessionId: "synthetic-round-seek-restart",
    files,
    now,
  };
  return { open: () => openSessionEvents(options) };
}

const item = (id) => ({ kind: "skill", id: `synthetic-${id}` });
const load = (id, cause) => ({ type: "load", item: item(id), cause });
const use = (id) => ({ type: "use", item: item(id) });
const unload = (id) => ({ type: "unload", item: item(id) });

test("a restarted lagging consumer reconstructs round boundaries from its checkpoint", async (t) => {
  const { open } = await createStore(t);
  const writer = await open();
  const laggingConsumer = await open();

  await writer.record(load("first", "user"));
  await writer.record(use("first"));
  let caughtUp = await catchUpSessionEvents({
    events: laggingConsumer,
    checkpoint: [],
  });
  assert.equal(caughtUp.rebuildRequired, false);
  assert.deepEqual(caughtUp.newEvents, writer.list());
  const checkpoint = caughtUp.checkpoint;
  assert.equal(checkpoint.at(-1).type, "use");

  await writer.record(unload("first"));
  await writer.record({ type: "round-end" });
  await writer.record(load("second", "automatic"));
  await writer.record(use("second"));
  await writer.record(unload("second"));
  await writer.record({ type: "round-end" });
  await writer.record(load("third", "user"));
  await writer.record(use("third"));

  const reopenedConsumer = await open();
  caughtUp = await catchUpSessionEvents({
    events: reopenedConsumer,
    checkpoint,
  });
  const fullHistory = writer.list();
  assert.equal(caughtUp.rebuildRequired, false);
  assert.deepEqual(caughtUp.checkpoint, fullHistory);
  assert.deepEqual(caughtUp.newEvents, fullHistory.slice(checkpoint.length));
  assert.deepEqual(
    [...checkpoint, ...caughtUp.newEvents],
    fullHistory,
    "each event occurs exactly once across the saved checkpoint and catch-up",
  );
  assert.equal(fullHistory[0].cause, "user");
  assert.equal(fullHistory[4].cause, "automatic");
  assert.equal(fullHistory[8].type, "load");
  assert.equal(fullHistory[9].type, "use");

  const seek = createEventLogRoundSeek(fullHistory);
  assert.deepEqual(seek.getRound(1), {
    status: "completed",
    events: fullHistory.slice(0, 4),
  });
  assert.deepEqual(seek.getRound(2), {
    status: "completed",
    events: fullHistory.slice(4, 8),
  });
  assert.deepEqual(seek.getRound(3), {
    status: "unfinished",
    events: fullHistory.slice(8),
  });
  assert.deepEqual(seek.getRound(4), { status: "missing" });
});
