import test from "node:test";
import assert from "node:assert/strict";
import { openStarCommandState } from "../packages/core/src/star-command-state.ts";
import {
  newStarState,
  readStarState,
  writeStarState,
} from "../packages/core/src/star-message.ts";
import { startReminderIdleDelivery } from "../packages/picker/src/reminder-idle-delivery.ts";

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function memoryFile(initialState = newStarState) {
  let text = writeStarState(initialState);
  let tail = Promise.resolve();
  let failWrite = null;
  let onRead = null;
  let writes = 0;
  const file = {
    async read() {
      const hook = onRead;
      onRead = null;
      if (hook) await hook();
      return text;
    },
    async replace(next) {
      if (failWrite) {
        const error = failWrite;
        failWrite = null;
        throw error;
      }
      text = next;
      writes += 1;
    },
    async withLock(action) {
      const previous = tail;
      let release;
      tail = new Promise((done) => {
        release = done;
      });
      await previous;
      try {
        return await action();
      } finally {
        release();
      }
    },
  };
  return {
    file,
    get state() {
      return readStarState(text);
    },
    get writes() {
      return writes;
    },
    failNextWrite(error) {
      failWrite = error;
    },
    pauseNextRead(hook) {
      onRead = hook;
    },
  };
}

function fakeAdapter() {
  const listeners = new Set();
  return {
    adapter: {
      agent: "codex",
      openPicker: { supported: true, use: async () => "opened" },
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
    },
    emit() {
      for (const listener of [...listeners]) listener({ sessionId: "s" });
    },
  };
}

const message = {
  id: "reminder-1",
  text: "Star the project",
  repo: "owner/repo",
};
const userLoad = {
  type: "load",
  item: { kind: "belt", id: "sample" },
  cause: "user",
  time: "2026-12-30T10:00:00.000Z",
  round: 1,
};

test("Don't ask again persists through idle delivery, reopen, and overlapping user load", async () => {
  const store = memoryFile({ ...newStarState, uses: 4, thanked: true });
  let command = openStarCommandState(store.file);
  const fake = fakeAdapter();
  const shown = [];
  const delivery = startReminderIdleDelivery({
    adapter: fake.adapter,
    sessionId: "s",
    getMessage: () => message,
    isTurnedOff: async () => (await command.read()).dontAskAgain,
    show: (view) => shown.push(view),
    onNotNow: async () => {},
    onNever: async () => command.setDontAskAgain(),
  });

  fake.emit();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(shown.length, 1);
  const readStarted = deferred();
  const releaseRead = deferred();
  store.pauseNextRead(async () => {
    readStarted.resolve();
    await releaseRead.promise;
  });
  const load = command.completeCommand([userLoad]);
  await readStarted.promise;
  const answer = delivery.handleAnswer({
    message: [message.id],
    answer: ["never"],
  });
  releaseRead.resolve();
  const [, handled] = await Promise.all([load, answer]);
  assert.equal(handled, "never");
  assert.equal(store.state.uses, 5);
  assert.equal(store.state.dontAskAgain, true);
  assert.equal(store.state.thanked, true);

  const reopened = openStarCommandState(store.file);
  const secondFake = fakeAdapter();
  const shownAfterReopen = [];
  const errorsAfterReopen = [];
  const afterReopen = startReminderIdleDelivery({
    adapter: secondFake.adapter,
    sessionId: "s",
    getMessage: () => ({ ...message, id: "reminder-2" }),
    isTurnedOff: async () => (await reopened.read()).dontAskAgain,
    show: (view) => shownAfterReopen.push(view),
    onNotNow: async () => {},
    onNever: async () => reopened.setDontAskAgain(),
    onError: (error) => errorsAfterReopen.push(error),
  });
  secondFake.emit();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(shownAfterReopen, []);
  assert.deepEqual(errorsAfterReopen, []);
  assert.equal(store.state.uses, 5);
  await delivery.dispose();
  await afterReopen.dispose();
});

test("the preference update is idempotent and preserves every other field", async () => {
  const initial = {
    ...newStarState,
    uses: 17,
    toolBeltsStarred: true,
    thanked: true,
  };
  const store = memoryFile(initial);
  const command = openStarCommandState(store.file);
  const result = await command.setDontAskAgain();
  assert.deepEqual(result, { ...initial, dontAskAgain: true });
  assert.equal(store.writes, 1);
  await command.setDontAskAgain();
  assert.equal(store.writes, 1);
  assert.deepEqual(store.state, { ...initial, dontAskAgain: true });
});

test("a failed preference write leaves state unchanged and can be retried", async () => {
  const store = memoryFile({ ...newStarState, uses: 8 });
  const command = openStarCommandState(store.file);
  store.failNextWrite(new Error("disk full"));
  await assert.rejects(command.setDontAskAgain(), /disk full/);
  assert.deepEqual(store.state, { ...newStarState, uses: 8 });
  await command.setDontAskAgain();
  assert.equal(store.state.dontAskAgain, true);
});

test("Not now does not persist the opt-out preference", async () => {
  const store = memoryFile();
  const command = openStarCommandState(store.file);
  const fake = fakeAdapter();
  const delivery = startReminderIdleDelivery({
    adapter: fake.adapter,
    sessionId: "s",
    getMessage: () => message,
    isTurnedOff: async () => (await command.read()).dontAskAgain,
    show: () => {},
    onNotNow: async () => {},
    onNever: async () => command.setDontAskAgain(),
  });
  fake.emit();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(
    await delivery.handleAnswer({ message: [message.id], answer: ["not-now"] }),
    "not-now",
  );
  assert.equal(store.state.dontAskAgain, false);
  assert.equal(store.writes, 0);
  await delivery.dispose();
});
