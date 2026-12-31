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

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

function makeReminder(id, text = "If Tool Belts helped, consider starring.") {
  return {
    id,
    text,
    repo: "CompleteTech-Skills/ct-toolbelts",
  };
}

function findElements(nodes, predicate) {
  const matches = [];
  if (!Array.isArray(nodes)) return matches;
  for (const node of nodes) {
    if (!node || typeof node !== "object") continue;
    if (predicate(node)) matches.push(node);
    if (Array.isArray(node.children)) {
      matches.push(...findElements(node.children, predicate));
    }
  }
  return matches;
}

function assertPickerViewWithoutAutoNavigation(view, reminder) {
  assert.equal(view.title, "Star on GitHub");
  assert.equal(view.announcement, null);

  const links = findElements(view.body, (node) => node.tag === "a");
  assert.equal(links.length, 1);
  assert.equal(links[0].attrs?.href, `https://github.com/${reminder.repo}`);
  assert.match(String(links[0].attrs?.["aria-label"]), /new tab/i);

  const forms = findElements(view.body, (node) => node.tag === "form");
  assert.equal(forms.length, 2);
  const actions = forms.map((form) => {
    assert.equal(form.attrs?.action, undefined);
    const inputs = findElements(
      form.children,
      (node) =>
        node.tag === "input" &&
        node.attrs?.type === "hidden" &&
        node.attrs?.name === "action",
    );
    assert.equal(inputs.length, 1);
    return inputs[0].attrs?.value;
  });
  assert.deepEqual(actions, ["reminder-not-now", "reminder-never"]);
}

function createFakeAdapter(initialPresence = "present") {
  const listeners = new Set();
  const retired = [];
  let presenceHandler = async () => initialPresence;
  let presenceCalls = 0;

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
      async use() {
        presenceCalls += 1;
        return presenceHandler();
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
    setPresence(value) {
      presenceHandler = async () => value;
    },
    setPresenceHandler(fn) {
      presenceHandler = fn;
    },
    get presenceCalls() {
      return presenceCalls;
    },
    get activeListenerCount() {
      return listeners.size;
    },
    get retiredCount() {
      return retired.length;
    },
  };
}

test("overlapping round-end while show is unresolved displays once, Not now targets only visible message, and fresh message remains deliverable", async () => {
  const fake = createFakeAdapter("present");
  const firstReminder = makeReminder("reminder-1");
  const freshReminder = makeReminder("reminder-2", "Fresh star reminder.");
  let pendingMessage = firstReminder;

  const firstShow = deferred();
  const freshShow = deferred();
  const shown = [];
  const notNow = [];
  const never = [];
  const errors = [];
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error("no network or link navigation allowed");
  };

  try {
    const delivery = startReminderIdleDelivery({
      adapter: fake.adapter,
      sessionId: "session-1",
      getMessage: () => pendingMessage,
      isTurnedOff: () => false,
      show(view, message) {
        shown.push({ view, message });
        return shown.length === 1 ? firstShow.promise : freshShow.promise;
      },
      onNotNow(message) {
        notNow.push(message);
      },
      onNever(message) {
        never.push(message);
      },
      onError(error) {
        errors.push(error);
      },
    });

    assert.equal(delivery.subscribed, true);

    // First round-end starts an unresolved display.
    fake.emitRound("session-1");
    await flush();
    assert.equal(shown.length, 1);
    assert.equal(shown[0].message, firstReminder);
    assertPickerViewWithoutAutoNavigation(shown[0].view, firstReminder);

    // Second overlapping round-end for the same session with the same reminder must not duplicate it.
    fake.emitRound("session-1");
    await flush();
    assert.equal(shown.length, 1);

    // A round-end for another session is ignored.
    fake.emitRound("session-other");
    await flush();
    assert.equal(shown.length, 1);

    // Answering a non-visible message has no effect.
    assert.equal(
      await delivery.handleAnswer({
        message: [freshReminder.id],
        answer: ["not-now"],
      }),
      null,
    );
    assert.deepEqual(notNow, []);
    assert.deepEqual(never, []);

    // Not now applies only to the currently visible message.
    assert.equal(
      await delivery.handleAnswer({
        message: [firstReminder.id],
        answer: ["not-now"],
      }),
      "not-now",
    );
    assert.deepEqual(notNow, [firstReminder]);
    assert.deepEqual(never, []);

    // Resolve the first show callback after the answer; duplicate answers are ignored.
    firstShow.resolve();
    await flush();
    assert.equal(
      await delivery.handleAnswer({
        message: [firstReminder.id],
        answer: ["not-now"],
      }),
      null,
    );
    assert.deepEqual(notNow, [firstReminder]);

    // The already-shown reminder cannot be displayed again on a later idle turn.
    fake.emitRound("session-1");
    await flush();
    assert.equal(shown.length, 1);

    // A fresh message on the next idle turn remains deliverable.
    pendingMessage = freshReminder;
    fake.emitRound("session-1");
    await flush();
    assert.equal(shown.length, 2);
    assert.equal(shown[1].message, freshReminder);
    assertPickerViewWithoutAutoNavigation(shown[1].view, freshReminder);

    // Verify Not now applies only to the new visible message.
    assert.equal(
      await delivery.handleAnswer({
        message: [firstReminder.id],
        answer: ["not-now"],
      }),
      null,
    );
    assert.equal(
      await delivery.handleAnswer({
        message: [freshReminder.id],
        answer: ["not-now"],
      }),
      "not-now",
    );
    assert.deepEqual(notNow, [firstReminder, freshReminder]);
    assert.deepEqual(never, []);

    freshShow.resolve();
    await flush();
    await delivery.dispose();

    assert.equal(fake.activeListenerCount, 0);
    assert.equal(fake.retiredCount, 1);
    assert.equal(fetchCalls, 0);
    assert.deepEqual(errors, []);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("overlapping round-ends during pending presence only show once when present", async () => {
  const fake = createFakeAdapter("present");
  const firstPresence = deferred();
  const secondPresence = deferred();
  const presenceQueue = [firstPresence.promise, secondPresence.promise];
  fake.setPresenceHandler(() => {
    const next = presenceQueue.shift();
    if (!next) throw new Error("unexpected presence call");
    return next;
  });

  const reminder = makeReminder("reminder-overlap-presence");
  const shown = [];
  const delivery = startReminderIdleDelivery({
    adapter: fake.adapter,
    sessionId: "session-1",
    getMessage: () => reminder,
    isTurnedOff: () => false,
    show(view, message) {
      shown.push({ view, message });
    },
    onNotNow() {},
    onNever() {},
  });

  fake.emitRound("session-1");
  await flush();
  fake.emitRound("session-1");
  await flush();
  assert.equal(fake.presenceCalls, 2);
  assert.equal(shown.length, 0);

  // Stale first round finishes present but must not display because generation moved on.
  firstPresence.resolve("present");
  await flush();
  assert.equal(shown.length, 0);

  // Latest round finishes present and displays once.
  secondPresence.resolve("present");
  await flush();
  assert.equal(shown.length, 1);
  assert.equal(shown[0].message, reminder);
  assertPickerViewWithoutAutoNavigation(shown[0].view, reminder);

  await delivery.dispose();
});

test("another session, absence, and disposal prevent duplicate or unwanted displays", async () => {
  const fake = createFakeAdapter("absent");
  const reminder = makeReminder("reminder-gated");
  const unresolvedShow = deferred();
  let getMessageCalls = 0;
  const shown = [];
  const notNow = [];
  const never = [];
  const errors = [];

  const delivery = startReminderIdleDelivery({
    adapter: fake.adapter,
    sessionId: "session-1",
    getMessage: () => {
      getMessageCalls += 1;
      return reminder;
    },
    isTurnedOff: () => false,
    show(view, message) {
      shown.push({ view, message });
      return unresolvedShow.promise;
    },
    onNotNow(message) {
      notNow.push(message);
    },
    onNever(message) {
      never.push(message);
    },
    onError(error) {
      errors.push(error);
    },
  });

  // Other session does nothing at all.
  fake.emitRound("session-other");
  await flush();
  assert.equal(getMessageCalls, 0);
  assert.equal(fake.presenceCalls, 0);
  assert.equal(shown.length, 0);

  // Absence blocks display without consuming the reminder.
  fake.emitRound("session-1");
  await flush();
  assert.equal(fake.presenceCalls, 1);
  assert.equal(shown.length, 0);

  // Confirming presence allows the pending reminder to show once.
  fake.setPresence("present");
  fake.emitRound("session-1");
  await flush();
  assert.equal(shown.length, 1);
  assert.equal(shown[0].message, reminder);
  assertPickerViewWithoutAutoNavigation(shown[0].view, reminder);

  // Dispose while the display promise is still unresolved.
  await delivery.dispose();
  assert.equal(fake.activeListenerCount, 0);
  assert.equal(fake.retiredCount, 1);

  // Post-disposal round-end and answer have no effect.
  const messageCallsAtDispose = getMessageCalls;
  fake.emitRound("session-1");
  await flush();
  assert.equal(getMessageCalls, messageCallsAtDispose);
  assert.equal(shown.length, 1);
  assert.equal(
    await delivery.handleAnswer({
      message: [reminder.id],
      answer: ["not-now"],
    }),
    null,
  );
  assert.deepEqual(notNow, []);
  assert.deepEqual(never, []);

  // Settling the unresolved show callback after disposal triggers no callback or rejection.
  unresolvedShow.resolve();
  await flush();
  assert.deepEqual(notNow, []);
  assert.deepEqual(never, []);
  assert.deepEqual(errors, []);
});
