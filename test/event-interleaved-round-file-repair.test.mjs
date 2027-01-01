import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

function deferred() {
  let resolvePromise;
  const promise = new Promise((done) => {
    resolvePromise = done;
  });
  return { promise, resolve: resolvePromise };
}

function createEventFiles() {
  const contents = new Map();
  const locks = new Map();
  const truncations = [];
  let nextTruncateBarrier = null;
  let failedPath = null;
  const files = {
    async mkdir() {},
    async read(path) {
      return contents.get(path) ?? null;
    },
    async append(path, text) {
      contents.set(path, (contents.get(path) ?? "") + text);
    },
    async truncate(path, byteLength) {
      truncations.push({ path, byteLength });
      const barrier = nextTruncateBarrier;
      nextTruncateBarrier = null;
      if (barrier) {
        barrier.reached.resolve({ path, byteLength });
        await barrier.release.promise;
      }
      if (failedPath === path) {
        failedPath = null;
        throw new Error("synthetic truncate failure");
      }
      contents.set(
        path,
        Buffer.from(contents.get(path) ?? "")
          .subarray(0, byteLength)
          .toString("utf8"),
      );
    },
    async withLock(path, action) {
      const previous = locks.get(path) ?? Promise.resolve();
      const current = deferred();
      locks.set(path, current.promise);
      await previous;
      try {
        return await action();
      } finally {
        if (locks.get(path) === current.promise) locks.delete(path);
        current.resolve();
      }
    },
  };
  return {
    contents,
    files,
    truncations,
    pauseNextTruncate() {
      const barrier = { reached: deferred(), release: deferred() };
      nextTruncateBarrier = barrier;
      return barrier;
    },
    failNextTruncate(path) {
      failedPath = path;
    },
  };
}

const root = resolve(join(tmpdir(), "event-interleaved-round-file-repair"));
const sessionA = "synthetic-interleaved-session-a";
const sessionB = "synthetic-interleaved-session-b";
const firstItem = { kind: "skill", id: "synthetic-shared-item-one" };
const secondItem = { kind: "tool", id: "synthetic-shared-item-two" };
const timestamp = () => new Date("2027-01-01T00:00:00.000Z");

function pathFor(sessionId) {
  return join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
}

function open(store, sessionId) {
  return openSessionEvents({
    root,
    sessionId,
    files: store.files,
    now: timestamp,
  });
}

function summary(events) {
  return events.map(({ type, item, cause, round }) => ({
    type,
    item: item ?? null,
    cause: cause ?? null,
    round,
  }));
}

async function seedPair(store) {
  const a = await open(store, sessionA);
  const b = await open(store, sessionB);
  await a.record({ type: "load", item: firstItem, cause: "user" });
  await a.record({ type: "load", item: secondItem, cause: "automatic" });
  await a.record({ type: "use", item: firstItem });
  await a.record({ type: "round-end" });
  await b.record({ type: "load", item: firstItem, cause: "automatic" });
  await b.record({ type: "load", item: secondItem, cause: "user" });
  await b.record({ type: "use", item: secondItem });
  await b.record({ type: "round-end" });
}

test("shared EventFiles keeps interleaved session repairs, rounds, and first uses on their files", async () => {
  const store = createEventFiles();
  const clean = createEventFiles();
  await seedPair(store);
  await seedPair(clean);
  const pathA = pathFor(sessionA);
  const pathB = pathFor(sessionB);
  const cleanBytesA = Buffer.from(clean.contents.get(pathA));
  const cleanBytesB = Buffer.from(clean.contents.get(pathB));

  store.contents.set(
    pathA,
    store.contents.get(pathA) + '{"type":"load","item":{"kind":"skill"',
  );
  const barrier = store.pauseNextTruncate();
  const openingA = open(store, sessionA);
  const reached = await barrier.reached.promise;
  assert.equal(reached.path, pathA);
  assert.equal(reached.byteLength, cleanBytesA.length);

  const writerB = await open(store, sessionB);
  const roundEndB = await writerB.record({ type: "round-end" });
  assert.equal(roundEndB.round, 2);
  const reopenedB = await open(store, sessionB);
  const firstUseB = await reopenedB.record({ type: "use", item: firstItem });
  assert.equal(firstUseB.round, 3);
  assert.equal(await reopenedB.record({ type: "use", item: firstItem }), null);
  assert.deepEqual(store.truncations, [
    { path: pathA, byteLength: cleanBytesA.length },
  ]);

  barrier.release.resolve();
  const writerA = await openingA;
  const roundEndA = await writerA.record({ type: "round-end" });
  assert.equal(roundEndA.round, 2);
  const reopenedA = await open(store, sessionA);
  const firstUseA = await reopenedA.record({ type: "use", item: secondItem });
  assert.equal(firstUseA.round, 3);
  assert.equal(await reopenedA.record({ type: "use", item: secondItem }), null);

  const expected = createEventFiles();
  await seedPair(expected);
  const expectedA = await open(expected, sessionA);
  await expectedA.record({ type: "round-end" });
  await expectedA.record({ type: "use", item: secondItem });
  const expectedB = await open(expected, sessionB);
  await expectedB.record({ type: "round-end" });
  await expectedB.record({ type: "use", item: firstItem });

  assert.deepEqual(
    Buffer.from(store.contents.get(pathA)),
    Buffer.from(expected.contents.get(pathA)),
  );
  assert.deepEqual(
    Buffer.from(store.contents.get(pathB)),
    Buffer.from(expected.contents.get(pathB)),
  );
  assert.deepEqual(summary(reopenedA.list()), summary(expectedA.list()));
  assert.deepEqual(summary(reopenedB.list()), summary(expectedB.list()));
  assert.deepEqual(store.truncations, [
    { path: pathA, byteLength: cleanBytesA.length },
  ]);
  assert.deepEqual(
    summary(reopenedA.list()).filter((event) => event.type === "use"),
    [
      { type: "use", item: firstItem, cause: null, round: 1 },
      { type: "use", item: secondItem, cause: null, round: 3 },
    ],
  );
  assert.deepEqual(
    summary(reopenedB.list()).filter((event) => event.type === "use"),
    [
      { type: "use", item: secondItem, cause: null, round: 1 },
      { type: "use", item: firstItem, cause: null, round: 3 },
    ],
  );
});

test("a failed repair on one shared file retries on reopen at that file's byte offset", async () => {
  const store = createEventFiles();
  const clean = createEventFiles();
  await seedPair(store);
  await seedPair(clean);
  const pathA = pathFor(sessionA);
  const pathB = pathFor(sessionB);
  const cleanBytesA = Buffer.from(clean.contents.get(pathA));
  const cleanBytesB = Buffer.from(clean.contents.get(pathB));
  store.contents.set(pathB, store.contents.get(pathB) + '{"type":"use"');

  store.failNextTruncate(pathB);
  await assert.rejects(open(store, sessionB), /synthetic truncate failure/);
  assert.deepEqual(Buffer.from(store.contents.get(pathA)), cleanBytesA);
  assert.notDeepEqual(Buffer.from(store.contents.get(pathB)), cleanBytesB);

  const reopenedB = await open(store, sessionB);
  assert.deepEqual(Buffer.from(store.contents.get(pathB)), cleanBytesB);
  const firstUse = await reopenedB.record({ type: "use", item: firstItem });
  assert.equal(firstUse.round, 2);
  assert.deepEqual(store.truncations, [
    { path: pathB, byteLength: cleanBytesB.length },
    { path: pathB, byteLength: cleanBytesB.length },
  ]);
  assert.deepEqual(
    summary(reopenedB.list()).map(({ round }) => round),
    [1, 1, 1, 1, 2],
  );
});
