import assert from "node:assert/strict";
import test from "node:test";
import {
  createRoundSaveCoordinator,
  SAVE_QUESTION_NOT_DISPLAYED,
} from "../packages/core/src/round-save-coordinator.ts";
import { openSaveMemory } from "../packages/core/src/save-question-timing.ts";

const project = "synthetic-project";
const commit = "a".repeat(40);
const fp = (hex) => `sha256:${hex.repeat(64)}`;

const skillAlpha = {
  ref: { kind: "skill", id: "skill:alpha" },
  item: {
    kind: "skill",
    name: "alpha",
    repo: "github.com/example/skills",
    path: "skills/alpha",
    commit,
  },
};

const skillBeta = {
  ref: { kind: "skill", id: "skill:beta" },
  item: {
    kind: "skill",
    name: "beta",
    repo: "github.com/example/skills",
    path: "skills/beta",
    commit,
  },
};

const toolGamma = {
  ref: { kind: "tool", id: "tool:gamma" },
  item: {
    kind: "tool",
    server: "tools",
    package: "npm:@example/tools@1.0.0",
    tools: [{ name: "gamma", fingerprint: fp("c") }],
  },
};

const allCandidates = [skillAlpha, skillBeta, toolGamma];

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function createMemoryFile() {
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

function createEventStore() {
  const events = [];
  let round = 1;
  let seq = 0;
  return {
    async record(input) {
      seq += 1;
      const time = new Date(Date.UTC(2026, 11, 30, 12, 0, seq)).toISOString();
      const stored = Object.freeze({ ...input, time, round });
      events.push(stored);
      if (input.type === "round-end") round += 1;
      return stored;
    },
    list() {
      return Object.freeze([...events]);
    },
  };
}

function createFixture({ present, beltItems = () => [] }) {
  const disk = createMemoryFile();
  const memory = openSaveMemory(disk);
  const events = createEventStore();
  const answers = [];
  const coordinator = createRoundSaveCoordinator({
    project,
    events,
    memory,
    beltItems,
    candidates: () => allCandidates,
    present,
    onAnswer(question, answer) {
      answers.push({
        ids: question.items.map(({ ref }) => ref.id),
        answer,
      });
    },
  });
  return { coordinator, memory, events, disk, answers };
}

async function startWithTwoRounds(coordinator) {
  await coordinator.record({
    type: "load",
    item: skillAlpha.ref,
    cause: "user",
  });
  await coordinator.record({
    type: "load",
    item: skillBeta.ref,
    cause: "user",
  });
  await coordinator.record({ type: "use", item: skillAlpha.ref });
  await coordinator.record({ type: "round-end" });
  return coordinator.record({ type: "round-end" });
}

test("later check after unshown replacement uses current candidates and suppresses displayed set", async () => {
  const started = deferred();
  const firstAnswer = deferred();
  const prompts = [];
  const fx = createFixture({
    present(question, eligible) {
      prompts.push({
        question,
        ids: eligible.map(({ id }) => id),
      });
      if (prompts.length === 1) {
        started.resolve();
        return firstAnswer.promise;
      }
      return { choice: "not-now" };
    },
  });

  const roundTwo = startWithTwoRounds(fx.coordinator);
  await started.promise;
  assert.deepEqual(prompts[0].ids, [skillAlpha.ref.id, skillBeta.ref.id]);

  // Replace beta with gamma while the first prompt is paused.
  await fx.coordinator.record({ type: "unload", item: skillBeta.ref });
  await fx.coordinator.record({
    type: "load",
    item: toolGamma.ref,
    cause: "user",
  });

  firstAnswer.resolve(SAVE_QUESTION_NOT_DISPLAYED);
  assert.equal((await roundTwo)?.type, "round-end");

  // Later check offers the current replacement set with a fresh question.
  const replacementOutcome = await fx.coordinator.check();
  assert.deepEqual(replacementOutcome, {
    status: "presented",
    items: [skillAlpha.ref, toolGamma.ref],
    optedOut: false,
  });
  assert.equal(prompts.length, 2);
  assert.notEqual(prompts[1].question, prompts[0].question);
  assert.deepEqual(prompts[1].ids, [skillAlpha.ref.id, toolGamma.ref.id]);
  assert.deepEqual(fx.answers, [
    {
      ids: [skillAlpha.ref.id, toolGamma.ref.id],
      answer: { choice: "not-now" },
    },
  ]);

  // The previously displayed replacement set stays suppressed.
  assert.deepEqual(await fx.coordinator.check(), {
    status: "skipped",
    reason: "already-asked",
  });
  assert.equal(prompts.length, 2);

  // Returning to the replaced set is currently suppressed because claimAsk
  // already persisted the set and evaluating the replacement cleared the
  // coordinator's single pendingPresentation slot.
  await fx.coordinator.record({ type: "unload", item: toolGamma.ref });
  await fx.coordinator.record({
    type: "load",
    item: skillBeta.ref,
    cause: "user",
  });
  assert.deepEqual(await fx.coordinator.check(), {
    status: "skipped",
    reason: "already-asked",
  });
  assert.equal(prompts.length, 2);
});

test("replaced set is retried if it returns before another check clears pending state", async () => {
  const started = deferred();
  const firstAnswer = deferred();
  const prompts = [];
  const fx = createFixture({
    present(question, eligible) {
      prompts.push({
        question,
        ids: eligible.map(({ id }) => id),
      });
      if (prompts.length === 1) {
        started.resolve();
        return firstAnswer.promise;
      }
      return { choice: "not-now" };
    },
  });

  const roundTwo = startWithTwoRounds(fx.coordinator);
  await started.promise;

  // Replace beta with gamma while the prompt is paused, then report not displayed.
  await fx.coordinator.record({ type: "unload", item: skillBeta.ref });
  await fx.coordinator.record({
    type: "load",
    item: toolGamma.ref,
    cause: "user",
  });
  firstAnswer.resolve(SAVE_QUESTION_NOT_DISPLAYED);
  await roundTwo;

  // Return to the replaced set before running another check.
  await fx.coordinator.record({ type: "unload", item: toolGamma.ref });
  await fx.coordinator.record({
    type: "load",
    item: skillBeta.ref,
    cause: "user",
  });

  const retryOutcome = await fx.coordinator.check();
  assert.deepEqual(retryOutcome, {
    status: "presented",
    items: [skillAlpha.ref, skillBeta.ref],
    optedOut: false,
  });
  assert.equal(prompts.length, 2);
  assert.equal(prompts[1].question, prompts[0].question);
  assert.deepEqual(prompts[1].ids, [skillAlpha.ref.id, skillBeta.ref.id]);

  // Once displayed, the set stays suppressed.
  assert.deepEqual(await fx.coordinator.check(), {
    status: "skipped",
    reason: "already-asked",
  });
  assert.equal(prompts.length, 2);

  // Switching back to the replacement set can still present it.
  await fx.coordinator.record({ type: "unload", item: skillBeta.ref });
  await fx.coordinator.record({
    type: "load",
    item: toolGamma.ref,
    cause: "user",
  });
  const replacementOutcome = await fx.coordinator.check();
  assert.deepEqual(replacementOutcome, {
    status: "presented",
    items: [skillAlpha.ref, toolGamma.ref],
    optedOut: false,
  });
  assert.equal(prompts.length, 3);
  assert.deepEqual(prompts[2].ids, [skillAlpha.ref.id, toolGamma.ref.id]);
});

test("replacement joining a belt leaves too few items and skips retry", async () => {
  const started = deferred();
  const firstAnswer = deferred();
  let belt = [];
  let promptCount = 0;
  const fx = createFixture({
    beltItems: () => belt,
    present() {
      promptCount += 1;
      started.resolve();
      return firstAnswer.promise;
    },
  });

  const roundTwo = startWithTwoRounds(fx.coordinator);
  await started.promise;

  await fx.coordinator.record({ type: "unload", item: skillBeta.ref });
  await fx.coordinator.record({
    type: "load",
    item: toolGamma.ref,
    cause: "user",
  });
  belt = [toolGamma.ref];
  firstAnswer.resolve(SAVE_QUESTION_NOT_DISPLAYED);
  await roundTwo;

  assert.deepEqual(await fx.coordinator.check(), {
    status: "skipped",
    reason: "too-few",
  });
  assert.equal(promptCount, 1);
  assert.deepEqual(fx.answers, []);

  // Returning to the replaced set after a too-few check remains suppressed
  // because the prior claim stayed in memory and pendingPresentation cleared.
  belt = [];
  await fx.coordinator.record({ type: "unload", item: toolGamma.ref });
  await fx.coordinator.record({
    type: "load",
    item: skillBeta.ref,
    cause: "user",
  });
  assert.deepEqual(await fx.coordinator.check(), {
    status: "skipped",
    reason: "already-asked",
  });
  assert.equal(promptCount, 1);
  assert.deepEqual(fx.answers, []);
});

test("project opt-out arriving before retry suppresses prompt even when replacement joins a belt", async () => {
  const started = deferred();
  const firstAnswer = deferred();
  let belt = [];
  let promptCount = 0;
  const fx = createFixture({
    beltItems: () => belt,
    present() {
      promptCount += 1;
      started.resolve();
      return firstAnswer.promise;
    },
  });

  const roundTwo = startWithTwoRounds(fx.coordinator);
  await started.promise;

  await fx.coordinator.record({ type: "unload", item: skillBeta.ref });
  await fx.coordinator.record({
    type: "load",
    item: toolGamma.ref,
    cause: "user",
  });
  belt = [toolGamma.ref];
  await fx.memory.optOut(project);
  firstAnswer.resolve(SAVE_QUESTION_NOT_DISPLAYED);
  await roundTwo;

  assert.deepEqual(await fx.coordinator.check(), {
    status: "skipped",
    reason: "opted-out",
  });
  assert.equal(promptCount, 1);
  assert.deepEqual(fx.answers, []);

  // Opt-out also suppresses the replaced set if it returns.
  belt = [];
  await fx.coordinator.record({ type: "unload", item: toolGamma.ref });
  await fx.coordinator.record({
    type: "load",
    item: skillBeta.ref,
    cause: "user",
  });
  assert.deepEqual(await fx.coordinator.check(), {
    status: "skipped",
    reason: "opted-out",
  });
  assert.equal(promptCount, 1);
  assert.deepEqual(fx.answers, []);
});
