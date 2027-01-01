import assert from "node:assert/strict";
import test from "node:test";
import { createRoundSaveCoordinator } from "../packages/core/src/round-save-coordinator.ts";
import { explainSaveQuestionRound } from "../packages/core/src/save-question-round-explanation.ts";
import {
  completedRoundPrefix,
  openSaveMemory,
} from "../packages/core/src/save-question-timing.ts";

function createMemoryFile(initial) {
  let text = initial;
  let reads = 0;
  let writes = 0;
  return {
    async read() {
      reads++;
      return text;
    },
    async replace(value) {
      writes++;
      text = value;
    },
    reads: () => reads,
    writes: () => writes,
    snapshot: () => text,
  };
}

function createEventStore(initial = []) {
  const events = [...initial];
  let round = 1;
  for (const event of events) {
    if (event.type === "round-end") round = event.round + 1;
  }
  let tick = events.length;
  return {
    async record(input) {
      tick++;
      const stored = Object.freeze({
        ...input,
        round,
        time: `2026-12-31T00:00:${String(tick).padStart(2, "0")}.000Z`,
      });
      events.push(stored);
      if (input.type === "round-end") round++;
      return stored;
    },
    list() {
      return Object.freeze([...events]);
    },
  };
}

function skillRef(id) {
  return { kind: "skill", id };
}

function skillCandidate(id, commitDigit) {
  return {
    ref: skillRef(id),
    item: {
      kind: "skill",
      name: id,
      repo: "github.com/example-org/sample-skills",
      path: `skills/${id}`,
      commit: commitDigit.repeat(40),
    },
  };
}

const at = (type, round, item, cause, second) => ({
  type,
  round,
  time: `2026-12-31T00:00:${String(second).padStart(2, "0")}.000Z`,
  ...(item ? { item } : {}),
  ...(cause ? { cause } : {}),
});

const load = (id, second, cause = "user", round = 1) =>
  at("load", round, skillRef(id), cause, second);
const unload = (id, second, round = 1) =>
  at("unload", round, skillRef(id), undefined, second);
const use = (id, second, round = 3) =>
  at("use", round, skillRef(id), undefined, second);
const end = (round, second) =>
  at("round-end", round, undefined, undefined, second);

test("explains the same completed prefix twice without consuming eligibility and matches the coordinator presentation", async () => {
  const file = createMemoryFile(undefined);
  const memory = openSaveMemory(file);
  const beltItems = [skillRef("belt-member")];
  const fullEvents = [
    load("alpha", 1),
    load("beta", 2),
    load("belt-member", 3),
    load("reloaded", 4, "user", 1),
    unload("reloaded", 5, 1),
    load("reloaded", 6, "automatic", 1),
    end(1, 7),
    end(2, 8),
    use("alpha", 9, 3),
    load("partial-gamma", 10, "user", 3),
  ];
  const prefix = completedRoundPrefix(fullEvents);

  const first = await explainSaveQuestionRound({
    memory,
    project: "project-alpha",
    events: prefix,
    beltItems,
  });
  const second = await explainSaveQuestionRound({
    memory,
    project: "project-alpha",
    events: prefix,
    beltItems,
  });

  assert.deepEqual(second, first);
  assert.deepEqual(first.decision, {
    ask: true,
    reason: "ask",
    items: [skillRef("alpha"), skillRef("beta")],
  });
  assert.equal(first.promptStatus, "not-recorded");
  assert.equal(first.completedRounds, 2);
  assert.deepEqual(first.breakdown, {
    candidates: [skillRef("alpha"), skillRef("beta")],
    automatic: [skillRef("reloaded")],
    belt: [skillRef("belt-member")],
    unloaded: [],
  });
  assert.equal(file.writes(), 0);
  assert.equal(file.snapshot(), undefined);

  const presented = [];
  const coordinator = createRoundSaveCoordinator({
    project: "project-alpha",
    events: createEventStore(prefix),
    memory,
    beltItems: () => beltItems,
    candidates: () => [
      skillCandidate("alpha", "a"),
      skillCandidate("beta", "b"),
      skillCandidate("belt-member", "c"),
      skillCandidate("reloaded", "d"),
    ],
    present(question, eligibleItems) {
      presented.push({ question, eligibleItems });
      return { choice: "not-now" };
    },
  });

  const outcome = await coordinator.check();
  assert.deepEqual(outcome, {
    status: "presented",
    items: [skillRef("alpha"), skillRef("beta")],
    optedOut: false,
  });
  assert.equal(presented.length, 1);
  assert.deepEqual(
    presented[0].question.items.map((item) => item.ref),
    first.breakdown.candidates,
  );
  assert.deepEqual(presented[0].eligibleItems, first.decision.items);
  assert.deepEqual(
    presented[0].question.items.map((item) => item.checked),
    [false, false],
  );
  const writesAfterClaim = file.writes();
  assert.equal(writesAfterClaim, 1);

  const afterClaim = await explainSaveQuestionRound({
    memory,
    project: "project-alpha",
    events: prefix,
    beltItems,
  });
  assert.deepEqual(afterClaim.decision, {
    ask: false,
    reason: "already-asked",
    items: [skillRef("alpha"), skillRef("beta")],
  });
  assert.equal(afterClaim.promptStatus, "not-recorded");
  assert.equal(afterClaim.completedRounds, 2);
  assert.deepEqual(afterClaim.breakdown, first.breakdown);
  assert.equal(file.writes(), writesAfterClaim);

  const repeatOutcome = await coordinator.check();
  assert.deepEqual(repeatOutcome, {
    status: "skipped",
    reason: "already-asked",
  });
  assert.equal(presented.length, 1);
});

test("ignores a partial next round with a first use when explaining while keeping the same candidate set", async () => {
  const file = createMemoryFile(undefined);
  const memory = openSaveMemory(file);
  const beltItems = [skillRef("belt-member")];
  const eventsWithPartialUse = [
    load("alpha", 1),
    load("beta", 2),
    load("belt-member", 3),
    load("reloaded", 4, "user", 1),
    unload("reloaded", 5, 1),
    load("reloaded", 6, "automatic", 1),
    end(1, 7),
    end(2, 8),
    use("alpha", 9, 3),
  ];

  const explanation = await explainSaveQuestionRound({
    memory,
    project: "project-partial-use",
    events: eventsWithPartialUse,
    beltItems,
  });
  assert.deepEqual(explanation.decision, {
    ask: true,
    reason: "ask",
    items: [skillRef("alpha"), skillRef("beta")],
  });
  assert.equal(explanation.completedRounds, 2);
  assert.equal(explanation.promptStatus, "not-recorded");
  assert.deepEqual(explanation.breakdown.candidates, [
    skillRef("alpha"),
    skillRef("beta"),
  ]);
  assert.deepEqual(explanation.breakdown.belt, [skillRef("belt-member")]);
  assert.deepEqual(explanation.breakdown.automatic, [skillRef("reloaded")]);
  assert.equal(file.writes(), 0);

  const presented = [];
  const coordinator = createRoundSaveCoordinator({
    project: "project-partial-use",
    events: createEventStore(eventsWithPartialUse),
    memory,
    beltItems: () => beltItems,
    candidates: () => [
      skillCandidate("alpha", "a"),
      skillCandidate("beta", "b"),
    ],
    present(question, eligibleItems) {
      presented.push({ question, eligibleItems });
      return { choice: "not-now" };
    },
  });

  const outcome = await coordinator.check();
  assert.equal(outcome.status, "presented");
  assert.equal(presented.length, 1);
  assert.deepEqual(
    presented[0].question.items.map((item) => item.ref),
    explanation.breakdown.candidates,
  );
  assert.deepEqual(
    presented[0].question.items.map((item) => item.checked),
    [true, false],
  );
});

test("enforces the two-round default and suppresses singleton candidate sets", async () => {
  const file = createMemoryFile(undefined);
  const memory = openSaveMemory(file);
  const beltItems = [skillRef("belt-member")];
  const candidates = () => [
    skillCandidate("alpha", "a"),
    skillCandidate("beta", "b"),
    skillCandidate("belt-member", "c"),
    skillCandidate("reloaded", "d"),
  ];
  const presented = [];

  const roundOneEvents = [load("alpha", 1), load("beta", 2), end(1, 3)];
  const earlyExplanation = await explainSaveQuestionRound({
    memory,
    project: "project-threshold",
    events: roundOneEvents,
    beltItems,
  });
  assert.deepEqual(earlyExplanation.decision, {
    ask: false,
    reason: "too-early",
    items: [skillRef("alpha"), skillRef("beta")],
  });
  assert.equal(earlyExplanation.completedRounds, 1);
  assert.equal(file.writes(), 0);

  const earlyCoordinator = createRoundSaveCoordinator({
    project: "project-threshold",
    events: createEventStore(roundOneEvents),
    memory,
    beltItems: () => beltItems,
    candidates,
    present(question, eligibleItems) {
      presented.push({ question, eligibleItems });
      return { choice: "not-now" };
    },
  });
  assert.deepEqual(await earlyCoordinator.check(), {
    status: "skipped",
    reason: "too-early",
  });
  assert.equal(presented.length, 0);

  const singletonEvents = [
    load("alpha", 1),
    load("belt-member", 2),
    load("reloaded", 3, "user", 1),
    unload("reloaded", 4, 1),
    load("reloaded", 5, "automatic", 1),
    end(1, 6),
    end(2, 7),
  ];
  const singletonExplanation = await explainSaveQuestionRound({
    memory,
    project: "project-singleton",
    events: singletonEvents,
    beltItems,
  });
  assert.deepEqual(singletonExplanation.decision, {
    ask: false,
    reason: "too-few",
    items: [skillRef("alpha")],
  });
  assert.equal(singletonExplanation.completedRounds, 2);
  assert.deepEqual(singletonExplanation.breakdown, {
    candidates: [skillRef("alpha")],
    automatic: [skillRef("reloaded")],
    belt: [skillRef("belt-member")],
    unloaded: [],
  });
  assert.equal(file.writes(), 0);

  const singletonCoordinator = createRoundSaveCoordinator({
    project: "project-singleton",
    events: createEventStore(singletonEvents),
    memory,
    beltItems: () => beltItems,
    candidates,
    present(question, eligibleItems) {
      presented.push({ question, eligibleItems });
      return { choice: "not-now" };
    },
  });
  assert.deepEqual(await singletonCoordinator.check(), {
    status: "skipped",
    reason: "too-few",
  });
  assert.equal(presented.length, 0);
});

test("records project opt-out without hiding the identical candidate set in a second project", async () => {
  const file = createMemoryFile(undefined);
  const memory = openSaveMemory(file);
  const events = [load("alpha", 1), load("beta", 2), end(1, 3), end(2, 4)];
  const candidates = () => [
    skillCandidate("alpha", "a"),
    skillCandidate("beta", "b"),
  ];

  const beforeOptOut = await explainSaveQuestionRound({
    memory,
    project: "project-one",
    events,
    beltItems: [],
  });
  assert.equal(beforeOptOut.decision.ask, true);
  assert.equal(beforeOptOut.decision.reason, "ask");
  assert.equal(file.writes(), 0);

  const presentedOne = [];
  const coordinatorOne = createRoundSaveCoordinator({
    project: "project-one",
    events: createEventStore(events),
    memory,
    beltItems: () => [],
    candidates,
    present(question, eligibleItems) {
      presentedOne.push({ question, eligibleItems });
      return { choice: "never-in-project" };
    },
  });

  assert.deepEqual(await coordinatorOne.check(), {
    status: "presented",
    items: [skillRef("alpha"), skillRef("beta")],
    optedOut: true,
  });
  assert.equal(presentedOne.length, 1);

  const writesAfterOptOut = file.writes();
  const optedOutExplanation = await explainSaveQuestionRound({
    memory,
    project: "project-one",
    events,
    beltItems: [],
  });
  assert.deepEqual(optedOutExplanation.decision, {
    ask: false,
    reason: "opted-out",
    items: [skillRef("alpha"), skillRef("beta")],
  });
  assert.equal(optedOutExplanation.promptStatus, "not-recorded");
  assert.equal(file.writes(), writesAfterOptOut);
  assert.deepEqual(await coordinatorOne.check(), {
    status: "skipped",
    reason: "opted-out",
  });
  assert.equal(presentedOne.length, 1);

  const secondProjectExplanation = await explainSaveQuestionRound({
    memory,
    project: "project-two",
    events,
    beltItems: [],
  });
  assert.deepEqual(secondProjectExplanation.decision, {
    ask: true,
    reason: "ask",
    items: [skillRef("alpha"), skillRef("beta")],
  });
  assert.equal(secondProjectExplanation.promptStatus, "not-recorded");
  assert.equal(file.writes(), writesAfterOptOut);

  const presentedTwo = [];
  const coordinatorTwo = createRoundSaveCoordinator({
    project: "project-two",
    events: createEventStore(events),
    memory,
    beltItems: () => [],
    candidates,
    present(question, eligibleItems) {
      presentedTwo.push({ question, eligibleItems });
      return { choice: "not-now" };
    },
  });

  assert.deepEqual(await coordinatorTwo.check(), {
    status: "presented",
    items: [skillRef("alpha"), skillRef("beta")],
    optedOut: false,
  });
  assert.equal(presentedTwo.length, 1);
  assert.deepEqual(
    presentedTwo[0].question.items.map((item) => item.ref),
    secondProjectExplanation.breakdown.candidates,
  );
  assert.deepEqual(await coordinatorTwo.check(), {
    status: "skipped",
    reason: "already-asked",
  });
  assert.equal(presentedTwo.length, 1);
});
