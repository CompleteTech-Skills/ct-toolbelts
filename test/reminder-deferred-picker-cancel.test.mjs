import test from "node:test";
import assert from "node:assert/strict";
import { el, renderNodes } from "../packages/picker/src/picker-view.ts";
import { startIdleReminderPickerReturn } from "../packages/picker/src/idle-reminder-picker-return.ts";

const firstMessage = {
  id: "reminder-first",
  text: "If Tool Belts helped, you can star the repo on GitHub.",
  repo: "CompleteTech-Skills/ct-toolbelts",
};

const secondMessage = {
  id: "reminder-second",
  text: "Tool Belts is open source if you want to star it.",
  repo: "CompleteTech-Skills/ct-toolbelts",
};

function pickerView(title, value, announcement = null) {
  return {
    title,
    body: [
      el("form", {}, el("input", { name: "selection", value })),
      el("p", {}, `Picker state: ${value}`),
    ],
    announcement,
  };
}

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

function fakeAdapter(onPresence) {
  const listeners = new Set();
  const adapter = {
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
    presence: {
      supported: true,
      use: onPresence,
    },
  };
  return {
    adapter,
    emitRound(sessionId = "session-1") {
      for (const listener of [...listeners]) listener({ sessionId });
    },
  };
}

test("unrelated picker cancels preserve an idle reminder until one explicit dismissal", async () => {
  let currentMessage = firstMessage;
  let turnedOff = false;
  let present = true;
  let presenceCalls = 0;
  const fake = fakeAdapter(async () => {
    presenceCalls += 1;
    return present ? "present" : "absent";
  });
  const events = [];
  const agentOutputs = [];
  const notNow = [];
  const never = [];
  const pendingReturn = deferred();
  const controller = startIdleReminderPickerReturn({
    adapter: fake.adapter,
    sessionId: "session-1",
    initialView: pickerView("Search results", "initial", "Choose an item."),
    getMessage: () => currentMessage,
    isTurnedOff: () => turnedOff,
    onViewChange(view, reason) {
      events.push({ view, reason });
      if (
        reason === "reminder-shown" &&
        view.body.some(
          (node) =>
            typeof node === "object" &&
            node.children.includes(secondMessage.text),
        )
      )
        return pendingReturn.promise;
    },
    onNotNow(message) {
      notNow.push(message.id);
    },
    onNever(message) {
      never.push(message.id);
      turnedOff = true;
    },
  });

  fake.emitRound();
  await flush();
  assert.equal(controller.isReminderVisible(), true);
  assert.equal(events[0].reason, "reminder-shown");
  assert.match(renderNodes(controller.currentView().body), /star the repo/);

  // Repeatedly open and cancel other forms while the reminder is outstanding.
  for (const [index, title] of [
    "Filter results",
    "Choose a source",
    "Review selection",
  ].entries()) {
    const unrelatedView = pickerView(
      title,
      `value-${index}`,
      `Screen ${index + 1}.`,
    );
    controller.updateView(unrelatedView);
    const canceledResult = await controller.handleAnswer({
      action: ["cancel-picker-form"],
      selection: [`value-${index}`],
    });
    agentOutputs.push(canceledResult);
    assert.equal(canceledResult, null);
    assert.equal(controller.isReminderVisible(), true);
    assert.equal(controller.underlyingView().title, title);
    assert.equal(turnedOff, false);
  }

  assert.deepEqual(notNow, []);
  assert.deepEqual(never, []);
  assert.equal(presenceCalls, 1);

  // The reminder answer, unlike an unrelated form cancel, is handled once.
  const dismissal = await controller.handleAnswer({
    action: ["reminder-not-now"],
    message: [firstMessage.id],
    answer: ["not-now"],
  });
  agentOutputs.push(dismissal);
  assert.equal(dismissal.answer, "not-now");
  assert.equal(dismissal.view.title, "Review selection");
  assert.equal(dismissal.view.announcement, "Screen 3.");
  assert.deepEqual(notNow, [firstMessage.id]);
  assert.deepEqual(never, []);
  assert.equal(
    await controller.handleAnswer({
      message: [firstMessage.id],
      answer: ["not-now"],
    }),
    null,
  );
  assert.deepEqual(notNow, [firstMessage.id]);
  assert.equal(controller.isReminderVisible(), false);

  // A later reminder waits for a new idle, present round.
  currentMessage = secondMessage;
  present = false;
  fake.emitRound();
  await flush();
  assert.equal(controller.isReminderVisible(), false);
  assert.equal(presenceCalls, 2);

  present = true;
  fake.emitRound();
  await flush();
  assert.equal(controller.isReminderVisible(), true);
  assert.equal(events.at(-1).reason, "reminder-shown");
  assert.match(renderNodes(controller.currentView().body), /want to star it/);

  // Work resumes during the reminder return; disposal wins before its callback resolves.
  controller.markWorkStarted();
  fake.emitRound();
  await controller.dispose();
  pendingReturn.resolve();
  await flush();
  assert.equal(controller.isReminderVisible(), false);
  assert.deepEqual(
    events.map(({ reason }) => reason),
    // Work resumption explicitly dismisses the later reminder as well.
    [
      "reminder-shown",
      "reminder-dismissed",
      "reminder-shown",
      "reminder-dismissed",
    ],
  );

  // Reminder content stays in picker callbacks and never enters agent-facing results.
  assert.deepEqual(agentOutputs.slice(0, 3), [null, null, null]);
  assert.equal(
    renderNodes(dismissal.view.body).includes(firstMessage.text),
    false,
  );
  assert.equal(agentOutputs[3].view.title, "Review selection");
  assert.equal(JSON.stringify(agentOutputs).includes(firstMessage.text), false);
});
