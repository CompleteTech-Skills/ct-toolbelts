import assert from "node:assert/strict";
import test from "node:test";
import { createRoundSaveCoordinator } from "../packages/core/src/round-save-coordinator.ts";
import { openSaveMemory } from "../packages/core/src/save-question-timing.ts";

function createSharedMemoryFile() {
  let content;
  let lock = Promise.resolve();
  return {
    async read() {
      return content;
    },
    async replace(next) {
      content = next;
    },
    async withLock(operation) {
      const previous = lock;
      let release;
      lock = new Promise((resolve) => {
        release = resolve;
      });
      await previous;
      try {
        return await operation();
      } finally {
        release();
      }
    },
  };
}

function createEventStore() {
  const events = [];
  let round = 1;
  let sequence = 0;
  return {
    async record(input) {
      sequence += 1;
      const stored = Object.freeze({
        ...input,
        time: new Date(Date.UTC(2026, 11, 31, 12, 0, sequence)).toISOString(),
        round,
      });
      events.push(stored);
      if (input.type === "round-end") round += 1;
      return stored;
    },
    list() {
      return Object.freeze([...events]);
    },
  };
}

const alpha = { kind: "skill", id: "skill:alpha" };
const beta = { kind: "tool", id: "tool:beta" };
const gamma = { kind: "skill", id: "skill:gamma" };
const candidates = [alpha, beta, gamma].map((ref) => ({
  ref,
  item:
    ref.kind === "skill"
      ? {
          kind: "skill",
          name: ref.id.slice("skill:".length),
          repo: "github.com/example/skills",
          path: `skills/${ref.id.slice("skill:".length)}`,
          commit: "a".repeat(40),
        }
      : {
          kind: "tool",
          server: "example-tools",
          package: "npm:@example/tools@1.0.0",
          tools: [{ name: "beta", fingerprint: `sha256:${"b".repeat(64)}` }],
        },
}));

function createRun({ project, memory, answer = { choice: "not-now" } }) {
  const events = createEventStore();
  const presented = [];
  const coordinator = createRoundSaveCoordinator({
    project,
    events,
    memory,
    beltItems: () => [],
    candidates: () => candidates,
    present(_question, eligibleItems) {
      presented.push(eligibleItems);
      return answer;
    },
  });
  return { coordinator, presented };
}

async function load(coordinator, item, cause = "user") {
  await coordinator.record({ type: "load", item, cause });
}

async function use(coordinator, item) {
  await coordinator.record({ type: "use", item });
}

async function completeTwoRounds(coordinator) {
  await coordinator.record({ type: "round-end" });
  await coordinator.record({ type: "round-end" });
}

test("save set claims survive reversed independent session replay and project opt-out", async () => {
  const file = createSharedMemoryFile();
  const project = "/projects/shared-save-set";
  const first = createRun({ project, memory: openSaveMemory(file) });

  await load(first.coordinator, alpha);
  await load(first.coordinator, beta);
  await use(first.coordinator, alpha);
  await use(first.coordinator, beta);
  await completeTwoRounds(first.coordinator);
  assert.deepEqual(first.presented, [[alpha, beta]]);

  // This independent session reconstructs the same set in another order.
  const replay = createRun({ project, memory: openSaveMemory(file) });
  await load(replay.coordinator, beta);
  await load(replay.coordinator, alpha);
  await use(replay.coordinator, beta);
  await use(replay.coordinator, alpha);
  await load(replay.coordinator, alpha, "automatic");
  await completeTwoRounds(replay.coordinator);
  assert.deepEqual(replay.presented, []);

  // A fresh memory handle reads the shared claim after reopening.
  const reopenedReplay = createRun({
    project,
    memory: openSaveMemory(file),
  });
  await load(reopenedReplay.coordinator, beta);
  await load(reopenedReplay.coordinator, alpha);
  await use(reopenedReplay.coordinator, alpha);
  await use(reopenedReplay.coordinator, beta);
  await load(reopenedReplay.coordinator, beta, "automatic");
  await completeTwoRounds(reopenedReplay.coordinator);
  assert.deepEqual(reopenedReplay.presented, []);

  // Adding a new user item changes the set and makes it eligible.
  await load(reopenedReplay.coordinator, gamma);
  await reopenedReplay.coordinator.record({ type: "round-end" });
  assert.deepEqual(reopenedReplay.presented, [[alpha, gamma, beta]]);

  const optOutProject = "/projects/explicit-opt-out";
  const optedOut = createRun({
    project: optOutProject,
    memory: openSaveMemory(file),
    answer: { choice: "never-in-project" },
  });
  await load(optedOut.coordinator, alpha);
  await load(optedOut.coordinator, beta);
  await completeTwoRounds(optedOut.coordinator);
  assert.deepEqual(optedOut.presented, [[alpha, beta]]);

  const afterOptOut = createRun({
    project: optOutProject,
    memory: openSaveMemory(file),
  });
  await load(afterOptOut.coordinator, alpha);
  await load(afterOptOut.coordinator, beta);
  await load(afterOptOut.coordinator, gamma);
  await completeTwoRounds(afterOptOut.coordinator);
  assert.deepEqual(afterOptOut.presented, []);
});
