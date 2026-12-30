import assert from "node:assert/strict";
import test from "node:test";
import { createCodexAdapter } from "../packages/adapters/codex/src/adapter.ts";
import { subscribeRoundEvents } from "../packages/adapters/src/round-event-subscription.ts";

function createRoundEmitter() {
  const listeners = new Set();
  return {
    subscribe(onEnd) {
      listeners.add(onEnd);
      return () => listeners.delete(onEnd);
    },
    emit(sessionId) {
      for (const listener of [...listeners]) listener({ sessionId });
    },
    listenerCount() {
      return listeners.size;
    },
  };
}

function createConsumerLog(sessionId) {
  const rounds = [];
  return {
    rounds,
    events: {
      async record(event) {
        const recorded = { ...event, round: rounds.length + 1 };
        rounds.push(recorded);
        return recorded;
      },
    },
  };
}

function createAdapter(emitter, threadId = "thread") {
  return createCodexAdapter({
    threadId,
    openPage: async () => "opened",
    savePin: async () => {},
    manualWindow: async () => 100,
    rounds: emitter.subscribe,
  }).adapter;
}

test("independent consumers can replace and dispose round listeners", async () => {
  const emitter = createRoundEmitter();
  const adapter = createAdapter(emitter);
  const alpha = createConsumerLog("alpha");
  const beta = createConsumerLog("beta");
  const subAlpha = subscribeRoundEvents({
    adapter,
    sessionId: "alpha",
    events: alpha.events,
  });
  const subBeta = subscribeRoundEvents({
    adapter,
    sessionId: "beta",
    events: beta.events,
  });

  assert.equal(subAlpha.subscribed, true);
  assert.equal(subBeta.subscribed, true);
  assert.equal(emitter.listenerCount(), 2);

  emitter.emit("alpha");
  emitter.emit("beta");
  await subAlpha.dispose();
  assert.equal(emitter.listenerCount(), 1);

  const replacement = createConsumerLog("alpha");
  const subReplacement = subscribeRoundEvents({
    adapter,
    sessionId: "alpha",
    events: replacement.events,
  });
  emitter.emit("alpha");
  emitter.emit("beta");
  emitter.emit("other");
  emitter.emit("alpha");
  emitter.emit("beta");
  assert.equal(emitter.listenerCount(), 2);
  await subReplacement.dispose();
  await subBeta.dispose();

  assert.deepEqual(
    alpha.rounds.map(({ round }) => round),
    [1],
  );
  assert.deepEqual(
    replacement.rounds.map(({ round }) => round),
    [1, 2],
  );
  assert.deepEqual(
    beta.rounds.map(({ round }) => round),
    [1, 2, 3],
  );
  assert.equal(emitter.listenerCount(), 0);
});

test("separate adapter instances keep matching round numbers independent", async () => {
  const firstEmitter = createRoundEmitter();
  const secondEmitter = createRoundEmitter();
  const first = createConsumerLog("same-thread");
  const second = createConsumerLog("same-thread");
  const firstSub = subscribeRoundEvents({
    adapter: createAdapter(firstEmitter, "same-thread"),
    sessionId: "same-thread",
    events: first.events,
  });
  const secondSub = subscribeRoundEvents({
    adapter: createAdapter(secondEmitter, "same-thread"),
    sessionId: "same-thread",
    events: second.events,
  });

  firstEmitter.emit("same-thread");
  secondEmitter.emit("same-thread");
  firstEmitter.emit("same-thread");
  secondEmitter.emit("same-thread");
  await firstSub.dispose();
  await secondSub.dispose();

  assert.deepEqual(
    first.rounds.map(({ round }) => round),
    [1, 2],
  );
  assert.deepEqual(
    second.rounds.map(({ round }) => round),
    [1, 2],
  );
  assert.equal(firstEmitter.listenerCount(), 0);
  assert.equal(secondEmitter.listenerCount(), 0);
});

test("unsupported round capability creates a detached subscription", async () => {
  const emitter = createRoundEmitter();
  const adapter = createCodexAdapter({
    threadId: "unsupported-thread",
    openPage: async () => "opened",
    savePin: async () => {},
    manualWindow: async () => 100,
  }).adapter;
  const consumer = createConsumerLog("unsupported-thread");
  const subscription = subscribeRoundEvents({
    adapter,
    sessionId: "unsupported-thread",
    events: consumer.events,
  });

  assert.equal(subscription.subscribed, false);
  assert.match(subscription.reason, /round events are not available/i);
  await subscription.dispose();
  emitter.emit("unsupported-thread");
  assert.deepEqual(consumer.rounds, []);
  assert.equal(emitter.listenerCount(), 0);
});
