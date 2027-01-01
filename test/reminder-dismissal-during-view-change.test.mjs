import test from "node:test";
import assert from "node:assert/strict";
import { startIdleReminderPickerReturn } from "../packages/picker/src/idle-reminder-picker-return.ts";

const reminder = {
  id: "synthetic-reminder",
  text: "Synthetic reminder content.",
  repo: "example/project",
};

function deferred() {
  let resolve;
  const promise = new Promise((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

function createAdapter() {
  const listeners = new Set();
  let opened = 0;
  return {
    adapter: {
      agent: "synthetic",
      openPicker: {
        supported: true,
        async use() {
          opened += 1;
          return "opened";
        },
      },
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
          return "present";
        },
      },
    },
    emit() {
      for (const listener of [...listeners]) {
        listener({ sessionId: "synthetic-session" });
      }
    },
    get opened() {
      return opened;
    },
  };
}

function view(title, selected, announcement) {
  return {
    title,
    body: [title, selected],
    announcement,
  };
}

function answerFor(answer) {
  return { message: [reminder.id], answer: [answer] };
}

async function showReminder(controller, fake) {
  fake.emit();
  await flush();
  assert.equal(controller.isReminderVisible(), true);
}

for (const resumesWork of [false, true]) {
  test(`pending Not now returns the latest view after two replacements${resumesWork ? " and work resumption" : ""}`, async () => {
    const fake = createAdapter();
    const callback = deferred();
    const events = [];
    const calls = [];
    const controller = startIdleReminderPickerReturn({
      adapter: fake.adapter,
      sessionId: "synthetic-session",
      initialView: view("Initial", "first", "Initial announcement."),
      getMessage: () => reminder,
      isTurnedOff: () => false,
      onViewChange(next, reason) {
        events.push({ view: next, reason });
      },
      onNotNow(message) {
        calls.push(message.id);
        return callback.promise;
      },
      onNever() {
        assert.fail("Never callback must not run");
      },
    });

    await showReminder(controller, fake);
    const dismissalPromise = controller.handleAnswer(answerFor("not-now"));
    controller.updateView(
      view("Replacement one", "second", "Second announcement."),
    );
    controller.updateView(
      view("Replacement two", "third", "Latest announcement."),
    );

    assert.equal(controller.currentView().title, "Star on GitHub");
    assert.equal(controller.underlyingView().title, "Replacement two");
    assert.equal(events.length, 1);

    if (resumesWork) controller.markWorkStarted();
    assert.equal(
      controller.currentView().title,
      resumesWork ? "Replacement two" : "Star on GitHub",
    );
    callback.resolve();
    const dismissal = await dismissalPromise;

    assert.equal(dismissal?.answer, "not-now");
    assert.equal(dismissal?.view.title, "Replacement two");
    assert.equal(dismissal?.view.announcement, "Latest announcement.");
    assert.equal(await controller.handleAnswer(answerFor("not-now")), null);
    assert.deepEqual(calls, [reminder.id]);
    assert.equal(controller.isReminderVisible(), false);
    assert.equal(controller.currentView().title, "Replacement two");
    assert.deepEqual(
      events.map(({ view: next, reason }) => [next.title, reason]),
      [
        ["Star on GitHub", "reminder-shown"],
        ["Replacement two", "reminder-dismissed"],
      ],
    );
    assert.equal(fake.opened, 0);
    await controller.dispose();
  });
}

test("pending Never disposal does not republish a view or duplicate the callback", async () => {
  const fake = createAdapter();
  const callback = deferred();
  const events = [];
  const calls = [];
  const controller = startIdleReminderPickerReturn({
    adapter: fake.adapter,
    sessionId: "synthetic-session",
    initialView: view("Initial", "first", "Initial announcement."),
    getMessage: () => reminder,
    isTurnedOff: () => false,
    onViewChange(next, reason) {
      events.push({ view: next, reason });
    },
    onNotNow() {
      assert.fail("Not now callback must not run");
    },
    onNever(message) {
      calls.push(message.id);
      return callback.promise;
    },
  });

  await showReminder(controller, fake);
  const dismissalPromise = controller.handleAnswer(answerFor("never"));
  controller.updateView(
    view("Replacement one", "second", "Second announcement."),
  );
  controller.updateView(
    view("Replacement two", "third", "Latest announcement."),
  );
  assert.equal(controller.underlyingView().title, "Replacement two");

  const eventsBeforeDispose = events.length;
  await controller.dispose();
  await controller.dispose();
  assert.equal(controller.isReminderVisible(), false);
  assert.equal(controller.currentView().title, "Replacement two");

  callback.resolve();
  const dismissal = await dismissalPromise;
  assert.equal(dismissal?.answer, "never");
  assert.equal(dismissal?.view.title, "Replacement two");
  assert.equal(await controller.handleAnswer(answerFor("never")), null);
  assert.deepEqual(calls, [reminder.id]);
  assert.equal(events.length, eventsBeforeDispose);
  assert.equal(fake.opened, 0);
});
