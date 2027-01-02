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
import { catchUpSessionEvents } from "../packages/core/src/event-consumer-catchup.ts";
import { createEventLogRoundSeek } from "../packages/core/src/event-log-round-seek.ts";
import { projectEventRoundOrderLoss } from "../packages/core/src/event-round-order-loss.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

async function createStore(t, sessionId) {
  const raw = await mkdtemp(join(tmpdir(), "event-cause-rewrite-"));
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
  let second = 0;
  const now = () => new Date(Date.UTC(2026, 0, 1, 0, 0, second++));
  const openEvents = () => openSessionEvents({ root, sessionId, files, now });
  const path = join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
  return { openEvents, path };
}

const item = (id) => ({ kind: "skill", id });
const load = (id, cause) => ({ type: "load", item: item(id), cause });
const use = (id) => ({ type: "use", item: item(id) });

test("cause-only rewrite rebuilds catch-up and resumes incremental delivery", async (t) => {
  const { openEvents, path } = await createStore(t, "cause-only-rewrite");
  const writer = await openEvents();
  await writer.record(load("skill:a", "user"));
  await writer.record(use("skill:a"));
  await writer.record({ type: "round-end" });
  await writer.record({ type: "round-end" });
  await writer.record(load("skill:b", "automatic"));
  await writer.record(use("skill:b"));

  const firstAfterReload = await openEvents();
  const first = await catchUpSessionEvents({ events: firstAfterReload });
  assert.equal(first.rebuildRequired, false);
  assert.deepEqual(first.newEvents, firstAfterReload.list());
  assert.deepEqual(
    first.newEvents.map((event) => Object.keys(event).sort()),
    [
      ["cause", "item", "round", "time", "type"],
      ["item", "round", "time", "type"],
      ["round", "time", "type"],
      ["round", "time", "type"],
      ["cause", "item", "round", "time", "type"],
      ["item", "round", "time", "type"],
    ],
  );
  const earlierCheckpoint = first.checkpoint;
  const earlierSnapshot = structuredClone(earlierCheckpoint);

  const stored = (await readFile(path, "utf8")).trimEnd().split("\n");
  const changedLoad = JSON.parse(stored[4]);
  changedLoad.cause = "user";
  stored[4] = JSON.stringify(changedLoad);
  await writeFile(path, `${stored.join("\n")}\n`, "utf8");

  const refreshedReader = await openEvents();
  const rebuilt = await catchUpSessionEvents({
    events: refreshedReader,
    checkpoint: earlierCheckpoint,
  });
  assert.equal(rebuilt.rebuildRequired, true);
  assert.deepEqual(rebuilt.newEvents, []);
  assert.deepEqual(earlierCheckpoint, earlierSnapshot);
  assert.equal(rebuilt.checkpoint.length, earlierCheckpoint.length);
  assert.deepEqual(
    rebuilt.checkpoint.map(({ type, item: ref, cause, round, time }) => ({
      type,
      ...(ref ? { item: ref } : {}),
      ...(cause ? { cause } : {}),
      round,
      time,
    })),
    refreshedReader.list().map(({ type, item: ref, cause, round, time }) => ({
      type,
      ...(ref ? { item: ref } : {}),
      ...(cause ? { cause } : {}),
      round,
      time,
    })),
  );

  const activity = projectEventRoundOrderLoss(rebuilt.checkpoint);
  assert.deepEqual(
    activity.map(({ round, completed }) => ({ round, completed })),
    [
      { round: 1, completed: true },
      { round: 2, completed: true },
      { round: 3, completed: false },
    ],
  );
  assert.equal(activity[1].events.length, 1);
  assert.deepEqual(createEventLogRoundSeek(rebuilt.checkpoint).getRound(2), {
    status: "completed",
    events: [rebuilt.checkpoint[3]],
  });
  assert.deepEqual(createEventLogRoundSeek(rebuilt.checkpoint).getRound(3), {
    status: "unfinished",
    events: rebuilt.checkpoint.slice(4),
  });

  const unchanged = await catchUpSessionEvents({
    events: refreshedReader,
    checkpoint: rebuilt.checkpoint,
  });
  assert.equal(unchanged.rebuildRequired, false);
  assert.deepEqual(unchanged.newEvents, []);

  await writer.record({ type: "round-end" });
  await writer.record(load("skill:c", "automatic"));
  await writer.record(use("skill:c"));
  const appended = await catchUpSessionEvents({
    events: refreshedReader,
    checkpoint: rebuilt.checkpoint,
  });
  assert.equal(appended.rebuildRequired, false);
  assert.deepEqual(
    appended.newEvents.map(({ type, round }) => ({ type, round })),
    [
      { type: "round-end", round: 3 },
      { type: "load", round: 4 },
      { type: "use", round: 4 },
    ],
  );
});
