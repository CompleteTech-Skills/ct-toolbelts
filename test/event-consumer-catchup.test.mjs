import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSessionEvents } from "../packages/core/src/session-events.ts";
import { catchUpSessionEvents } from "../packages/core/src/event-consumer-catchup.ts";

async function createStore(t, sessionId) {
  const raw = await mkdtemp(join(tmpdir(), "event-consumer-catchup-"));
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
  const now = () => new Date("2026-01-01T00:00:00.000Z");
  return {
    root,
    files,
    open: () => openSessionEvents({ root, sessionId, files, now }),
  };
}

const load = (id, cause = "user") => ({
  type: "load",
  item: { kind: "skill", id },
  cause,
});
const use = (id) => ({ type: "use", item: { kind: "skill", id } });
const unload = (id) => ({ type: "unload", item: { kind: "skill", id } });

test("resumes after multiple rounds with only the matching prefix's new events", async (t) => {
  const { open } = await createStore(t, "multiple-rounds");
  const writer = await open();
  await writer.record(load("skill:a"));
  await writer.record(use("skill:a"));
  await writer.record({ type: "round-end" });
  await writer.record(use("skill:a"));
  const consumer = await open();
  let result = await catchUpSessionEvents({ events: consumer, checkpoint: [] });
  assert.equal(result.rebuildRequired, false);
  assert.deepEqual(result.newEvents, consumer.list());
  const checkpoint = result.checkpoint;

  await writer.record({ type: "round-end" });
  await writer.record(load("skill:b", "automatic"));
  await writer.record(use("skill:b"));
  result = await catchUpSessionEvents({ events: consumer, checkpoint });
  assert.equal(result.rebuildRequired, false);
  assert.deepEqual(
    result.newEvents.map(({ type, round }) => ({ type, round })),
    [
      { type: "round-end", round: 2 },
      { type: "load", round: 3 },
      { type: "use", round: 3 },
    ],
  );
});

test("first use after unloading and reloading sees the full current history", async (t) => {
  const { open } = await createStore(t, "first-use-reload");
  const writer = await open();
  await writer.record(load("skill:a"));
  await writer.record(use("skill:a"));
  await writer.record(unload("skill:a"));
  await writer.record({ type: "round-end" });
  await writer.record(load("skill:b", "automatic"));
  await writer.record(use("skill:b"));

  const firstConsumer = await open();
  const result = await catchUpSessionEvents({
    events: firstConsumer,
    checkpoint: undefined,
  });
  assert.equal(result.rebuildRequired, false);
  assert.deepEqual(result.newEvents, firstConsumer.list());
  assert.equal(result.newEvents.at(-1).type, "use");
  assert.equal(result.newEvents.at(-1).round, 2);
});

test("requires rebuild when automatic-load history is replaced at equal length", async (t) => {
  const { root, files, open } = await createStore(t, "replaced-history");
  const original = await open();
  await original.record(load("skill:a", "automatic"));
  await original.record(use("skill:a"));
  const checkpoint = [...original.list()];
  const path = join(
    root,
    `${createHash("sha256").update("replaced-history").digest("hex")}.jsonl`,
  );
  await writeFile(
    path,
    [
      JSON.stringify({
        type: "load",
        item: { kind: "skill", id: "skill:b" },
        cause: "automatic",
        time: "2026-01-01T00:00:00.000Z",
        round: 1,
      }),
      JSON.stringify({
        type: "use",
        item: { kind: "skill", id: "skill:b" },
        time: "2026-01-01T00:00:01.000Z",
        round: 1,
      }),
      "",
    ].join("\n"),
  );
  const fresh = await openSessionEvents({
    root,
    sessionId: "replaced-history",
    files,
    now: () => new Date("2026-01-01T00:00:02.000Z"),
  });
  const current = fresh.list();
  assert.equal(current.length, checkpoint.length);
  const result = await catchUpSessionEvents({
    events: fresh,
    checkpoint,
  });
  assert.equal(result.rebuildRequired, true);
  assert.deepEqual(result.newEvents, []);
  assert.equal(result.checkpoint.length, current.length);
});

test("requires rebuild when the refreshed history is shorter than its checkpoint", async () => {
  const checkpoint = [
    {
      type: "round-end",
      time: "2026-01-01T00:00:00.000Z",
      round: 1,
    },
    {
      type: "round-end",
      time: "2026-01-01T00:00:00.000Z",
      round: 2,
    },
  ];
  const result = await catchUpSessionEvents({
    events: {
      async refresh() {
        return checkpoint.slice(0, 1);
      },
    },
    checkpoint,
  });
  assert.equal(result.rebuildRequired, true);
  assert.deepEqual(result.newEvents, []);
  assert.deepEqual(result.checkpoint, checkpoint.slice(0, 1));
});
