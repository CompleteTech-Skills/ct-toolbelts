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

const sessionId = "synthetic-event-repair-writer-handoff";
const firstItem = { kind: "skill", id: "synthetic-first-item" };
const secondItem = { kind: "tool", id: "synthetic-second-item" };

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function createEventFiles() {
  const locks = new Map();
  let truncateBarrier = null;
  let failNextTruncate = false;
  let onContend = null;

  const files = {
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
      const barrier = truncateBarrier;
      truncateBarrier = null;
      if (barrier) {
        barrier.reached.resolve();
        await barrier.release.promise;
      }
      if (failNextTruncate) {
        failNextTruncate = false;
        throw new Error("synthetic truncate failure");
      }
      const handle = await open(path, "r+");
      try {
        await handle.truncate(byteLength);
      } finally {
        await handle.close();
      }
    },
    async withLock(path, action) {
      const previous = locks.get(path) ?? Promise.resolve();
      const currentLock = deferred();
      const waited = locks.has(path);
      locks.set(path, currentLock.promise);
      if (waited) onContend?.();
      await previous;
      try {
        return await action();
      } finally {
        if (locks.get(path) === currentLock.promise) locks.delete(path);
        currentLock.resolve();
      }
    },
  };

  return {
    files,
    pauseNextTruncate() {
      const barrier = { reached: deferred(), release: deferred() };
      truncateBarrier = barrier;
      return barrier;
    },
    failNextTruncate() {
      failNextTruncate = true;
    },
    onContention(callback) {
      onContend = callback;
    },
  };
}

function makeClock() {
  let tick = 0;
  return () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++));
}

function pathFor(root) {
  return join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
}

async function openEvents(root, store) {
  return openSessionEvents({
    root,
    sessionId,
    files: store.files,
    now: makeClock(),
  });
}

async function tempRoot(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "event-handoff-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function seed(root, store) {
  const events = await openEvents(root, store);
  await events.record({ type: "load", item: firstItem, cause: "user" });
  await events.record({ type: "load", item: secondItem, cause: "automatic" });
  await events.record({ type: "use", item: firstItem });
  await events.record({ type: "round-end" });
  return pathFor(root);
}

async function appendTornTail(path) {
  await appendFile(
    path,
    '{"type":"load","item":{"kind":"skill","id":"synthetic-incomplete',
    "utf8",
  );
}

function summary(events) {
  return events.map(({ type, item, cause, round }) => ({
    type,
    item: item ?? null,
    cause: cause ?? null,
    round,
  }));
}

for (const firstAction of ["round-end", "use"]) {
  test(`torn-tail repair hands off in serialized order when ${firstAction} is first`, async (t) => {
    const root = await tempRoot(t);
    const store = createEventFiles();
    const path = await seed(root, store);
    const firstWriter = await openEvents(root, store);
    const secondWriter = await openEvents(root, store);
    await appendTornTail(path);

    const barrier = store.pauseNextTruncate();
    const contended = deferred();
    store.onContention(() => contended.resolve());
    const firstPromise = firstWriter.record(
      firstAction === "round-end"
        ? { type: "round-end" }
        : { type: "use", item: secondItem },
    );
    await barrier.reached.promise;
    const competingPromise = secondWriter.record(
      firstAction === "round-end"
        ? { type: "use", item: secondItem }
        : { type: "round-end" },
    );
    await contended.promise;
    barrier.release.resolve();
    const [firstResult, competingResult] = await Promise.all([
      firstPromise,
      competingPromise,
    ]);

    assert.equal(firstResult.type, firstAction);
    assert.equal(
      competingResult.type,
      firstAction === "round-end" ? "use" : "round-end",
    );
    const reopened = await openEvents(root, store);
    assert.deepEqual(summary(reopened.list()), [
      { type: "load", item: firstItem, cause: "user", round: 1 },
      { type: "load", item: secondItem, cause: "automatic", round: 1 },
      { type: "use", item: firstItem, cause: null, round: 1 },
      { type: "round-end", item: null, cause: null, round: 1 },
      ...(firstAction === "round-end"
        ? [
            { type: "round-end", item: null, cause: null, round: 2 },
            { type: "use", item: secondItem, cause: null, round: 3 },
          ]
        : [
            { type: "use", item: secondItem, cause: null, round: 2 },
            { type: "round-end", item: null, cause: null, round: 2 },
          ]),
    ]);
    assert.equal(
      await reopened.record({ type: "use", item: secondItem }),
      null,
    );
    assert.equal(await reopened.record({ type: "use", item: firstItem }), null);
  });
}

test("failed repair releases the lock for a competing successful retry", async (t) => {
  const root = await tempRoot(t);
  const store = createEventFiles();
  const path = await seed(root, store);
  const failedWriter = await openEvents(root, store);
  const retryWriter = await openEvents(root, store);
  const completeHistory = await readFile(path);
  await appendTornTail(path);
  const barrier = store.pauseNextTruncate();
  const contended = deferred();
  store.onContention(() => contended.resolve());
  store.failNextTruncate();

  const failed = failedWriter.record({ type: "round-end" });
  await barrier.reached.promise;
  const retry = retryWriter.record({ type: "use", item: secondItem });
  await contended.promise;
  barrier.release.resolve();
  await assert.rejects(failed, /synthetic truncate failure/);
  const retried = await retry;
  assert.equal(retried.type, "use");
  assert.equal(retried.round, 2);
  assert.deepEqual(
    (await readFile(path)).subarray(0, completeHistory.length),
    completeHistory,
  );

  const reopened = await openEvents(root, store);
  assert.deepEqual(summary(reopened.list()), [
    { type: "load", item: firstItem, cause: "user", round: 1 },
    { type: "load", item: secondItem, cause: "automatic", round: 1 },
    { type: "use", item: firstItem, cause: null, round: 1 },
    { type: "round-end", item: null, cause: null, round: 1 },
    { type: "use", item: secondItem, cause: null, round: 2 },
  ]);
  assert.equal(await reopened.record({ type: "use", item: secondItem }), null);
});
