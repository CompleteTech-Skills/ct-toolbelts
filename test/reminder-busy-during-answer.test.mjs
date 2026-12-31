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

function createHarness() {
  const listeners = new Set();
  const adapter = {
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
    presence: { supported: true, use: async () => "present" },
  };
  const shown = [];
  const picker = {
    show(view, message) {
      shown.push({ view, message });
    },
    answer(delivery, messageId, answer) {
      return delivery.handleAnswer({
        message: [messageId],
        answer: [answer],
      });
    },
  };

  return {
    adapter,
    picker,
    shown,
    emitRoundEnd() {
      for (const listener of [...listeners]) {
        listener({ sessionId: "session-1" });
      }
    },
    get listenerCount() {
      return listeners.size;
    },
  };
}

const reminder = (id) => ({
  id,
  text: "If Tool Belts helped, you can star the repo on GitHub.",
  repo: "CompleteTech-Skills/ct-toolbelts",
});

for (const answer of ["not-now", "never"]) {
  await test(`${answer} stays bound to its displayed reminder during later rounds`, async () => {
    const fake = createHarness();
    const pendingCallback = deferred();
    const callbackMessages = [];
    const messages = [
      reminder(`${answer}-first`),
      reminder(`${answer}-second`),
    ];
    let turnedOff = false;
    let working = false;
    let delivery;

    delivery = startReminderIdleDelivery({
      adapter: fake.adapter,
      sessionId: "session-1",
      getMessage: () => messages.shift() ?? null,
      isTurnedOff: () => turnedOff,
      isAgentWorking: () => working,
      show: (view, message) => fake.picker.show(view, message),
      onNotNow: (message) => {
        callbackMessages.push(["not-now", message.id]);
        return pendingCallback.promise;
      },
      onNever: (message) => {
        callbackMessages.push(["never", message.id]);
        return pendingCallback.promise.then(() => {
          turnedOff = true;
        });
      },
    });

    fake.emitRoundEnd();
    await flush();
    assert.deepEqual(
      fake.shown.map(({ message }) => message.id),
      [`${answer}-first`],
    );

    const firstAnswer = fake.picker.answer(delivery, `${answer}-first`, answer);
    assert.deepEqual(callbackMessages, [[answer, `${answer}-first`]]);

    // A round event observed while work is active must not show another reminder.
    working = true;
    fake.emitRoundEnd();
    await flush();
    assert.deepEqual(
      fake.shown.map(({ message }) => message.id),
      [`${answer}-first`],
    );

    // The next completed round may deliver its own message while the first
    // answer callback is still pending. It must not take over that answer.
    working = false;
    fake.emitRoundEnd();
    await flush();
    assert.deepEqual(
      fake.shown.map(({ message }) => message.id),
      [`${answer}-first`, `${answer}-second`],
    );
    const secondAnswer = fake.picker.answer(
      delivery,
      `${answer}-second`,
      answer,
    );
    assert.deepEqual(callbackMessages, [
      [answer, `${answer}-first`],
      [answer, `${answer}-second`],
    ]);

    pendingCallback.resolve();
    assert.equal(await firstAnswer, answer);
    assert.equal(await secondAnswer, answer);
    if (answer === "never") {
      // The completed opt out suppresses delivery on later rounds.
      messages.push(reminder(`${answer}-third`));
      fake.emitRoundEnd();
      await flush();
      assert.deepEqual(
        fake.shown.map(({ message }) => message.id),
        ["never-first", "never-second"],
      );
    }

    await delivery.dispose();
    assert.equal(fake.listenerCount, 0);
  });
}
