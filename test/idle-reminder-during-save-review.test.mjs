import assert from "node:assert/strict";
import test from "node:test";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";
import {
  saveQuestionAnswer,
  saveQuestionView,
} from "../packages/picker/src/save-belt-screen.ts";
import { startIdleReminderPickerReturn } from "../packages/picker/src/idle-reminder-picker-return.ts";

const reminder = {
  id: "synthetic-idle-reminder",
  text: "Synthetic optional reminder content.",
  repo: "example/tools",
};

const candidateA = {
  ref: { kind: "skill", id: "skill:alpha" },
  item: {
    kind: "skill",
    name: "alpha",
    repo: "github.com/example/skills",
    path: "skills/alpha",
    commit: "a".repeat(40),
  },
};
const candidateB = {
  ref: { kind: "tool", id: "tool:beta" },
  item: {
    kind: "tool",
    server: "beta-tools",
    package: "npm:example/beta-tools@1.0.0",
    tools: [
      {
        name: "beta",
        fingerprint: `sha256:${"b".repeat(64)}`,
      },
    ],
  },
};
const candidateC = {
  ref: { kind: "skill", id: "skill:gamma" },
  item: {
    kind: "skill",
    name: "gamma",
    repo: "github.com/example/skills",
    path: "skills/gamma",
    commit: "c".repeat(40),
  },
};

function question(candidates, used) {
  return buildSaveQuestion({
    candidates,
    events: used.map((item) => ({
      type: "use",
      item: item.ref,
      time: "2026-12-30T10:00:00.000Z",
      round: 1,
    })),
    job: "release prep",
    takenNames: [],
  });
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function createAdapter() {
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
    emit(sessionId = "save-session") {
      for (const listener of [...listeners]) listener({ sessionId });
    },
  };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

function valuesFor(question, name, indexes) {
  return {
    action: ["save-question-answer"],
    choice: ["save"],
    name: [name],
    selected: indexes,
  };
}

function checkedIndexes(view) {
  return [
    ...renderUpdate(view).main.matchAll(
      /<input[^>]*name="selected"[^>]*value="([0-9]+)"[^>]*checked[^>]*>/g,
    ),
  ].map((match) => match[1]);
}

for (const choice of ["not-now", "never"]) {
  test(`${choice} returns the refreshed edited save draft and never submits it`, async (t) => {
    const fake = createAdapter();
    const firstQuestion = question([candidateA, candidateB], [candidateA]);
    const firstDraft = saveQuestionView(firstQuestion, {
      name: "first-draft",
      selected: [firstQuestion.items[0].ref],
    });
    const events = [];
    const callbacks = { notNow: 0, never: 0, save: 0 };
    let liveQuestion = firstQuestion;
    let liveDraft = firstDraft;
    const controller = startIdleReminderPickerReturn({
      adapter: fake.adapter,
      sessionId: "save-session",
      initialView: firstDraft,
      getMessage: () => reminder,
      isTurnedOff: () => false,
      onViewChange(view, reason) {
        events.push({ view, reason });
      },
      onNotNow() {
        callbacks.notNow += 1;
      },
      onNever() {
        callbacks.never += 1;
      },
    });
    t.after(() => controller.dispose());

    fake.emit();
    await settle();
    assert.equal(controller.isReminderVisible(), true);
    assert.match(
      renderUpdate(controller.currentView()).main,
      /Synthetic optional reminder content/,
    );

    // The live save question changes underneath the optional reminder. The
    // user has unchecked alpha and checked beta, and edited the suggested name.
    liveQuestion = question(
      [candidateA, candidateB, candidateC],
      [candidateA, candidateC],
    );
    liveDraft = saveQuestionView(liveQuestion, {
      name: "edited-release-belt",
      selected: [liveQuestion.items[1].ref, liveQuestion.items[2].ref],
    });
    controller.updateView(liveDraft);
    assert.equal(controller.isReminderVisible(), true);

    const answer = await controller.handleAnswer({
      message: [reminder.id],
      answer: [choice],
    });
    assert.ok(answer);
    assert.equal(answer.answer, choice);
    assert.equal(answer.view.title, "Save a belt");
    assert.match(renderUpdate(answer.view).main, /value="edited-release-belt"/);
    assert.deepEqual(checkedIndexes(answer.view), ["1", "2"]);
    const resumedSelection = saveQuestionAnswer(
      liveQuestion,
      valuesFor(
        liveQuestion,
        "edited-release-belt",
        checkedIndexes(answer.view),
      ),
    ).selected;
    assert.strictEqual(resumedSelection[0], liveQuestion.items[1].ref);
    assert.strictEqual(resumedSelection[1], liveQuestion.items[2].ref);
    assert.deepEqual(callbacks, {
      notNow: choice === "not-now" ? 1 : 0,
      never: choice === "never" ? 1 : 0,
      save: 0,
    });
    assert.deepEqual(Object.keys(answer).sort(), ["answer", "view"]);
    assert.doesNotMatch(
      JSON.stringify(answer.view),
      /Synthetic optional reminder content/,
    );
    assert.equal(events.at(-1).reason, "reminder-dismissed");
    assert.equal(events.at(-1).view.title, "Save a belt");
    await controller.dispose();
  });
}

test("resumed work cancels a reminder while its message is being retrieved", async (t) => {
  const fake = createAdapter();
  const message = deferred();
  const currentQuestion = question([candidateA, candidateB], [candidateA]);
  const draft = saveQuestionView(currentQuestion, {
    name: "work-in-progress",
    selected: [currentQuestion.items[1].ref],
  });
  const events = [];
  const controller = startIdleReminderPickerReturn({
    adapter: fake.adapter,
    sessionId: "save-session",
    initialView: draft,
    getMessage: () => message.promise,
    isTurnedOff: () => false,
    onViewChange: (view, reason) => events.push({ view, reason }),
    onNotNow() {
      assert.fail("no reminder answer expected");
    },
    onNever() {
      assert.fail("no reminder answer expected");
    },
  });
  t.after(() => controller.dispose());

  fake.emit();
  await settle();
  controller.markWorkStarted();
  message.resolve(reminder);
  await settle();

  assert.equal(controller.isReminderVisible(), false);
  assert.equal(controller.currentView().title, "Save a belt");
  assert.match(
    renderUpdate(controller.currentView()).main,
    /value="work-in-progress"/,
  );
  assert.deepEqual(checkedIndexes(controller.currentView()), ["1"]);
  assert.deepEqual(events, []);
});

test("lost presence invalidates pending message retrieval without showing reminder content", async (t) => {
  const fake = createAdapter();
  const message = deferred();
  let presence = "present";
  fake.adapter.presence.use = async () => presence;
  const currentQuestion = question([candidateA, candidateB], [candidateA]);
  const draft = saveQuestionView(currentQuestion, {
    name: "presence-review",
    selected: [currentQuestion.items[0].ref],
  });
  const events = [];
  const controller = startIdleReminderPickerReturn({
    adapter: fake.adapter,
    sessionId: "save-session",
    initialView: draft,
    getMessage: () => message.promise,
    isTurnedOff: () => false,
    onViewChange: (view, reason) => events.push({ view, reason }),
    onNotNow() {
      assert.fail("no reminder answer expected");
    },
    onNever() {
      assert.fail("no reminder answer expected");
    },
  });
  t.after(() => controller.dispose());

  fake.emit();
  await settle();
  presence = "absent";
  controller.invalidateEligibility();
  message.resolve(reminder);
  await settle();

  assert.equal(controller.isReminderVisible(), false);
  assert.equal(controller.currentView().title, "Save a belt");
  assert.match(
    renderUpdate(controller.currentView()).main,
    /value="presence-review"/,
  );
  assert.deepEqual(checkedIndexes(controller.currentView()), ["0"]);
  assert.deepEqual(events, []);
});
