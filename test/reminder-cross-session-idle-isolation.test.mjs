import test from "node:test";
import assert from "node:assert/strict";
import { startReminderIdleDelivery } from "../packages/picker/src/reminder-idle-delivery.ts";

function deferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

function reminder(id) {
  return {
    id,
    text: `Reminder ${id}`,
    repo: "CompleteTech-Skills/ct-toolbelts",
  };
}

function createFakeAdapter() {
  const listeners = new Set();
  const presenceCalls = [];
  return {
    adapter: {
      agent: "codex",
      openPicker: { supported: false, reason: "unused" },
      contextSize: { supported: false, reason: "unused" },
      rounds: {
        supported: true,
        use(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
      pinning: { supported: false, reason: "unused" },
      reload: { supported: false, reason: "unused" },
      presence: {
        supported: true,
        async use() {
          presenceCalls.push("presence");
          return "present";
        },
      },
    },
    emit(sessionId) {
      for (const listener of [...listeners]) listener({ sessionId });
    },
    get listenerCount() {
      return listeners.size;
    },
    presenceCalls,
  };
}

test("idle subscriptions isolate sessions across delayed lookups, disposal, and queued opt-out", async () => {
  const fake = createFakeAdapter();
  const delayedFirstLookup = deferred();
  const firstReminder = reminder("first-session-reminder");
  const secondReminder = reminder("second-session-reminder");
  const nextReminder = reminder("second-session-next-reminder");
  let turnedOff = false;
  let secondLookupCount = 0;
  const views = [];
  const answers = [];
  const queued = [];

  const first = startReminderIdleDelivery({
    adapter: fake.adapter,
    sessionId: "session-first",
    getMessage: () => delayedFirstLookup.promise,
    isTurnedOff: () => turnedOff,
    show(view, message, cancelBeforeDisplay, recheck) {
      views.push({ sessionId: "session-first", view, message });
      return Promise.resolve().then(async () => {
        if (!(await recheck())) cancelBeforeDisplay();
      });
    },
    onNotNow: (message) =>
      answers.push(["session-first", "not-now", message.id]),
    onNever: (message) => answers.push(["session-first", "never", message.id]),
  });

  const second = startReminderIdleDelivery({
    adapter: fake.adapter,
    sessionId: "session-second",
    getMessage: () => {
      secondLookupCount += 1;
      return secondLookupCount === 1 ? secondReminder : nextReminder;
    },
    isTurnedOff: () => turnedOff,
    show(view, message, cancelBeforeDisplay, recheck) {
      const item = {
        sessionId: "session-second",
        view,
        message,
        cancelBeforeDisplay,
        recheck,
        completion: deferred(),
      };
      queued.push(item);
      return item.completion.promise;
    },
    onNotNow: (message) =>
      answers.push(["session-second", "not-now", message.id]),
    onNever: (message) => answers.push(["session-second", "never", message.id]),
  });

  assert.equal(first.subscribed, true);
  assert.equal(second.subscribed, true);
  assert.equal(fake.listenerCount, 2);

  // The first session's lookup stays pending while the second completes a round.
  fake.emit("session-first");
  await flush();
  assert.equal(views.length, 0);
  fake.emit("session-second");
  await flush();
  assert.equal(queued.length, 1);
  assert.equal(queued[0].message, secondReminder);
  assert.equal(await queued[0].recheck(), true);
  views.push({
    sessionId: queued[0].sessionId,
    view: queued[0].view,
    message: queued[0].message,
  });
  queued[0].completion.resolve();
  await flush();

  // Work restarts only in the first session before its lookup finishes.
  first.markWorkStarted();
  delayedFirstLookup.resolve(firstReminder);
  await flush();
  assert.deepEqual(
    views.map(({ sessionId, message }) => [sessionId, message.id]),
    [["session-second", secondReminder.id]],
  );

  // Disposing the first subscription leaves the second one attached.
  await first.dispose();
  assert.equal(fake.listenerCount, 1);

  // A display queued for the second session is canceled when shared opt-out is observed.
  fake.emit("session-second");
  await flush();
  assert.equal(queued.length, 2);
  assert.equal(queued[1].message, nextReminder);
  turnedOff = true;
  second.invalidateEligibility();
  assert.equal(await queued[1].recheck(), false);
  queued[1].cancelBeforeDisplay();
  queued[1].completion.resolve();
  await flush();
  assert.deepEqual(
    views.map(({ sessionId, message }) => [sessionId, message.id]),
    [["session-second", secondReminder.id]],
  );

  // After opt-out is cleared, only the surviving session handles its next round.
  turnedOff = false;
  fake.emit("session-first");
  await flush();
  assert.equal(secondLookupCount, 2);
  fake.emit("session-second");
  await flush();
  assert.equal(secondLookupCount, 3);
  assert.equal(queued.length, 3);
  assert.equal(queued[2].message, nextReminder);
  assert.equal(await queued[2].recheck(), true);
  views.push({
    sessionId: queued[2].sessionId,
    view: queued[2].view,
    message: queued[2].message,
  });
  queued[2].completion.resolve();
  await flush();

  assert.deepEqual(
    views.map(({ sessionId, message }) => [sessionId, message.id]),
    [
      ["session-second", secondReminder.id],
      ["session-second", nextReminder.id],
    ],
  );
  assert.equal(
    await second.handleAnswer({
      message: [nextReminder.id],
      answer: ["not-now"],
    }),
    "not-now",
  );
  assert.deepEqual(answers, [["session-second", "not-now", nextReminder.id]]);
  assert.equal(
    await second.handleAnswer({
      message: [nextReminder.id],
      answer: ["not-now"],
    }),
    null,
  );
  assert.deepEqual(answers, [["session-second", "not-now", nextReminder.id]]);

  await second.dispose();
  assert.equal(fake.listenerCount, 0);
});
