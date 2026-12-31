import assert from "node:assert/strict";
import test from "node:test";
import {
  appendFile,
  mkdir,
  mkdtemp,
  open,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { catchUpSessionEvents } from "../packages/core/src/event-consumer-catchup.ts";
import { createEventLogRoundSeek } from "../packages/core/src/event-log-round-seek.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

async function createStore(t, sessionId) {
  const raw = await mkdtemp(join(tmpdir(), "round-seek-consumer-rebuild-"));
  const root = await realpath(raw);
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
  const now = () => new Date("2026-12-30T12:00:00.000Z");
  return {
    root,
    files,
    open: () => openSessionEvents({ root, sessionId, files, now }),
  };
}

function sequentialRound(history, requested) {
  let round = 1;
  let events = [];
  for (const event of history) {
    if (round === requested) events.push(event);
    if (event.type === "round-end") {
      if (round === requested) return { status: "completed", events };
      round++;
      events = [];
    }
  }
  return round === requested
    ? { status: "unfinished", events }
    : { status: "missing" };
}

function assertMatchesSequential(seek, history) {
  for (let round = 1; round <= history.length + 1; round++) {
    assert.deepEqual(seek.getRound(round), sequentialRound(history, round));
  }
}

const load = (id) => ({
  type: "load",
  item: { kind: "skill", id },
  cause: "automatic",
});
const unload = (id) => ({
  type: "unload",
  item: { kind: "skill", id },
});

test("round seek stays correct after a consumer rebuilds changed equal-length history", async (t) => {
  const sessionId = "synthetic-round-history";
  const { root, files, open } = await createStore(t, sessionId);
  const writer = await open();

  await writer.record(load("skill:alpha"));
  await writer.record(load("skill:beta"));
  await writer.record({ type: "round-end" });
  await writer.record({ type: "round-end" });

  const consumer = await open();
  let caughtUp = await catchUpSessionEvents({
    events: consumer,
    checkpoint: [],
  });
  assert.equal(caughtUp.rebuildRequired, false);
  assert.deepEqual(caughtUp.newEvents, consumer.list());
  let checkpoint = caughtUp.checkpoint;
  let seek = createEventLogRoundSeek(checkpoint);
  assertMatchesSequential(seek, checkpoint);

  await writer.record(unload("skill:alpha"));
  await writer.record(load("skill:alpha"));
  await writer.record(unload("skill:beta"));
  await writer.record(load("skill:beta"));
  await writer.record({
    type: "use",
    item: { kind: "skill", id: "skill:alpha" },
  });
  await writer.record({ type: "round-end" });
  await writer.record(load("skill:tail"));

  caughtUp = await catchUpSessionEvents({ events: consumer, checkpoint });
  assert.equal(caughtUp.rebuildRequired, false);
  for (const event of caughtUp.newEvents) seek.append(event);
  checkpoint = caughtUp.checkpoint;
  assertMatchesSequential(seek, await consumer.refresh());
  assert.equal(seek.getRound(2).status, "completed");
  assert.deepEqual(
    seek.getRound(2).events.map((event) => event.type),
    ["round-end"],
  );
  assert.equal(seek.getRound(4).status, "unfinished");

  const original = [...checkpoint];
  const replacement = original.map((event) =>
    event.type === "use"
      ? { ...event, item: { kind: "skill", id: "skill:beta" } }
      : event,
  );
  assert.equal(replacement.length, original.length);
  assert.deepEqual(replacement.slice(0, 4), original.slice(0, 4));
  assert.ok(replacement.every((event) => event.time === original[0].time));
  assert.equal(
    original.find((event) => event.type === "use").item.id,
    "skill:alpha",
  );
  assert.equal(
    replacement.find((event) => event.type === "use").item.id,
    "skill:beta",
  );

  const logPath = join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
  await writeFile(
    logPath,
    `${replacement.map((event) => JSON.stringify(event)).join("\n")}\n`,
  );

  const refreshedConsumer = await open();
  caughtUp = await catchUpSessionEvents({
    events: refreshedConsumer,
    checkpoint,
  });
  assert.equal(caughtUp.rebuildRequired, true);
  assert.deepEqual(caughtUp.newEvents, []);
  assert.equal(caughtUp.checkpoint.length, checkpoint.length);

  const rebuiltSeek = createEventLogRoundSeek(caughtUp.checkpoint);
  const freshHistory = await refreshedConsumer.refresh();
  assert.deepEqual(caughtUp.checkpoint, freshHistory);
  assertMatchesSequential(rebuiltSeek, freshHistory);
  assert.equal(
    rebuiltSeek.getRound(3).events.find((event) => event.type === "use").item
      .id,
    "skill:beta",
  );
  assert.equal(rebuiltSeek.getRound(4).status, "unfinished");
});
