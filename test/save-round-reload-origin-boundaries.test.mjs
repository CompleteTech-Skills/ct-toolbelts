import assert from "node:assert/strict";
import test from "node:test";
import { replayRoundOpeningState } from "../packages/core/src/event-round-opening-state.ts";
import { createRoundSaveCoordinator } from "../packages/core/src/round-save-coordinator.ts";
import { openSaveMemory } from "../packages/core/src/save-question-timing.ts";

const BOUNDARY_TIME = "2026-12-31T12:00:00.000Z";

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

function createEventStore(nextTime = () => BOUNDARY_TIME) {
  const events = [];
  let round = 1;
  return {
    async record(input) {
      const time = nextTime();
      const stored = Object.freeze({
        ...input,
        round,
        time,
      });
      events.push(stored);
      if (input.type === "round-end") {
        round++;
      }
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

function toolRef(id) {
  return { kind: "tool", id };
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

function toolCandidate(id, fingerprintDigit) {
  return {
    ref: toolRef(id),
    item: {
      kind: "tool",
      server: `server-${id}`,
      package: `npm:@example-org/${id}@1.0.0`,
      tools: [
        {
          name: id,
          fingerprint: `sha256:${fingerprintDigit.repeat(64)}`,
        },
      ],
    },
  };
}

test("carried automatic reload followed by manual re-add presents once after round two", async () => {
  const file = createMemoryFile(undefined);
  const memory = openSaveMemory(file);
  const events = createEventStore(() => BOUNDARY_TIME);
  const presented = [];
  const carried = skillRef("carried-item");
  const manual = skillRef("manual-item");

  const coordinator = createRoundSaveCoordinator({
    project: "project-manual-readd",
    events,
    memory,
    beltItems: () => [],
    candidates: () => [
      skillCandidate("carried-item", "a"),
      skillCandidate("manual-item", "b"),
    ],
    present(question, eligibleItems) {
      presented.push({ question, eligibleItems });
      return { choice: "not-now" };
    },
  });

  // Round 1: initial user load, unload, automatic reload (carried), plus one manual load.
  await coordinator.record({ type: "load", item: carried, cause: "user" });
  await coordinator.record({ type: "unload", item: carried });
  await coordinator.record({ type: "load", item: carried, cause: "automatic" });
  await coordinator.record({ type: "load", item: manual, cause: "user" });
  await coordinator.record({ type: "round-end" });

  const round1State = replayRoundOpeningState(coordinator.list(), 1);
  assert.deepEqual(round1State, {
    round: 1,
    completed: true,
    opening: [],
    added: [
      { item: carried, eventPosition: 0, cause: "user" },
      { item: manual, eventPosition: 3, cause: "user" },
    ],
    closing: [
      { item: carried, eventPosition: 2, cause: "automatic" },
      { item: manual, eventPosition: 3, cause: "user" },
    ],
  });
  assert.equal(presented.length, 0);
  assert.equal(file.writes(), 0);
  assert.deepEqual(await coordinator.check(), {
    status: "skipped",
    reason: "too-early",
  });

  // Round 2: unload and manually re-add the carried item at the same boundary timestamp.
  await coordinator.record({ type: "unload", item: carried });
  await coordinator.record({ type: "load", item: carried, cause: "user" });
  await coordinator.record({ type: "round-end" });

  const round2State = replayRoundOpeningState(coordinator.list(), 2);
  assert.deepEqual(round2State.opening, round1State.closing);
  assert.deepEqual(round2State, {
    round: 2,
    completed: true,
    opening: [
      { item: carried, eventPosition: 2, cause: "automatic" },
      { item: manual, eventPosition: 3, cause: "user" },
    ],
    added: [],
    closing: [
      { item: manual, eventPosition: 3, cause: "user" },
      { item: carried, eventPosition: 6, cause: "user" },
    ],
  });
  assert.equal(presented.length, 1);
  assert.deepEqual(presented[0].eligibleItems, [carried, manual]);
  assert.deepEqual(
    presented[0].question.items.map((item) => item.ref),
    [carried, manual],
  );
  assert.equal(file.writes(), 1);

  // Round 3: repeating the same eligible set does not present a second time.
  await coordinator.record({ type: "round-end" });
  const round3State = replayRoundOpeningState(coordinator.list(), 3);
  assert.deepEqual(round3State.opening, round2State.closing);
  assert.equal(round3State.completed, true);
  assert.equal(presented.length, 1);
  assert.equal(file.writes(), 1);
  assert.deepEqual(await coordinator.check(), {
    status: "skipped",
    reason: "already-asked",
  });
});

test("opposite sequence ending in an automatic reload stays ineligible across completed rounds", async () => {
  const file = createMemoryFile(undefined);
  const memory = openSaveMemory(file);
  const events = createEventStore(() => BOUNDARY_TIME);
  const presented = [];
  const carried = skillRef("carried-item");
  const manual = skillRef("manual-item");

  const coordinator = createRoundSaveCoordinator({
    project: "project-auto-reload",
    events,
    memory,
    beltItems: () => [],
    candidates: () => [
      skillCandidate("carried-item", "a"),
      skillCandidate("manual-item", "b"),
    ],
    present(question, eligibleItems) {
      presented.push({ question, eligibleItems });
      return { choice: "not-now" };
    },
  });

  // Round 1: both items are loaded manually.
  await coordinator.record({ type: "load", item: carried, cause: "user" });
  await coordinator.record({ type: "load", item: manual, cause: "user" });
  await coordinator.record({ type: "round-end" });

  const round1State = replayRoundOpeningState(coordinator.list(), 1);
  assert.deepEqual(round1State, {
    round: 1,
    completed: true,
    opening: [],
    added: [
      { item: carried, eventPosition: 0, cause: "user" },
      { item: manual, eventPosition: 1, cause: "user" },
    ],
    closing: [
      { item: carried, eventPosition: 0, cause: "user" },
      { item: manual, eventPosition: 1, cause: "user" },
    ],
  });
  assert.equal(presented.length, 0);
  assert.deepEqual(await coordinator.check(), {
    status: "skipped",
    reason: "too-early",
  });

  // Round 2: unload and automatically reload one item at the same boundary timestamp.
  await coordinator.record({ type: "unload", item: carried });
  await coordinator.record({ type: "load", item: carried, cause: "automatic" });
  await coordinator.record({ type: "round-end" });

  const round2State = replayRoundOpeningState(coordinator.list(), 2);
  assert.deepEqual(round2State.opening, round1State.closing);
  assert.deepEqual(round2State, {
    round: 2,
    completed: true,
    opening: [
      { item: carried, eventPosition: 0, cause: "user" },
      { item: manual, eventPosition: 1, cause: "user" },
    ],
    added: [],
    closing: [
      { item: manual, eventPosition: 1, cause: "user" },
      { item: carried, eventPosition: 4, cause: "automatic" },
    ],
  });
  assert.equal(presented.length, 0);
  assert.equal(file.writes(), 0);
  assert.deepEqual(await coordinator.check(), {
    status: "skipped",
    reason: "too-few",
  });

  // Round 3: still only one user-loaded item remains.
  await coordinator.record({ type: "round-end" });
  const round3State = replayRoundOpeningState(coordinator.list(), 3);
  assert.deepEqual(round3State.opening, round2State.closing);
  assert.equal(presented.length, 0);
  assert.equal(file.writes(), 0);
  assert.deepEqual(await coordinator.check(), {
    status: "skipped",
    reason: "too-few",
  });
});

test("equal timestamps straddling a round boundary respect load causes and belt membership", async () => {
  const file = createMemoryFile(undefined);
  const memory = openSaveMemory(file);
  const events = createEventStore(() => BOUNDARY_TIME);
  const presented = [];
  const beltMember = skillRef("shared");
  const manualTool = toolRef("shared");
  const manualSkill = skillRef("extra");

  let beltItems = [beltMember];
  const coordinator = createRoundSaveCoordinator({
    project: "project-belt-boundary",
    events,
    memory,
    beltItems: () => beltItems,
    candidates: () => [
      skillCandidate("shared", "c"),
      toolCandidate("shared", "d"),
      skillCandidate("extra", "e"),
    ],
    present(question, eligibleItems) {
      presented.push({ question, eligibleItems });
      return { choice: "not-now" };
    },
  });

  // Round 1: manual belt member load (skill/shared) and manual tool load with the same id.
  await coordinator.record({
    type: "load",
    item: beltMember,
    cause: "user",
  });
  await coordinator.record({
    type: "load",
    item: manualTool,
    cause: "user",
  });
  await coordinator.record({ type: "round-end" });

  const round1State = replayRoundOpeningState(coordinator.list(), 1);
  assert.deepEqual(round1State.closing, [
    { item: beltMember, eventPosition: 0, cause: "user" },
    { item: manualTool, eventPosition: 1, cause: "user" },
  ]);
  assert.equal(presented.length, 0);

  // Round 2: still only one non-belt manual item (tool/shared), so skipped as too-few.
  await coordinator.record({ type: "round-end" });
  const round2State = replayRoundOpeningState(coordinator.list(), 2);
  assert.deepEqual(round2State.opening, round1State.closing);
  assert.equal(presented.length, 0);
  assert.deepEqual(await coordinator.check(), {
    status: "skipped",
    reason: "too-few",
  });

  // Round 3: manually add a second non-belt item; all timestamps remain equal.
  await coordinator.record({
    type: "load",
    item: manualSkill,
    cause: "user",
  });
  await coordinator.record({ type: "round-end" });

  const round3State = replayRoundOpeningState(coordinator.list(), 3);
  assert.deepEqual(round3State.opening, round2State.closing);
  assert.deepEqual(round3State.added, [
    { item: manualSkill, eventPosition: 4, cause: "user" },
  ]);
  assert.equal(presented.length, 1);
  assert.deepEqual(presented[0].eligibleItems, [manualSkill, manualTool]);
  assert.deepEqual(await coordinator.check(), {
    status: "skipped",
    reason: "already-asked",
  });

  // Removing the belt member changes the eligible set to include all three items.
  beltItems = [];
  assert.deepEqual(await coordinator.check(), {
    status: "presented",
    items: [manualSkill, beltMember, manualTool],
    optedOut: false,
  });
  assert.equal(presented.length, 2);
  assert.deepEqual(presented[1].eligibleItems, [
    manualSkill,
    beltMember,
    manualTool,
  ]);
  assert.deepEqual(await coordinator.check(), {
    status: "skipped",
    reason: "already-asked",
  });
  assert.equal(presented.length, 2);
});

test("project opt-out suppresses future eligible sets only in the opted-out project", async () => {
  const file = createMemoryFile(undefined);
  const memory = openSaveMemory(file);
  const carried = skillRef("carried-item");
  const manual = skillRef("manual-item");
  const extra = skillRef("extra-item");
  const candidates = () => [
    skillCandidate("carried-item", "a"),
    skillCandidate("manual-item", "b"),
    skillCandidate("extra-item", "f"),
  ];

  const presentedOne = [];
  const coordinatorOne = createRoundSaveCoordinator({
    project: "project-opt-out",
    events: createEventStore(() => BOUNDARY_TIME),
    memory,
    beltItems: () => [],
    candidates,
    present(question, eligibleItems) {
      presentedOne.push({ question, eligibleItems });
      return { choice: "never-in-project" };
    },
  });

  // Round 1 & 2: carried automatic reload + manual re-add presents once and records opt-out.
  await coordinatorOne.record({
    type: "load",
    item: carried,
    cause: "automatic",
  });
  await coordinatorOne.record({ type: "load", item: manual, cause: "user" });
  await coordinatorOne.record({ type: "round-end" });
  assert.equal(presentedOne.length, 0);

  await coordinatorOne.record({ type: "unload", item: carried });
  await coordinatorOne.record({ type: "load", item: carried, cause: "user" });
  await coordinatorOne.record({ type: "round-end" });
  assert.equal(presentedOne.length, 1);
  assert.deepEqual(presentedOne[0].eligibleItems, [carried, manual]);

  const round2One = replayRoundOpeningState(coordinatorOne.list(), 2);
  assert.equal(round2One.completed, true);
  assert.deepEqual(round2One.closing, [
    { item: manual, eventPosition: 1, cause: "user" },
    { item: carried, eventPosition: 4, cause: "user" },
  ]);

  // Round 3: adding a new item produces a larger set, but opt-out still blocks presentation.
  await coordinatorOne.record({ type: "load", item: extra, cause: "user" });
  await coordinatorOne.record({ type: "round-end" });
  assert.equal(presentedOne.length, 1);
  assert.deepEqual(await coordinatorOne.check(), {
    status: "skipped",
    reason: "opted-out",
  });

  // A second project with the same sequence is unaffected by the first project's opt-out.
  const presentedTwo = [];
  const coordinatorTwo = createRoundSaveCoordinator({
    project: "project-other",
    events: createEventStore(() => BOUNDARY_TIME),
    memory,
    beltItems: () => [],
    candidates,
    present(question, eligibleItems) {
      presentedTwo.push({ question, eligibleItems });
      return { choice: "not-now" };
    },
  });

  await coordinatorTwo.record({
    type: "load",
    item: carried,
    cause: "automatic",
  });
  await coordinatorTwo.record({ type: "load", item: manual, cause: "user" });
  await coordinatorTwo.record({ type: "round-end" });
  assert.equal(presentedTwo.length, 0);

  await coordinatorTwo.record({ type: "unload", item: carried });
  await coordinatorTwo.record({ type: "load", item: carried, cause: "user" });
  await coordinatorTwo.record({ type: "round-end" });
  assert.equal(presentedTwo.length, 1);
  assert.deepEqual(presentedTwo[0].eligibleItems, [carried, manual]);
  assert.deepEqual(await coordinatorTwo.check(), {
    status: "skipped",
    reason: "already-asked",
  });
});
