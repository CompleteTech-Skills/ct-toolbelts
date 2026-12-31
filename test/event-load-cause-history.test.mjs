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
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addedItems } from "../packages/core/src/save-question-timing.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const item = { kind: "skill", id: "synthetic-followed-skill" };
const persistent = { kind: "tool", id: "synthetic-persistent-tool" };
const manual = { kind: "skill", id: "synthetic-manual-skill" };
const sessionId = "synthetic-load-cause-history";
const time = "2026-12-30T12:00:00.000Z";

function eventFiles() {
  const locks = new Map();
  return {
    async mkdir(path) {
      await mkdir(path, { recursive: true });
    },
    async read(path) {
      try {
        return await readFile(path, "utf8");
      } catch (error) {
        if (error.code === "ENOENT") return null;
        throw error;
      }
    },
    async append(path, text) {
      await appendFile(path, text, "utf8");
    },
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
}

function summary(events) {
  return events.map((event) => [
    event.type,
    event.item?.id ?? null,
    event.cause ?? null,
    event.round,
  ]);
}

function candidates(events) {
  return addedItems(events, []).map(({ kind, id }) => ({ kind, id }));
}

test("replays alternating load causes and manual candidates across lifetimes", async () => {
  const temp = await realpath(
    await mkdtemp(join(tmpdir(), "event-load-cause-")),
  );
  const root = join(temp, "events");
  const files = eventFiles();
  const now = () => new Date(time);

  async function reopen() {
    return openSessionEvents({ root, sessionId, files, now });
  }

  try {
    let events = (await reopen()).list();
    assert.deepEqual(candidates(events), []);

    assert.deepEqual(
      await (await reopen()).record({ type: "load", item, cause: "automatic" }),
      { type: "load", item, cause: "automatic", time, round: 1 },
    );
    events = (await reopen()).list();
    assert.deepEqual(candidates(events), []);

    await (
      await reopen()
    ).record({
      type: "load",
      item: persistent,
      cause: "automatic",
    });
    events = (await reopen()).list();
    assert.deepEqual(candidates(events), []);

    await (await reopen()).record({ type: "use", item });
    events = (await reopen()).list();
    assert.deepEqual(candidates(events), []);

    await (await reopen()).record({ type: "unload", item });
    events = (await reopen()).list();
    assert.deepEqual(candidates(events), []);

    await (await reopen()).record({ type: "round-end" });
    events = (await reopen()).list();
    assert.deepEqual(candidates(events), []);
    assert.deepEqual(summary(events), [
      ["load", item.id, "automatic", 1],
      ["load", persistent.id, "automatic", 1],
      ["use", item.id, null, 1],
      ["unload", item.id, null, 1],
      ["round-end", null, null, 1],
    ]);

    await (await reopen()).record({ type: "load", item, cause: "user" });
    events = (await reopen()).list();
    assert.deepEqual(candidates(events), [item]);

    await (
      await reopen()
    ).record({ type: "load", item: manual, cause: "user" });
    events = (await reopen()).list();
    assert.deepEqual(candidates(events), [item, manual]);

    await (await reopen()).record({ type: "unload", item });
    events = (await reopen()).list();
    assert.deepEqual(candidates(events), [manual]);

    await (await reopen()).record({ type: "round-end" });
    events = (await reopen()).list();
    assert.deepEqual(candidates(events), [manual]);
    assert.deepEqual(summary(events), [
      ["load", item.id, "automatic", 1],
      ["load", persistent.id, "automatic", 1],
      ["use", item.id, null, 1],
      ["unload", item.id, null, 1],
      ["round-end", null, null, 1],
      ["load", item.id, "user", 2],
      ["load", manual.id, "user", 2],
      ["unload", item.id, null, 2],
      ["round-end", null, null, 2],
    ]);

    await (await reopen()).record({ type: "load", item, cause: "automatic" });
    events = (await reopen()).list();
    assert.deepEqual(candidates(events), [manual]);

    const persisted = await readFile(
      join(
        root,
        `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
      ),
      "utf8",
    );
    assert.deepEqual(summary(events), [
      ["load", item.id, "automatic", 1],
      ["load", persistent.id, "automatic", 1],
      ["use", item.id, null, 1],
      ["unload", item.id, null, 1],
      ["round-end", null, null, 1],
      ["load", item.id, "user", 2],
      ["load", manual.id, "user", 2],
      ["unload", item.id, null, 2],
      ["round-end", null, null, 2],
      ["load", item.id, "automatic", 3],
    ]);
    assert.equal(persisted.endsWith("\n"), true);
    const persistedEvents = persisted
      .trimEnd()
      .split(/\r?\n/u)
      .map((line) => JSON.parse(line));
    assert.deepEqual(summary(persistedEvents), summary(events));
    assert.deepEqual((await reopen()).list(), persistedEvents);
    assert.deepEqual(candidates((await reopen()).list()), [manual]);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
