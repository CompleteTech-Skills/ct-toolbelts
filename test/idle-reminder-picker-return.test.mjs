import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  el,
  renderNodes,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import { startIdleReminderPickerReturn } from "../packages/picker/src/idle-reminder-picker-return.ts";

const sampleMessage = {
  id: "msg-1",
  text: "If Tool Belts helped, you can star the repo on GitHub.",
  repo: "CompleteTech-Skills/ct-toolbelts",
};

const secondMessage = {
  id: "msg-2",
  text: "Tool Belts is open source if you want to star it.",
  repo: "CompleteTech-Skills/ct-toolbelts",
};

function makePickerView(title, selectedId, announcement) {
  return {
    title,
    body: [
      el(
        "form",
        {},
        el("input", {
          type: "checkbox",
          name: "item",
          value: selectedId,
          checked: true,
        }),
        el("span", {}, `Selected: ${selectedId}`),
      ),
    ],
    announcement,
  };
}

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

function createFakeAdapter(options = {}) {
  const listeners = new Set();
  let unsubscribedCount = 0;
  let presenceCalls = 0;
  let openPickerCalls = 0;
  const roundsSupported = options.roundsSupported ?? true;
  const presenceSupported = options.presenceSupported ?? true;
  const onPresence = options.onPresence ?? (async () => "present");
  const onUnsubscribe = options.onUnsubscribe ?? (() => {});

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
    rounds: roundsSupported
      ? {
          supported: true,
          use(listener) {
            listeners.add(listener);
            return () => {
              unsubscribedCount += 1;
              listeners.delete(listener);
              onUnsubscribe();
            };
          },
        }
      : {
          supported: false,
          reason: options.roundsReason ?? "no-round-hook",
        },
    pinning: {
      supported: false,
      reason: "unused",
    },
    reload: {
      supported: false,
      reason: "unused",
    },
    presence: presenceSupported
      ? {
          supported: true,
          use() {
            presenceCalls += 1;
            return onPresence(presenceCalls);
          },
        }
      : {
          supported: false,
          reason: "no-presence-hook",
        },
  };

  return {
    adapter,
    emitRound(sessionId = "session-1") {
      for (const listener of [...listeners]) {
        listener({ sessionId });
      }
    },
    get listenerCount() {
      return listeners.size;
    },
    get unsubscribedCount() {
      return unsubscribedCount;
    },
    get presenceCalls() {
      return presenceCalls;
    },
    get openPickerCalls() {
      return openPickerCalls;
    },
  };
}

test("idle delivery shows reminder link without opening it and preserves underlying selection and announcement", async () => {
  const fake = createFakeAdapter();
  const initialView = makePickerView(
    "Search results",
    "belt-alpha",
    "1 item selected.",
  );
  const events = [];
  const notNowCalls = [];
  const neverCalls = [];

  const controller = startIdleReminderPickerReturn({
    adapter: fake.adapter,
    sessionId: "session-1",
    initialView,
    getMessage: () => sampleMessage,
    isTurnedOff: () => false,
    onViewChange(view, reason) {
      events.push({ view, reason });
    },
    onNotNow(message) {
      notNowCalls.push(message.id);
    },
    onNever(message) {
      neverCalls.push(message.id);
    },
  });

  // Mutating the caller's original view must not corrupt stored state.
  initialView.title = "Mutated title";
  initialView.announcement = "Mutated announcement";
  initialView.body.length = 0;

  assert.equal(controller.subscribed, true);
  assert.equal(controller.isReminderVisible(), false);
  assert.equal(controller.currentView().title, "Search results");
  assert.equal(controller.currentView().announcement, "1 item selected.");

  // Other session round is ignored.
  fake.emitRound("other-session");
  await flushMicrotasks();
  assert.equal(controller.isReminderVisible(), false);
  assert.equal(events.length, 0);

  // Eligible idle round shows the reminder view.
  fake.emitRound("session-1");
  await flushMicrotasks();

  assert.equal(controller.isReminderVisible(), true);
  assert.equal(events.length, 1);
  assert.equal(events[0].reason, "reminder-shown");

  const reminderUpdate = renderUpdate(controller.currentView());
  assert.equal(reminderUpdate.title, "Star on GitHub");
  assert.equal(reminderUpdate.announcement, null);
  assert.match(
    reminderUpdate.main,
    /<a href="https:\/\/github\.com\/CompleteTech-Skills\/ct-toolbelts" aria-label="Star CompleteTech-Skills\/ct-toolbelts on GitHub \(opens in a new tab\)" rel="noopener noreferrer" target="_blank">Star CompleteTech-Skills\/ct-toolbelts on GitHub<\/a>/,
  );
  assert.match(reminderUpdate.main, /Not now/);
  assert.match(reminderUpdate.main, /Don&#39;t ask again/);
  assert.equal(fake.openPickerCalls, 0);

  // Underlying view preserves its selection and announcement while reminder is visible.
  const underlying = controller.underlyingView();
  assert.equal(underlying.title, "Search results");
  assert.equal(underlying.announcement, "1 item selected.");
  const underlyingHtml = renderNodes(underlying.body);
  assert.match(underlyingHtml, /value="belt-alpha"/);
  assert.match(underlyingHtml, /checked/);

  // Invalid or mismatched answers keep the reminder visible.
  assert.equal(await controller.handleAnswer({}), null);
  assert.equal(
    await controller.handleAnswer({
      message: ["wrong-id"],
      answer: ["not-now"],
    }),
    null,
  );
  assert.equal(
    await controller.handleAnswer({
      message: [sampleMessage.id],
      answer: ["maybe"],
    }),
    null,
  );
  assert.equal(controller.isReminderVisible(), true);
  assert.deepEqual(notNowCalls, []);
  assert.deepEqual(neverCalls, []);

  // Not now dismisses the reminder and returns to the preserved underlying view.
  const dismissal = await controller.handleAnswer({
    message: [sampleMessage.id],
    answer: ["not-now"],
  });
  assert.ok(dismissal);
  assert.equal(dismissal.answer, "not-now");
  assert.equal(dismissal.view.title, "Search results");
  assert.equal(dismissal.view.announcement, "1 item selected.");
  assert.match(renderNodes(dismissal.view.body), /value="belt-alpha"/);
  assert.deepEqual(notNowCalls, ["msg-1"]);
  assert.deepEqual(neverCalls, []);
  assert.equal(controller.isReminderVisible(), false);
  assert.equal(controller.currentView().title, "Search results");
  assert.equal(events.length, 2);
  assert.equal(events[1].reason, "reminder-dismissed");
  assert.equal(events[1].view.announcement, "1 item selected.");
  assert.equal(fake.openPickerCalls, 0);

  await controller.dispose();
});

test("Don't ask again stays distinct from Not now and prevents future reminders when caller records opt-out", async () => {
  const fake = createFakeAdapter();
  const initialView = makePickerView(
    "Loaded items",
    "belt-beta",
    "2 items loaded.",
  );
  let turnedOff = false;
  let currentMessage = sampleMessage;
  const notNowCalls = [];
  const neverCalls = [];
  const events = [];

  const controller = startIdleReminderPickerReturn({
    adapter: fake.adapter,
    sessionId: "session-1",
    initialView,
    getMessage: () => currentMessage,
    isTurnedOff: () => turnedOff,
    onViewChange(view, reason) {
      events.push({ view, reason });
    },
    onNotNow(message) {
      notNowCalls.push(message.id);
    },
    onNever(message) {
      neverCalls.push(message.id);
      turnedOff = true;
    },
  });

  fake.emitRound("session-1");
  await flushMicrotasks();
  assert.equal(controller.isReminderVisible(), true);

  const dismissal = await controller.handleAnswer({
    message: [sampleMessage.id],
    answer: ["never"],
  });
  assert.ok(dismissal);
  assert.equal(dismissal.answer, "never");
  assert.equal(dismissal.view.title, "Loaded items");
  assert.equal(dismissal.view.announcement, "2 items loaded.");
  assert.deepEqual(notNowCalls, []);
  assert.deepEqual(neverCalls, ["msg-1"]);
  assert.equal(turnedOff, true);
  assert.equal(controller.isReminderVisible(), false);

  // Subsequent idle round with a new message stays suppressed.
  currentMessage = secondMessage;
  fake.emitRound("session-1");
  await flushMicrotasks();
  assert.equal(controller.isReminderVisible(), false);
  assert.equal(controller.currentView().title, "Loaded items");
  assert.equal(
    events.filter((event) => event.reason === "reminder-shown").length,
    1,
  );
  assert.equal(fake.openPickerCalls, 0);

  await controller.dispose();
});

test("returns to the latest supplied view when the underlying view refreshes while reminder is visible", async () => {
  const fake = createFakeAdapter();
  const initialView = makePickerView(
    "Search results",
    "belt-old",
    "1 item selected.",
  );
  const refreshedView = makePickerView(
    "Updated search results",
    "belt-new",
    "2 items selected.",
  );
  const events = [];

  const controller = startIdleReminderPickerReturn({
    adapter: fake.adapter,
    sessionId: "session-1",
    initialView,
    getMessage: () => sampleMessage,
    isTurnedOff: () => false,
    onViewChange(view, reason) {
      events.push({ view, reason });
    },
    onNotNow() {},
    onNever() {},
  });

  fake.emitRound("session-1");
  await flushMicrotasks();
  assert.equal(controller.isReminderVisible(), true);

  // Refresh while reminder is visible: reminder stays on screen, underlying view updates silently.
  controller.updateView(refreshedView);
  refreshedView.title = "Mutated after update";
  assert.equal(controller.isReminderVisible(), true);
  assert.equal(controller.currentView().title, "Star on GitHub");
  assert.equal(controller.underlyingView().title, "Updated search results");
  assert.equal(controller.underlyingView().announcement, "2 items selected.");
  assert.equal(events.length, 1);

  // Dismissing returns the latest supplied view.
  const dismissal = await controller.handleAnswer({
    message: [sampleMessage.id],
    answer: ["not-now"],
  });
  assert.ok(dismissal);
  assert.equal(dismissal.view.title, "Updated search results");
  assert.equal(dismissal.view.announcement, "2 items selected.");
  assert.match(renderNodes(dismissal.view.body), /value="belt-new"/);
  assert.equal(controller.currentView().title, "Updated search results");
  assert.equal(events.length, 2);
  assert.equal(events[1].reason, "reminder-dismissed");
  assert.equal(events[1].view.title, "Updated search results");

  // Updating while no reminder is visible immediately updates currentView and notifies.
  const nextView = makePickerView("Approval screen", "belt-final", "Ready.");
  controller.updateView(nextView);
  assert.equal(controller.currentView().title, "Approval screen");
  assert.equal(events.length, 3);
  assert.equal(events[2].reason, "view-updated");
  assert.equal(events[2].view.title, "Approval screen");

  await controller.dispose();
});

test("unsubscribed adapter reports reason, keeps supplied view, and ignores answers", async () => {
  const fake = createFakeAdapter({
    roundsSupported: false,
    roundsReason: "adapter-lacks-rounds",
  });
  const initialView = makePickerView("Settings", "belt-1", "Saved.");
  const events = [];

  const controller = startIdleReminderPickerReturn({
    adapter: fake.adapter,
    sessionId: "session-1",
    initialView,
    getMessage: () => sampleMessage,
    isTurnedOff: () => false,
    onViewChange(view, reason) {
      events.push({ view, reason });
    },
    onNotNow() {
      throw new Error("should not be called");
    },
    onNever() {
      throw new Error("should not be called");
    },
  });

  assert.equal(controller.subscribed, false);
  assert.equal(controller.reason, "adapter-lacks-rounds");
  controller.invalidateEligibility();
  assert.equal(controller.isReminderVisible(), false);
  assert.equal(controller.currentView().title, "Settings");
  assert.equal(
    await controller.handleAnswer({
      message: [sampleMessage.id],
      answer: ["not-now"],
    }),
    null,
  );

  controller.updateView(makePickerView("Settings updated", "belt-2", null));
  assert.equal(controller.currentView().title, "Settings updated");
  assert.equal(events.length, 1);
  assert.equal(events[0].reason, "view-updated");
  assert.equal(fake.openPickerCalls, 0);

  await controller.dispose();
});

test("absent or unknown people never show reminder or disturb underlying view", async () => {
  for (const scenario of [
    { presenceSupported: true, onPresence: async () => "absent" },
    { presenceSupported: true, onPresence: async () => "unknown" },
    { presenceSupported: false },
  ]) {
    const fake = createFakeAdapter(scenario);
    const initialView = makePickerView(
      "Search results",
      "belt-keep",
      "Selection kept.",
    );
    const events = [];

    const controller = startIdleReminderPickerReturn({
      adapter: fake.adapter,
      sessionId: "session-1",
      initialView,
      getMessage: () => sampleMessage,
      isTurnedOff: () => false,
      onViewChange(view, reason) {
        events.push({ view, reason });
      },
      onNotNow() {
        throw new Error("should not be called");
      },
      onNever() {
        throw new Error("should not be called");
      },
    });

    fake.emitRound("session-1");
    await flushMicrotasks();

    assert.equal(controller.isReminderVisible(), false);
    assert.equal(controller.currentView().title, "Search results");
    assert.equal(controller.currentView().announcement, "Selection kept.");
    assert.equal(events.length, 0);
    assert.equal(fake.openPickerCalls, 0);

    await controller.dispose();
  }
});

for (const change of ["departure", "opt-out"]) {
  test(`${change} during the fourth preference read leaves the reminder available for retry`, async (t) => {
    let presence = "present";
    let turnedOff = false;
    const fake = createFakeAdapter({ onPresence: async () => presence });
    const finalRead = deferred();
    let reads = 0;
    const events = [];
    const initialView = makePickerView("Search results", "belt-1", "Kept.");
    const controller = startIdleReminderPickerReturn({
      adapter: fake.adapter,
      sessionId: "session-1",
      initialView,
      getMessage: () => sampleMessage,
      isTurnedOff: async () => (++reads === 4 ? finalRead.promise : turnedOff),
      onViewChange: (_, reason) => events.push(reason),
      onNotNow() {},
      onNever() {},
    });
    t.after(() => controller.dispose());

    function updateEligibility(nextPresence, nextOptOut) {
      presence = nextPresence;
      turnedOff = nextOptOut;
      controller.invalidateEligibility();
    }

    fake.emitRound();
    await flushMicrotasks();
    assert.equal(reads, 4);
    assert.equal(fake.presenceCalls, 2);
    if (change === "departure") updateEligibility("absent", false);
    else updateEligibility("present", true);
    finalRead.resolve(false);
    await flushMicrotasks();
    assert.deepEqual(events, []);
    assert.equal(controller.isReminderVisible(), false);
    assert.deepEqual(controller.currentView(), initialView);

    updateEligibility("present", false);
    fake.emitRound();
    await flushMicrotasks();
    assert.equal(controller.isReminderVisible(), true);
    fake.emitRound();
    await flushMicrotasks();
    assert.deepEqual(events, ["reminder-shown"]);
  });
}

test("work started during pending presence check suppresses reminder", async () => {
  const presenceGate = deferred();
  const fake = createFakeAdapter({
    onPresence: () => presenceGate.promise,
  });
  const initialView = makePickerView("Active job", "belt-work", "Working.");

  const controller = startIdleReminderPickerReturn({
    adapter: fake.adapter,
    sessionId: "session-1",
    initialView,
    getMessage: () => sampleMessage,
    isTurnedOff: () => false,
    onNotNow() {},
    onNever() {},
  });

  fake.emitRound("session-1");
  await flushMicrotasks();
  controller.markWorkStarted();
  presenceGate.resolve("present");
  await flushMicrotasks();

  assert.equal(controller.isReminderVisible(), false);
  assert.equal(controller.currentView().title, "Active job");
  assert.equal(controller.currentView().announcement, "Working.");

  await controller.dispose();
});

test("render failure restores underlying view and reports error", async () => {
  const fake = createFakeAdapter();
  const errors = [];
  const initialView = makePickerView("Prior work", "belt-1", "Kept.");
  let current = sampleMessage;
  let shouldFail = true;

  const controller = startIdleReminderPickerReturn({
    adapter: fake.adapter,
    sessionId: "session-1",
    initialView,
    getMessage: () => current,
    isTurnedOff: () => false,
    onViewChange() {
      if (shouldFail) {
        return Promise.reject(new Error("panel unavailable"));
      }
      return undefined;
    },
    onNotNow() {
      throw new Error("should not dismiss failed reminder");
    },
    onNever() {
      throw new Error("should not dismiss failed reminder");
    },
    onError(error) {
      errors.push(error);
    },
  });

  fake.emitRound("session-1");
  await flushMicrotasks();

  assert.equal(errors.length, 1);
  assert.match(String(errors[0]), /panel unavailable/);
  assert.equal(controller.isReminderVisible(), false);
  assert.equal(controller.currentView().title, "Prior work");
  assert.equal(controller.currentView().announcement, "Kept.");
  assert.equal(
    await controller.handleAnswer({
      message: [sampleMessage.id],
      answer: ["not-now"],
    }),
    null,
  );

  // Subsequent eligible message can recover.
  shouldFail = false;
  current = secondMessage;
  fake.emitRound("session-1");
  await flushMicrotasks();
  assert.equal(controller.isReminderVisible(), true);

  await controller.dispose();
});

test("dispose unsubscribes once, clears active reminder, and ignores later updates or rounds", async () => {
  const fake = createFakeAdapter();
  const initialView = makePickerView("Prior work", "belt-1", "Kept.");
  const events = [];

  const controller = startIdleReminderPickerReturn({
    adapter: fake.adapter,
    sessionId: "session-1",
    initialView,
    getMessage: () => sampleMessage,
    isTurnedOff: () => false,
    onViewChange(view, reason) {
      events.push({ view, reason });
    },
    onNotNow() {
      throw new Error("should not be called after dispose");
    },
    onNever() {
      throw new Error("should not be called after dispose");
    },
  });

  fake.emitRound("session-1");
  await flushMicrotasks();
  assert.equal(controller.isReminderVisible(), true);
  assert.equal(fake.listenerCount, 1);

  await controller.dispose();
  await controller.dispose();

  assert.equal(fake.listenerCount, 0);
  assert.equal(fake.unsubscribedCount, 1);
  assert.equal(controller.isReminderVisible(), false);
  assert.equal(controller.currentView().title, "Prior work");
  assert.equal(
    await controller.handleAnswer({
      message: [sampleMessage.id],
      answer: ["not-now"],
    }),
    null,
  );

  controller.updateView(makePickerView("Ignored", "belt-2", null));
  assert.equal(controller.currentView().title, "Prior work");
  assert.equal(events.length, 1);

  fake.emitRound("session-1");
  await flushMicrotasks();
  assert.equal(controller.isReminderVisible(), false);
});

test("callback failure on dismissal still clears reminder and returns underlying view", async () => {
  const fake = createFakeAdapter();
  const initialView = makePickerView("Prior work", "belt-1", "Kept.");
  const events = [];

  const controller = startIdleReminderPickerReturn({
    adapter: fake.adapter,
    sessionId: "session-1",
    initialView,
    getMessage: () => sampleMessage,
    isTurnedOff: () => false,
    onViewChange(view, reason) {
      events.push({ view, reason });
    },
    async onNotNow() {
      throw new Error("callback failed");
    },
    onNever() {},
  });

  fake.emitRound("session-1");
  await flushMicrotasks();
  assert.equal(controller.isReminderVisible(), true);

  await assert.rejects(
    () =>
      controller.handleAnswer({
        message: [sampleMessage.id],
        answer: ["not-now"],
      }),
    /callback failed/,
  );

  assert.equal(controller.isReminderVisible(), false);
  assert.equal(controller.currentView().title, "Prior work");
  assert.equal(events.length, 2);
  assert.equal(events[1].reason, "reminder-dismissed");

  await controller.dispose();
});

test("validates view and callbacks before subscribing to adapter rounds", () => {
  const fake = createFakeAdapter();
  const validView = makePickerView("Ok", "belt-1", null);

  assert.throws(
    () =>
      startIdleReminderPickerReturn({
        adapter: fake.adapter,
        sessionId: "session-1",
        initialView: { title: "Missing body" },
        getMessage: () => sampleMessage,
        isTurnedOff: () => false,
        onNotNow() {},
        onNever() {},
      }),
    TypeError,
  );
  assert.throws(
    () =>
      startIdleReminderPickerReturn({
        adapter: fake.adapter,
        sessionId: "session-1",
        initialView: validView,
        getMessage: () => sampleMessage,
        isTurnedOff: () => false,
        onViewChange: "nope",
        onNotNow() {},
        onNever() {},
      }),
    TypeError,
  );
  assert.equal(fake.listenerCount, 0);
});

test("idle-reminder-picker-return source makes no network, openPicker, or settings writes", async () => {
  const testDir = path.dirname(fileURLToPath(import.meta.url));
  const sourcePath = path.join(
    testDir,
    "..",
    "packages",
    "picker",
    "src",
    "idle-reminder-picker-return.ts",
  );
  const source = await fs.readFile(sourcePath, "utf8");

  assert.doesNotMatch(source, /\bfetch\s*\(/);
  assert.doesNotMatch(source, /node:http|node:https/);
  assert.doesNotMatch(source, /node:fs/);
  assert.doesNotMatch(source, /openPicker/);
});
