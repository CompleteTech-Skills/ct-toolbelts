import test from "node:test";
import assert from "node:assert/strict";
import { openStarCommandState } from "../packages/core/src/star-command-state.ts";
import {
  newStarState,
  readStarState,
  writeStarState,
} from "../packages/core/src/star-message.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { startReminderIdleDelivery } from "../packages/picker/src/reminder-idle-delivery.ts";

const baseMessage = {
  id: "msg-1",
  text: "If Tool Belts helped, you can star the repo on GitHub.",
  repo: "CompleteTech-Skills/ct-toolbelts",
};

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function flushTurns(count = 4) {
  let chain = Promise.resolve();
  for (let i = 0; i < count; i += 1) {
    chain = chain.then(() => new Promise((resolve) => setImmediate(resolve)));
  }
  return chain;
}

function createSharedOptOutStore(initialState = newStarState) {
  let text = writeStarState(initialState);
  let tail = Promise.resolve();
  let failWrite = null;
  let writes = 0;
  let reads = 0;

  const file = {
    async read() {
      reads += 1;
      return text;
    },
    async replace(next) {
      if (failWrite) {
        const error = failWrite;
        failWrite = null;
        throw error;
      }
      text = next;
      writes += 1;
    },
    async withLock(action) {
      const previous = tail;
      let release;
      tail = new Promise((done) => {
        release = done;
      });
      await previous;
      try {
        return await action();
      } finally {
        release();
      }
    },
  };

  return {
    file,
    get state() {
      return readStarState(text);
    },
    get writes() {
      return writes;
    },
    get reads() {
      return reads;
    },
    failNextWrite(error) {
      failWrite = error;
    },
  };
}

function createFakeAdapter(options = {}) {
  const listeners = new Set();
  const onPresence = options.onPresence ?? (async () => "present");
  let unsubscribedCount = 0;
  let presenceCalls = 0;
  let openPickerCalls = 0;

  const adapter = {
    agent: options.agent ?? "codex",
    openPicker: {
      supported: true,
      async use() {
        openPickerCalls += 1;
        return "opened";
      },
    },
    contextSize: {
      supported: false,
      reason: "unused",
    },
    rounds: {
      supported: true,
      use(listener) {
        listeners.add(listener);
        return () => {
          unsubscribedCount += 1;
          listeners.delete(listener);
        };
      },
    },
    pinning: {
      supported: false,
      reason: "unused",
    },
    reload: {
      supported: false,
      reason: "unused",
    },
    presence: {
      supported: true,
      use() {
        presenceCalls += 1;
        return onPresence(presenceCalls);
      },
    },
  };

  return {
    adapter,
    emitRound(sessionId) {
      for (const listener of [...listeners]) {
        listener({ sessionId });
      }
    },
    get listenerCount() {
      return listeners.size;
    },
    get unsubscribedCount() {
      return unsubscribedCount;
    },
    get presenceCalls() {
      return presenceCalls;
    },
    get openPickerCalls() {
      return openPickerCalls;
    },
  };
}

function createWindowHarness({
  store,
  sessionId,
  getMessage,
  isAgentWorking,
  agent,
}) {
  const fake = createFakeAdapter({ agent });
  const command = openStarCommandState(store.file);
  const shown = [];
  const notNowCalls = [];
  const neverCalls = [];
  const errors = [];

  const delivery = startReminderIdleDelivery({
    adapter: fake.adapter,
    sessionId,
    getMessage,
    isTurnedOff: async () => (await command.read()).dontAskAgain,
    isAgentWorking,
    show: (view, message) => {
      shown.push({ view, message, html: renderNodes(view.body) });
    },
    onNotNow: (message) => {
      notNowCalls.push(message.id);
    },
    onNever: async (message) => {
      await command.setDontAskAgain();
      neverCalls.push(message.id);
    },
    onError: (error) => {
      errors.push(error);
    },
  });

  return {
    fake,
    command,
    delivery,
    shown,
    notNowCalls,
    neverCalls,
    errors,
  };
}

test("Don't ask again in one view suppresses a delayed lookup and later rounds in both views", async () => {
  const initialState = { ...newStarState, uses: 9, thanked: true };
  const store = createSharedOptOutStore(initialState);

  const delayedLookup = deferred();
  let windowAMessageCalls = 0;
  let windowBMessage = { ...baseMessage, id: "msg-b-1" };

  const windowA = createWindowHarness({
    store,
    sessionId: "session-a",
    getMessage: () => {
      windowAMessageCalls += 1;
      if (windowAMessageCalls === 1) {
        return delayedLookup.promise;
      }
      return { ...baseMessage, id: `msg-a-${windowAMessageCalls}` };
    },
  });

  const windowB = createWindowHarness({
    store,
    sessionId: "session-b",
    getMessage: () => windowBMessage,
  });

  assert.equal(windowA.delivery.subscribed, true);
  assert.equal(windowB.delivery.subscribed, true);
  assert.equal(windowA.fake.listenerCount, 1);
  assert.equal(windowB.fake.listenerCount, 1);

  // Start window A's round so its message lookup stays open.
  windowA.fake.emitRound("session-a");
  await flushTurns();
  assert.equal(windowAMessageCalls, 1);
  assert.equal(windowA.shown.length, 0);

  // Window B completes a round and shows its reminder view.
  windowB.fake.emitRound("session-b");
  await flushTurns();
  assert.equal(windowB.shown.length, 1);
  assert.equal(windowB.shown[0].view.title, "Star on GitHub");
  assert.match(
    windowB.shown[0].html,
    /href="https:\/\/github\.com\/CompleteTech-Skills\/ct-toolbelts"/,
  );
  assert.match(windowB.shown[0].html, /Not now/);
  assert.match(windowB.shown[0].html, /Don&#39;t ask again/);
  assert.equal(windowB.fake.openPickerCalls, 0);

  // Mismatched or invalid answers in window B have no side effects.
  assert.equal(
    await windowB.delivery.handleAnswer({
      message: ["other-id"],
      answer: ["never"],
    }),
    null,
  );
  assert.equal(
    await windowB.delivery.handleAnswer({
      message: ["msg-b-1"],
      answer: ["star"],
    }),
    null,
  );
  assert.equal(store.state.dontAskAgain, false);
  assert.equal(store.writes, 0);
  assert.deepEqual(windowB.neverCalls, []);
  assert.deepEqual(windowB.notNowCalls, []);

  // Record "Don't ask again" in window B while window A's lookup is still open.
  const answer = await windowB.delivery.handleAnswer({
    message: ["msg-b-1"],
    answer: ["never"],
  });
  assert.equal(answer, "never");
  assert.deepEqual(windowB.neverCalls, ["msg-b-1"]);
  assert.equal(store.state.dontAskAgain, true);
  assert.equal(store.state.uses, 9);
  assert.equal(store.state.thanked, true);
  assert.equal(store.writes, 1);

  // Now complete window A's delayed lookup; it must see the saved opt-out and stay quiet.
  delayedLookup.resolve({ ...baseMessage, id: "msg-a-1" });
  await flushTurns();
  assert.equal(windowA.shown.length, 0);
  assert.equal(windowA.fake.openPickerCalls, 0);

  // Signal another round in both views with fresh message ids; no reminder may appear.
  windowBMessage = { ...baseMessage, id: "msg-b-2" };
  windowA.fake.emitRound("session-a");
  windowB.fake.emitRound("session-b");
  await flushTurns();
  assert.equal(windowA.shown.length, 0);
  assert.equal(windowB.shown.length, 1);
  assert.deepEqual(windowA.errors, []);
  assert.deepEqual(windowB.errors, []);
  assert.equal(store.writes, 1);

  await windowA.delivery.dispose();
  await windowB.delivery.dispose();
  assert.equal(windowA.fake.listenerCount, 0);
  assert.equal(windowB.fake.listenerCount, 0);
  assert.equal(windowA.fake.unsubscribedCount, 1);
  assert.equal(windowB.fake.unsubscribedCount, 1);
});

test("an unrelated session's work state stays independent of opt-out and other windows", async () => {
  const store = createSharedOptOutStore({ ...newStarState, uses: 4 });
  let unrelatedWorking = true;
  let unrelatedMessageCalls = 0;

  const windowA = createWindowHarness({
    store,
    sessionId: "session-a",
    getMessage: () => ({ ...baseMessage, id: "msg-a-1" }),
  });
  const windowB = createWindowHarness({
    store,
    sessionId: "session-b",
    getMessage: () => ({ ...baseMessage, id: "msg-b-1" }),
  });
  const unrelated = createWindowHarness({
    store,
    sessionId: "session-unrelated",
    isAgentWorking: () => unrelatedWorking,
    getMessage: () => {
      unrelatedMessageCalls += 1;
      return { ...baseMessage, id: "msg-u-1" };
    },
  });

  // Work starting in window A does not block window B.
  windowA.delivery.markWorkStarted();
  windowA.fake.emitRound("session-unrelated");
  windowB.fake.emitRound("session-b");
  await flushTurns();

  assert.equal(windowA.shown.length, 0);
  assert.equal(windowB.shown.length, 1);

  // Unrelated session is still working, so its round end produces no lookup or view.
  unrelated.fake.emitRound("session-unrelated");
  await flushTurns();
  assert.equal(unrelatedMessageCalls, 0);
  assert.equal(unrelated.shown.length, 0);

  // Saving opt-out in window B does not alter the unrelated session's work guard.
  assert.equal(
    await windowB.delivery.handleAnswer({
      message: ["msg-b-1"],
      answer: ["never"],
    }),
    "never",
  );
  assert.equal(store.state.dontAskAgain, true);
  assert.equal(unrelatedWorking, true);

  unrelated.fake.emitRound("session-unrelated");
  await flushTurns();
  assert.equal(unrelatedMessageCalls, 0);
  assert.equal(unrelated.shown.length, 0);

  // Even when the unrelated session later becomes idle, shared opt-out keeps it quiet.
  unrelatedWorking = false;
  unrelated.fake.emitRound("session-unrelated");
  await flushTurns();
  assert.equal(unrelatedMessageCalls, 1);
  assert.equal(unrelated.shown.length, 0);
  assert.deepEqual(unrelated.errors, []);

  await windowA.delivery.dispose();
  await windowB.delivery.dispose();
  await unrelated.delivery.dispose();
});

test("a failed opt-out write is never reported as saved and leaves future reminders possible until retry succeeds", async () => {
  const store = createSharedOptOutStore({ ...newStarState, uses: 6 });
  let windowAMessage = { ...baseMessage, id: "msg-a-1" };
  let windowBMessage = { ...baseMessage, id: "msg-b-1" };

  const windowA = createWindowHarness({
    store,
    sessionId: "session-a",
    getMessage: () => windowAMessage,
  });
  const windowB = createWindowHarness({
    store,
    sessionId: "session-b",
    getMessage: () => windowBMessage,
  });

  windowB.fake.emitRound("session-b");
  await flushTurns();
  assert.equal(windowB.shown.length, 1);

  // Fail the next write while saving "Don't ask again" in window B.
  store.failNextWrite(new Error("disk full"));
  await assert.rejects(
    windowB.delivery.handleAnswer({
      message: ["msg-b-1"],
      answer: ["never"],
    }),
    /disk full/,
  );

  // Nothing was recorded as saved in callbacks or storage.
  assert.deepEqual(windowB.neverCalls, []);
  assert.equal(store.state.dontAskAgain, false);
  assert.equal(store.state.uses, 6);
  assert.equal(store.writes, 0);

  // Window A still sees opt-out as false and can show its reminder.
  windowA.fake.emitRound("session-a");
  await flushTurns();
  assert.equal(windowA.shown.length, 1);
  assert.equal(windowA.shown[0].message.id, "msg-a-1");

  // Retry from window A succeeds and suppresses later rounds in both views.
  assert.equal(
    await windowA.delivery.handleAnswer({
      message: ["msg-a-1"],
      answer: ["never"],
    }),
    "never",
  );
  assert.deepEqual(windowA.neverCalls, ["msg-a-1"]);
  assert.equal(store.state.dontAskAgain, true);
  assert.equal(store.writes, 1);

  windowAMessage = { ...baseMessage, id: "msg-a-2" };
  windowBMessage = { ...baseMessage, id: "msg-b-2" };
  windowA.fake.emitRound("session-a");
  windowB.fake.emitRound("session-b");
  await flushTurns();
  assert.equal(windowA.shown.length, 1);
  assert.equal(windowB.shown.length, 1);

  await windowA.delivery.dispose();
  await windowB.delivery.dispose();
});

test("Not now leaves delayed lookup and future rounds able to show reminders in both views", async () => {
  const store = createSharedOptOutStore({ ...newStarState, uses: 4 });
  const delayedLookup = deferred();
  let windowAMessageCalls = 0;
  let windowBMessage = { ...baseMessage, id: "msg-b-1" };

  const windowA = createWindowHarness({
    store,
    sessionId: "session-a",
    getMessage: () => {
      windowAMessageCalls += 1;
      if (windowAMessageCalls === 1) {
        return delayedLookup.promise;
      }
      return { ...baseMessage, id: `msg-a-${windowAMessageCalls}` };
    },
  });
  const windowB = createWindowHarness({
    store,
    sessionId: "session-b",
    getMessage: () => windowBMessage,
  });

  // Hold window A's message lookup open while window B answers "Not now".
  windowA.fake.emitRound("session-a");
  await flushTurns();
  assert.equal(windowAMessageCalls, 1);
  assert.equal(windowA.shown.length, 0);

  windowB.fake.emitRound("session-b");
  await flushTurns();
  assert.equal(windowB.shown.length, 1);

  assert.equal(
    await windowB.delivery.handleAnswer({
      message: ["msg-b-1"],
      answer: ["not-now"],
    }),
    "not-now",
  );
  assert.deepEqual(windowB.notNowCalls, ["msg-b-1"]);
  assert.deepEqual(windowB.neverCalls, []);
  assert.equal(store.state.dontAskAgain, false);
  assert.equal(store.writes, 0);

  // Completing window A's delayed lookup still shows the reminder.
  delayedLookup.resolve({ ...baseMessage, id: "msg-a-1" });
  await flushTurns();
  assert.equal(windowA.shown.length, 1);
  assert.equal(windowA.shown[0].message.id, "msg-a-1");

  // Later rounds in both views remain eligible to show new reminders.
  windowBMessage = { ...baseMessage, id: "msg-b-2" };
  windowA.fake.emitRound("session-a");
  windowB.fake.emitRound("session-b");
  await flushTurns();
  assert.equal(windowA.shown.length, 2);
  assert.equal(windowA.shown[1].message.id, "msg-a-2");
  assert.equal(windowB.shown.length, 2);
  assert.equal(windowB.shown[1].message.id, "msg-b-2");
  assert.equal(store.state.dontAskAgain, false);
  assert.equal(store.writes, 0);
  assert.deepEqual(windowA.errors, []);
  assert.deepEqual(windowB.errors, []);

  await windowA.delivery.dispose();
  await windowB.delivery.dispose();
});
