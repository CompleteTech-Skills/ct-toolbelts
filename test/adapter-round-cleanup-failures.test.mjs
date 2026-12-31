import assert from "node:assert/strict";
import test from "node:test";
import { checkRoundDisposalContract } from "../packages/adapters/src/adapter-round-disposal-contract.ts";

function createInstrumentedAdapter({
  sessionId = "session-1",
  throwOnSubscribe = {},
  throwOnUnsubscribe = {},
  throwOnEndRound = {},
  skipRoundCalls = false,
  duplicateDelivery = false,
} = {}) {
  const liveListeners = new Set();
  const subscribeAttempts = [];
  const unsubscribeAttempts = [];
  const endRoundCalls = [];
  let subscribeCount = 0;
  let endRoundCount = 0;

  return {
    adapter: {
      rounds: {
        supported: true,
        use(onEnd) {
          subscribeCount++;
          const index = subscribeCount;
          subscribeAttempts.push(index);
          if (Object.hasOwn(throwOnSubscribe, index)) {
            throw throwOnSubscribe[index];
          }
          liveListeners.add(onEnd);
          return () => {
            unsubscribeAttempts.push(index);
            liveListeners.delete(onEnd);
            if (Object.hasOwn(throwOnUnsubscribe, index)) {
              throw throwOnUnsubscribe[index];
            }
          };
        },
      },
    },
    endRound() {
      endRoundCount++;
      const callNumber = endRoundCount;
      endRoundCalls.push(callNumber);
      if (Object.hasOwn(throwOnEndRound, callNumber)) {
        throw throwOnEndRound[callNumber];
      }
      if (skipRoundCalls) return;
      for (const listener of [...liveListeners]) {
        listener({ sessionId });
        if (duplicateDelivery && liveListeners.has(listener)) {
          listener({ sessionId });
        }
      }
    },
    liveCount: () => liveListeners.size,
    subscribeAttempts,
    unsubscribeAttempts,
    endRoundCalls,
  };
}

test("second subscription throwing cleans up retiring listener and distinguishes phase and listener", () => {
  const instrumented = createInstrumentedAdapter({
    throwOnSubscribe: { 2: new Error("continuing subscribe boom") },
  });

  const result = checkRoundDisposalContract({
    adapter: instrumented.adapter,
    endRound: instrumented.endRound,
    detailedDiagnostics: true,
  });

  assert.equal(result.supported, true);
  assert.deepEqual(result.problems, [
    "continuing subscription threw an error during subscribing: continuing subscribe boom",
  ]);
  assert.deepEqual(instrumented.subscribeAttempts, [1, 2]);
  assert.deepEqual(instrumented.unsubscribeAttempts, [1]);
  assert.deepEqual(instrumented.endRoundCalls, []);
  assert.equal(instrumented.liveCount(), 0);
});

test("second subscription throwing keeps default error string when detailedDiagnostics is omitted", () => {
  const instrumented = createInstrumentedAdapter({
    throwOnSubscribe: { 2: new Error("continuing subscribe boom") },
  });

  const result = checkRoundDisposalContract({
    adapter: instrumented.adapter,
    endRound: instrumented.endRound,
  });

  assert.equal(result.supported, true);
  assert.deepEqual(result.problems, ["rounds threw an error"]);
  assert.deepEqual(instrumented.unsubscribeAttempts, [1]);
  assert.equal(instrumented.liveCount(), 0);
});

test("second subscription failure is preserved alongside retiring cleanup error", () => {
  const instrumented = createInstrumentedAdapter({
    throwOnSubscribe: { 2: new Error("second register failed") },
    throwOnUnsubscribe: { 1: new Error("retiring dispose failed") },
  });

  const result = checkRoundDisposalContract({
    adapter: instrumented.adapter,
    endRound: instrumented.endRound,
    detailedDiagnostics: true,
  });

  assert.equal(result.supported, true);
  assert.equal(result.problems.length, 2);
  assert.equal(
    result.problems[0],
    "continuing subscription threw an error during subscribing: second register failed",
  );
  assert.equal(
    result.problems[1],
    "retiring unsubscribe threw an error during after-cleanup: retiring dispose failed",
  );
  assert.deepEqual(instrumented.unsubscribeAttempts, [1]);
  assert.equal(instrumented.liveCount(), 0);
});

test("replacement subscription throwing preserves initial failure and cleans up continuing listener", () => {
  const instrumented = createInstrumentedAdapter({
    throwOnSubscribe: { 3: new Error("replacement register failed") },
    throwOnUnsubscribe: { 2: new Error("continuing dispose failed") },
  });

  const result = checkRoundDisposalContract({
    adapter: instrumented.adapter,
    endRound: instrumented.endRound,
    detailedDiagnostics: true,
  });

  assert.equal(result.supported, true);
  assert.equal(result.problems.length, 2);
  assert.equal(
    result.problems[0],
    "replacement subscription threw an error during subscribing: replacement register failed",
  );
  assert.equal(
    result.problems[1],
    "continuing unsubscribe threw an error during after-cleanup: continuing dispose failed",
  );
  assert.deepEqual(instrumented.subscribeAttempts, [1, 2, 3]);
  assert.deepEqual(instrumented.unsubscribeAttempts, [1, 2]);
  assert.equal(instrumented.liveCount(), 0);
});

test("replacement subscription throwing still attempts cleanup for every live listener after a cleanup error", () => {
  const instrumented = createInstrumentedAdapter({
    skipRoundCalls: true,
    throwOnSubscribe: { 3: new Error("replacement exploded") },
    throwOnUnsubscribe: {
      1: new Error("retiring cleanup exploded"),
      2: new Error("continuing cleanup exploded"),
    },
  });

  const result = checkRoundDisposalContract({
    adapter: instrumented.adapter,
    endRound: instrumented.endRound,
    detailedDiagnostics: true,
  });

  assert.equal(result.supported, true);
  assert.ok(
    result.problems.includes(
      "replacement subscription threw an error during subscribing: replacement exploded",
    ),
  );
  assert.ok(
    result.problems.includes(
      "retiring unsubscribe threw an error during after-cleanup: retiring cleanup exploded",
    ),
  );
  assert.ok(
    result.problems.includes(
      "continuing unsubscribe threw an error during after-cleanup: continuing cleanup exploded",
    ),
  );
  assert.ok(
    result.problems.indexOf(
      "replacement subscription threw an error during subscribing: replacement exploded",
    ) <
      result.problems.indexOf(
        "retiring unsubscribe threw an error during after-cleanup: retiring cleanup exploded",
      ),
  );
  assert.deepEqual(instrumented.unsubscribeAttempts, [1, 2]);
  assert.equal(instrumented.liveCount(), 0);
});

test("failing endRound on round-1 reports phase and attempts cleanup for all live listeners despite cleanup errors", () => {
  const instrumented = createInstrumentedAdapter({
    throwOnEndRound: { 1: new Error("round 1 trigger failed") },
    throwOnUnsubscribe: {
      1: new Error("retiring fail"),
      2: new Error("continuing fail"),
    },
  });

  const result = checkRoundDisposalContract({
    adapter: instrumented.adapter,
    endRound: instrumented.endRound,
    detailedDiagnostics: true,
  });

  assert.equal(result.supported, true);
  assert.deepEqual(result.problems, [
    "endRound threw an error during round-1: round 1 trigger failed",
    "retiring unsubscribe threw an error during after-cleanup: retiring fail",
    "continuing unsubscribe threw an error during after-cleanup: continuing fail",
  ]);
  assert.deepEqual(instrumented.unsubscribeAttempts, [1, 2]);
  assert.equal(instrumented.liveCount(), 0);
});

test("failing endRound on round-2 reports phase and attempts cleanup for remaining live listeners despite cleanup errors", () => {
  const instrumented = createInstrumentedAdapter({
    throwOnEndRound: { 2: new Error("round 2 trigger failed") },
    throwOnUnsubscribe: {
      2: new Error("continuing fail"),
      3: new Error("replacement fail"),
    },
  });

  const result = checkRoundDisposalContract({
    adapter: instrumented.adapter,
    endRound: instrumented.endRound,
    detailedDiagnostics: true,
  });

  assert.equal(result.supported, true);
  assert.deepEqual(result.problems, [
    "endRound threw an error during round-2: round 2 trigger failed",
    "continuing unsubscribe threw an error during after-cleanup: continuing fail",
    "replacement unsubscribe threw an error during after-cleanup: replacement fail",
  ]);
  assert.deepEqual(instrumented.unsubscribeAttempts, [1, 2, 3]);
  assert.equal(instrumented.liveCount(), 0);
});

test("default mode preserves legacy error strings when endRound and unsubscribe throw", () => {
  const instrumented = createInstrumentedAdapter({
    throwOnEndRound: { 1: new Error("round 1 trigger failed") },
    throwOnUnsubscribe: {
      1: new Error("retiring fail"),
      2: new Error("continuing fail"),
    },
  });

  const result = checkRoundDisposalContract({
    adapter: instrumented.adapter,
    endRound: instrumented.endRound,
  });

  assert.equal(result.supported, true);
  assert.deepEqual(result.problems, [
    "rounds threw an error",
    "retiring unsubscribe threw an error",
    "continuing unsubscribe threw an error",
  ]);
  assert.deepEqual(instrumented.unsubscribeAttempts, [1, 2]);
  assert.equal(instrumented.liveCount(), 0);
});

test("retiring self-unsubscribe error and cleanup verification endRound error distinguish phases", () => {
  const instrumented = createInstrumentedAdapter({
    throwOnUnsubscribe: {
      1: new Error("self dispose failed"),
      2: new Error("continuing dispose failed"),
    },
    throwOnEndRound: { 3: new Error("post-cleanup trigger failed") },
  });

  const result = checkRoundDisposalContract({
    adapter: instrumented.adapter,
    endRound: instrumented.endRound,
    detailedDiagnostics: true,
  });

  assert.equal(result.supported, true);
  assert.deepEqual(result.problems, [
    "retiring unsubscribe threw an error during round-1: self dispose failed",
    "continuing unsubscribe threw an error during after-cleanup: continuing dispose failed",
    "endRound threw an error during after-cleanup: post-cleanup trigger failed",
  ]);
  assert.deepEqual(instrumented.unsubscribeAttempts, [1, 2, 3]);
  assert.equal(instrumented.liveCount(), 0);

  const defaultInstrumented = createInstrumentedAdapter({
    throwOnUnsubscribe: { 1: new Error("self dispose failed") },
    throwOnEndRound: { 3: new Error("post-cleanup trigger failed") },
  });
  const defaultResult = checkRoundDisposalContract({
    adapter: defaultInstrumented.adapter,
    endRound: defaultInstrumented.endRound,
  });

  assert.equal(defaultResult.supported, true);
  assert.deepEqual(defaultResult.problems, [
    "retiring unsubscribe threw an error",
    "rounds threw an error during cleanup verification",
  ]);
});

test("diagnostic formatting sanitizes control characters and handles non-Error throws", () => {
  const instrumented = createInstrumentedAdapter({
    throwOnSubscribe: { 2: new Error("bad\n\tmsg\u0000here") },
    throwOnUnsubscribe: {
      1: {
        toString() {
          throw new Error("cannot stringify");
        },
      },
    },
  });

  const result = checkRoundDisposalContract({
    adapter: instrumented.adapter,
    endRound: instrumented.endRound,
    detailedDiagnostics: true,
  });

  assert.equal(result.supported, true);
  assert.deepEqual(result.problems, [
    "continuing subscription threw an error during subscribing: bad msg here",
    "retiring unsubscribe threw an error during after-cleanup",
  ]);
  assert.equal(instrumented.liveCount(), 0);
});

test("unsupported path performs no subscribe or endRound work", () => {
  let endRoundCalled = false;
  const result = checkRoundDisposalContract({
    adapter: {
      rounds: {
        supported: false,
        reason: "round events are unsupported here",
      },
    },
    endRound() {
      endRoundCalled = true;
    },
    detailedDiagnostics: true,
  });

  assert.deepEqual(result, {
    supported: false,
    reason: "round events are unsupported here",
    problems: [],
  });
  assert.equal(endRoundCalled, false);
});

test("normal path still detects duplicate delivery and cleans up all listeners", () => {
  for (const detailedDiagnostics of [false, true]) {
    const instrumented = createInstrumentedAdapter({ duplicateDelivery: true });
    const result = checkRoundDisposalContract({
      adapter: instrumented.adapter,
      endRound: instrumented.endRound,
      detailedDiagnostics,
    });

    assert.equal(result.supported, true);
    assert.ok(
      result.problems.some((p) =>
        /continuing listener was not called exactly once on round-1 \(got 2\)/i.test(
          p,
        ),
      ),
    );
    assert.ok(
      result.problems.some((p) =>
        /replacement listener was not called exactly once on round-2 \(got 2\)/i.test(
          p,
        ),
      ),
    );
    assert.deepEqual(instrumented.unsubscribeAttempts, [1, 2, 3]);
    assert.equal(instrumented.liveCount(), 0);
  }
});
