import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const root = resolve(tmpdir(), "lock-the-original-event-store-on-refresh");
const sessionPath = (sessionId) =>
  join(root, `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`);

const skill = { kind: "skill", id: "check-alpha" };
const tool = { kind: "tool", id: "tool-beta" };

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

function createStore(name, hooks = {}) {
  const bytesByPath = new Map();
  const locks = new Map();
  const ops = [];
  let activeLockDepth = 0;

  return {
    name,
    bytesByPath,
    ops,
    get activeLockDepth() {
      return activeLockDepth;
    },
    api: {
      async mkdir(path) {
        ops.push({ op: "mkdir", path, locked: activeLockDepth > 0 });
      },
      async read(path) {
        ops.push({ op: "read", path, locked: activeLockDepth > 0 });
        if (hooks.read) return hooks.read(path, bytesByPath);
        const buf = bytesByPath.get(path);
        return buf ? buf.toString("utf8") : null;
      },
      async append(path, text) {
        ops.push({ op: "append", path, locked: activeLockDepth > 0 });
        if (hooks.append) await hooks.append(path, text);
        const prev = bytesByPath.get(path) ?? Buffer.alloc(0);
        bytesByPath.set(path, Buffer.concat([prev, Buffer.from(text, "utf8")]));
      },
      async truncate(path, byteLength) {
        ops.push({ op: "truncate", path, locked: activeLockDepth > 0 });
        if (hooks.truncate) await hooks.truncate(path, byteLength);
        const prev = bytesByPath.get(path) ?? Buffer.alloc(0);
        bytesByPath.set(path, prev.subarray(0, byteLength));
      },
      async withLock(path, action) {
        ops.push({ op: "lock-enter", path, locked: activeLockDepth > 0 });
        if (hooks.beforeLock) await hooks.beforeLock(path);
        const previous = locks.get(path) ?? Promise.resolve();
        let release;
        const current = new Promise((res) => {
          release = res;
        });
        locks.set(path, current);
        await previous;
        activeLockDepth++;
        try {
          return await action();
        } finally {
          activeLockDepth--;
          ops.push({ op: "lock-exit", path, locked: activeLockDepth > 0 });
          if (locks.get(path) === current) locks.delete(path);
          release();
        }
      },
    },
  };
}

test("refresh keeps using the original store lock after options are mutated while waiting behind an append", async () => {
  const appendEntered = deferred();
  const allowAppend = deferred();
  let blockNextAppend = false;

  const original = createStore("original", {
    async append() {
      if (blockNextAppend) {
        blockNextAppend = false;
        appendEntered.resolve();
        await allowAppend.promise;
      }
    },
  });
  const replacement = createStore("replacement");
  const sessionId = "session-refresh-original-lock";
  const path = sessionPath(sessionId);
  const now = createClock();

  const options = {
    root,
    sessionId,
    files: original.api,
    now,
  };

  const primary = await openSessionEvents(options);
  const secondWriter = await openSessionEvents({
    root,
    sessionId,
    files: original.api,
    now,
  });

  // Seed user load, first use, and verify duplicate use returns null.
  const userLoad = await primary.record({
    type: "load",
    item: skill,
    cause: "user",
  });
  const firstUse = await primary.record({ type: "use", item: skill });
  assert.equal(await primary.record({ type: "use", item: skill }), null);

  // Queue an automatic reload from primary and pause inside append.
  blockNextAppend = true;
  const pendingAppend = primary.record({
    type: "load",
    item: tool,
    cause: "automatic",
  });
  await appendEntered.promise;

  // Record ops before refresh starts.
  const opsBeforeRefresh = original.ops.length;

  // Queue refresh behind the pending append, then swap options.files.
  const pendingRefresh = primary.refresh();
  options.files = replacement.api;

  allowAppend.resolve();
  const [autoLoad, refreshed] = await Promise.all([
    pendingAppend,
    pendingRefresh,
  ]);

  assert.deepEqual(refreshed, [userLoad, firstUse, autoLoad]);
  assert.deepEqual(primary.list(), [userLoad, firstUse, autoLoad]);
  assert.deepEqual(replacement.ops, []);
  assert.equal(replacement.bytesByPath.size, 0);

  const refreshOps = original.ops.slice(opsBeforeRefresh);
  assert.ok(refreshOps.some((entry) => entry.op === "lock-enter"));
  assert.ok(
    refreshOps
      .filter((entry) => entry.op === "read")
      .every((entry) => entry.locked),
  );

  // Second writer appends complete records including first use and round-end.
  const toolFirstUse = await secondWriter.record({ type: "use", item: tool });
  const roundEnd = await secondWriter.record({ type: "round-end" });

  // Append an incomplete multibyte UTF-8 JSON tail directly to the original log.
  const completeBytes = original.bytesByPath.get(path);
  const partialMultibyte = Buffer.concat([
    Buffer.from('{"type":"load","item":{"kind":"skill","id":"', "utf8"),
    Buffer.from([0xf0, 0x9f, 0x9a]), // incomplete 4-byte UTF-8 sequence
  ]);
  original.bytesByPath.set(
    path,
    Buffer.concat([completeBytes, partialMultibyte]),
  );

  const opsBeforeRepair = original.ops.length;
  const repaired = await primary.refresh();
  const repairOps = original.ops.slice(opsBeforeRepair);

  // Repair must have read and truncated under the original store's lock.
  assert.ok(repairOps.some((entry) => entry.op === "lock-enter"));
  assert.ok(repairOps.some((entry) => entry.op === "truncate"));
  assert.ok(
    repairOps
      .filter((entry) => entry.op === "read" || entry.op === "truncate")
      .every((entry) => entry.locked),
  );

  // Replacement store must remain completely untouched.
  assert.deepEqual(replacement.ops, []);
  assert.equal(replacement.bytesByPath.size, 0);

  // Complete records from both writers survive intact.
  const expected = [userLoad, firstUse, autoLoad, toolFirstUse, roundEnd];
  assert.deepEqual(repaired, expected);
  assert.deepEqual(primary.list(), expected);
  assert.deepEqual(original.bytesByPath.get(path), completeBytes);

  // Second writer can still read and append round 2 after repair.
  const roundTwoAutoLoad = await secondWriter.record({
    type: "load",
    item: skill,
    cause: "automatic",
  });
  assert.equal(roundTwoAutoLoad.round, 2);
  assert.equal(roundTwoAutoLoad.cause, "automatic");
  assert.deepEqual(await primary.refresh(), [...expected, roundTwoAutoLoad]);
});

test("refresh handles a failed original lock without touching replacement store and recovers on retry", async () => {
  let failNextLock = false;
  const original = createStore("original", {
    async beforeLock() {
      if (failNextLock) {
        failNextLock = false;
        const err = new Error("lock unavailable");
        err.code = "EAGAIN";
        throw err;
      }
    },
  });
  const replacement = createStore("replacement");
  const sessionId = "session-refresh-lock-failure";
  const now = createClock();

  const options = {
    root,
    sessionId,
    files: original.api,
    now,
  };

  const primary = await openSessionEvents(options);
  const secondWriter = await openSessionEvents({
    root,
    sessionId,
    files: original.api,
    now,
  });

  const userLoad = await primary.record({
    type: "load",
    item: skill,
    cause: "user",
  });
  const firstUse = await primary.record({ type: "use", item: skill });
  const roundEnd = await secondWriter.record({ type: "round-end" });

  // Mutate options to point at the replacement store.
  options.files = replacement.api;

  // Fail lock acquisition on the original store.
  failNextLock = true;
  await assert.rejects(() => primary.refresh(), /lock unavailable/);

  // Replacement store is untouched and primary keeps its last committed snapshot.
  assert.deepEqual(replacement.ops, []);
  assert.deepEqual(primary.list(), [userLoad, firstUse]);

  // Retry succeeds on the original store and picks up the second writer's record.
  const recovered = await primary.refresh();
  assert.deepEqual(recovered, [userLoad, firstUse, roundEnd]);
  assert.deepEqual(primary.list(), [userLoad, firstUse, roundEnd]);
  assert.deepEqual(replacement.ops, []);
});
