import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const skill = { kind: "skill", id: "writer" };
const tool = { kind: "tool", id: "search" };
const belt = { kind: "belt", id: "release-check" };
const memoryRoot = resolve(tmpdir(), "session-events-read-refresh-memory");
const sessionPath = (id) =>
  join(memoryRoot, `${createHash("sha256").update(id).digest("hex")}.jsonl`);

function createMemoryFiles(hooks = {}) {
  const files = new Map();
  const locks = new Map();
  const ops = [];
  return {
    files,
    ops,
    api: {
      async mkdir() {},
      async read(path) {
        ops.push("read");
        if (hooks.read) return hooks.read(path, files);
        return files.get(path) ?? null;
      },
      async truncate(path, length) {
        ops.push("truncate");
        files.set(
          path,
          Buffer.from(files.get(path)).subarray(0, length).toString("utf8"),
        );
      },
      async append(path, text) {
        ops.push("append");
        if (hooks.append) await hooks.append(path, text);
        files.set(path, (files.get(path) ?? "") + text);
      },
      async withLock(path, action) {
        ops.push("lock-enter");
        const previous = locks.get(path) ?? Promise.resolve();
        let release;
        const current = new Promise((res) => {
          release = res;
        });
        locks.set(path, current);
        await previous;
        try {
          return await action();
        } finally {
          ops.push("lock-exit");
          if (locks.get(path) === current) locks.delete(path);
          release();
        }
      },
    },
  };
}

function createClock(startSeconds = 0) {
  let tick = startSeconds;
  return () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++));
}

function deferred() {
  let resolvePromise;
  let rejectPromise;
  const promise = new Promise((res, rej) => {
    resolvePromise = res;
    rejectPromise = rej;
  });
  return { promise, resolve: resolvePromise, reject: rejectPromise };
}

test("refresh syncs alternating writes covering user load, automatic reload, first use, unload, and round boundaries", async () => {
  const memory = createMemoryFiles();
  const sessionId = "session-alternating";
  const now = createClock();

  const reader = await openSessionEvents({
    root: memoryRoot,
    sessionId,
    files: memory.api,
    now,
  });
  const writerA = await openSessionEvents({
    root: memoryRoot,
    sessionId,
    files: memory.api,
    now,
  });
  const writerB = await openSessionEvents({
    root: memoryRoot,
    sessionId,
    files: memory.api,
    now,
  });

  const initialSnapshot = reader.list();
  assert.ok(Object.isFrozen(initialSnapshot));
  assert.deepEqual(initialSnapshot, []);

  // Round 1: alternating writes across writerA and writerB.
  const userLoad = await writerA.record({
    type: "load",
    item: skill,
    cause: "user",
  });
  const firstUse = await writerB.record({ type: "use", item: skill });
  const duplicateUse = await writerA.record({ type: "use", item: skill });
  assert.equal(duplicateUse, null);
  const autoReload = await writerB.record({
    type: "load",
    item: tool,
    cause: "automatic",
  });
  const roundOneEnd = await writerA.record({ type: "round-end" });

  // Reader still sees its stale local snapshot synchronously before refresh.
  assert.deepEqual(reader.list(), []);

  // Refresh updates the local snapshot without reopening or recording a dummy event.
  const afterRoundOne = await reader.refresh();
  assert.ok(Object.isFrozen(afterRoundOne));
  assert.deepEqual(afterRoundOne, [
    userLoad,
    firstUse,
    autoReload,
    roundOneEnd,
  ]);
  assert.deepEqual(reader.list(), afterRoundOne);
  // Previously returned snapshot is preserved.
  assert.deepEqual(initialSnapshot, []);

  // Round 2: continue alternating writes including unload, belt load, and round-end.
  const unloadSkill = await writerB.record({ type: "unload", item: skill });
  const beltLoad = await writerA.record({
    type: "load",
    item: belt,
    cause: "user",
  });
  const toolFirstUse = await writerA.record({ type: "use", item: tool });
  const roundTwoEnd = await writerB.record({ type: "round-end" });

  const afterRoundTwo = await reader.refresh();
  assert.ok(Object.isFrozen(afterRoundTwo));
  assert.deepEqual(afterRoundTwo, [
    userLoad,
    firstUse,
    autoReload,
    roundOneEnd,
    unloadSkill,
    beltLoad,
    toolFirstUse,
    roundTwoEnd,
  ]);
  assert.deepEqual(reader.list(), afterRoundTwo);

  // Earlier snapshots are completely untouched by later refreshes.
  assert.deepEqual(initialSnapshot, []);
  assert.deepEqual(afterRoundOne, [
    userLoad,
    firstUse,
    autoReload,
    roundOneEnd,
  ]);
  assert.notEqual(afterRoundOne, afterRoundTwo);

  // Compare against a freshly opened reader.
  const fresh = await openSessionEvents({
    root: memoryRoot,
    sessionId,
    files: memory.api,
    now,
  });
  assert.deepEqual(reader.list(), fresh.list());
  assert.deepEqual(afterRoundTwo, fresh.list());
  assert.equal(memory.ops.filter((op) => op === "append").length, 8);
});

test("refresh waits for a pending append from another handle and keeps list synchronous", async () => {
  const appendEntered = deferred();
  const allowAppend = deferred();
  let blockNextAppend = false;

  const memory = createMemoryFiles({
    async append() {
      if (blockNextAppend) {
        blockNextAppend = false;
        appendEntered.resolve();
        await allowAppend.promise;
      }
    },
  });
  const sessionId = "session-interleave-cross";
  const now = createClock();

  const reader = await openSessionEvents({
    root: memoryRoot,
    sessionId,
    files: memory.api,
    now,
  });
  const writer = await openSessionEvents({
    root: memoryRoot,
    sessionId,
    files: memory.api,
    now,
  });

  const seeded = await writer.record({
    type: "load",
    item: skill,
    cause: "user",
  });
  const beforePending = await reader.refresh();
  assert.deepEqual(beforePending, [seeded]);

  // Start a slow append on the writer handle.
  blockNextAppend = true;
  const pendingAppend = writer.record({ type: "use", item: skill });
  await appendEntered.promise;

  // Start a refresh on the reader while the writer holds the lock.
  let refreshResolved = false;
  const pendingRefresh = reader.refresh().then((snapshot) => {
    refreshResolved = true;
    return snapshot;
  });

  // list() stays synchronous and returns the last committed snapshot while waiting.
  assert.deepEqual(reader.list(), [seeded]);
  assert.equal(refreshResolved, false);

  // Release the pending append; refresh must observe the newly appended event.
  allowAppend.resolve();
  const [appended, refreshed] = await Promise.all([
    pendingAppend,
    pendingRefresh,
  ]);
  assert.equal(refreshResolved, true);
  assert.deepEqual(refreshed, [seeded, appended]);
  assert.deepEqual(reader.list(), [seeded, appended]);
  assert.deepEqual(beforePending, [seeded]);

  const fresh = await openSessionEvents({
    root: memoryRoot,
    sessionId,
    files: memory.api,
    now,
  });
  assert.deepEqual(reader.list(), fresh.list());
});

test("refresh on the same handle queues behind a pending append", async () => {
  const appendEntered = deferred();
  const allowAppend = deferred();
  let blockNextAppend = false;

  const memory = createMemoryFiles({
    async append() {
      if (blockNextAppend) {
        blockNextAppend = false;
        appendEntered.resolve();
        await allowAppend.promise;
      }
    },
  });
  const sessionId = "session-interleave-same";
  const now = createClock();

  const handle = await openSessionEvents({
    root: memoryRoot,
    sessionId,
    files: memory.api,
    now,
  });
  const seeded = await handle.record({
    type: "load",
    item: skill,
    cause: "user",
  });

  blockNextAppend = true;
  const pendingAppend = handle.record({ type: "round-end" });
  await appendEntered.promise;

  let refreshResolved = false;
  const pendingRefresh = handle.refresh().then((snapshot) => {
    refreshResolved = true;
    return snapshot;
  });

  assert.deepEqual(handle.list(), [seeded]);
  assert.equal(refreshResolved, false);

  allowAppend.resolve();
  const [appended, refreshed] = await Promise.all([
    pendingAppend,
    pendingRefresh,
  ]);
  assert.equal(refreshResolved, true);
  assert.deepEqual(refreshed, [seeded, appended]);
  assert.deepEqual(handle.list(), [seeded, appended]);
});

test("refresh preserves the last valid snapshot on transient read failure and succeeds on retry", async () => {
  let failNextRead = false;
  const memory = createMemoryFiles({
    async read(path, files) {
      if (failNextRead) {
        failNextRead = false;
        const error = new Error("transient read failure");
        error.code = "EIO";
        throw error;
      }
      return files.get(path) ?? null;
    },
  });
  const sessionId = "session-transient-read";
  const now = createClock();

  const reader = await openSessionEvents({
    root: memoryRoot,
    sessionId,
    files: memory.api,
    now,
  });
  const writer = await openSessionEvents({
    root: memoryRoot,
    sessionId,
    files: memory.api,
    now,
  });

  const first = await writer.record({
    type: "load",
    item: skill,
    cause: "user",
  });
  const validSnapshot = await reader.refresh();
  assert.deepEqual(validSnapshot, [first]);

  const second = await writer.record({
    type: "load",
    item: tool,
    cause: "automatic",
  });

  // Simulate a transient read error during refresh.
  failNextRead = true;
  await assert.rejects(() => reader.refresh(), /transient read failure/);

  // Last valid view and previously returned snapshot remain intact.
  assert.deepEqual(reader.list(), [first]);
  assert.deepEqual(validSnapshot, [first]);

  // Retry succeeds and observes the new event.
  const retried = await reader.refresh();
  assert.deepEqual(retried, [first, second]);
  assert.deepEqual(reader.list(), [first, second]);
  assert.deepEqual(validSnapshot, [first]);

  const fresh = await openSessionEvents({
    root: memoryRoot,
    sessionId,
    files: memory.api,
    now,
  });
  assert.deepEqual(reader.list(), fresh.list());
});

test("refresh preserves the last valid snapshot when stored log is invalid", async () => {
  const memory = createMemoryFiles();
  const sessionId = "session-invalid-replay";
  const now = createClock();

  const reader = await openSessionEvents({
    root: memoryRoot,
    sessionId,
    files: memory.api,
    now,
  });
  const writer = await openSessionEvents({
    root: memoryRoot,
    sessionId,
    files: memory.api,
    now,
  });

  const first = await writer.record({
    type: "load",
    item: skill,
    cause: "user",
  });
  const validSnapshot = await reader.refresh();
  assert.deepEqual(validSnapshot, [first]);

  const filePath = sessionPath(sessionId);
  const saved = memory.files.get(filePath);
  memory.files.set(filePath, `${saved}{"type":"invalid"}\n`);

  await assert.rejects(() => reader.refresh(), /Invalid session event/);
  assert.deepEqual(reader.list(), [first]);
  assert.deepEqual(validSnapshot, [first]);

  // Restore valid content and retry.
  memory.files.set(filePath, saved);
  const second = await writer.record({ type: "use", item: skill });
  const recovered = await reader.refresh();
  assert.deepEqual(recovered, [first, second]);
  assert.deepEqual(reader.list(), [first, second]);
});
