import assert from "node:assert/strict";
import test from "node:test";
import { createRoundSaveCoordinator } from "../packages/core/src/round-save-coordinator.ts";
import { openSaveMemory } from "../packages/core/src/save-question-timing.ts";

const REFS = [
  { kind: "skill", id: "skill:alpha" },
  { kind: "skill", id: "skill:beta" },
  { kind: "skill", id: "skill:gamma" },
];

const CANDIDATES = REFS.map((ref) => ({
  ref,
  item: {
    kind: "skill",
    name: ref.id.slice("skill:".length),
    repo: "github.com/example/skills",
    path: `skills/${ref.id.slice("skill:".length)}`,
    commit: "a".repeat(40),
  },
}));

function createMemoryFile() {
  let content;
  return {
    async read() {
      return content;
    },
    async replace(text) {
      content = text;
    },
    snapshot() {
      return content;
    },
  };
}

function createEvents() {
  const events = [
    ...REFS.map((item) => ({ type: "load", item, cause: "user", round: 1 })),
    { type: "round-end", round: 1 },
    { type: "round-end", round: 2 },
  ];
  return {
    async record(event) {
      events.push(event);
      return event;
    },
    list() {
      return events;
    },
  };
}

test("waits for the full eligible save candidate set before claiming or presenting", async () => {
  const memoryFile = createMemoryFile();
  const storedMemory = openSaveMemory(memoryFile);
  let claims = 0;
  let optOuts = 0;
  const memory = {
    shouldAsk: (options) => storedMemory.shouldAsk(options),
    markAsked: (...args) => storedMemory.markAsked(...args),
    async claimAsk(...args) {
      claims++;
      return storedMemory.claimAsk(...args);
    },
    async optOut(...args) {
      optOuts++;
      return storedMemory.optOut(...args);
    },
  };

  let available = CANDIDATES.slice(0, 2);
  const presented = [];
  function makeCoordinator(project) {
    return createRoundSaveCoordinator({
      project,
      events: createEvents(),
      memory,
      beltItems: () => [],
      candidates: () => available,
      present(question, eligibleItems) {
        presented.push({ project, question, eligibleItems });
        return { choice: "not-now" };
      },
    });
  }

  const alpha = makeCoordinator("project-alpha");
  assert.deepEqual(await alpha.check(), {
    status: "skipped",
    reason: "too-few",
  });
  assert.equal(claims, 0);
  assert.equal(optOuts, 0);
  assert.equal(presented.length, 0);
  assert.equal(memoryFile.snapshot(), undefined);

  available = CANDIDATES;
  assert.deepEqual(await alpha.check(), {
    status: "presented",
    items: REFS,
    optedOut: false,
  });
  assert.equal(claims, 1);
  assert.equal(presented.length, 1);
  assert.deepEqual(presented[0].eligibleItems, REFS);
  assert.deepEqual(
    presented[0].question.items.map((item) => item.ref),
    REFS,
  );

  assert.deepEqual(await alpha.check(), {
    status: "skipped",
    reason: "already-asked",
  });
  assert.equal(presented.length, 1);
  assert.equal(claims, 1);

  const beta = makeCoordinator("project-beta");
  assert.equal((await beta.check()).status, "presented");
  assert.equal(presented.length, 2);
  assert.equal(presented[1].project, "project-beta");
});
