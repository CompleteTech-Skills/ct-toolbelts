import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { startReminderIdleDelivery } from "../packages/picker/src/reminder-idle-delivery.ts";
import { readReminderAnswer } from "../packages/picker/src/star-reminder-view.ts";

const reminder = {
  id: "button-intent-1",
  text: "If Tool Belts helped, you can star the repo on GitHub.",
  repo: "CompleteTech-Skills/ct-toolbelts",
};

test("direct reminder answer callers may omit the button action", () => {
  assert.equal(
    readReminderAnswer(
      { message: [reminder.id], answer: ["not-now"] },
      reminder,
    ),
    "not-now",
  );
});

function createFakeAdapter() {
  const listeners = new Set();
  return {
    adapter: {
      agent: "codex",
      openPicker: {
        supported: true,
        async use() {
          throw new Error("the reminder must not open the picker");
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
        async use() {
          return "present";
        },
      },
    },
    emitRound() {
      for (const listener of [...listeners])
        listener({ sessionId: "session-1" });
    },
  };
}

async function flushMicrotasks() {
  await new Promise((resolve) => setImmediate(resolve));
}

async function showReminder(t, callbacks) {
  const fake = createFakeAdapter();
  const shown = [];
  const delivery = startReminderIdleDelivery({
    adapter: fake.adapter,
    sessionId: "session-1",
    getMessage: () => reminder,
    isTurnedOff: () => false,
    isAgentWorking: () => false,
    show: (view, message) => shown.push({ view, message }),
    onNotNow: callbacks.onNotNow,
    onNever: callbacks.onNever,
  });
  t.after(() => delivery.dispose());

  fake.emitRound();
  await flushMicrotasks();
  assert.equal(shown.length, 1);
  assert.equal(shown[0].message, reminder);
  const html = renderNodes(shown[0].view.body);
  assert.match(html, /name="action" value="reminder-not-now"/);
  assert.match(html, /name="answer" value="not-now"/);
  assert.match(html, /name="action" value="reminder-never"/);
  assert.match(html, /name="answer" value="never"/);
  return delivery;
}

test("idle reminder answers must match exactly one rendered button action", async (t) => {
  const notNowCalls = [];
  const neverCalls = [];
  const delivery = await showReminder(t, {
    onNotNow: (message) => notNowCalls.push(message),
    onNever: (message) => neverCalls.push(message),
  });

  // The action and answer must describe the same button.
  assert.equal(
    await delivery.handleAnswer({
      action: ["reminder-never"],
      message: [reminder.id],
      answer: ["not-now"],
    }),
    null,
  );
  assert.equal(
    await delivery.handleAnswer({
      action: ["reminder-not-now", "reminder-not-now"],
      message: [reminder.id],
      answer: ["not-now"],
    }),
    null,
  );
  assert.equal(
    await delivery.handleAnswer({
      action: ["unrelated-form"],
      message: [reminder.id],
      answer: ["never"],
    }),
    null,
  );
  assert.equal(
    await delivery.handleAnswer({
      action: ["reminder-not-now"],
      message: ["stale-reminder"],
      answer: ["not-now"],
    }),
    null,
  );
  assert.deepEqual(notNowCalls, []);
  assert.deepEqual(neverCalls, []);

  assert.equal(
    await delivery.handleAnswer({
      action: ["reminder-not-now"],
      message: [reminder.id],
      answer: ["not-now"],
    }),
    "not-now",
  );
  assert.deepEqual(notNowCalls, [reminder]);
  assert.deepEqual(neverCalls, []);
});

test("both rendered button intents dispatch their matching answer", async (t) => {
  const notNowCalls = [];
  const neverCalls = [];
  const delivery = await showReminder(t, {
    onNotNow: (message) => notNowCalls.push(message),
    onNever: (message) => neverCalls.push(message),
  });

  assert.equal(
    await delivery.handleAnswer({
      action: ["reminder-never"],
      message: [reminder.id],
      answer: ["never"],
    }),
    "never",
  );
  assert.deepEqual(notNowCalls, []);
  assert.deepEqual(neverCalls, [reminder]);
});
