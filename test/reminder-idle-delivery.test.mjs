import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { startReminderIdleDelivery } from "../packages/picker/src/reminder-idle-delivery.ts";

const sampleMessage = {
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

function flushMicrotasks() {
  return new Promise((resolve) => setImmediate(resolve));
}

function createFakeAdapter(options = {}) {
  const listeners = new Set();
  let unsubscribedCount = 0;
  let presenceCalls = 0;
  let openPickerCalls = 0;
  const roundsSupported = options.roundsSupported ?? true;
  const presenceSupported = options.presenceSupported ?? true;
  const onPresence = options.onPresence ?? (async () => "present");

  const adapter = {
    agent: "codex",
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
    rounds: roundsSupported
      ? {
          supported: true,
          use(listener) {
            listeners.add(listener);
            return () => {
              unsubscribedCount += 1;
              listeners.delete(listener);
            };
          },
        }
      : {
          supported: false,
          reason: "no-round-hook",
        },
    pinning: {
      supported: false,
      reason: "unused",
    },
    reload: {
      supported: false,
      reason: "unused",
    },
    presence: presenceSupported
      ? {
          supported: true,
          use() {
            presenceCalls += 1;
            return onPresence(presenceCalls);
          },
        }
      : {
          supported: false,
          reason: "no-presence-hook",
        },
  };

  return {
    adapter,
    emitRound(sessionId = "session-1") {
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

test("shows reminder once after round end when present and not opted out", async () => {
  const fake = createFakeAdapter();
  const shown = [];
  const notNowCalls = [];
  const neverCalls = [];

  const delivery = startReminderIdleDelivery({
    adapter: fake.adapter,
    sessionId: "session-1",
    getMessage: () => sampleMessage,
    isTurnedOff: () => false,
    show: (view, message) => {
      shown.push({ view, message });
    },
    onNotNow: (message) => {
      notNowCalls.push(message);
    },
    onNever: (message) => {
      neverCalls.push(message);
    },
  });

  assert.equal(delivery.subscribed, true);
  assert.equal(fake.listenerCount, 1);

  // Event for another session is ignored.
  fake.emitRound("other-session");
  await flushMicrotasks();
  assert.equal(shown.length, 0);
  assert.equal(fake.presenceCalls, 0);

  // First round end for this session shows the reminder view.
  fake.emitRound("session-1");
  await flushMicrotasks();
  assert.equal(shown.length, 1);
  assert.equal(shown[0].message.id, sampleMessage.id);
  assert.equal(shown[0].view.title, "Star on GitHub");
  const html = renderNodes(shown[0].view.body);
  assert.match(html, /Star CompleteTech-Skills\/ct-toolbelts on GitHub/);
  assert.match(
    html,
    /aria-label="Star CompleteTech-Skills\/ct-toolbelts on GitHub \(opens in a new tab\)"/,
  );
  assert.match(html, /Not now/);
  assert.match(html, /Don&#39;t ask again/);
  assert.equal(fake.openPickerCalls, 0);

  // Repeating the same message id on a later round does not display twice.
  fake.emitRound("session-1");
  await flushMicrotasks();
  assert.equal(shown.length, 1);
  assert.equal(notNowCalls.length, 0);
  assert.equal(neverCalls.length, 0);

  await delivery.dispose();
  assert.equal(fake.listenerCount, 0);
  assert.equal(fake.unsubscribedCount, 1);
});

test("checks delayed presence result and skips rendering if work resumed", async () => {
  const pendingPresence = deferred();
  const fake = createFakeAdapter({
    onPresence: () => pendingPresence.promise,
  });
  const shown = [];

  const delivery = startReminderIdleDelivery({
    adapter: fake.adapter,
    sessionId: "session-1",
    getMessage: () => sampleMessage,
    isTurnedOff: () => false,
    show: (view, message) => shown.push({ view, message }),
    onNotNow: () => {},
    onNever: () => {},
  });

  fake.emitRound("session-1");
  await flushMicrotasks();
  assert.equal(fake.presenceCalls, 1);
  assert.equal(shown.length, 0);

  // Work resumes before presence resolves.
  delivery.markWorkStarted();
  pendingPresence.resolve("present");
  await flushMicrotasks();
  assert.equal(shown.length, 0);

  await delivery.dispose();
});

test("checks external isAgentWorking guard after async presence check", async () => {
  const pendingPresence = deferred();
  let working = false;
  const fake = createFakeAdapter({
    onPresence: () => pendingPresence.promise,
  });
  const shown = [];

  const delivery = startReminderIdleDelivery({
    adapter: fake.adapter,
    sessionId: "session-1",
    getMessage: () => sampleMessage,
    isTurnedOff: () => false,
    isAgentWorking: () => working,
    show: (view, message) => shown.push({ view, message }),
    onNotNow: () => {},
    onNever: () => {},
  });

  fake.emitRound("session-1");
  await flushMicrotasks();
  working = true;
  pendingPresence.resolve("present");
  await flushMicrotasks();
  assert.equal(shown.length, 0);

  await delivery.dispose();
});

test("does not show when presence is unknown, absent, unsupported, or throws", async () => {
  for (const scenario of [
    { presenceSupported: false },
    { onPresence: async () => "unknown" },
    { onPresence: async () => "absent" },
    {
      onPresence: async () => {
        throw new Error("presence boom");
      },
    },
  ]) {
    const fake = createFakeAdapter(scenario);
    const shown = [];
    const delivery = startReminderIdleDelivery({
      adapter: fake.adapter,
      sessionId: "session-1",
      getMessage: () => sampleMessage,
      isTurnedOff: () => false,
      show: (view, message) => shown.push({ view, message }),
      onNotNow: () => {},
      onNever: () => {},
    });

    fake.emitRound("session-1");
    await flushMicrotasks();
    assert.equal(shown.length, 0);
    await delivery.dispose();
  }
});

test("does not show when turned off or when opt-out flips during presence check", async () => {
  let turnedOff = true;
  const fake = createFakeAdapter();
  const shown = [];

  const delivery = startReminderIdleDelivery({
    adapter: fake.adapter,
    sessionId: "session-1",
    getMessage: () => sampleMessage,
    isTurnedOff: () => turnedOff,
    show: (view, message) => shown.push({ view, message }),
    onNotNow: () => {},
    onNever: () => {},
  });

  fake.emitRound("session-1");
  await flushMicrotasks();
  assert.equal(shown.length, 0);
  await delivery.dispose();

  // Opt-out turns on while presence is pending.
  const pendingPresence = deferred();
  turnedOff = false;
  const fake2 = createFakeAdapter({
    onPresence: () => pendingPresence.promise,
  });
  const delivery2 = startReminderIdleDelivery({
    adapter: fake2.adapter,
    sessionId: "session-1",
    getMessage: () => sampleMessage,
    isTurnedOff: () => turnedOff,
    show: (view, message) => shown.push({ view, message }),
    onNotNow: () => {},
    onNever: () => {},
  });

  fake2.emitRound("session-1");
  await flushMicrotasks();
  turnedOff = true;
  pendingPresence.resolve("present");
  await flushMicrotasks();
  assert.equal(shown.length, 0);
  await delivery2.dispose();
});

test("handles a second round with no new reminder", async () => {
  const fake = createFakeAdapter();
  const shown = [];
  const queue = [sampleMessage, null];

  const delivery = startReminderIdleDelivery({
    adapter: fake.adapter,
    sessionId: "session-1",
    getMessage: () => queue.shift() ?? null,
    isTurnedOff: () => false,
    show: (view, message) => shown.push({ view, message }),
    onNotNow: () => {},
    onNever: () => {},
  });

  fake.emitRound("session-1");
  await flushMicrotasks();
  assert.equal(shown.length, 1);

  fake.emitRound("session-1");
  await flushMicrotasks();
  assert.equal(shown.length, 1);

  await delivery.dispose();
});

test("routes Not now and Don't ask again to separate injected callbacks once", async () => {
  const fake = createFakeAdapter();
  const notNowCalls = [];
  const neverCalls = [];
  let turnedOff = false;
  let current = sampleMessage;

  const delivery = startReminderIdleDelivery({
    adapter: fake.adapter,
    sessionId: "session-1",
    getMessage: () => current,
    isTurnedOff: () => turnedOff,
    show: () => {},
    onNotNow: (message) => {
      notNowCalls.push(message.id);
    },
    onNever: (message) => {
      neverCalls.push(message.id);
      turnedOff = true;
    },
  });

  fake.emitRound("session-1");
  await flushMicrotasks();

  // Wrong message id or invalid answer has no side effects.
  assert.equal(
    await delivery.handleAnswer({ message: ["other"], answer: ["not-now"] }),
    null,
  );
  assert.equal(
    await delivery.handleAnswer({ message: ["msg-1"], answer: ["star"] }),
    null,
  );
  assert.equal(notNowCalls.length, 0);
  assert.equal(neverCalls.length, 0);

  // Not now triggers only onNotNow, and duplicate submit is ignored.
  assert.equal(
    await delivery.handleAnswer({ message: ["msg-1"], answer: ["not-now"] }),
    "not-now",
  );
  assert.equal(
    await delivery.handleAnswer({ message: ["msg-1"], answer: ["not-now"] }),
    null,
  );
  assert.deepEqual(notNowCalls, ["msg-1"]);
  assert.deepEqual(neverCalls, []);

  // Second distinct message answered with Don't ask again.
  current = { ...sampleMessage, id: "msg-2" };
  fake.emitRound("session-1");
  await flushMicrotasks();
  assert.equal(
    await delivery.handleAnswer({ message: ["msg-2"], answer: ["never"] }),
    "never",
  );
  assert.deepEqual(notNowCalls, ["msg-1"]);
  assert.deepEqual(neverCalls, ["msg-2"]);

  // Further reminders are suppressed after opt-out.
  current = { ...sampleMessage, id: "msg-3" };
  fake.emitRound("session-1");
  await flushMicrotasks();
  assert.equal(
    await delivery.handleAnswer({ message: ["msg-3"], answer: ["not-now"] }),
    null,
  );

  await delivery.dispose();
});

test("dispose unsubscribes, is idempotent, and cancels delayed presence", async () => {
  const pendingPresence = deferred();
  const fake = createFakeAdapter({
    onPresence: () => pendingPresence.promise,
  });
  const shown = [];
  const notNowCalls = [];

  const delivery = startReminderIdleDelivery({
    adapter: fake.adapter,
    sessionId: "session-1",
    getMessage: () => sampleMessage,
    isTurnedOff: () => false,
    show: (view, message) => shown.push({ view, message }),
    onNotNow: (message) => notNowCalls.push(message),
    onNever: () => {},
  });

  fake.emitRound("session-1");
  await flushMicrotasks();

  // Dispose returns promptly even while presence is still pending.
  await delivery.dispose();
  await delivery.dispose();
  assert.equal(fake.unsubscribedCount, 1);
  assert.equal(fake.listenerCount, 0);

  pendingPresence.resolve("present");
  await flushMicrotasks();
  assert.equal(shown.length, 0);

  assert.equal(
    await delivery.handleAnswer({ message: ["msg-1"], answer: ["not-now"] }),
    null,
  );
  assert.equal(notNowCalls.length, 0);
});

test("handles unsupported round hook without throwing or calling callbacks", async () => {
  const fake = createFakeAdapter({ roundsSupported: false });
  let called = false;

  const delivery = startReminderIdleDelivery({
    adapter: fake.adapter,
    sessionId: "session-1",
    getMessage: () => {
      called = true;
      return sampleMessage;
    },
    isTurnedOff: () => {
      called = true;
      return false;
    },
    show: () => {
      called = true;
    },
    onNotNow: () => {
      called = true;
    },
    onNever: () => {
      called = true;
    },
  });

  assert.equal(delivery.subscribed, false);
  assert.equal(delivery.reason, "no-round-hook");
  delivery.markWorkStarted();
  assert.equal(
    await delivery.handleAnswer({ message: ["msg-1"], answer: ["not-now"] }),
    null,
  );
  await delivery.dispose();
  assert.equal(called, false);
  assert.equal(fake.presenceCalls, 0);
});

test("never blocks round end on callback failure and reports errors", async () => {
  const fake = createFakeAdapter();
  const errors = [];

  const delivery = startReminderIdleDelivery({
    adapter: fake.adapter,
    sessionId: "session-1",
    getMessage: () => sampleMessage,
    isTurnedOff: () => false,
    show: () => {
      throw new Error("render failed");
    },
    onNotNow: () => {},
    onNever: () => {},
    onError: (err) => errors.push(err),
  });

  // Must not throw synchronously.
  assert.doesNotThrow(() => fake.emitRound("session-1"));
  await flushMicrotasks();
  assert.equal(errors.length, 1);
  assert.match(String(errors[0]), /render failed/);

  await delivery.dispose();
});

test("source stays within picker and never imports packages/server", async () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const sourcePath = path.join(
    here,
    "..",
    "packages",
    "picker",
    "src",
    "reminder-idle-delivery.ts",
  );
  const source = await fs.readFile(sourcePath, "utf8");
  assert.doesNotMatch(source, /packages\/server/);
  assert.doesNotMatch(source, /\.\.\/\.\.\/server/);
  assert.doesNotMatch(source, /openPicker/);
  assert.match(source, /never pass this text to the agent/i);
});
