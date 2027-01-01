import assert from "node:assert/strict";
import test from "node:test";
import {
  createRoundSaveCoordinator,
  SAVE_QUESTION_NOT_DISPLAYED,
} from "../packages/core/src/round-save-coordinator.ts";
import {
  openSaveMemory,
  setKey,
} from "../packages/core/src/save-question-timing.ts";

function memoryFile() {
  let text;
  return {
    async read() {
      return text;
    },
    async replace(next) {
      text = next;
    },
    snapshot() {
      return text;
    },
  };
}

function syntheticEventStore(initialEvents) {
  const events = [...initialEvents];
  return {
    async record(event) {
      events.push(event);
      return event;
    },
    list: () => events,
  };
}

const helper = {
  ref: { kind: "skill", id: "skill:helper" },
  item: {
    kind: "skill",
    name: "helper",
    repo: "github.com/example/helper",
    path: "skills/helper",
    commit: "a".repeat(40),
  },
};

const lintOne = {
  ref: { kind: "skill", id: "skill:lint-one" },
  item: {
    kind: "skill",
    name: "lint",
    repo: "github.com/example/lint-one",
    path: "skills/lint",
    commit: "b".repeat(40),
  },
};

const lintTwo = {
  ref: { kind: "skill", id: "skill:lint-two" },
  item: {
    kind: "skill",
    name: "lint",
    repo: "github.com/example/lint-two",
    path: "skills/lint",
    commit: "c".repeat(40),
  },
};

function makeEvents() {
  return [
    { type: "load", item: helper.ref, cause: "user", round: 1 },
    { type: "load", item: lintOne.ref, cause: "user", round: 1 },
    { type: "load", item: lintTwo.ref, cause: "user", round: 1 },
    { type: "use", item: lintOne.ref, round: 1 },
    { type: "round-end", round: 1 },
    { type: "round-end", round: 2 },
  ];
}

function summarizeQuestion(question, eligible) {
  return {
    eligible: eligible.map(({ id }) => id),
    items: question.items.map(({ ref, label, checked, item }) => ({
      id: ref.id,
      label,
      checked,
      repo: item.repo,
      commit: item.commit,
    })),
  };
}

test("rebuilds question with current identities and first-use evidence after belt member exchange", async () => {
  const project = "exchange-project";
  const disk = memoryFile();
  const baseMemory = openSaveMemory(disk);
  const claims = [];
  const memory = {
    ...baseMemory,
    async claimAsk(targetProject, items) {
      claims.push(items.map(({ id }) => id));
      return baseMemory.claimAsk(targetProject, items);
    },
  };

  let belt = [lintTwo.ref];
  let available = [helper, lintOne, lintTwo];
  const questions = [];
  const presentations = [];
  const answers = [];

  const coordinator = createRoundSaveCoordinator({
    project,
    events: syntheticEventStore(makeEvents()),
    memory,
    beltItems: () => belt,
    candidates: () => available,
    present(question, eligible) {
      questions.push(question);
      presentations.push(summarizeQuestion(question, eligible));
      return presentations.length === 1
        ? SAVE_QUESTION_NOT_DISPLAYED
        : { choice: "not-now" };
    },
    onAnswer(question, answer) {
      answers.push({ question, answer });
    },
  });

  // First attempt after round two: belt covers lintTwo, so helper and lintOne are eligible.
  assert.deepEqual(await coordinator.check(), {
    status: "not-displayed",
    items: [helper.ref, lintOne.ref],
  });
  assert.deepEqual(presentations, [
    {
      eligible: [helper.ref.id, lintOne.ref.id],
      items: [
        {
          id: helper.ref.id,
          label: "helper",
          checked: false,
          repo: helper.item.repo,
          commit: helper.item.commit,
        },
        {
          id: lintOne.ref.id,
          label: "lint",
          checked: true,
          repo: lintOne.item.repo,
          commit: lintOne.item.commit,
        },
      ],
    },
  ]);
  assert.equal(answers.length, 0);

  // Exchange which namesake the belt covers; eligible count stays two.
  belt = [lintOne.ref];
  assert.deepEqual(await coordinator.check(), {
    status: "presented",
    items: [helper.ref, lintTwo.ref],
    optedOut: false,
  });
  assert.equal(questions.length, 2);
  assert.notEqual(questions[0], questions[1]);
  assert.deepEqual(presentations[1], {
    eligible: [helper.ref.id, lintTwo.ref.id],
    items: [
      {
        id: helper.ref.id,
        label: "helper",
        checked: false,
        repo: helper.item.repo,
        commit: helper.item.commit,
      },
      {
        id: lintTwo.ref.id,
        label: "lint",
        checked: false,
        repo: lintTwo.item.repo,
        commit: lintTwo.item.commit,
      },
    ],
  });
  assert.equal(answers.length, 1);
  assert.equal(answers[0].question, questions[1]);
  assert.deepEqual(answers[0].answer, { choice: "not-now" });

  // Repeat check with reordered candidates: the presented set is asked about once.
  available = [lintTwo, lintOne, helper];
  assert.deepEqual(await coordinator.check(), {
    status: "skipped",
    reason: "already-asked",
  });
  assert.equal(presentations.length, 2);
  assert.deepEqual(claims, [
    [helper.ref.id, lintOne.ref.id],
    [helper.ref.id, lintTwo.ref.id],
  ]);

  const saved = JSON.parse(disk.snapshot());
  const projectEntries = Object.values(saved.projects);
  assert.equal(projectEntries.length, 1);
  assert.equal(projectEntries[0].optedOut, false);
  assert.deepEqual(projectEntries[0].asked, [
    setKey([helper.ref, lintOne.ref]),
    setKey([helper.ref, lintTwo.ref]),
  ]);
});

test("skips retry after belt member exchange when project opts out before retry", async () => {
  const project = "exchange-opt-out-project";
  const disk = memoryFile();
  const memory = openSaveMemory(disk);

  let belt = [lintTwo.ref];
  let available = [helper, lintOne, lintTwo];
  const presentations = [];
  const answers = [];

  const coordinator = createRoundSaveCoordinator({
    project,
    events: syntheticEventStore(makeEvents()),
    memory,
    beltItems: () => belt,
    candidates: () => available,
    present(question, eligible) {
      presentations.push(summarizeQuestion(question, eligible));
      return SAVE_QUESTION_NOT_DISPLAYED;
    },
    onAnswer(question, answer) {
      answers.push({ question, answer });
    },
  });

  assert.deepEqual(await coordinator.check(), {
    status: "not-displayed",
    items: [helper.ref, lintOne.ref],
  });
  assert.equal(presentations.length, 1);
  assert.equal(answers.length, 0);

  // Exchange belt membership and opt out the project before retry.
  belt = [lintOne.ref];
  available = [lintTwo, helper, lintOne];
  await memory.optOut(project);

  assert.deepEqual(await coordinator.check(), {
    status: "skipped",
    reason: "opted-out",
  });
  assert.equal(presentations.length, 1);
  assert.equal(answers.length, 0);

  // Switching back with reordered candidates remains opted out.
  belt = [lintTwo.ref];
  available = [lintOne, lintTwo, helper];
  assert.deepEqual(await coordinator.check(), {
    status: "skipped",
    reason: "opted-out",
  });
  assert.equal(presentations.length, 1);
  assert.equal(answers.length, 0);

  const saved = JSON.parse(disk.snapshot());
  const projectEntries = Object.values(saved.projects);
  assert.equal(projectEntries.length, 1);
  assert.equal(projectEntries[0].optedOut, true);
  assert.deepEqual(projectEntries[0].asked, [
    setKey([helper.ref, lintOne.ref]),
  ]);
});
