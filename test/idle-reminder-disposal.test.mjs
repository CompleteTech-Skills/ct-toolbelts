import test from "node:test";
import assert from "node:assert/strict";
import { startReminderIdleDelivery } from "../packages/picker/src/reminder-idle-delivery.ts";

const message = (id) => ({
  id,
  text: "If Tool Belts helped, you can star the repo on GitHub.",
  repo: "CompleteTech-Skills/ct-toolbelts",
});

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

function createRounds() {
  const listeners = new Set();
  const retired = [];
  const adapter = {
    agent: "codex",
    openPicker: { supported: false, reason: "unused" },
    contextSize: { supported: false, reason: "unused" },
    rounds: {
      supported: true,
      use(listener) {
        listeners.add(listener);
        return () => {
          retired.push(listener);
          listeners.delete(listener);
        };
      },
    },
    pinning: { supported: false, reason: "unused" },
    reload: { supported: false, reason: "unused" },
    presence: {
      supported: true,
      use: async () => "present",
    },
  };
  return {
    adapter,
    emit(sessionId = "session-1") {
      for (const listener of [...listeners]) listener({ sessionId });
    },
    queue(sessionId = "session-1") {
      return [...listeners].map((listener) => () => listener({ sessionId }));
    },
    get activeCount() {
      return listeners.size;
    },
    get retired() {
      return retired;
    },
  };
}

function start(
  fake,
  { getMessage, isTurnedOff, show, onNotNow, onNever, onError },
) {
  return startReminderIdleDelivery({
    adapter: fake.adapter,
    sessionId: "session-1",
    getMessage,
    isTurnedOff,
    show,
    onNotNow,
    onNever,
    onError,
  });
}

await test("dispose during deferred message retrieval retires the listener", async () => {
  const pendingMessage = deferred();
  const fake = createRounds();
  const shown = [];
  let answerCalls = 0;
  let optOutCalls = 0;
  const delivery = start(fake, {
    getMessage: () => pendingMessage.promise,
    isTurnedOff: () => {
      optOutCalls += 1;
      return false;
    },
    show: (...args) => shown.push(args),
    onNotNow: () => {
      answerCalls += 1;
    },
    onNever: () => {
      answerCalls += 1;
    },
  });

  fake.emit();
  await flush();
  assert.equal(fake.activeCount, 1);
  await delivery.dispose();
  assert.equal(fake.activeCount, 0);
  assert.equal(fake.retired.length, 1);
  pendingMessage.resolve(message("retired-message"));
  fake.emit();
  await flush();

  assert.equal(shown.length, 0);
  assert.equal(optOutCalls, 0);
  assert.equal(answerCalls, 0);
  assert.equal(
    await delivery.handleAnswer({
      message: ["retired-message"],
      answer: ["not-now"],
    }),
    null,
  );
});

await test("dispose during deferred opt-out check retires the listener", async () => {
  const pendingOptOut = deferred();
  const fake = createRounds();
  const shown = [];
  let answerCalls = 0;
  const delivery = start(fake, {
    getMessage: () => message("retired-message"),
    isTurnedOff: () => pendingOptOut.promise,
    show: (...args) => shown.push(args),
    onNotNow: () => {
      answerCalls += 1;
    },
    onNever: () => {
      answerCalls += 1;
    },
  });

  fake.emit();
  await flush();
  assert.equal(fake.activeCount, 1);
  await delivery.dispose();
  assert.equal(fake.activeCount, 0);
  assert.equal(fake.retired.length, 1);
  pendingOptOut.resolve(false);
  fake.emit();
  await flush();

  assert.equal(shown.length, 0);
  assert.equal(answerCalls, 0);
  assert.equal(
    await delivery.handleAnswer({
      message: ["retired-message"],
      answer: ["never"],
    }),
    null,
  );
});

await test("replacement owns delivery after a queued callback and delayed rejection", async () => {
  const pendingMessage = deferred();
  const fake = createRounds();
  const shown = [];
  const errors = [];
  let oldAnswerCalls = 0;
  const oldDelivery = start(fake, {
    getMessage: () => pendingMessage.promise,
    isTurnedOff: () => false,
    show: (_view, currentMessage) => shown.push(currentMessage.id),
    onNotNow: () => {
      oldAnswerCalls += 1;
    },
    onNever: () => {
      oldAnswerCalls += 1;
    },
    onError: (error) => errors.push(error),
  });

  fake.emit();
  await flush();
  const [queuedOldCallback] = fake.queue();
  await oldDelivery.dispose();
  const newDelivery = start(fake, {
    getMessage: () => message("replacement-message"),
    isTurnedOff: () => false,
    show: (_view, currentMessage) => shown.push(currentMessage.id),
    onNotNow: () => {},
    onNever: () => {},
  });

  queuedOldCallback();
  fake.emit();
  pendingMessage.reject(new Error("late message failure"));
  await flush();

  assert.deepEqual(shown, ["replacement-message"]);
  assert.equal(errors.length, 1);
  assert.match(String(errors[0]), /late message failure/);
  assert.equal(oldAnswerCalls, 0);
  assert.equal(fake.activeCount, 1);
  assert.equal(
    await oldDelivery.handleAnswer({
      message: ["replacement-message"],
      answer: ["not-now"],
    }),
    null,
  );
  assert.equal(
    await newDelivery.handleAnswer({
      message: ["replacement-message"],
      answer: ["not-now"],
    }),
    "not-now",
  );
  await newDelivery.dispose();
  assert.equal(fake.activeCount, 0);
});
