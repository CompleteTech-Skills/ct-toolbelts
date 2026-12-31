import test from "node:test";
import assert from "node:assert/strict";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";
import { startIdleReminderPickerReturn } from "../packages/picker/src/idle-reminder-picker-return.ts";

const oldMessage = {
  id: "old-reminder",
  text: "Old reminder text.",
  repo: "old-owner/old-repo",
};

const currentMessage = {
  id: "current-reminder",
  text: "Current reminder text.",
  repo: "CompleteTech-Skills/ct-toolbelts",
};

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

function createAdapter(onPresence = async () => "present") {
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
      presence: { supported: true, use: onPresence },
    },
    emit() {
      for (const listener of [...listeners]) {
        listener({ sessionId: "same-session" });
      }
    },
  };
}

function createController(fake, options) {
  return startIdleReminderPickerReturn({
    adapter: fake.adapter,
    sessionId: "same-session",
    initialView: { title: "Picker", body: [], announcement: null },
    onNotNow: options.onNotNow ?? (() => {}),
    onNever: options.onNever ?? (() => {}),
    ...options,
  });
}

test("replacement idle subscription owns the view and dismissal while the old lookup is pending", async () => {
  const oldLookup = deferred();
  const replacementLookup = deferred();
  const fake = createAdapter();
  const shown = [];
  const notNow = [];
  const never = [];

  const old = createController(fake, {
    getMessage: () => oldLookup.promise,
    isTurnedOff: () => false,
  });
  fake.emit();
  await flush();

  await old.dispose();
  const replacement = createController(fake, {
    getMessage: () => replacementLookup.promise,
    isTurnedOff: () => false,
    onViewChange(view, reason) {
      if (reason === "reminder-shown") shown.push(view);
    },
    onNotNow: (message) => notNow.push(message.id),
    onNever: (message) => never.push(message.id),
  });

  fake.emit();
  await flush();
  replacementLookup.resolve(currentMessage);
  await flush();

  assert.equal(replacement.isReminderVisible(), true);
  assert.equal(shown.length, 1);
  const rendered = renderUpdate(replacement.currentView()).main;
  assert.match(
    rendered,
    /https:\/\/github\.com\/CompleteTech-Skills\/ct-toolbelts/,
  );
  assert.match(rendered, /Star CompleteTech-Skills\/ct-toolbelts on GitHub/);
  assert.match(rendered, /Not now/);
  assert.match(rendered, /Don&#39;t ask again/);

  // Rendering exposes the link in the view; no adapter navigation callback is invoked.
  assert.equal(fake.adapter.openPicker.supported, false);

  oldLookup.resolve(oldMessage);
  await flush();
  assert.equal(shown.length, 1);
  assert.equal(replacement.currentView().title, "Star on GitHub");
  assert.equal(
    await old.handleAnswer({
      message: [currentMessage.id],
      answer: ["never"],
    }),
    null,
  );

  const dismissal = await replacement.handleAnswer({
    message: [currentMessage.id],
    answer: ["not-now"],
  });
  assert.equal(dismissal?.answer, "not-now");
  assert.deepEqual(notNow, [currentMessage.id]);
  assert.deepEqual(never, []);
  assert.equal(replacement.isReminderVisible(), false);

  await replacement.dispose();
});

test("replacement suppresses a late old lookup when the person is absent", async () => {
  const oldLookup = deferred();
  const fake = createAdapter(async () => "absent");
  const shown = [];
  const old = createController(fake, {
    getMessage: () => oldLookup.promise,
    isTurnedOff: () => false,
  });
  fake.emit();
  await flush();
  await old.dispose();

  const replacement = createController(fake, {
    getMessage: () => currentMessage,
    isTurnedOff: () => false,
    onViewChange(view, reason) {
      if (reason === "reminder-shown") shown.push(view);
    },
  });
  fake.emit();
  await flush();
  oldLookup.resolve(oldMessage);
  await flush();

  assert.deepEqual(shown, []);
  assert.equal(replacement.isReminderVisible(), false);
  await old.dispose();
  await replacement.dispose();
});

test("replacement suppresses delivery when work restarts before its lookup resolves", async () => {
  const oldLookup = deferred();
  const replacementLookup = deferred();
  const fake = createAdapter();
  const shown = [];
  const old = createController(fake, {
    getMessage: () => oldLookup.promise,
    isTurnedOff: () => false,
  });
  fake.emit();
  await flush();
  await old.dispose();

  const replacement = createController(fake, {
    getMessage: () => replacementLookup.promise,
    isTurnedOff: () => false,
    onViewChange(view, reason) {
      if (reason === "reminder-shown") shown.push(view);
    },
  });
  fake.emit();
  await flush();
  replacement.markWorkStarted();
  replacementLookup.resolve(currentMessage);
  oldLookup.resolve(oldMessage);
  await flush();

  assert.deepEqual(shown, []);
  assert.equal(replacement.isReminderVisible(), false);
  await old.dispose();
  await replacement.dispose();
});

test("replacement rechecks opt-out after its presence lookup", async () => {
  const oldLookup = deferred();
  const presenceLookup = deferred();
  const fake = createAdapter(() => presenceLookup.promise);
  const shown = [];
  let turnedOff = false;
  const old = createController(fake, {
    getMessage: () => oldLookup.promise,
    isTurnedOff: () => false,
  });
  fake.emit();
  await flush();
  await old.dispose();

  const replacement = createController(fake, {
    getMessage: () => currentMessage,
    isTurnedOff: () => turnedOff,
    onViewChange(view, reason) {
      if (reason === "reminder-shown") shown.push(view);
    },
  });
  fake.emit();
  await flush();
  turnedOff = true;
  presenceLookup.resolve("present");
  oldLookup.resolve(oldMessage);
  await flush();

  assert.deepEqual(shown, []);
  assert.equal(replacement.isReminderVisible(), false);
  await old.dispose();
  await replacement.dispose();
});
