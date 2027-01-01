import assert from "node:assert/strict";
import test from "node:test";
import { createRoundSaveCoordinator } from "../packages/core/src/round-save-coordinator.ts";
import { openSaveMemory } from "../packages/core/src/save-question-timing.ts";

const refs = {
  common: { kind: "skill", id: "skill:common" },
  first: { kind: "skill", id: "skill:first" },
  second: { kind: "tool", id: "tool:second" },
  final: { kind: "tool", id: "tool:final" },
};

const candidates = Object.entries(refs).map(([name, ref]) => ({
  ref,
  item:
    ref.kind === "skill"
      ? {
          kind: "skill",
          name,
          repo: "github.com/example/skills",
          path: `skills/${name}`,
          commit: "a".repeat(40),
        }
      : {
          kind: "tool",
          server: "example-tools",
          package: "npm:@example/tools@1.0.0",
          tools: [{ name, fingerprint: `sha256:${"1".repeat(64)}` }],
        },
}));

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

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
      lock = new Promise((done) => {
        release = done;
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

function createEvents(initialItems) {
  const events = [
    ...initialItems.map((item) => ({ type: "load", item, cause: "user" })),
    { type: "round-end" },
    { type: "round-end" },
  ];
  return {
    list: () => events,
    async record(event) {
      events.push(event);
      return event;
    },
  };
}

function load(item) {
  return { type: "load", item, cause: "user" };
}

function unload(item) {
  return { type: "unload", item };
}

test("overlapping preparations claim distinct and identical sets safely", async () => {
  const file = createSharedMemoryFile();
  const firstMemory = openSaveMemory(file);
  const secondMemory = openSaveMemory(file);
  const firstEvents = createEvents([refs.common, refs.first]);
  const secondEvents = createEvents([refs.common, refs.second]);
  const firstPreparation = deferred();
  const secondPreparation = deferred();
  const firstPresentation = deferred();
  const firstPresentationStarted = deferred();
  const presented = [];
  let firstCandidateCalls = 0;
  let secondCandidateCalls = 0;
  let firstPresentCalls = 0;

  const first = createRoundSaveCoordinator({
    project: "/projects/shared",
    events: firstEvents,
    memory: firstMemory,
    beltItems: () => [],
    candidates: () =>
      firstCandidateCalls++ === 0
        ? firstPreparation.promise
        : [candidates[0], candidates[3]],
    present(question, items) {
      presented.push({ question, items });
      if (firstPresentCalls++ === 0) {
        firstPresentationStarted.resolve();
        return firstPresentation.promise;
      }
      return { choice: "not-now" };
    },
  });
  const second = createRoundSaveCoordinator({
    project: "/projects/shared",
    events: secondEvents,
    memory: secondMemory,
    beltItems: () => [],
    candidates: () =>
      secondCandidateCalls++ === 0
        ? secondPreparation.promise
        : [candidates[0], candidates[3]],
    present(question, items) {
      presented.push({ question, items });
      return { choice: "not-now" };
    },
  });

  const firstCheck = first.check();
  const secondCheck = second.check();
  secondPreparation.resolve([candidates[0], candidates[2]]);
  assert.deepEqual(await secondCheck, {
    status: "presented",
    items: [refs.common, refs.second],
    optedOut: false,
  });
  firstPreparation.resolve([candidates[0], candidates[1]]);
  await firstPresentationStarted.promise;
  assert.equal(presented.length, 2);

  // Keep the first presentation pending while a later claim is committed.
  await firstEvents.record(unload(refs.first));
  await firstEvents.record(load(refs.final));
  await firstEvents.record({ type: "round-end" });
  await secondEvents.record(unload(refs.second));
  await secondEvents.record(load(refs.final));
  await secondEvents.record({ type: "round-end" });

  assert.deepEqual(await second.check(), {
    status: "presented",
    items: [refs.common, refs.final],
    optedOut: false,
  });
  assert.equal(presented.length, 3);
  assert.deepEqual(
    presented.map(({ items }) => items),
    [
      [refs.common, refs.second],
      [refs.common, refs.first],
      [refs.common, refs.final],
    ],
  );

  firstPresentation.resolve({ choice: "not-now" });
  assert.deepEqual(await firstCheck, {
    status: "presented",
    items: [refs.common, refs.first],
    optedOut: false,
  });
  assert.deepEqual(await first.check(), {
    status: "skipped",
    reason: "already-asked",
  });

  const reopened = openSaveMemory(file);
  for (const items of [
    [refs.common, refs.first],
    [refs.common, refs.second],
    [refs.common, refs.final],
  ]) {
    assert.equal(
      (
        await reopened.shouldAsk({
          project: "/projects/shared",
          events: [
            ...items.map(load),
            { type: "round-end" },
            { type: "round-end" },
          ],
          beltItems: [],
        })
      ).reason,
      "already-asked",
    );
  }
});

test("opt-out while another coordinator prepares prevents its claim", async () => {
  const file = createSharedMemoryFile();
  const memoryA = openSaveMemory(file);
  const memoryB = openSaveMemory(file);
  const preparation = deferred();
  const events = createEvents([refs.common, refs.first]);
  let presented = 0;
  const coordinator = createRoundSaveCoordinator({
    project: "/projects/opt-out-pending",
    events,
    memory: memoryA,
    beltItems: () => [],
    candidates: () => preparation.promise,
    present() {
      presented += 1;
      return { choice: "not-now" };
    },
  });

  const pending = coordinator.check();
  await memoryB.optOut("/projects/opt-out-pending");
  preparation.resolve(candidates);
  assert.deepEqual(await pending, { status: "skipped", reason: "opted-out" });
  assert.equal(presented, 0);

  const reopened = openSaveMemory(file);
  assert.deepEqual(
    await reopened.shouldAsk({
      project: "/projects/opt-out-pending",
      events: events.list(),
      beltItems: [],
    }),
    {
      ask: false,
      items: [refs.common, refs.first],
      reason: "opted-out",
    },
  );
});
