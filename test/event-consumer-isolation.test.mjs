import test from "node:test";
import assert from "node:assert/strict";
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
import { subscribeRoundEvents } from "../packages/adapters/src/round-event-subscription.ts";

function deferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function createFakeAdapter() {
  const listeners = new Set();
  let unsubscribeCount = 0;
  let savedListener;
  const detachError = new Error("detach failed");
  return {
    adapter: {
      rounds: {
        supported: true,
        use(listener) {
          savedListener = listener;
          listeners.add(listener);
          return () => {
            unsubscribeCount += 1;
            listeners.delete(listener);
            throw detachError;
          };
        },
      },
    },
    emit(event) {
      for (const listener of [...listeners]) listener(event);
    },
    emitLate(event) {
      savedListener(event);
    },
    listenerCount() {
      return listeners.size;
    },
    unsubscribeCount() {
      return unsubscribeCount;
    },
    detachError,
  };
}

function createIsolatedFiles({ onAppend }) {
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
      await onAppend(path, text);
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
  const raw = await mkdtemp(join(tmpdir(), "event-consumer-isolation-"));
  const root = await realpath(raw);
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

test("disposal isolates failed callbacks while waiting for queued round writes", async (t) => {
  const root = await createTempRoot(t);
  const sessionId = "failed-round-write";
  const failedAppendError = new Error("first append failed before write");
  const callbackError = new Error("error callback failed");
  const firstFailed = deferred();
  const secondAppendStarted = deferred();
  const releaseSecondAppend = deferred();
  let appendAttempts = 0;
  const files = createIsolatedFiles({
    async onAppend() {
      appendAttempts += 1;
      if (appendAttempts === 1) {
        firstFailed.resolve();
        throw failedAppendError;
      }
      if (appendAttempts === 2) {
        secondAppendStarted.resolve();
        await releaseSecondAppend.promise;
      }
    },
  });
  const now = () => new Date(Date.UTC(2026, 0, 1, 0, 0, 0));
  const events = await openSessionEvents({ root, sessionId, files, now });
  const fake = createFakeAdapter();
  const reportedErrors = [];
  const subscription = subscribeRoundEvents({
    adapter: fake.adapter,
    sessionId,
    events,
    onError(error) {
      reportedErrors.push(error);
      throw callbackError;
    },
  });

  fake.emit({ sessionId });
  await firstFailed.promise;
  await new Promise((resolve) => setImmediate(resolve));
  fake.emit({ sessionId });
  await secondAppendStarted.promise;

  const firstDispose = subscription.dispose();
  const secondDispose = subscription.dispose();
  assert.strictEqual(secondDispose, firstDispose);
  assert.equal(fake.unsubscribeCount(), 1);
  assert.equal(fake.listenerCount(), 0);
  fake.emitLate({ sessionId });

  let disposalSettled = false;
  void firstDispose.then(
    () => {
      disposalSettled = true;
    },
    () => {
      disposalSettled = true;
    },
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(disposalSettled, false);
  assert.deepEqual(reportedErrors, [failedAppendError]);

  releaseSecondAppend.resolve();
  await assert.rejects(firstDispose, (error) => {
    assert.ok(error instanceof AggregateError);
    assert.deepEqual(error.errors, [fake.detachError, callbackError]);
    return true;
  });
  assert.equal(fake.unsubscribeCount(), 1);
  assert.equal(appendAttempts, 2);

  const reopened = await openSessionEvents({ root, sessionId, files, now });
  assert.deepEqual(
    reopened.list().map(({ type, round }) => ({ type, round })),
    [{ type: "round-end", round: 1 }],
  );
  const next = await reopened.record({
    type: "load",
    item: { kind: "skill", id: "skill:next" },
    cause: "user",
  });
  assert.equal(next.round, 2);
  assert.deepEqual(
    reopened.list().map(({ type, round }) => ({ type, round })),
    [
      { type: "round-end", round: 1 },
      { type: "load", round: 2 },
    ],
  );
});
