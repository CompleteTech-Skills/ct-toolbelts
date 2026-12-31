import test from "node:test";
import assert from "node:assert/strict";
import { startIdleReminderPickerReturn } from "../packages/picker/src/idle-reminder-picker-return.ts";
import { el } from "../packages/picker/src/picker-view.ts";

const message = {
  id: "reminder-1",
  text: "If Tool Belts helped, you can star the repo on GitHub.",
  repo: "CompleteTech-Skills/ct-toolbelts",
};

function view(title, selected) {
  return {
    title,
    body: [el("span", {}, selected)],
    announcement: `${selected} selected.`,
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function waitForReminder(controller) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (controller.isReminderVisible()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.fail("idle reminder did not become visible");
}

function fakeAdapter() {
  const listeners = new Set();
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
      presence: { supported: true, use: async () => "present" },
    },
    emit() {
      for (const listener of [...listeners])
        listener({ sessionId: "session-1" });
    },
  };
}

test("work resumption hides a reminder, ignores stale answers, and permits a later idle round", async () => {
  const fake = fakeAdapter();
  const events = [];
  const notNow = [];
  const never = [];
  let currentMessage = message;
  const controller = startIdleReminderPickerReturn({
    adapter: fake.adapter,
    sessionId: "session-1",
    initialView: view("Initial", "old selection"),
    getMessage: () => currentMessage,
    isTurnedOff: () => false,
    onViewChange(nextView, reason) {
      events.push({ view: nextView, reason });
    },
    onNotNow: (answer) => notNow.push(answer.id),
    onNever: (answer) => never.push(answer.id),
  });

  fake.emit();
  await waitForReminder(controller);
  assert.equal(controller.isReminderVisible(), true);

  controller.updateView(view("Refreshed work", "new selection"));
  controller.markWorkStarted();
  controller.markWorkStarted();
  assert.equal(controller.isReminderVisible(), false);
  assert.equal(controller.currentView().title, "Refreshed work");
  assert.equal(
    controller.currentView().announcement,
    "new selection selected.",
  );
  assert.equal(events.length, 2);
  assert.equal(events[1].reason, "reminder-dismissed");
  assert.equal(events[1].view.title, "Refreshed work");

  assert.equal(
    await controller.handleAnswer({
      message: [message.id],
      answer: ["never"],
    }),
    null,
  );
  assert.deepEqual(notNow, []);
  assert.deepEqual(never, []);

  currentMessage = { ...message, id: "reminder-2" };
  fake.emit();
  await waitForReminder(controller);
  assert.equal(controller.isReminderVisible(), true);
  assert.equal(controller.currentView().title, "Star on GitHub");

  await controller.dispose();
  assert.equal(
    await controller.handleAnswer({
      message: [currentMessage.id],
      answer: ["not-now"],
    }),
    null,
  );
  fake.emit();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(controller.isReminderVisible(), false);
  assert.equal(events.length, 3);
});

test("work resumption clears a reminder while its presentation callback is pending", async () => {
  const fake = fakeAdapter();
  const presentation = deferred();
  const events = [];
  const controller = startIdleReminderPickerReturn({
    adapter: fake.adapter,
    sessionId: "session-1",
    initialView: view("Underlying", "kept"),
    getMessage: () => message,
    isTurnedOff: () => false,
    onViewChange(nextView, reason) {
      events.push({ view: nextView, reason });
      if (reason === "reminder-shown") return presentation.promise;
    },
    onNotNow() {},
    onNever() {},
  });

  fake.emit();
  await waitForReminder(controller);
  assert.equal(controller.isReminderVisible(), true);
  controller.markWorkStarted();
  assert.equal(controller.currentView().title, "Underlying");
  assert.equal(controller.isReminderVisible(), false);
  assert.equal(events.length, 2);
  assert.equal(events[1].reason, "reminder-dismissed");

  presentation.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(controller.isReminderVisible(), false);
  assert.equal(controller.currentView().title, "Underlying");
  assert.equal(events.length, 2);
  await controller.dispose();
});
