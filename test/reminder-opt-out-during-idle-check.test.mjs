import test from "node:test";
import assert from "node:assert/strict";
import { startIdleReminderPickerReturn } from "../packages/picker/src/idle-reminder-picker-return.ts";
import { el } from "../packages/picker/src/picker-view.ts";

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

function fakeSession(sessionId) {
  const listeners = new Set();
  let unsubscribeCount = 0;
  const adapter = {
    agent: "codex",
    openPicker: { supported: false, reason: "unused" },
    contextSize: { supported: false, reason: "unused" },
    rounds: {
      supported: true,
      use(listener) {
        listeners.add(listener);
        return () => {
          unsubscribeCount += 1;
          listeners.delete(listener);
        };
      },
    },
    pinning: { supported: false, reason: "unused" },
    reload: { supported: false, reason: "unused" },
    presence: {
      supported: true,
      async use() {
        return "present";
      },
    },
  };

  return {
    adapter,
    emit() {
      for (const listener of [...listeners]) listener({ sessionId });
    },
    get listenerCount() {
      return listeners.size;
    },
    get unsubscribeCount() {
      return unsubscribeCount;
    },
  };
}

const reminder = (id) => ({
  id,
  text: "If Tool Belts helped, you can star the repo on GitHub.",
  repo: "CompleteTech-Skills/ct-toolbelts",
});

function pickerView(title) {
  return { title, body: [el("p", {}, title)], announcement: null };
}

async function twoSessionRace(firstSessionId) {
  const preference = { dontAskAgain: false };
  const pendingMessages = new Map([
    ["session-a", deferred()],
    ["session-b", deferred()],
  ]);
  const sessions = new Map();
  const shown = new Map([
    ["session-a", []],
    ["session-b", []],
  ]);
  const answers = [];

  for (const sessionId of ["session-a", "session-b"]) {
    const fake = fakeSession(sessionId);
    sessions.set(sessionId, fake);
    const controller = startIdleReminderPickerReturn({
      adapter: fake.adapter,
      sessionId,
      initialView: pickerView(`work in ${sessionId}`),
      getMessage: () => pendingMessages.get(sessionId).promise,
      isTurnedOff: () => preference.dontAskAgain,
      onViewChange(view, reason) {
        if (reason === "reminder-shown") shown.get(sessionId).push(view);
      },
      onNotNow() {
        answers.push("not-now");
      },
      onNever() {
        answers.push("never");
        preference.dontAskAgain = true;
      },
    });
    assert.equal(controller.subscribed, true);
    sessions.get(sessionId).controller = controller;
  }

  const waitingSessionId =
    firstSessionId === "session-a" ? "session-b" : "session-a";
  sessions.get(firstSessionId).emit();
  sessions.get(waitingSessionId).emit();
  await flush();
  assert.deepEqual(
    [...shown.values()].map((views) => views.length),
    [0, 0],
  );

  pendingMessages
    .get(firstSessionId)
    .resolve(reminder(`${firstSessionId}-first`));
  await flush();
  const firstController = sessions.get(firstSessionId).controller;
  assert.equal(firstController.isReminderVisible(), true);
  assert.equal(shown.get(firstSessionId).length, 1);
  assert.match(shown.get(firstSessionId)[0].title, /Star on GitHub/);

  const answer = await firstController.handleAnswer({
    message: [`${firstSessionId}-first`],
    answer: ["never"],
  });
  assert.equal(answer.answer, "never");
  assert.equal(preference.dontAskAgain, true);
  assert.deepEqual(answers, ["never"]);

  pendingMessages
    .get(waitingSessionId)
    .resolve(reminder(`${waitingSessionId}-late`));
  await flush();
  assert.equal(
    sessions.get(waitingSessionId).controller.isReminderVisible(),
    false,
  );
  assert.deepEqual(
    [...shown.values()].map((views) => views.length),
    [
      firstSessionId === "session-a" ? 1 : 0,
      firstSessionId === "session-b" ? 1 : 0,
    ],
  );
  assert.equal(
    sessions.get(waitingSessionId).controller.currentView().title,
    `work in ${waitingSessionId}`,
  );

  for (const [sessionId, fake] of sessions) {
    await fake.controller.dispose();
    await fake.controller.dispose();
    assert.equal(fake.listenerCount, 0);
    assert.equal(fake.unsubscribeCount, 1);
  }
}

test("a shared persistent opt out suppresses the other pending session in either completion order", async (t) => {
  await t.test("session A completes first", async () => {
    await twoSessionRace("session-a");
  });
  await t.test("session B completes first", async () => {
    await twoSessionRace("session-b");
  });
});

test("Not now allows a later eligible round while Don't ask again suppresses it", async () => {
  const fake = fakeSession("session-choice");
  const preference = { dontAskAgain: false };
  const views = [];
  const controller = startIdleReminderPickerReturn({
    adapter: fake.adapter,
    sessionId: "session-choice",
    initialView: pickerView("current picker work"),
    getMessage: () => reminder(`choice-${views.length + 1}`),
    isTurnedOff: () => preference.dontAskAgain,
    onViewChange(view, reason) {
      if (reason === "reminder-shown") views.push(view);
    },
    onNotNow() {},
    onNever() {
      preference.dontAskAgain = true;
    },
  });

  fake.emit();
  await flush();
  assert.equal(views.length, 1);
  const dismissed = await controller.handleAnswer({
    message: ["choice-1"],
    answer: ["not-now"],
  });
  assert.equal(dismissed.answer, "not-now");
  assert.equal(preference.dontAskAgain, false);
  assert.equal(controller.currentView().title, "current picker work");

  fake.emit();
  await flush();
  assert.equal(views.length, 2);
  const persisted = await controller.handleAnswer({
    message: ["choice-2"],
    answer: ["never"],
  });
  assert.equal(persisted.answer, "never");
  assert.equal(preference.dontAskAgain, true);

  fake.emit();
  await flush();
  assert.equal(views.length, 2);
  await controller.dispose();
  assert.equal(fake.listenerCount, 0);
  assert.equal(fake.unsubscribeCount, 1);
});
