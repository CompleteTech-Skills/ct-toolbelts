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
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const fixedTime = "2026-01-01T00:00:00.000Z";
const fixedNow = () => new Date(fixedTime);

const writer = { kind: "skill", id: "draft-notes" };
const search = { kind: "tool", id: "local-search" };
const bundle = { kind: "belt", id: "review-belt" };

const trace = [
  { type: "load", item: writer, cause: "user" },
  { type: "load", item: search, cause: "automatic" },
  { type: "use", item: writer },
  { type: "use", item: writer },
  { type: "round-end" },
  { type: "round-end" },
  { type: "load", item: bundle, cause: "user" },
  { type: "use", item: search },
  { type: "use", item: writer },
  { type: "use", item: bundle },
  { type: "use", item: search },
  { type: "round-end" },
  { type: "unload", item: writer },
  { type: "load", item: writer, cause: "automatic" },
  { type: "use", item: writer },
  { type: "use", item: bundle },
  { type: "round-end" },
  { type: "round-end" },
  { type: "unload", item: bundle },
];

const expectedPersisted = [
  { type: "load", item: writer, cause: "user", time: fixedTime, round: 1 },
  {
    type: "load",
    item: search,
    cause: "automatic",
    time: fixedTime,
    round: 1,
  },
  { type: "use", item: writer, time: fixedTime, round: 1 },
  { type: "round-end", time: fixedTime, round: 1 },
  { type: "round-end", time: fixedTime, round: 2 },
  { type: "load", item: bundle, cause: "user", time: fixedTime, round: 3 },
  { type: "use", item: search, time: fixedTime, round: 3 },
  { type: "use", item: bundle, time: fixedTime, round: 3 },
  { type: "round-end", time: fixedTime, round: 3 },
  { type: "unload", item: writer, time: fixedTime, round: 4 },
  {
    type: "load",
    item: writer,
    cause: "automatic",
    time: fixedTime,
    round: 4,
  },
  { type: "round-end", time: fixedTime, round: 4 },
  { type: "round-end", time: fixedTime, round: 5 },
  { type: "unload", item: bundle, time: fixedTime, round: 6 },
];

const expectedEmitted = [
  expectedPersisted[0],
  expectedPersisted[1],
  expectedPersisted[2],
  null,
  expectedPersisted[3],
  expectedPersisted[4],
  expectedPersisted[5],
  expectedPersisted[6],
  null,
  expectedPersisted[7],
  null,
  expectedPersisted[8],
  expectedPersisted[9],
  expectedPersisted[10],
  null,
  null,
  expectedPersisted[11],
  expectedPersisted[12],
  expectedPersisted[13],
];

const persistedCountAtBoundary = (() => {
  const counts = [0];
  let count = 0;
  for (const event of expectedEmitted) {
    if (event !== null) count++;
    counts.push(count);
  }
  return counts;
})();

const knownItems = new Set([
  `${writer.kind}:${writer.id}`,
  `${search.kind}:${search.id}`,
  `${bundle.kind}:${bundle.id}`,
]);

function sessionFilePath(root, sessionId) {
  return join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
}

function tempEventFiles() {
  const locks = new Map();
  return {
    async mkdir(dir) {
      await mkdir(dir, { recursive: true });
    },
    async read(file) {
      try {
        return await readFile(file, "utf8");
      } catch (error) {
        if (error.code === "ENOENT") return null;
        throw error;
      }
    },
    async append(file, text) {
      await appendFile(file, text, "utf8");
    },
    async truncate(file, byteLength) {
      const handle = await open(file, "r+");
      try {
        await handle.truncate(byteLength);
      } finally {
        await handle.close();
      }
    },
    async withLock(file, action) {
      const previous = locks.get(file) ?? Promise.resolve();
      let release;
      const current = new Promise((resolve) => {
        release = resolve;
      });
      locks.set(file, current);
      await previous;
      try {
        return await action();
      } finally {
        if (locks.get(file) === current) locks.delete(file);
        release();
      }
    },
  };
}

async function removeTempRoot(root) {
  for (let attempt = 0; ; attempt++) {
    try {
      await rm(root, { recursive: true, force: true });
      return;
    } catch (error) {
      if (error.code !== "ENOTEMPTY" || attempt === 4) throw error;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
}

async function readRawEvents(root, sessionId) {
  let raw;
  try {
    raw = await readFile(sessionFilePath(root, sessionId), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  return raw
    .split(/\r?\n/)
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line));
}

function assertMetadataOnly(events) {
  const validCauses = new Set(["user", "automatic"]);

  for (const event of events) {
    assert.equal(typeof event, "object");
    assert.notEqual(event, null);
    assert.equal(Array.isArray(event), false);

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
      assert.equal(validCauses.has(event.cause), true);
    } else if (event.type === "use" || event.type === "unload") {
      assert.deepEqual(Object.keys(event).sort(), [
        "item",
        "round",
        "time",
        "type",
      ]);
    } else {
      assert.fail(`unexpected event type: ${String(event.type)}`);
    }

    if ("item" in event) {
      assert.equal(typeof event.item, "object");
      assert.notEqual(event.item, null);
      assert.equal(Array.isArray(event.item), false);
      assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
      assert.equal(knownItems.has(`${event.item.kind}:${event.item.id}`), true);
    }

    assert.equal(event.time, fixedTime);
    assert.equal(Number.isSafeInteger(event.round) && event.round >= 1, true);
  }
}

test("reopening at every event boundary preserves round numbering and first-use suppression", async () => {
  assert.equal(trace.length, expectedEmitted.length);

  for (let boundary = 0; boundary <= trace.length; boundary++) {
    const temp = await realpath(
      await mkdtemp(join(tmpdir(), "event-log-round-segmentation-")),
    );
    const root = join(temp, "events");
    const sessionId = `round-segmentation-boundary-${boundary}`;
    const files = tempEventFiles();
    const label = `boundary=${boundary}`;

    try {
      const before = await openSessionEvents({
        root,
        sessionId,
        files,
        now: fixedNow,
      });

      const emittedBefore = [];
      for (let i = 0; i < boundary; i++) {
        emittedBefore.push(await before.record(trace[i]));
      }
      assert.deepEqual(
        emittedBefore,
        expectedEmitted.slice(0, boundary),
        `emitted before reopen (${label})`,
      );

      const prefixCount = persistedCountAtBoundary[boundary];
      const expectedPrefix = expectedPersisted.slice(0, prefixCount);
      assert.deepEqual(before.list(), expectedPrefix, `list before (${label})`);

      const reopened = await openSessionEvents({
        root,
        sessionId,
        files,
        now: fixedNow,
      });
      assert.deepEqual(
        reopened.list(),
        expectedPrefix,
        `reopened list (${label})`,
      );

      const midPersisted = await readRawEvents(root, sessionId);
      assertMetadataOnly(midPersisted);
      assert.deepEqual(
        midPersisted,
        expectedPrefix,
        `persisted at reopen (${label})`,
      );

      const emittedAfter = [];
      for (let i = boundary; i < trace.length; i++) {
        emittedAfter.push(await reopened.record(trace[i]));
      }
      assert.deepEqual(
        emittedAfter,
        expectedEmitted.slice(boundary),
        `emitted after reopen (${label})`,
      );
      assert.deepEqual(
        reopened.list(),
        expectedPersisted,
        `full list after (${label})`,
      );

      const finalReopened = await openSessionEvents({
        root,
        sessionId,
        files,
        now: fixedNow,
      });
      assert.deepEqual(
        finalReopened.list(),
        expectedPersisted,
        `final reopened list (${label})`,
      );

      const finalPersisted = await readRawEvents(root, sessionId);
      assertMetadataOnly(finalPersisted);
      assert.deepEqual(
        finalPersisted,
        expectedPersisted,
        `final persisted (${label})`,
      );
    } finally {
      await removeTempRoot(temp);
    }
  }
});

test("reopening between every single event preserves sequence, rounds, and metadata-only storage", async () => {
  const temp = await realpath(
    await mkdtemp(join(tmpdir(), "event-log-round-segmentation-every-")),
  );
  const root = join(temp, "events");
  const sessionId = "round-segmentation-every-step";
  const files = tempEventFiles();

  try {
    const emitted = [];
    for (let i = 0; i < trace.length; i++) {
      const store = await openSessionEvents({
        root,
        sessionId,
        files,
        now: fixedNow,
      });
      const expectedSoFar = expectedPersisted.slice(
        0,
        persistedCountAtBoundary[i],
      );
      assert.deepEqual(store.list(), expectedSoFar, `list before step ${i}`);
      emitted.push(await store.record(trace[i]));
      assert.deepEqual(
        store.list(),
        expectedPersisted.slice(0, persistedCountAtBoundary[i + 1]),
        `list after step ${i}`,
      );
    }

    assert.deepEqual(emitted, expectedEmitted);

    const reopened = await openSessionEvents({
      root,
      sessionId,
      files,
      now: fixedNow,
    });
    assert.deepEqual(reopened.list(), expectedPersisted);

    const persisted = await readRawEvents(root, sessionId);
    assertMetadataOnly(persisted);
    assert.deepEqual(persisted, expectedPersisted);

    await assert.rejects(
      reopened.record({ type: "use", item: bundle }),
      /not loaded/,
    );
    assert.deepEqual(reopened.list(), expectedPersisted);
    assert.deepEqual(await readRawEvents(root, sessionId), expectedPersisted);
  } finally {
    await removeTempRoot(temp);
  }
});
