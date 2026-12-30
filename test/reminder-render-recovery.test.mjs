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
  id: "msg-failed",
  text: "If Tool Belts helped, you can star the repo on GitHub.",
  repo: "CompleteTech-Skills/ct-toolbelts",
};

const secondMessage = {
  id: "msg-recovered",
  text: "If Tool Belts helped, you can star the repo on GitHub.",
  repo: "CompleteTech-Skills/ct-toolbelts",
};

test("clears active message when show rejects and allows a later reminder to dismiss once", async () => {
  const fake = createFakeAdapter();
  const firstRender = deferred();
  const errors = [];
  const shownIds = [];
  const notNowCalls = [];
  const neverCalls = [];
  let turnedOff = false;
  let current = firstMessage;

  const delivery = startReminderIdleDelivery({
    adapter: fake.adapter,
    sessionId: "session-1",
    getMessage: () => current,
    isTurnedOff: () => turnedOff,
    show: (_view, message) => {
      shownIds.push(message.id);
      if (message.id === firstMessage.id) {
        return firstRender.promise;
      }
      return Promise.resolve();
    },
    onNotNow: (message) => {
      notNowCalls.push(message.id);
    },
    onNever: (message) => {
      neverCalls.push(message.id);
      turnedOff = true;
    },
    onError: (error) => {
      errors.push(error);
    },
  });

  // First eligible round starts showing and rejects.
  fake.emitRound("session-1");
  await flushMicrotasks();
  assert.deepEqual(shownIds, ["msg-failed"]);

  firstRender.reject(new Error("panel rejected"));
  await flushMicrotasks();
  assert.equal(errors.length, 1);
  assert.match(String(errors[0]), /panel rejected/);

  // Attempting to dismiss the unseen reminder must do nothing.
  assert.equal(
    await delivery.handleAnswer({
      message: ["msg-failed"],
      answer: ["not-now"],
    }),
    null,
  );
  assert.equal(
    await delivery.handleAnswer({
      message: ["msg-failed"],
      answer: ["never"],
    }),
    null,
  );
  assert.deepEqual(notNowCalls, []);
  assert.deepEqual(neverCalls, []);
  assert.equal(turnedOff, false);
  assert.equal(fake.openPickerCalls, 0);

  // A new eligible message on a later idle round renders and dismisses once.
  current = secondMessage;
  fake.emitRound("session-1");
  await flushMicrotasks();
  assert.deepEqual(shownIds, ["msg-failed", "msg-recovered"]);

  assert.equal(
    await delivery.handleAnswer({
      message: ["msg-recovered"],
      answer: ["not-now"],
    }),
    "not-now",
  );
  assert.equal(
    await delivery.handleAnswer({
      message: ["msg-recovered"],
      answer: ["not-now"],
    }),
    null,
  );
  assert.deepEqual(notNowCalls, ["msg-recovered"]);
  assert.deepEqual(neverCalls, []);
  assert.equal(turnedOff, false);
  assert.equal(fake.openPickerCalls, 0);

  await delivery.dispose();
});

test("clears active message when show throws synchronously and recovers on a later round", async () => {
  const fake = createFakeAdapter();
  const errors = [];
  const shownIds = [];
  const notNowCalls = [];
  const neverCalls = [];
  let turnedOff = false;
  let current = firstMessage;

  const delivery = startReminderIdleDelivery({
    adapter: fake.adapter,
    sessionId: "session-1",
    getMessage: () => current,
    isTurnedOff: () => turnedOff,
    show: (_view, message) => {
      shownIds.push(message.id);
      if (message.id === firstMessage.id) {
        throw new Error("panel threw");
      }
    },
    onNotNow: (message) => {
      notNowCalls.push(message.id);
    },
    onNever: (message) => {
      neverCalls.push(message.id);
      turnedOff = true;
    },
    onError: (error) => {
      errors.push(error);
    },
  });

  assert.doesNotThrow(() => fake.emitRound("session-1"));
  await flushMicrotasks();
  assert.deepEqual(shownIds, ["msg-failed"]);
  assert.equal(errors.length, 1);
  assert.match(String(errors[0]), /panel threw/);

  assert.equal(
    await delivery.handleAnswer({
      message: ["msg-failed"],
      answer: ["never"],
    }),
    null,
  );
  assert.deepEqual(notNowCalls, []);
  assert.deepEqual(neverCalls, []);
  assert.equal(turnedOff, false);
  assert.equal(fake.openPickerCalls, 0);

  current = secondMessage;
  fake.emitRound("session-1");
  await flushMicrotasks();
  assert.deepEqual(shownIds, ["msg-failed", "msg-recovered"]);

  assert.equal(
    await delivery.handleAnswer({
      message: ["msg-recovered"],
      answer: ["never"],
    }),
    "never",
  );
  assert.equal(
    await delivery.handleAnswer({
      message: ["msg-recovered"],
      answer: ["never"],
    }),
    null,
  );
  assert.deepEqual(notNowCalls, []);
  assert.deepEqual(neverCalls, ["msg-recovered"]);
  assert.equal(turnedOff, true);
  assert.equal(fake.openPickerCalls, 0);

  await delivery.dispose();
});

test("late rejection from an earlier failed display does not clear a newer visible reminder", async () => {
  const fake = createFakeAdapter();
  const firstRender = deferred();
  const secondRender = deferred();
  const errors = [];
  const notNowCalls = [];
  const neverCalls = [];
  let current = firstMessage;

  const delivery = startReminderIdleDelivery({
    adapter: fake.adapter,
    sessionId: "session-1",
    getMessage: () => current,
    isTurnedOff: () => false,
    show: (_view, message) => {
      if (message.id === firstMessage.id) {
        return firstRender.promise;
      }
      return secondRender.promise;
    },
    onNotNow: (message) => {
      notNowCalls.push(message.id);
    },
    onNever: (message) => {
      neverCalls.push(message.id);
    },
    onError: (error) => {
      errors.push(error);
    },
  });

  // First render stays pending.
  fake.emitRound("session-1");
  await flushMicrotasks();

  // Second eligible message renders and completes successfully.
  current = secondMessage;
  fake.emitRound("session-1");
  await flushMicrotasks();
  secondRender.resolve();
  await flushMicrotasks();

  // Now the earlier render rejects late.
  firstRender.reject(new Error("late failure"));
  await flushMicrotasks();
  assert.equal(errors.length, 1);
  assert.match(String(errors[0]), /late failure/);

  // Dismissal for the first message is ignored.
  assert.equal(
    await delivery.handleAnswer({
      message: ["msg-failed"],
      answer: ["not-now"],
    }),
    null,
  );

  // Dismissal for the newer visible reminder still succeeds once.
  assert.equal(
    await delivery.handleAnswer({
      message: ["msg-recovered"],
      answer: ["not-now"],
    }),
    "not-now",
  );
  assert.equal(
    await delivery.handleAnswer({
      message: ["msg-recovered"],
      answer: ["not-now"],
    }),
    null,
  );
  assert.deepEqual(notNowCalls, ["msg-recovered"]);
  assert.deepEqual(neverCalls, []);
  assert.equal(fake.openPickerCalls, 0);

  await delivery.dispose();
});
