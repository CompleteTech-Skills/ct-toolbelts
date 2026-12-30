import assert from "node:assert/strict";
import test from "node:test";
import { createClaudeCodeAdapter } from "../packages/adapters/claude-code/src/adapter.ts";

function setup(sessionId = "session-alpha") {
  const openedUrls = [];
  const savedPins = [];
  const created = createClaudeCodeAdapter({
    sessionId,
    openPage: async (url) => {
      openedUrls.push(url);
      return "opened";
    },
    savePin: async (pin) => {
      savedPins.push({ ...pin });
    },
  });
  return {
    ...created,
    sessionId,
    openedUrls,
    savedPins,
  };
}

test("mutating a Stop event in one listener does not affect other listeners or later rounds", async () => {
  const { adapter, receiveHook, sessionId, openedUrls, savedPins } =
    setup("session-alpha");
  const seenEvents = [];
  const roundLog = [];

  const unsubMutator = adapter.rounds.use((event) => {
    seenEvents.push(event);
    event.sessionId = "session-evil";
    event.extra = "tampered";
  });
  const unsubLogger = adapter.rounds.use((event) => {
    seenEvents.push(event);
    roundLog.push({
      sessionId: event.sessionId,
      keys: Object.keys(event),
    });
  });

  receiveHook({ session_id: sessionId, hook_event_name: "Stop" });
  assert.equal(seenEvents.length, 2);
  assert.notEqual(seenEvents[0], seenEvents[1]);
  assert.deepEqual(roundLog, [
    { sessionId: "session-alpha", keys: ["sessionId"] },
  ]);

  // Later rounds continue to deliver fresh, untampered events.
  receiveHook({ session_id: sessionId, hook_event_name: "Stop" });
  assert.equal(seenEvents.length, 4);
  assert.notEqual(seenEvents[2], seenEvents[3]);
  assert.notEqual(seenEvents[1], seenEvents[3]);
  assert.deepEqual(roundLog, [
    { sessionId: "session-alpha", keys: ["sessionId"] },
    { sessionId: "session-alpha", keys: ["sessionId"] },
  ]);

  unsubMutator();
  unsubLogger();
  assert.deepEqual(openedUrls, []);
  assert.deepEqual(savedPins, []);
});

test("listener removal and addition during notification keep the subscription snapshot", async () => {
  const { adapter, receiveHook, sessionId, openedUrls, savedPins } =
    setup("session-snap");
  const roundLog = [];
  const laterOnlyLog = [];

  let unsubSelf = () => {};
  let unsubRemovedDuringNotify = () => {};
  let unsubAddedDuringNotify = () => {};

  const unsubFirst = adapter.rounds.use((event) => {
    roundLog.push({ listener: "first", sessionId: event.sessionId });
    event.sessionId = "session-redirected";
    unsubRemovedDuringNotify();
    unsubAddedDuringNotify = adapter.rounds.use((nextEvent) => {
      laterOnlyLog.push({ sessionId: nextEvent.sessionId });
    });
    unsubSelf();
  });
  unsubSelf = unsubFirst;

  unsubRemovedDuringNotify = adapter.rounds.use((event) => {
    roundLog.push({ listener: "snapshot-second", sessionId: event.sessionId });
  });

  receiveHook({ session_id: sessionId, hook_event_name: "Stop" });
  assert.deepEqual(roundLog, [
    { listener: "first", sessionId: "session-snap" },
    { listener: "snapshot-second", sessionId: "session-snap" },
  ]);
  assert.deepEqual(laterOnlyLog, []);

  // On the next round, removed listeners are gone and the added listener runs.
  receiveHook({ session_id: sessionId, hook_event_name: "Stop" });
  assert.deepEqual(roundLog, [
    { listener: "first", sessionId: "session-snap" },
    { listener: "snapshot-second", sessionId: "session-snap" },
  ]);
  assert.deepEqual(laterOnlyLog, [{ sessionId: "session-snap" }]);

  unsubAddedDuringNotify();
  assert.deepEqual(openedUrls, []);
  assert.deepEqual(savedPins, []);
});

test("different session IDs and unrelated hook names are ignored without side effects", async () => {
  const adapterA = setup("session-a");
  const adapterB = setup("session-b");
  const logA = [];
  const logB = [];

  const unsubA = adapterA.adapter.rounds.use((event) => {
    logA.push(event.sessionId);
    event.sessionId = "session-b";
  });
  const unsubB = adapterB.adapter.rounds.use((event) => {
    logB.push(event.sessionId);
  });

  const ignoredHooks = [
    { session_id: "session-b", hook_event_name: "Stop" },
    { session_id: "session-other", hook_event_name: "Stop" },
    { hook_event_name: "Stop" },
    { session_id: "session-a", hook_event_name: "SubagentStop" },
    { session_id: "session-a", hook_event_name: "PreToolUse" },
    { session_id: "session-a", hook_event_name: "PostToolUse" },
    { session_id: "session-a", hook_event_name: "Notification" },
    { session_id: "session-a" },
    { session_id: "session-a", hook_event_name: 123 },
  ];
  for (const hook of ignoredHooks) {
    adapterA.receiveHook(hook);
  }
  assert.deepEqual(logA, []);
  assert.deepEqual(logB, []);

  // Matching Stop on each adapter delivers only that adapter's own session ID.
  adapterA.receiveHook({ session_id: "session-a", hook_event_name: "Stop" });
  adapterB.receiveHook({ session_id: "session-b", hook_event_name: "Stop" });
  assert.deepEqual(logA, ["session-a"]);
  assert.deepEqual(logB, ["session-b"]);

  unsubA();
  unsubB();
  assert.deepEqual(adapterA.openedUrls, []);
  assert.deepEqual(adapterA.savedPins, []);
  assert.deepEqual(adapterB.openedUrls, []);
  assert.deepEqual(adapterB.savedPins, []);
});

test("synchronous throw and asynchronous rejection after mutation do not lose delivery", async () => {
  const { adapter, receiveHook, sessionId, openedUrls, savedPins } =
    setup("session-errors");
  const roundLog = [];
  const unhandled = [];
  const onUnhandled = (reason) => {
    unhandled.push(reason);
  };
  process.on("unhandledRejection", onUnhandled);

  try {
    const unsubSync = adapter.rounds.use((event) => {
      event.sessionId = "session-sync-bad";
      throw new Error("sync boom");
    });
    const unsubAsync = adapter.rounds.use(async (event) => {
      event.sessionId = "session-async-bad";
      await Promise.resolve();
      throw new Error("async boom");
    });
    const unsubLogger = adapter.rounds.use((event) => {
      roundLog.push({
        sessionId: event.sessionId,
        keys: Object.keys(event),
      });
    });

    receiveHook({ session_id: sessionId, hook_event_name: "Stop" });
    await new Promise((resolve) => setTimeout(resolve, 20));

    assert.deepEqual(roundLog, [
      { sessionId: "session-errors", keys: ["sessionId"] },
    ]);
    assert.deepEqual(unhandled, []);

    // Confirm delivery continues on a subsequent round.
    receiveHook({ session_id: sessionId, hook_event_name: "Stop" });
    await new Promise((resolve) => setTimeout(resolve, 20));

    assert.deepEqual(roundLog, [
      { sessionId: "session-errors", keys: ["sessionId"] },
      { sessionId: "session-errors", keys: ["sessionId"] },
    ]);
    assert.deepEqual(unhandled, []);

    unsubSync();
    unsubAsync();
    unsubLogger();
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }

  assert.deepEqual(openedUrls, []);
  assert.deepEqual(savedPins, []);
});
