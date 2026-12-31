import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import test from "node:test";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const logicalRoot = resolve("virtual-session-events");
const sessionId = "binding-session";
const expectedPath = join(
  logicalRoot,
  `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
);

function createDeferred() {
  let resolvePromise;
  const promise = new Promise((res) => {
    resolvePromise = res;
  });
  return { promise, resolve: resolvePromise };
}

function createClock(prefixDateMs) {
  let ticks = 0;
  const returned = [];
  const now = () => {
    const value = new Date(prefixDateMs + ticks * 1000);
    ticks += 1;
    returned.push(value.toISOString());
    return value;
  };
  return {
    now,
    get calls() {
      return ticks;
    },
    get returned() {
      return [...returned];
    },
  };
}

function createMemoryEventStore(name) {
  const dirs = new Set();
  const data = new Map();
  const locks = new Map();
  const ops = [];
  const hooks = {
    onMkdir: null,
    onLock: null,
    onRead: null,
    onTruncate: null,
    onAppend: null,
  };

  const files = {
    async mkdir(path) {
      ops.push({ store: name, op: "mkdir", path });
      if (hooks.onMkdir) await hooks.onMkdir(path);
      dirs.add(path);
    },
    async read(path) {
      ops.push({ store: name, op: "read", path });
      if (hooks.onRead) await hooks.onRead(path);
      const bytes = data.get(path);
      return bytes ? bytes.toString("utf8") : null;
    },
    async append(path, text) {
      ops.push({
        store: name,
        op: "append",
        path,
        bytes: Buffer.byteLength(text, "utf8"),
      });
      if (hooks.onAppend) await hooks.onAppend(path, text);
      const prev = data.get(path) ?? Buffer.alloc(0);
      data.set(path, Buffer.concat([prev, Buffer.from(text, "utf8")]));
    },
    async truncate(path, byteLength) {
      ops.push({ store: name, op: "truncate", path, byteLength });
      if (hooks.onTruncate) await hooks.onTruncate(path, byteLength);
      const prev = data.get(path) ?? Buffer.alloc(0);
      data.set(path, prev.subarray(0, byteLength));
    },
    async withLock(path, action) {
      ops.push({ store: name, op: "lock", path });
      if (hooks.onLock) await hooks.onLock(path);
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
        if (locks.get(path) === current) locks.delete(path);
        release();
      }
    },
  };

  return {
    name,
    files,
    ops,
    hooks,
    hasDir: (path) => dirs.has(path),
    getText: (path) =>
      data.has(path) ? data.get(path).toString("utf8") : null,
    setText: (path, text) => data.set(path, Buffer.from(text, "utf8")),
    opNames: () => ops.map((entry) => entry.op),
    allOnPath: (path) =>
      ops
        .filter((entry) => entry.op !== "mkdir")
        .every((entry) => entry.path === path),
  };
}

const skillA = { kind: "skill", id: "alpha-skill" };
const toolA = { kind: "tool", id: "alpha-tool" };
const skillB = { kind: "skill", id: "beta-skill" };
const beltB = { kind: "belt", id: "beta-belt" };

test("changing options while mkdir is pending keeps open, replay, repair, and append in original store", async () => {
  const storeA = createMemoryEventStore("A");
  const storeB = createMemoryEventStore("B");
  const clockA = createClock(Date.UTC(2026, 0, 10, 0, 0, 0));
  const clockB = createClock(Date.UTC(2026, 5, 20, 12, 0, 0));

  const validPrefix = `${JSON.stringify({
    type: "load",
    item: skillA,
    cause: "user",
    time: "2026-01-01T00:00:00.000Z",
    round: 1,
  })}\n`;
  storeA.setText(expectedPath, `${validPrefix}{"type":"load","partial`);

  const storeBOriginal = `${JSON.stringify({
    type: "load",
    item: skillB,
    cause: "automatic",
    time: "2026-06-01T00:00:00.000Z",
    round: 1,
  })}\n`;
  storeB.setText(expectedPath, storeBOriginal);

  const mkdirEntered = createDeferred();
  const mkdirRelease = createDeferred();
  storeA.hooks.onMkdir = async () => {
    mkdirEntered.resolve();
    await mkdirRelease.promise;
  };

  const options = {
    root: logicalRoot,
    sessionId,
    files: storeA.files,
    now: clockA.now,
  };

  const opening = openSessionEvents(options);
  await mkdirEntered.promise;

  // Mutate every mutable property while mkdir is pending.
  options.root = resolve("other-virtual-root");
  options.sessionId = "different-session";
  options.files = storeB.files;
  options.now = clockB.now;

  mkdirRelease.resolve();
  const recorder = await opening;

  assert.equal(storeB.ops.length, 0);
  assert.equal(storeB.getText(expectedPath), storeBOriginal);
  assert.equal(storeA.getText(expectedPath), validPrefix);
  assert.ok(storeA.opNames().includes("truncate"));
  assert.ok(storeA.allOnPath(expectedPath));

  const firstUse = await recorder.record({ type: "use", item: skillA });
  const duplicateUse = await recorder.record({ type: "use", item: skillA });
  const autoLoad = await recorder.record({
    type: "load",
    item: toolA,
    cause: "automatic",
  });
  const roundEnd = await recorder.record({ type: "round-end" });

  assert.equal(duplicateUse, null);
  assert.equal(firstUse.time, clockA.returned[0]);
  assert.equal(autoLoad.time, clockA.returned[1]);
  assert.equal(roundEnd.time, clockA.returned[2]);
  assert.equal(clockA.calls, 3);
  assert.equal(clockB.calls, 0);
  assert.equal(storeB.ops.length, 0);
  assert.equal(storeB.getText(expectedPath), storeBOriginal);
  assert.ok(storeA.allOnPath(expectedPath));
});

test("changing options while a locked read is pending keeps tail repair and subsequent records bound to original store", async () => {
  const storeA = createMemoryEventStore("A");
  const storeB = createMemoryEventStore("B");
  const clockA = createClock(Date.UTC(2026, 1, 1, 0, 0, 0));
  const clockB = createClock(Date.UTC(2026, 7, 1, 0, 0, 0));

  const prefixA = `${JSON.stringify({
    type: "load",
    item: skillA,
    cause: "automatic",
    time: "2026-01-31T23:59:00.000Z",
    round: 1,
  })}\n`;
  storeA.setText(expectedPath, `${prefixA}{"broken":`);

  const prefixB = `${JSON.stringify({
    type: "load",
    item: beltB,
    cause: "user",
    time: "2026-07-31T23:59:00.000Z",
    round: 1,
  })}\n`;
  storeB.setText(expectedPath, prefixB);

  const readEntered = createDeferred();
  const readRelease = createDeferred();
  storeA.hooks.onRead = async () => {
    storeA.hooks.onRead = null;
    readEntered.resolve();
    await readRelease.promise;
  };

  const options = {
    root: logicalRoot,
    sessionId,
    files: storeA.files,
    now: clockA.now,
  };

  const opening = openSessionEvents(options);
  await readEntered.promise;

  options.files = storeB.files;
  options.now = clockB.now;
  options.root = resolve("mutated-root");
  options.sessionId = "mutated-session";

  readRelease.resolve();
  const recorder = await opening;

  assert.equal(storeA.getText(expectedPath), prefixA);
  assert.equal(storeA.ops.filter((e) => e.op === "truncate").length, 1);
  assert.equal(storeB.ops.length, 0);
  assert.equal(storeB.getText(expectedPath), prefixB);

  const useA = await recorder.record({ type: "use", item: skillA });
  const endA = await recorder.record({ type: "round-end" });

  assert.equal(useA.round, 1);
  assert.equal(endA.round, 1);
  assert.equal(useA.time, clockA.returned[0]);
  assert.equal(endA.time, clockA.returned[1]);
  assert.equal(clockA.calls, 2);
  assert.equal(clockB.calls, 0);
  assert.equal(storeB.ops.length, 0);
  assert.equal(storeB.getText(expectedPath), prefixB);
  assert.ok(storeA.allOnPath(expectedPath));
});

test("mutating options between queued records preserves independent stores, timestamps, and reopened histories", async () => {
  const storeA = createMemoryEventStore("A");
  const storeB = createMemoryEventStore("B");
  const clockA = createClock(Date.UTC(2026, 2, 1, 8, 0, 0));
  const clockB = createClock(Date.UTC(2026, 2, 1, 20, 0, 0));

  const optionsA = {
    root: logicalRoot,
    sessionId,
    files: storeA.files,
    now: clockA.now,
  };
  const optionsB = {
    root: logicalRoot,
    sessionId,
    files: storeB.files,
    now: clockB.now,
  };

  const recorderA = await openSessionEvents(optionsA);
  const recorderB = await openSessionEvents(optionsB);

  // Pause inside recorder A's first queued record read, then mutate optionsA.
  const firstReadEntered = createDeferred();
  const firstReadRelease = createDeferred();
  storeA.hooks.onRead = async () => {
    storeA.hooks.onRead = null;
    firstReadEntered.resolve();
    await firstReadRelease.promise;
  };

  const pendingA1 = recorderA.record({
    type: "load",
    item: skillA,
    cause: "user",
  });
  await firstReadEntered.promise;

  optionsA.files = storeB.files;
  optionsA.now = clockB.now;
  optionsA.root = resolve("swapped-a");
  optionsA.sessionId = "swapped-a";

  const pendingA2 = recorderA.record({ type: "use", item: skillA });
  const pendingA3 = recorderA.record({ type: "use", item: skillA });
  const pendingA4 = recorderA.record({ type: "round-end" });
  const pendingA5 = recorderA.record({
    type: "load",
    item: toolA,
    cause: "automatic",
  });

  // Also mutate optionsB while queueing records on recorder B.
  const b1 = recorderB.record({
    type: "load",
    item: beltB,
    cause: "automatic",
  });
  optionsB.files = storeA.files;
  optionsB.now = clockA.now;
  const b2 = recorderB.record({ type: "round-end" });
  const b3 = recorderB.record({ type: "use", item: beltB });
  const b4 = recorderB.record({ type: "use", item: beltB });

  firstReadRelease.resolve();
  const [a1, a2, a3, a4, a5] = await Promise.all([
    pendingA1,
    pendingA2,
    pendingA3,
    pendingA4,
    pendingA5,
  ]);
  const [rb1, rb2, rb3, rb4] = await Promise.all([b1, b2, b3, b4]);

  assert.equal(a3, null);
  assert.equal(rb4, null);

  assert.equal(a1.time, clockA.returned[0]);
  assert.equal(a2.time, clockA.returned[1]);
  assert.equal(a4.time, clockA.returned[2]);
  assert.equal(a5.time, clockA.returned[3]);
  assert.equal(clockA.calls, 4);

  assert.equal(rb1.time, clockB.returned[0]);
  assert.equal(rb2.time, clockB.returned[1]);
  assert.equal(rb3.time, clockB.returned[2]);
  assert.equal(clockB.calls, 3);

  assert.ok(storeA.allOnPath(expectedPath));
  assert.ok(storeB.allOnPath(expectedPath));

  // Verify every appended event stayed in its own store.
  const reopenA = await openSessionEvents({
    root: logicalRoot,
    sessionId,
    files: storeA.files,
    now: createClock(Date.UTC(2026, 3, 1)).now,
  });
  const reopenB = await openSessionEvents({
    root: logicalRoot,
    sessionId,
    files: storeB.files,
    now: createClock(Date.UTC(2026, 3, 2)).now,
  });

  assert.deepEqual(reopenA.list(), [
    { type: "load", item: skillA, cause: "user", time: a1.time, round: 1 },
    { type: "use", item: skillA, time: a2.time, round: 1 },
    { type: "round-end", time: a4.time, round: 1 },
    { type: "load", item: toolA, cause: "automatic", time: a5.time, round: 2 },
  ]);
  assert.deepEqual(reopenB.list(), [
    { type: "load", item: beltB, cause: "automatic", time: rb1.time, round: 1 },
    { type: "round-end", time: rb2.time, round: 1 },
    { type: "use", item: beltB, time: rb3.time, round: 2 },
  ]);

  // Duplicate use stays suppressed across reopen, and first use of automatic load still records.
  assert.equal(await reopenA.record({ type: "use", item: skillA }), null);
  const toolFirstUse = await reopenA.record({ type: "use", item: toolA });
  assert.equal(toolFirstUse.round, 2);

  assert.equal(await reopenB.record({ type: "use", item: beltB }), null);
});
