import test from "node:test";
import assert from "node:assert/strict";
import { startReminderIdleDelivery } from "../packages/picker/src/reminder-idle-delivery.ts";

const reminder = {
  id: "reminder-1",
  text: "If Tool Belts helped, you can star the repo on GitHub.",
  repo: "CompleteTech-Skills/ct-toolbelts",
};

function flushMicrotasks() {
  return new Promise((resolve) => setImmediate(resolve));
}

function createAdapter({
  presenceSupported = true,
  presence = "unknown",
} = {}) {
  const listeners = new Set();
  let currentPresence = presence;
  let presenceCalls = 0;
  const adapter = {
    agent: "codex",
    rounds: {
      supported: true,
      use(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    presence: presenceSupported
      ? {
          supported: true,
          async use() {
            presenceCalls += 1;
            if (currentPresence instanceof Error) throw currentPresence;
            return currentPresence;
          },
        }
      : { supported: false, reason: "presence unavailable" },
  };

  return {
    adapter,
    emitRound(sessionId = "session-1") {
      for (const listener of [...listeners]) listener({ sessionId });
    },
    setPresence(value) {
      currentPresence = value;
    },
    get presenceCalls() {
      return presenceCalls;
    },
  };
}

test("reminder waits for positive presence across completed rounds and answers only its displayed message", async () => {
  const fake = createAdapter();
  const views = [];
  const notNow = [];
  const never = [];
  let working = true;
  const delivery = startReminderIdleDelivery({
    adapter: fake.adapter,
    sessionId: "session-1",
    getMessage: () => reminder,
    isTurnedOff: () => false,
    isAgentWorking: () => working,
    show(view, message) {
      views.push({ view, message });
    },
    onNotNow(message) {
      notNow.push(message);
    },
    onNever(message) {
      never.push(message);
    },
  });

  assert.equal(delivery.subscribed, true);

  // Even a completed round cannot show a view while the work guard is active.
  fake.emitRound();
  await flushMicrotasks();
  assert.equal(views.length, 0);
  assert.equal(fake.presenceCalls, 0);

  working = false;
  for (const outcome of ["absent", "unknown", new Error("presence rejected")]) {
    fake.setPresence(outcome);
    fake.emitRound();
    await flushMicrotasks();
    assert.equal(views.length, 0);
  }

  // The same eligible reminder stays available until a person is confirmed.
  fake.setPresence("present");
  fake.emitRound();
  await flushMicrotasks();
  assert.equal(views.length, 1);
  assert.equal(views[0].view.title, "Star on GitHub");
  assert.equal(views[0].message, reminder);

  assert.equal(
    await delivery.handleAnswer({
      message: ["another-reminder"],
      answer: ["not-now"],
    }),
    null,
  );
  assert.deepEqual(notNow, []);
  assert.equal(
    await delivery.handleAnswer({
      message: [reminder.id],
      answer: ["not-now"],
    }),
    "not-now",
  );
  assert.deepEqual(notNow, [reminder]);
  assert.deepEqual(never, []);

  // Presence changes after dismissal; the old displayed message cannot be answered again.
  fake.setPresence("absent");
  fake.emitRound();
  await flushMicrotasks();
  assert.equal(views.length, 1);
  assert.equal(
    await delivery.handleAnswer({
      message: [reminder.id],
      answer: ["not-now"],
    }),
    null,
  );
  assert.deepEqual(notNow, [reminder]);

  await delivery.dispose();
});

test("adapter without presence support never shows the reminder", async () => {
  const fake = createAdapter({ presenceSupported: false });
  const views = [];
  const callbacks = [];
  const delivery = startReminderIdleDelivery({
    adapter: fake.adapter,
    sessionId: "session-1",
    getMessage: () => reminder,
    isTurnedOff: () => false,
    show(view) {
      views.push(view);
    },
    onNotNow() {
      callbacks.push("not-now");
    },
    onNever() {
      callbacks.push("never");
    },
  });

  fake.emitRound();
  await flushMicrotasks();
  assert.deepEqual(views, []);
  assert.deepEqual(callbacks, []);
  assert.equal(fake.presenceCalls, 0);
  await delivery.dispose();
});
