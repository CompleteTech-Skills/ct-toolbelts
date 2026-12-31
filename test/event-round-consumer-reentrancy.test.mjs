import test from "node:test";
import assert from "node:assert/strict";
import { subscribeRoundEvents } from "../packages/adapters/src/round-event-subscription.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createRoundsSource() {
  const listeners = new Set();
  const captured = [];
  return {
    adapter: {
      rounds: {
        supported: true,
        use(listener) {
          listeners.add(listener);
          captured.push(listener);
          return () => listeners.delete(listener);
        },
      },
    },
    emit(sessionId) {
      for (const listener of [...listeners]) listener({ sessionId });
    },
    emitLate(index, sessionId) {
      captured[index]({ sessionId });
    },
    listenerCount() {
      return listeners.size;
    },
  };
}

function createMemoryEvents({ beforeRecord } = {}) {
  const records = [];
  let active = 0;
  let maxActive = 0;
  return {
    records,
    get maxActive() {
      return maxActive;
    },
    async record(event) {
      active += 1;
      maxActive = Math.max(maxActive, active);
      try {
        if (beforeRecord) await beforeRecord(records.length + 1);
        assert.deepEqual(event, { type: "round-end" });
        const recorded = { type: "round-end", round: records.length + 1 };
        records.push(recorded);
        return recorded;
      } finally {
        active -= 1;
      }
    },
  };
}

async function sequentialRounds(count) {
  const events = createMemoryEvents();
  for (let index = 0; index < count; index += 1) {
    await events.record({ type: "round-end" });
  }
  return events.records.map((event) => event.round);
}

test("reentrant round delivery queues writes, drains on disposal, and isolates sessions", async () => {
  const source = createRoundsSource();
  const firstWrite = deferred();
  const firstStarted = deferred();
  let reentered = false;
  const eventsA = createMemoryEvents({
    async beforeRecord(round) {
      if (round === 1) {
        firstStarted.resolve();
        if (!reentered) {
          reentered = true;
          source.emit("session-a");
        }
        await firstWrite.promise;
      }
    },
  });
  const eventsB = createMemoryEvents();
  const subA = subscribeRoundEvents({
    adapter: source.adapter,
    sessionId: "session-a",
    events: eventsA,
  });
  const subB = subscribeRoundEvents({
    adapter: source.adapter,
    sessionId: "session-b",
    events: eventsB,
  });

  source.emit("session-a");
  await firstStarted.promise;
  source.emit("session-b");
  const disposingA = subA.dispose();
  const disposingB = subB.dispose();
  source.emitLate(0, "session-a");
  source.emitLate(1, "session-b");
  assert.equal(eventsA.records.length, 0);
  assert.equal(eventsA.maxActive, 1);

  firstWrite.resolve();
  await Promise.all([disposingA, disposingB]);

  assert.equal(source.listenerCount(), 0);
  assert.deepEqual(
    eventsA.records.map((event) => event.round),
    await sequentialRounds(2),
  );
  assert.deepEqual(
    eventsB.records.map((event) => event.round),
    await sequentialRounds(1),
  );
  assert.equal(eventsA.maxActive, 1);
  assert.equal(eventsB.maxActive, 1);
  assert.deepEqual(eventsA.records, [
    { type: "round-end", round: 1 },
    { type: "round-end", round: 2 },
  ]);
  assert.deepEqual(eventsB.records, [{ type: "round-end", round: 1 }]);
});

test("an error callback can reenter delivery without overlapping queued writes", async () => {
  const source = createRoundsSource();
  const failedWriteFinished = deferred();
  const secondWriteStarted = deferred();
  const releaseSecondWrite = deferred();
  const writeError = new Error("synthetic event store failure");
  const errors = [];
  let attempts = 0;
  let reentered = false;
  const events = createMemoryEvents({
    async beforeRecord(round) {
      attempts += 1;
      if (attempts === 1) {
        failedWriteFinished.resolve();
        throw writeError;
      }
      secondWriteStarted.resolve();
      await releaseSecondWrite.promise;
    },
  });
  const sub = subscribeRoundEvents({
    adapter: source.adapter,
    sessionId: "session-error",
    events,
    onError(error) {
      errors.push(error);
      if (!reentered) {
        reentered = true;
        source.emit("session-error");
      }
    },
  });

  source.emit("session-error");
  await failedWriteFinished.promise;
  await secondWriteStarted.promise;
  const disposing = sub.dispose();
  source.emitLate(0, "session-error");
  assert.equal(events.maxActive, 1);
  assert.deepEqual(errors, [writeError]);
  assert.equal(events.records.length, 0);

  releaseSecondWrite.resolve();
  await disposing;

  assert.deepEqual(errors, [writeError]);
  assert.equal(attempts, 2);
  assert.equal(events.maxActive, 1);
  assert.deepEqual(
    events.records.map((event) => event.round),
    await sequentialRounds(1),
  );
  assert.deepEqual(events.records, [{ type: "round-end", round: 1 }]);
});
