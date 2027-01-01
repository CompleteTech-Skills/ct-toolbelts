import assert from "node:assert/strict";
import test from "node:test";
import {
  personIsPresent,
  readContext,
} from "../packages/adapters/src/adapter-contract.ts";
import {
  createDeferred,
  openPickerWithOutcome,
} from "../packages/adapters/src/adapter-picker-outcomes.ts";

const DEFAULT_UNSUPPORTED = {
  supported: false,
  reason: "not available in this synthetic fixture",
};

function createTrackedPromise(promise) {
  let settlements = 0;
  return {
    promise: promise.then(
      (value) => {
        settlements += 1;
        return value;
      },
      (error) => {
        settlements += 1;
        throw error;
      },
    ),
    settlements: () => settlements,
  };
}

function makeFakeSession(
  label,
  { agent = "claude-code", unsupportedCapabilities = {} } = {},
) {
  const listeners = new Set();
  const contextQueue = [];
  const pickerQueue = [];
  const presenceQueue = [];
  const pickerUrls = [];
  let contextCalls = 0;
  let pickerCalls = 0;
  let presenceCalls = 0;
  let subscribeCalls = 0;
  let disposeCalls = 0;

  const adapter = {
    agent,
    openPicker: unsupportedCapabilities.openPicker
      ? unsupportedCapabilities.openPicker
      : {
          supported: true,
          use(url) {
            pickerCalls += 1;
            pickerUrls.push(url);
            const next = pickerQueue.shift();
            assert.ok(next, `${label}: missing deferred picker result`);
            return next.promise;
          },
        },
    contextSize: unsupportedCapabilities.contextSize
      ? unsupportedCapabilities.contextSize
      : {
          supported: true,
          use() {
            contextCalls += 1;
            const next = contextQueue.shift();
            assert.ok(next, `${label}: missing deferred context report`);
            return next.promise;
          },
        },
    rounds: unsupportedCapabilities.rounds
      ? unsupportedCapabilities.rounds
      : {
          supported: true,
          use(listener) {
            subscribeCalls += 1;
            listeners.add(listener);
            let active = true;
            return () => {
              if (!active) return;
              active = false;
              disposeCalls += 1;
              listeners.delete(listener);
            };
          },
        },
    pinning: DEFAULT_UNSUPPORTED,
    reload: DEFAULT_UNSUPPORTED,
    presence: unsupportedCapabilities.presence
      ? unsupportedCapabilities.presence
      : {
          supported: true,
          use() {
            presenceCalls += 1;
            const next = presenceQueue.shift();
            assert.ok(next, `${label}: missing deferred presence result`);
            return next.promise;
          },
        },
  };

  return {
    label,
    adapter,
    queueContext() {
      const deferred = createDeferred();
      contextQueue.push(deferred);
      return deferred;
    },
    queuePicker() {
      const deferred = createDeferred();
      pickerQueue.push(deferred);
      return deferred;
    },
    queuePresence() {
      const deferred = createDeferred();
      presenceQueue.push(deferred);
      return deferred;
    },
    deliverRound(event) {
      for (const listener of [...listeners]) {
        listener(event);
      }
    },
    stats() {
      return {
        listenerCount: listeners.size,
        subscribeCalls,
        disposeCalls,
        contextCalls,
        pickerCalls,
        pickerUrls: [...pickerUrls],
        presenceCalls,
      };
    },
  };
}

test("disposing one session round listener isolates a second session awaiting a picker", async () => {
  const sessionA = makeFakeSession("session-a");
  const sessionB = makeFakeSession("session-b");

  const roundsA = [];
  const roundsB = [];
  const disposeA = sessionA.adapter.rounds.use((event) => roundsA.push(event));
  const disposeB = sessionB.adapter.rounds.use((event) => roundsB.push(event));

  // Initial rounds stay isolated per session.
  sessionA.deliverRound({ sessionId: "session-a" });
  sessionB.deliverRound({ sessionId: "session-b" });
  assert.deepEqual(roundsA, [{ sessionId: "session-a" }]);
  assert.deepEqual(roundsB, [{ sessionId: "session-b" }]);

  // Start independent context, presence, and picker work on both sessions.
  const contextADeferred = sessionA.queueContext();
  const contextBDeferred = sessionB.queueContext();
  const pickerBDeferred = sessionB.queuePicker();
  const initialPresenceBDeferred = sessionB.queuePresence();
  const laterPresenceADeferred = sessionA.queuePresence();
  const laterPresenceBDeferred = sessionB.queuePresence();

  const contextARead = createTrackedPromise(readContext(sessionA.adapter));
  const contextBRead = createTrackedPromise(readContext(sessionB.adapter));
  const pickerB = createTrackedPromise(
    openPickerWithOutcome(sessionB.adapter, "http://127.0.0.1:4401/picker-b"),
  );
  const initialPresenceB = createTrackedPromise(
    personIsPresent(sessionB.adapter),
  );

  // Dispose session A while session B is still awaiting its picker result.
  disposeA();
  disposeA();
  assert.equal(sessionA.stats().listenerCount, 0);
  assert.equal(sessionA.stats().disposeCalls, 1);
  assert.equal(sessionB.stats().listenerCount, 1);

  // Deliver rounds to both sessions after disposal; only session B receives its round.
  sessionA.deliverRound({ sessionId: "session-a" });
  sessionB.deliverRound({ sessionId: "session-b" });
  assert.deepEqual(roundsA, [{ sessionId: "session-a" }]);
  assert.deepEqual(roundsB, [
    { sessionId: "session-b" },
    { sessionId: "session-b" },
  ]);

  // Resolve distinct context observations first, then picker, then presence queries.
  const observationA = { totalWindow: 120_000, freeSpace: 90_000 };
  const observationB = { totalWindow: 64_000, freeSpace: 28_000 };
  contextADeferred.resolve(observationA);
  contextBDeferred.resolve(observationB);
  initialPresenceBDeferred.resolve("absent");

  assert.deepEqual(await contextARead.promise, observationA);
  assert.deepEqual(await contextBRead.promise, observationB);
  assert.equal(await initialPresenceB.promise, false);

  pickerBDeferred.resolve("link-shown");
  assert.deepEqual(await pickerB.promise, {
    status: "link-shown",
    url: "http://127.0.0.1:4401/picker-b",
  });

  // Query presence again on both sessions after picker resolves.
  const laterPresenceA = createTrackedPromise(
    personIsPresent(sessionA.adapter),
  );
  const laterPresenceB = createTrackedPromise(
    personIsPresent(sessionB.adapter),
  );
  laterPresenceADeferred.resolve("unknown");
  laterPresenceBDeferred.resolve("present");

  assert.equal(await laterPresenceA.promise, false);
  assert.equal(await laterPresenceB.promise, true);

  // Another round on the disposed session still delivers zero callbacks.
  sessionA.deliverRound({ sessionId: "session-a" });
  assert.deepEqual(roundsA, [{ sessionId: "session-a" }]);
  assert.deepEqual(roundsB, [
    { sessionId: "session-b" },
    { sessionId: "session-b" },
  ]);

  // Pending work resolved exactly once.
  assert.equal(contextARead.settlements(), 1);
  assert.equal(contextBRead.settlements(), 1);
  assert.equal(pickerB.settlements(), 1);
  assert.equal(initialPresenceB.settlements(), 1);
  assert.equal(laterPresenceA.settlements(), 1);
  assert.equal(laterPresenceB.settlements(), 1);
  assert.deepEqual(sessionB.stats().pickerUrls, [
    "http://127.0.0.1:4401/picker-b",
  ]);
  assert.equal(sessionA.stats().pickerCalls, 0);

  disposeB();
  assert.equal(sessionB.stats().listenerCount, 0);
});

test("disposal isolation holds with reversed completion order", async () => {
  const sessionA = makeFakeSession("session-a");
  const sessionB = makeFakeSession("session-b");

  const roundsA = [];
  const roundsB = [];
  const disposeA = sessionA.adapter.rounds.use((event) => roundsA.push(event));
  const disposeB = sessionB.adapter.rounds.use((event) => roundsB.push(event));

  const contextADeferred = sessionA.queueContext();
  const contextBDeferred = sessionB.queueContext();
  const pickerBDeferred = sessionB.queuePicker();
  const presenceADeferred = sessionA.queuePresence();
  const presenceBDeferred = sessionB.queuePresence();

  const contextARead = createTrackedPromise(readContext(sessionA.adapter));
  const contextBRead = createTrackedPromise(readContext(sessionB.adapter));
  const pickerB = createTrackedPromise(
    openPickerWithOutcome(sessionB.adapter, "http://127.0.0.1:4402/picker-b"),
  );

  // Dispose A before any deferred work completes.
  disposeA();

  // Query presence again before context or picker settle, then complete in reverse order.
  const presenceA = createTrackedPromise(personIsPresent(sessionA.adapter));
  const presenceB = createTrackedPromise(personIsPresent(sessionB.adapter));

  presenceBDeferred.resolve("present");
  presenceADeferred.resolve("absent");
  assert.equal(await presenceB.promise, true);
  assert.equal(await presenceA.promise, false);

  pickerBDeferred.resolve("opened");
  assert.deepEqual(await pickerB.promise, {
    status: "opened",
    url: "http://127.0.0.1:4402/picker-b",
  });

  // Deliver rounds after presence and picker have settled.
  sessionA.deliverRound({ sessionId: "session-a" });
  sessionB.deliverRound({ sessionId: "session-b" });
  assert.deepEqual(roundsA, []);
  assert.deepEqual(roundsB, [{ sessionId: "session-b" }]);

  // Finally settle context observations in reverse session order (B then A).
  const observationB = { totalWindow: 96_000, freeSpace: 48_000 };
  const observationA = { totalWindow: 40_000, freeSpace: 12_000 };
  contextBDeferred.resolve(observationB);
  assert.deepEqual(await contextBRead.promise, observationB);
  contextADeferred.resolve(observationA);
  assert.deepEqual(await contextARead.promise, observationA);

  assert.equal(contextARead.settlements(), 1);
  assert.equal(contextBRead.settlements(), 1);
  assert.equal(pickerB.settlements(), 1);
  assert.equal(presenceA.settlements(), 1);
  assert.equal(presenceB.settlements(), 1);

  disposeB();
  assert.equal(sessionB.stats().listenerCount, 0);
});

test("disposal isolation holds when a capability is unsupported", async (t) => {
  await t.test("unsupported presence on surviving session", async () => {
    const sessionA = makeFakeSession("session-a");
    const sessionB = makeFakeSession("session-b", {
      unsupportedCapabilities: {
        presence: { supported: false, reason: "presence unavailable" },
      },
    });

    const roundsA = [];
    const roundsB = [];
    const disposeA = sessionA.adapter.rounds.use((event) =>
      roundsA.push(event),
    );
    const disposeB = sessionB.adapter.rounds.use((event) =>
      roundsB.push(event),
    );

    const contextADeferred = sessionA.queueContext();
    const contextBDeferred = sessionB.queueContext();
    const pickerBDeferred = sessionB.queuePicker();
    const presenceADeferred = sessionA.queuePresence();

    const contextARead = createTrackedPromise(readContext(sessionA.adapter));
    const contextBRead = createTrackedPromise(readContext(sessionB.adapter));
    const pickerB = createTrackedPromise(
      openPickerWithOutcome(sessionB.adapter, "http://127.0.0.1:4403/picker-b"),
    );

    disposeA();
    sessionA.deliverRound({ sessionId: "session-a" });
    sessionB.deliverRound({ sessionId: "session-b" });

    assert.equal(await personIsPresent(sessionB.adapter), false);
    pickerBDeferred.resolve("link-shown");
    assert.deepEqual(await pickerB.promise, {
      status: "link-shown",
      url: "http://127.0.0.1:4403/picker-b",
    });

    const observationB = { totalWindow: 80_000, freeSpace: 55_000 };
    const observationA = { totalWindow: 50_000, freeSpace: 10_000 };
    contextBDeferred.resolve(observationB);
    contextADeferred.resolve(observationA);
    assert.deepEqual(await contextBRead.promise, observationB);
    assert.deepEqual(await contextARead.promise, observationA);

    const presenceA = createTrackedPromise(personIsPresent(sessionA.adapter));
    presenceADeferred.resolve("present");
    assert.equal(await presenceA.promise, true);

    assert.deepEqual(roundsA, []);
    assert.deepEqual(roundsB, [{ sessionId: "session-b" }]);
    assert.equal(sessionB.stats().presenceCalls, 0);
    assert.equal(contextARead.settlements(), 1);
    assert.equal(contextBRead.settlements(), 1);
    assert.equal(pickerB.settlements(), 1);
    assert.equal(presenceA.settlements(), 1);

    disposeB();
  });

  await t.test(
    "unsupported openPicker with reversed completion order",
    async () => {
      const sessionA = makeFakeSession("session-a");
      const sessionB = makeFakeSession("session-b", {
        unsupportedCapabilities: {
          openPicker: { supported: false, reason: "picker unavailable" },
        },
      });

      const roundsA = [];
      const roundsB = [];
      const disposeA = sessionA.adapter.rounds.use((event) =>
        roundsA.push(event),
      );
      const disposeB = sessionB.adapter.rounds.use((event) =>
        roundsB.push(event),
      );

      const contextADeferred = sessionA.queueContext();
      const contextBDeferred = sessionB.queueContext();
      const presenceADeferred = sessionA.queuePresence();
      const presenceBDeferred = sessionB.queuePresence();

      const contextARead = createTrackedPromise(readContext(sessionA.adapter));
      const contextBRead = createTrackedPromise(readContext(sessionB.adapter));
      const pickerB = createTrackedPromise(
        openPickerWithOutcome(
          sessionB.adapter,
          "http://127.0.0.1:4404/picker-b",
        ),
      );

      disposeA();

      const presenceB = createTrackedPromise(personIsPresent(sessionB.adapter));
      const presenceA = createTrackedPromise(personIsPresent(sessionA.adapter));

      // Reversed order: presence B -> picker outcome -> presence A -> context B -> context A.
      presenceBDeferred.resolve("present");
      assert.equal(await presenceB.promise, true);
      assert.deepEqual(await pickerB.promise, {
        status: "unsupported",
        reason: "picker unavailable",
      });
      presenceADeferred.resolve("absent");
      assert.equal(await presenceA.promise, false);

      sessionA.deliverRound({ sessionId: "session-a" });
      sessionB.deliverRound({ sessionId: "session-b" });
      assert.deepEqual(roundsA, []);
      assert.deepEqual(roundsB, [{ sessionId: "session-b" }]);

      const observationB = { totalWindow: 110_000, freeSpace: 70_000 };
      const observationA = { totalWindow: 32_000, freeSpace: 16_000 };
      contextBDeferred.resolve(observationB);
      assert.deepEqual(await contextBRead.promise, observationB);
      contextADeferred.resolve(observationA);
      assert.deepEqual(await contextARead.promise, observationA);

      assert.equal(sessionB.stats().pickerCalls, 0);
      assert.equal(contextARead.settlements(), 1);
      assert.equal(contextBRead.settlements(), 1);
      assert.equal(pickerB.settlements(), 1);
      assert.equal(presenceA.settlements(), 1);
      assert.equal(presenceB.settlements(), 1);

      disposeB();
    },
  );
});
