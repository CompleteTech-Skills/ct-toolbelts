import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createRoundSaveCoordinator } from "../packages/core/src/round-save-coordinator.ts";
import {
  openSaveMemory,
  setKey,
} from "../packages/core/src/save-question-timing.ts";

const alpha = { kind: "skill", id: "skill:alpha" };
const beta = { kind: "tool", id: "tool:beta" };
const gamma = { kind: "skill", id: "skill:gamma" };

const alphaCandidate = {
  ref: alpha,
  item: {
    kind: "skill",
    name: "skill-alpha",
    repo: "github.com/example/skills",
    path: "skills/alpha",
    commit: "a".repeat(40),
  },
};

const betaCandidate = {
  ref: beta,
  item: {
    kind: "tool",
    server: "example-tools",
    package: "npm:@example/tools@1.0.0",
    tools: [
      {
        name: "tool-beta",
        fingerprint: `sha256:${"b".repeat(64)}`,
      },
    ],
  },
};

const gammaCandidate = {
  ref: gamma,
  item: {
    kind: "skill",
    name: "skill-gamma",
    repo: "github.com/example/skills",
    path: "skills/gamma",
    commit: "c".repeat(40),
  },
};

function projectKey(project) {
  return createHash("sha256").update(project).digest("hex");
}

function createSyntheticEvents() {
  const entries = [];
  let round = 1;
  let second = 0;
  return {
    async record(event) {
      const recorded = {
        ...event,
        round,
        time: new Date(Date.UTC(2026, 11, 30, 12, 0, second++)).toISOString(),
      };
      entries.push(recorded);
      if (event.type === "round-end") {
        round++;
      }
      return recorded;
    },
    list() {
      return [...entries];
    },
  };
}

function createSyntheticMemoryFile() {
  let content = undefined;
  let queue = Promise.resolve();
  return {
    file: {
      withLock(operation) {
        const task = queue.then(operation);
        queue = task.then(
          () => undefined,
          () => undefined,
        );
        return task;
      },
      async read() {
        return content;
      },
      async replace(text) {
        content = text;
      },
    },
    readProject(project) {
      if (content === undefined) return undefined;
      const parsed = JSON.parse(content);
      assert.equal(parsed.format, 1);
      return parsed.projects[projectKey(project)];
    },
    raw() {
      return content;
    },
  };
}

function createHarness({ project, memoryStore, initialCandidates, answer }) {
  const events = createSyntheticEvents();
  const memory = openSaveMemory(memoryStore.file);
  const presented = [];
  let catalogue = [...initialCandidates];

  const coordinator = createRoundSaveCoordinator({
    project,
    events,
    memory,
    beltItems: () => [],
    candidates: () => catalogue,
    present(question, items) {
      presented.push({ question, items });
      return answer ?? { choice: "not-now" };
    },
  });

  return {
    coordinator,
    events,
    memory,
    presented,
    setCatalogue(next) {
      catalogue = [...next];
    },
  };
}

test("middle round unloads missing candidate and shows current eligible set before restoring earlier set", async () => {
  const project = "/projects/missing-middle-immediate";
  const memoryStore = createSyntheticMemoryFile();
  const h = createHarness({
    project,
    memoryStore,
    initialCandidates: [alphaCandidate, gammaCandidate],
  });

  // Round 1: alpha + beta added, alpha used.
  await h.coordinator.record({ type: "load", item: alpha, cause: "user" });
  await h.coordinator.record({ type: "load", item: beta, cause: "user" });
  await h.coordinator.record({ type: "use", item: alpha });
  await h.coordinator.record({ type: "round-end" });
  assert.deepEqual(h.presented, []);
  assert.equal(memoryStore.readProject(project), undefined);

  // Round 2: qualifies by count and round, but beta is still missing.
  await h.coordinator.record({ type: "round-end" });
  assert.deepEqual(h.presented, []);
  assert.deepEqual(await h.coordinator.check(), {
    status: "skipped",
    reason: "too-few",
  });
  assert.equal(memoryStore.readProject(project), undefined);
  assert.deepEqual(
    await h.memory.shouldAsk({
      project,
      events: h.events.list(),
      beltItems: [],
    }),
    { ask: true, items: [alpha, beta], reason: "ask" },
  );

  // Round 3: unload beta and load/use gamma before beta arrives.
  await h.coordinator.record({ type: "unload", item: beta });
  await h.coordinator.record({ type: "load", item: gamma, cause: "user" });
  await h.coordinator.record({ type: "use", item: gamma });
  await h.coordinator.record({ type: "round-end" });

  // First visible question reflects the current complete eligible set only.
  assert.equal(h.presented.length, 1);
  assert.deepEqual(h.presented[0].items, [alpha, gamma]);
  assert.deepEqual(
    h.presented[0].question.items.map(({ ref, checked }) => ({ ref, checked })),
    [
      { ref: alpha, checked: true },
      { ref: gamma, checked: true },
    ],
  );
  assert.deepEqual(memoryStore.readProject(project), {
    optedOut: false,
    asked: [setKey([alpha, gamma])],
  });

  // Rechecking does not ask for the already-shown set again.
  assert.deepEqual(await h.coordinator.check(), {
    status: "skipped",
    reason: "already-asked",
  });
  assert.equal(h.presented.length, 1);

  // Round 4: beta finally arrives and the earlier set [alpha, beta] is restored.
  h.setCatalogue([alphaCandidate, betaCandidate, gammaCandidate]);
  await h.coordinator.record({ type: "unload", item: gamma });
  await h.coordinator.record({ type: "load", item: beta, cause: "user" });
  await h.coordinator.record({ type: "round-end" });

  // [alpha, beta] was never shown earlier, so it is asked once now.
  assert.equal(h.presented.length, 2);
  assert.deepEqual(h.presented[1].items, [alpha, beta]);
  assert.deepEqual(
    h.presented[1].question.items.map(({ ref, checked }) => ({ ref, checked })),
    [
      { ref: alpha, checked: true },
      { ref: beta, checked: false },
    ],
  );
  assert.deepEqual(memoryStore.readProject(project), {
    optedOut: false,
    asked: [setKey([alpha, gamma]), setKey([alpha, beta])],
  });

  // Restoring [alpha, gamma] again stays silent.
  await h.coordinator.record({ type: "unload", item: beta });
  await h.coordinator.record({ type: "load", item: gamma, cause: "user" });
  await h.coordinator.record({ type: "round-end" });
  assert.equal(h.presented.length, 2);
  assert.deepEqual(await h.coordinator.check(), {
    status: "skipped",
    reason: "already-asked",
  });
});

test("middle round unloads earlier item while missing item arrives later, then restores earlier set once", async () => {
  const project = "/projects/missing-middle-delayed";
  const memoryStore = createSyntheticMemoryFile();
  const h = createHarness({
    project,
    memoryStore,
    initialCandidates: [alphaCandidate, gammaCandidate],
  });

  // Round 1 & 2: [alpha, beta] qualifies at round 2, but beta is missing.
  await h.coordinator.record({ type: "load", item: alpha, cause: "user" });
  await h.coordinator.record({ type: "load", item: beta, cause: "user" });
  await h.coordinator.record({ type: "use", item: beta });
  await h.coordinator.record({ type: "round-end" });
  await h.coordinator.record({ type: "round-end" });
  assert.deepEqual(h.presented, []);
  assert.equal(memoryStore.readProject(project), undefined);

  // Round 3: unload alpha and add gamma while beta is still missing.
  await h.coordinator.record({ type: "unload", item: alpha });
  await h.coordinator.record({ type: "load", item: gamma, cause: "user" });
  await h.coordinator.record({ type: "use", item: gamma });
  await h.coordinator.record({ type: "round-end" });
  assert.deepEqual(h.presented, []);
  assert.equal(memoryStore.readProject(project), undefined);

  // Round 4: beta arrives; first visible question must be [beta, gamma].
  h.setCatalogue([alphaCandidate, betaCandidate, gammaCandidate]);
  await h.coordinator.record({ type: "round-end" });
  assert.equal(h.presented.length, 1);
  assert.deepEqual(h.presented[0].items, [gamma, beta]);
  assert.deepEqual(
    h.presented[0].question.items.map(({ ref, checked }) => ({ ref, checked })),
    [
      { ref: gamma, checked: true },
      { ref: beta, checked: true },
    ],
  );
  assert.deepEqual(memoryStore.readProject(project), {
    optedOut: false,
    asked: [setKey([beta, gamma])],
  });

  // Round 5: restore the earlier set [alpha, beta] and verify it asks once.
  await h.coordinator.record({ type: "unload", item: gamma });
  await h.coordinator.record({ type: "load", item: alpha, cause: "user" });
  await h.coordinator.record({ type: "round-end" });
  assert.equal(h.presented.length, 2);
  assert.deepEqual(h.presented[1].items, [alpha, beta]);
  assert.deepEqual(memoryStore.readProject(project), {
    optedOut: false,
    asked: [setKey([beta, gamma]), setKey([alpha, beta])],
  });

  // Repeat check and restore stay silent.
  assert.deepEqual(await h.coordinator.check(), {
    status: "skipped",
    reason: "already-asked",
  });
  await h.coordinator.record({ type: "unload", item: alpha });
  await h.coordinator.record({ type: "load", item: gamma, cause: "user" });
  await h.coordinator.record({ type: "round-end" });
  assert.equal(h.presented.length, 2);
});

test("explicit project opt-out on the first visible question blocks restoring the earlier set and stays scoped to that project", async () => {
  const optedOutProject = "/projects/missing-middle-opt-out";
  const otherProject = "/projects/missing-middle-other";
  const memoryStore = createSyntheticMemoryFile();
  const optedOut = createHarness({
    project: optedOutProject,
    memoryStore,
    initialCandidates: [alphaCandidate, gammaCandidate],
    answer: { choice: "never-in-project" },
  });

  // Round 1 & 2: [alpha, beta] qualifies at round 2, beta missing.
  await optedOut.coordinator.record({
    type: "load",
    item: alpha,
    cause: "user",
  });
  await optedOut.coordinator.record({
    type: "load",
    item: beta,
    cause: "user",
  });
  await optedOut.coordinator.record({ type: "round-end" });
  await optedOut.coordinator.record({ type: "round-end" });
  assert.deepEqual(optedOut.presented, []);
  assert.equal(memoryStore.readProject(optedOutProject), undefined);

  // Round 3: unload beta and load gamma before beta arrives.
  await optedOut.coordinator.record({ type: "unload", item: beta });
  await optedOut.coordinator.record({
    type: "load",
    item: gamma,
    cause: "user",
  });
  await optedOut.coordinator.record({ type: "round-end" });
  assert.equal(optedOut.presented.length, 1);
  assert.deepEqual(optedOut.presented[0].items, [alpha, gamma]);
  assert.deepEqual(memoryStore.readProject(optedOutProject), {
    optedOut: true,
    asked: [setKey([alpha, gamma])],
  });

  // Round 4: restore [alpha, beta] after beta arrives; opt-out blocks it.
  optedOut.setCatalogue([alphaCandidate, betaCandidate, gammaCandidate]);
  await optedOut.coordinator.record({ type: "unload", item: gamma });
  await optedOut.coordinator.record({
    type: "load",
    item: beta,
    cause: "user",
  });
  await optedOut.coordinator.record({ type: "round-end" });
  assert.equal(optedOut.presented.length, 1);
  assert.deepEqual(await optedOut.coordinator.check(), {
    status: "skipped",
    reason: "opted-out",
  });
  assert.deepEqual(memoryStore.readProject(optedOutProject), {
    optedOut: true,
    asked: [setKey([alpha, gamma])],
  });

  // Another project sharing the same memory store is still eligible.
  const other = createHarness({
    project: otherProject,
    memoryStore,
    initialCandidates: [alphaCandidate, betaCandidate],
  });
  await other.coordinator.record({ type: "load", item: alpha, cause: "user" });
  await other.coordinator.record({ type: "load", item: beta, cause: "user" });
  await other.coordinator.record({ type: "round-end" });
  await other.coordinator.record({ type: "round-end" });
  assert.equal(other.presented.length, 1);
  assert.deepEqual(other.presented[0].items, [alpha, beta]);
  assert.deepEqual(memoryStore.readProject(otherProject), {
    optedOut: false,
    asked: [setKey([alpha, beta])],
  });
});
