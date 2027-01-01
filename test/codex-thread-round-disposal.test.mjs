import assert from "node:assert/strict";
import test from "node:test";
import { createCodexAdapter } from "../packages/adapters/codex/src/adapter.ts";
import {
  personIsPresent,
  readContext,
} from "../packages/adapters/src/adapter-contract.ts";
import { subscribeRoundEvents } from "../packages/adapters/src/round-event-subscription.ts";

function deferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function roundFeed() {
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

function consumer() {
  const rounds = [];
  return {
    rounds,
    events: {
      async record(event) {
        rounds.push(event.type);
        return { ...event };
      },
    },
  };
}

function makeAdapter({ threadId, feed, manualWindow, presence }) {
  return createCodexAdapter({
    threadId,
    openPage: async () => "opened",
    savePin: async () => {},
    manualWindow: async () => manualWindow,
    ...(feed ? { rounds: feed.subscribe } : {}),
    ...(presence ? { presence } : {}),
  });
}

function usage(threadId, totalTokens) {
  return {
    kind: "sampling",
    session: threadId,
    thread: threadId,
    usage: { total_tokens: totalTokens },
  };
}

test("Codex round subscriptions and state stay isolated across thread adapter replacement", async () => {
  const retiredFeed = roundFeed();
  const otherFeed = roundFeed();
  const replacementFeed = roundFeed();
  const retiredPresence = deferred();
  const retired = makeAdapter({
    threadId: "thread-a",
    feed: retiredFeed,
    manualWindow: 400,
    presence: () => retiredPresence.promise,
  });
  const other = makeAdapter({
    threadId: "thread-b",
    feed: otherFeed,
    manualWindow: 900,
    presence: async () => "absent",
  });
  const retiredLog = consumer();
  const otherLog = consumer();
  const retiredSub = subscribeRoundEvents({
    adapter: retired.adapter,
    sessionId: "thread-a",
    events: retiredLog.events,
  });
  const otherSub = subscribeRoundEvents({
    adapter: other.adapter,
    sessionId: "thread-b",
    events: otherLog.events,
  });

  retired.receiveUsage(usage("thread-a", 125));
  other.receiveUsage(usage("thread-b", 275));
  assert.deepEqual(await readContext(retired.adapter), {
    totalWindow: 400,
    freeSpace: 275,
  });
  assert.deepEqual(await readContext(other.adapter), {
    totalWindow: 900,
    freeSpace: 625,
  });

  const pendingRetiredPresence = personIsPresent(retired.adapter);
  retiredFeed.emit("thread-a");
  retiredFeed.emit("thread-b");
  otherFeed.emit("thread-a");
  otherFeed.emit("thread-b");
  await retiredSub.dispose();

  assert.equal(retiredFeed.listenerCount(), 0);
  assert.equal(otherFeed.listenerCount(), 1);
  assert.deepEqual(retiredLog.rounds, ["round-end"]);
  assert.deepEqual(otherLog.rounds, ["round-end"]);

  const replacement = makeAdapter({
    threadId: "thread-a",
    feed: replacementFeed,
    manualWindow: 777,
    presence: async () => "absent",
  });
  const replacementLog = consumer();
  const replacementSub = subscribeRoundEvents({
    adapter: replacement.adapter,
    sessionId: "thread-a",
    events: replacementLog.events,
  });

  // The replacement has its own context fallback and no usage from the retired adapter.
  assert.deepEqual(await readContext(replacement.adapter), {
    totalWindow: 777,
    freeSpace: null,
  });
  assert.deepEqual(await readContext(other.adapter), {
    totalWindow: 900,
    freeSpace: 625,
  });
  assert.equal(await personIsPresent(replacement.adapter), false);
  assert.equal(await personIsPresent(other.adapter), false);

  replacementFeed.emit("thread-a");
  otherFeed.emit("thread-a");
  otherFeed.emit("thread-b");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(replacementLog.rounds, ["round-end"]);
  assert.deepEqual(otherLog.rounds, ["round-end", "round-end"]);
  assert.equal(replacementFeed.listenerCount(), 1);
  assert.equal(otherFeed.listenerCount(), 1);

  retiredPresence.resolve("present");
  assert.equal(await pendingRetiredPresence, true);
  assert.equal(await personIsPresent(replacement.adapter), false);

  await replacementSub.dispose();
  await otherSub.dispose();
  assert.equal(replacementFeed.listenerCount(), 0);
  assert.equal(otherFeed.listenerCount(), 0);
});

test("Codex thread without a round feed stays detached while other round feeds emit", async () => {
  const feed = roundFeed();
  const withRounds = makeAdapter({
    threadId: "thread-active",
    feed,
    manualWindow: 500,
  });
  const withoutRounds = makeAdapter({
    threadId: "thread-no-feed",
    manualWindow: 300,
  });
  const activeLog = consumer();
  const detachedLog = consumer();
  const activeSub = subscribeRoundEvents({
    adapter: withRounds.adapter,
    sessionId: "thread-active",
    events: activeLog.events,
  });
  const detachedSub = subscribeRoundEvents({
    adapter: withoutRounds.adapter,
    sessionId: "thread-no-feed",
    events: detachedLog.events,
  });

  assert.equal(activeSub.subscribed, true);
  assert.equal(detachedSub.subscribed, false);
  assert.match(detachedSub.reason, /round events are not available/i);
  feed.emit("thread-no-feed");
  feed.emit("thread-active");
  await detachedSub.dispose();
  feed.emit("thread-active");
  await activeSub.dispose();

  assert.deepEqual(activeLog.rounds, ["round-end", "round-end"]);
  assert.deepEqual(detachedLog.rounds, []);
  assert.equal(feed.listenerCount(), 0);
  assert.deepEqual(await readContext(withoutRounds.adapter), {
    totalWindow: 300,
    freeSpace: null,
  });
});
