import test from "node:test";
import assert from "node:assert/strict";
import { startReminderIdleDelivery } from "../packages/picker/src/reminder-idle-delivery.ts";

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

function createFakeAdapter() {
  const listeners = new Set();
  let openPickerCalls = 0;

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
    rounds: {
      supported: true,
      use(listener) {
        listeners.add(listener);
        return () => {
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
      async use() {
        return "present";
      },
    },
  };

  return {
    adapter,
    emitRound(sessionId = "session-1") {
      for (const listener of [...listeners]) {
        listener({ sessionId });
      }
    },
    get openPickerCalls() {
      return openPickerCalls;
    },
  };
}

const firstMessage = {
  id: "msg-1",
  text: "If Tool Belts helped, you can star the repo on GitHub.",
  repo: "CompleteTech-Skills/ct-toolbelts",
};

const secondMessage = {
  id: "msg-2",
  text: "If Tool Belts helped, you can star the repo on GitHub.",
  repo: "CompleteTech-Skills/ct-toolbelts",
};

for (const choice of [
  {
    answer: "not-now",
    callbackKey: "onNotNow",
    otherKey: "onNever",
  },
  {
    answer: "never",
    callbackKey: "onNever",
    otherKey: "onNotNow",
  },
]) {
  test(`suppresses duplicates while ${choice.answer} write is pending and restores retry after rejection`, async () => {
    const fake = createFakeAdapter();
    const firstWrite = deferred();
    const secondWrite = deferred();
    const shownIds = [];
    const calls = { onNotNow: 0, onNever: 0 };
    const answers = [];
    let attempt = 0;

    const delivery = startReminderIdleDelivery({
      adapter: fake.adapter,
      sessionId: "session-1",
      getMessage: () => firstMessage,
      isTurnedOff: () => false,
      show: (_view, message) => {
        shownIds.push(message.id);
      },
      onNotNow: (message) => {
        calls.onNotNow += 1;
        answers.push({ kind: "not-now", id: message.id });
        if (choice.callbackKey === "onNotNow") {
          attempt += 1;
          return attempt === 1 ? firstWrite.promise : secondWrite.promise;
        }
      },
      onNever: (message) => {
        calls.onNever += 1;
        answers.push({ kind: "never", id: message.id });
        if (choice.callbackKey === "onNever") {
          attempt += 1;
          return attempt === 1 ? firstWrite.promise : secondWrite.promise;
        }
      },
    });

    fake.emitRound("session-1");
    await flushMicrotasks();
    assert.deepEqual(shownIds, ["msg-1"]);

    // First dismissal starts a pending write.
    const pendingFirst = delivery.handleAnswer({
      message: ["msg-1"],
      answer: [choice.answer],
    });
    const otherAnswer = choice.answer === "not-now" ? "never" : "not-now";

    // Duplicate submissions of either choice are suppressed while pending.
    assert.equal(
      await delivery.handleAnswer({
        message: ["msg-1"],
        answer: [choice.answer],
      }),
      null,
    );
    assert.equal(
      await delivery.handleAnswer({
        message: ["msg-1"],
        answer: [otherAnswer],
      }),
      null,
    );
    assert.equal(calls[choice.callbackKey], 1);
    assert.equal(calls[choice.otherKey], 0);

    // First write fails; handleAnswer rejects and retry eligibility is restored.
    firstWrite.reject(new Error(`${choice.answer} write failed`));
    await assert.rejects(pendingFirst, /write failed/);
    assert.equal(fake.openPickerCalls, 0);
    assert.deepEqual(shownIds, ["msg-1"]);

    // Retry succeeds and duplicate after success is ignored.
    const pendingRetry = delivery.handleAnswer({
      message: ["msg-1"],
      answer: [choice.answer],
    });
    assert.equal(
      await delivery.handleAnswer({
        message: ["msg-1"],
        answer: [choice.answer],
      }),
      null,
    );
    secondWrite.resolve();
    assert.equal(await pendingRetry, choice.answer);
    assert.equal(
      await delivery.handleAnswer({
        message: ["msg-1"],
        answer: [choice.answer],
      }),
      null,
    );
    assert.equal(calls[choice.callbackKey], 2);
    assert.equal(calls[choice.otherKey], 0);
    assert.deepEqual(answers, [
      { kind: choice.answer, id: "msg-1" },
      { kind: choice.answer, id: "msg-1" },
    ]);
    assert.equal(fake.openPickerCalls, 0);

    await delivery.dispose();
  });
}

test("restores retry eligibility when dismissal callback throws synchronously", async () => {
  const fake = createFakeAdapter();
  let attempts = 0;

  const delivery = startReminderIdleDelivery({
    adapter: fake.adapter,
    sessionId: "session-1",
    getMessage: () => firstMessage,
    isTurnedOff: () => false,
    show: () => {},
    onNotNow: () => {
      attempts += 1;
      if (attempts === 1) {
        throw new Error("sync failure");
      }
    },
    onNever: () => {},
  });

  fake.emitRound("session-1");
  await flushMicrotasks();

  await assert.rejects(
    delivery.handleAnswer({ message: ["msg-1"], answer: ["not-now"] }),
    /sync failure/,
  );
  assert.equal(
    await delivery.handleAnswer({ message: ["msg-1"], answer: ["not-now"] }),
    "not-now",
  );
  assert.equal(
    await delivery.handleAnswer({ message: ["msg-1"], answer: ["not-now"] }),
    null,
  );
  assert.equal(attempts, 2);
  assert.equal(fake.openPickerCalls, 0);

  await delivery.dispose();
});

test("does not restore retry eligibility when disposed during pending write", async () => {
  const fake = createFakeAdapter();
  const pendingWrite = deferred();
  let neverCalls = 0;

  const delivery = startReminderIdleDelivery({
    adapter: fake.adapter,
    sessionId: "session-1",
    getMessage: () => firstMessage,
    isTurnedOff: () => false,
    show: () => {},
    onNotNow: () => {},
    onNever: () => {
      neverCalls += 1;
      return pendingWrite.promise;
    },
  });

  fake.emitRound("session-1");
  await flushMicrotasks();

  const pendingAnswer = delivery.handleAnswer({
    message: ["msg-1"],
    answer: ["never"],
  });
  await delivery.dispose();

  pendingWrite.reject(new Error("late write failure"));
  await assert.rejects(pendingAnswer, /late write failure/);

  assert.equal(
    await delivery.handleAnswer({ message: ["msg-1"], answer: ["never"] }),
    null,
  );
  assert.equal(neverCalls, 1);
  assert.equal(fake.openPickerCalls, 0);
});

test("does not overwrite a newer reminder when an earlier write rejects", async () => {
  const fake = createFakeAdapter();
  const firstWrite = deferred();
  let current = firstMessage;
  const shownIds = [];
  const notNowCalls = [];
  const neverCalls = [];

  const delivery = startReminderIdleDelivery({
    adapter: fake.adapter,
    sessionId: "session-1",
    getMessage: () => current,
    isTurnedOff: () => false,
    show: (_view, message) => {
      shownIds.push(message.id);
    },
    onNotNow: (message) => {
      notNowCalls.push(message.id);
      if (message.id === "msg-1") {
        return firstWrite.promise;
      }
    },
    onNever: (message) => {
      neverCalls.push(message.id);
    },
  });

  fake.emitRound("session-1");
  await flushMicrotasks();
  assert.deepEqual(shownIds, ["msg-1"]);

  const pendingFirst = delivery.handleAnswer({
    message: ["msg-1"],
    answer: ["not-now"],
  });

  // A newer reminder appears before the first write rejects.
  current = secondMessage;
  fake.emitRound("session-1");
  await flushMicrotasks();
  assert.deepEqual(shownIds, ["msg-1", "msg-2"]);

  firstWrite.reject(new Error("stale write failed"));
  await assert.rejects(pendingFirst, /stale write failed/);

  // The old reminder cannot be retried or overwrite the newer reminder.
  assert.equal(
    await delivery.handleAnswer({ message: ["msg-1"], answer: ["not-now"] }),
    null,
  );
  assert.equal(
    await delivery.handleAnswer({ message: ["msg-2"], answer: ["never"] }),
    "never",
  );
  assert.deepEqual(notNowCalls, ["msg-1"]);
  assert.deepEqual(neverCalls, ["msg-2"]);
  assert.equal(fake.openPickerCalls, 0);

  await delivery.dispose();
});

test("does not restore an older reminder if a newer reminder replaced it and failed to render", async () => {
  const fake = createFakeAdapter();
  const firstWrite = deferred();
  const errors = [];
  let current = firstMessage;
  const shownIds = [];
  const notNowCalls = [];

  const delivery = startReminderIdleDelivery({
    adapter: fake.adapter,
    sessionId: "session-1",
    getMessage: () => current,
    isTurnedOff: () => false,
    show: (_view, message) => {
      shownIds.push(message.id);
      if (message.id === "msg-2") {
        throw new Error("second render failed");
      }
    },
    onNotNow: (message) => {
      notNowCalls.push(message.id);
      return firstWrite.promise;
    },
    onNever: () => {},
    onError: (error) => {
      errors.push(error);
    },
  });

  fake.emitRound("session-1");
  await flushMicrotasks();

  const pendingFirst = delivery.handleAnswer({
    message: ["msg-1"],
    answer: ["not-now"],
  });

  current = secondMessage;
  fake.emitRound("session-1");
  await flushMicrotasks();
  assert.deepEqual(shownIds, ["msg-1", "msg-2"]);
  assert.equal(errors.length, 1);

  firstWrite.reject(new Error("old write failed"));
  await assert.rejects(pendingFirst, /old write failed/);

  // activeMessage is null after msg-2 failed to render, so msg-1 must stay retired.
  assert.equal(
    await delivery.handleAnswer({ message: ["msg-1"], answer: ["not-now"] }),
    null,
  );
  assert.deepEqual(notNowCalls, ["msg-1"]);
  assert.equal(fake.openPickerCalls, 0);

  await delivery.dispose();
});

test("keeps failed dismissal out of new prompts during active work", async () => {
  const fake = createFakeAdapter();
  const pendingPresence = deferred();
  const firstWrite = deferred();
  const shownIds = [];
  let current = firstMessage;
  let calls = 0;

  const delivery = startReminderIdleDelivery({
    adapter: fake.adapter,
    sessionId: "session-1",
    getMessage: () => current,
    isTurnedOff: () => false,
    show: (_view, message) => {
      shownIds.push(message.id);
    },
    onNotNow: () => {
      calls += 1;
      if (calls === 1) {
        return firstWrite.promise;
      }
    },
    onNever: () => {},
  });

  // Override presence only for the second round by toggling a flag.
  const originalPresence = fake.adapter.presence.use;
  let blockPresence = false;
  fake.adapter.presence.use = () =>
    blockPresence ? pendingPresence.promise : originalPresence();

  fake.emitRound("session-1");
  await flushMicrotasks();
  assert.deepEqual(shownIds, ["msg-1"]);

  const pendingFirst = delivery.handleAnswer({
    message: ["msg-1"],
    answer: ["not-now"],
  });

  // Work resumes while a new round's presence check is pending.
  current = secondMessage;
  blockPresence = true;
  fake.emitRound("session-1");
  await flushMicrotasks();
  delivery.markWorkStarted();
  pendingPresence.resolve("present");
  await flushMicrotasks();
  assert.deepEqual(shownIds, ["msg-1"]);

  // Failed dismissal still allows retry of msg-1 without showing msg-2 during work.
  firstWrite.reject(new Error("transient write failure"));
  await assert.rejects(pendingFirst, /transient write failure/);
  assert.deepEqual(shownIds, ["msg-1"]);
  assert.equal(
    await delivery.handleAnswer({ message: ["msg-1"], answer: ["not-now"] }),
    "not-now",
  );
  assert.equal(calls, 2);
  assert.equal(fake.openPickerCalls, 0);

  await delivery.dispose();
});
