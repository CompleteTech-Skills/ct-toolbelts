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
import { buildLoadUseRoundMatrix } from "../packages/core/src/event-load-use-round-matrix.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

function createTempEventFiles() {
  const locks = new Map();
  return {
    async mkdir(path) {
      await mkdir(path, { recursive: true });
    },
    async read(path) {
      try {
        return await readFile(path, "utf8");
      } catch (error) {
        if (error && error.code === "ENOENT") return null;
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

async function createTempRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "event-round-late-start-")),
  );
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

function sessionFilePath(root, sessionId) {
  return join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
}

function createClock() {
  let tick = 0;
  return () => new Date(Date.UTC(2026, 11, 31, 0, 0, tick++));
}

function assertRecordedFields(events) {
  for (const event of events) {
    assert.equal(typeof event.time, "string");
    assert.equal(Number.isSafeInteger(event.round), true);
    if (event.type === "round-end") {
      assert.deepEqual(Object.keys(event).sort(), ["round", "time", "type"]);
    } else if (event.type === "load") {
      assert.deepEqual(Object.keys(event).sort(), [
        "cause",
        "item",
        "round",
        "time",
        "type",
      ]);
      assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
    } else {
      assert.ok(event.type === "use" || event.type === "unload");
      assert.deepEqual(Object.keys(event).sort(), [
        "item",
        "round",
        "time",
        "type",
      ]);
      assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
    }
  }
}

test("late consumer combines stored prefix and later rounds without duplicate delivery", async (t) => {
  const root = await createTempRoot(t);
  const files = createTempEventFiles();
  const now = createClock();
  const sessionId = "late-round-consumer-synthetic-session";
  const logPath = sessionFilePath(root, sessionId);
  const uninterrupted = await openSessionEvents({
    root,
    sessionId,
    files,
    now,
  });

  const lateUse = { kind: "skill", id: "automatic-reload-first-use" };
  const userRemoved = { kind: "tool", id: "user-removed-before-use" };
  const reused = { kind: "skill", id: "same-identity-after-unload" };

  async function record(type, item, cause) {
    const event =
      type === "load"
        ? await uninterrupted.record({ type, item, cause })
        : type === "round-end"
          ? await uninterrupted.record({ type })
          : await uninterrupted.record({ type, item });
    assert.ok(event);
    return event;
  }

  // Round 1 records and unloads the identity that will be loaded again later.
  await record("load", reused, "user");
  await record("unload", reused);
  await record("round-end");
  // Round 2 is empty.
  await record("round-end");
  // Round 3 has begun and an automatic reload is present before the consumer starts.
  await record("load", lateUse, "automatic");

  const lateConsumer = await openSessionEvents({ root, sessionId, files, now });
  const prefix = [...lateConsumer.list()];
  assert.deepEqual(
    prefix.map(({ type, round }) => [type, round]),
    [
      ["load", 1],
      ["unload", 1],
      ["round-end", 1],
      ["round-end", 2],
      ["load", 3],
    ],
  );
  async function afterStart(type, item, cause) {
    return record(type, item, cause);
  }

  // First use of the automatic reload arrives after the late consumer subscribes/starts.
  await afterStart("use", lateUse);
  // A user item is removed without ever being used.
  await afterStart("load", userRemoved, "user");
  await afterStart("unload", userRemoved);
  // The same identity is loaded again after its earlier unload, across empty rounds.
  await afterStart("load", reused, "automatic");
  await afterStart("use", reused);
  await afterStart("round-end");
  // Round 4 is empty; round 5 confirms the next round number after another boundary.
  await afterStart("round-end");
  await afterStart("round-end");

  const refreshed = await lateConsumer.refresh();
  const assembled = [...lateConsumer.list()];
  const expected = uninterrupted.list();
  assert.deepEqual(refreshed, expected);
  assert.deepEqual(assembled, expected);
  assert.deepEqual(await lateConsumer.refresh(), expected);
  assert.deepEqual(lateConsumer.list(), expected);
  assert.deepEqual(
    buildLoadUseRoundMatrix(assembled),
    buildLoadUseRoundMatrix(expected),
  );
  assert.deepEqual(
    assembled.map(({ type, round }) => [type, round]),
    [
      ["load", 1],
      ["unload", 1],
      ["round-end", 1],
      ["round-end", 2],
      ["load", 3],
      ["use", 3],
      ["load", 3],
      ["unload", 3],
      ["load", 3],
      ["use", 3],
      ["round-end", 3],
      ["round-end", 4],
      ["round-end", 5],
    ],
  );
  assert.equal(
    new Set(assembled.map((event) => JSON.stringify(event))).size,
    assembled.length,
  );

  const reopened = await openSessionEvents({ root, sessionId, files, now });
  assert.deepEqual(reopened.list(), assembled);
  const matrix = buildLoadUseRoundMatrix(reopened.list());
  assert.equal(matrix.completedRounds, 5);
  assert.equal(matrix.currentRound, 6);
  assert.equal(matrix.totals.totalLoads, 4);
  assert.equal(matrix.totals.usedTotal, 2);
  assert.equal(matrix.totals.unloadedUnused, 2);
  assert.equal(matrix.totals.firstUseByRound["3"], 2);

  assertRecordedFields(reopened.list());
  const persisted = await readFile(logPath, "utf8");
  assert.equal(
    persisted.split(/\r?\n/).filter(Boolean).length,
    assembled.length,
  );
  for (const sentinel of [
    "SYNTHETIC_CONVERSATION_PROMPT_TEXT",
    "SYNTHETIC_CONVERSATION_REPLY_TEXT",
  ]) {
    assert.equal(persisted.includes(sentinel), false);
  }
});
