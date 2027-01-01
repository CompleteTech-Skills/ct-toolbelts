import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { startReminderIdleDelivery } from "../packages/picker/src/reminder-idle-delivery.ts";

const reminder = {
  id: "reminder-return-1",
  text: "If Tool Belts helped, you can star the repo on GitHub.",
  repo: "CompleteTech-Skills/ct-toolbelts",
};

function deferred() {
  let resolve;
  const promise = new Promise((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function flushMicrotasks() {
  return new Promise((resolve) => setImmediate(resolve));
}

function createFakeAdapter(onPresence) {
  const listeners = new Set();
  let presenceCalls = 0;
  let openPickerCalls = 0;

  return {
    adapter: {
      agent: "codex",
      openPicker: {
        supported: true,
        async use() {
          openPickerCalls += 1;
          return "opened";
        },
      },
      rounds: {
        supported: true,
        use(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
      presence: {
        supported: true,
        use() {
          presenceCalls += 1;
          return onPresence(presenceCalls);
        },
      },
    },
    emitRound(sessionId = "session-1") {
      for (const listener of [...listeners]) listener({ sessionId });
    },
    get presenceCalls() {
      return presenceCalls;
    },
    get openPickerCalls() {
      return openPickerCalls;
    },
  };
}

test("a returning person sees the eligible reminder at the next idle round", async () => {
  const pendingPresence = deferred();
  let presence = "absent";
  const fake = createFakeAdapter((call) =>
    call === 1 ? presence : pendingPresence.promise,
  );
  const shown = [];
  const notNowCalls = [];
  const neverCalls = [];
  let messageCalls = 0;
  let working = false;

  const delivery = startReminderIdleDelivery({
    adapter: fake.adapter,
    sessionId: "session-1",
    getMessage: () => {
      messageCalls += 1;
      return reminder;
    },
    isTurnedOff: () => false,
    isAgentWorking: () => working,
    show: (view, message) => shown.push({ view, message }),
    onNotNow: (message) => notNowCalls.push(message),
    onNever: (message) => neverCalls.push(message),
  });

  // The first completed round has nobody present, so it only checks presence.
  fake.emitRound();
  await flushMicrotasks();
  assert.equal(messageCalls, 1);
  assert.equal(fake.presenceCalls, 1);
  assert.deepEqual(shown, []);

  // Presence becomes available during work; resolving it cannot display mid-job.
  working = true;
  delivery.markWorkStarted();
  presence = "present";
  fake.emitRound("session-1");
  await flushMicrotasks();
  assert.equal(fake.presenceCalls, 1);
  assert.deepEqual(shown, []);

  // The next idle round rechecks eligibility and supplies the message to the picker.
  working = false;
  fake.emitRound("session-1");
  await flushMicrotasks();
  assert.equal(fake.presenceCalls, 2);
  pendingPresence.resolve("present");
  await flushMicrotasks();

  assert.equal(shown.length, 1);
  assert.equal(shown[0].message, reminder);
  assert.equal(shown[0].view.title, "Star on GitHub");
  const html = renderNodes(shown[0].view.body);
  assert.match(html, /Star CompleteTech-Skills\/ct-toolbelts on GitHub/);
  assert.match(html, /name="action" value="reminder-not-now"/);
  assert.match(html, /name="answer" value="not-now"/);
  assert.match(html, /name="action" value="reminder-never"/);
  assert.match(html, /name="answer" value="never"/);
  assert.match(
    html,
    /href="https:\/\/github\.com\/CompleteTech-Skills\/ct-toolbelts"/,
  );

  const answer = { message: [reminder.id], answer: ["not-now"] };
  assert.equal(await delivery.handleAnswer(answer), "not-now");
  assert.equal(await delivery.handleAnswer(answer), null);
  assert.deepEqual(notNowCalls, [reminder]);
  assert.deepEqual(neverCalls, []);
  assert.equal(fake.openPickerCalls, 0);
  await delivery.dispose();
});

test("opt-out while absent and another session ending first do not deliver", async () => {
  let turnedOff = false;
  let messageCalls = 0;
  const fake = createFakeAdapter(async () => "absent");
  const shown = [];
  const callbacks = [];
  const delivery = startReminderIdleDelivery({
    adapter: fake.adapter,
    sessionId: "session-1",
    getMessage: () => {
      messageCalls += 1;
      return reminder;
    },
    isTurnedOff: () => turnedOff,
    show: (view, message) => shown.push({ view, message }),
    onNotNow: () => callbacks.push("not-now"),
    onNever: () => callbacks.push("never"),
  });

  fake.emitRound("session-1");
  await flushMicrotasks();
  assert.equal(fake.presenceCalls, 1);
  assert.deepEqual(shown, []);

  // Record the opt-out while absent. A different session must not trigger a check.
  turnedOff = true;
  fake.emitRound("session-2");
  await flushMicrotasks();
  assert.equal(messageCalls, 1);
  assert.equal(fake.presenceCalls, 1);
  assert.deepEqual(shown, []);

  // The next round for the subscribed session observes the opt-out and stays quiet.
  fake.emitRound("session-1");
  await flushMicrotasks();
  assert.equal(messageCalls, 2);
  assert.equal(fake.presenceCalls, 1);
  assert.deepEqual(shown, []);
  assert.deepEqual(callbacks, []);
  assert.equal(fake.openPickerCalls, 0);
  await delivery.dispose();
});
