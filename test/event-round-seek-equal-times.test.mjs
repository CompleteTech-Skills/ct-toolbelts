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
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { createEventLogRoundSeek } from "../packages/core/src/event-log-round-seek.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const time = "2026-12-31T23:59:59.000Z";
const item = { kind: "skill", id: "synthetic-shared-id" };
const other = { kind: "tool", id: "synthetic-final-item" };

function createEventFiles() {
  const locks = new Map();
  return {
    async mkdir(path) {
      await mkdir(path, { recursive: true });
    },
    async read(path) {
      try {
        return await readFile(path, "utf8");
      } catch (error) {
        if (error?.code === "ENOENT") return null;
        throw error;
      }
    },
    async append(path, contents) {
      await appendFile(path, contents, "utf8");
    },
    async truncate(path, length) {
      const contents = await readFile(path);
      const handle = await open(path, "r+");
      try {
        await handle.truncate(Math.min(length, contents.length));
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
}

function replayByPosition(events, requestedRound) {
  let round = 1;
  const selected = [];
  for (const event of events) {
    if (round === requestedRound) selected.push(event);
    if (event.type === "round-end") {
      if (round === requestedRound)
        return { status: "completed", events: selected };
      round++;
    }
  }
  return round === requestedRound
    ? { status: "unfinished", events: selected }
    : { status: "missing" };
}

test("round seek follows append positions when completed rounds share one time", async (t) => {
  const rawRoot = await mkdtemp(
    join(tmpdir(), "event-round-seek-equal-times-"),
  );
  const root = await realpath(rawRoot);
  t.after(async () => rm(root, { recursive: true, force: true }));

  const sessionId = "synthetic-equal-time-session";
  const filePath = join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
  const files = createEventFiles();
  const now = () => new Date(time);
  let store = await openSessionEvents({ root, sessionId, files, now });
  const persisted = [];

  async function record(event) {
    const result = await store.record(event);
    if (result) persisted.push(result);
    return result;
  }

  async function checkSeekAtBoundary(lastCompletedRound) {
    store = await openSessionEvents({ root, sessionId, files, now });
    const history = store.list();
    const seek = createEventLogRoundSeek(history);
    for (let round = 1; round <= lastCompletedRound + 1; round++) {
      assert.deepEqual(seek.getRound(round), replayByPosition(history, round));
    }
    assert.deepEqual(seek.getRound(lastCompletedRound + 2), {
      status: "missing",
    });
  }

  assert.deepEqual(await record({ type: "load", item, cause: "user" }), {
    type: "load",
    item,
    cause: "user",
    time,
    round: 1,
  });
  assert.equal((await record({ type: "use", item })).round, 1);
  assert.equal(await record({ type: "use", item }), null);
  await record({ type: "round-end" });
  await checkSeekAtBoundary(1);

  await record({ type: "round-end" });
  await record({ type: "round-end" });
  await checkSeekAtBoundary(3);

  assert.equal(await record({ type: "use", item }), null);
  assert.equal((await record({ type: "unload", item })).round, 4);
  assert.equal(
    (await record({ type: "load", item, cause: "automatic" })).round,
    4,
  );
  assert.equal(await record({ type: "use", item }), null);
  assert.equal(await record({ type: "use", item }), null);
  await record({ type: "round-end" });
  await checkSeekAtBoundary(4);

  await record({ type: "unload", item });
  assert.equal((await record({ type: "load", item, cause: "user" })).round, 5);
  await record({ type: "round-end" });
  await checkSeekAtBoundary(5);

  assert.equal(await record({ type: "use", item }), null);
  await record({ type: "load", item: other, cause: "automatic" });
  assert.equal((await record({ type: "use", item: other })).round, 6);
  store = await openSessionEvents({ root, sessionId, files, now });
  const history = store.list();
  const seek = createEventLogRoundSeek(history);
  for (let round = 1; round <= 7; round++) {
    assert.deepEqual(seek.getRound(round), replayByPosition(history, round));
  }
  assert.equal(seek.getRound(6).status, "unfinished");
  assert.deepEqual(seek.getRound(6).events, history.slice(-2));
  assert.deepEqual(seek.getRound(7), { status: "missing" });

  assert.deepEqual(
    history.map((event) => event.time),
    Array(history.length).fill(time),
  );
  assert.deepEqual(history, persisted);
  const rows = (await readFile(filePath, "utf8"))
    .trimEnd()
    .split(/\r?\n/u)
    .map((line) => JSON.parse(line));
  assert.deepEqual(rows, history);
  for (const event of rows) {
    const fields =
      event.type === "round-end"
        ? ["type", "time", "round"]
        : event.type === "load"
          ? ["type", "item", "cause", "time", "round"]
          : ["type", "item", "time", "round"];
    assert.deepEqual(Object.keys(event).sort(), fields.sort());
    if ("item" in event)
      assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
  }
});
