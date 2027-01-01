import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { createRoundSaveCoordinator } from "../packages/core/src/round-save-coordinator.ts";
import { openSaveMemory } from "../packages/core/src/save-question-timing.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const COMMIT = "a".repeat(40);
const candidates = [
  {
    ref: { kind: "skill", id: "skill:alpha" },
    item: {
      kind: "skill",
      name: "site-check",
      repo: "github.com/example/skills",
      path: "skills/site-check",
      commit: COMMIT,
    },
  },
  {
    ref: { kind: "tool", id: "tool:check_links" },
    item: {
      kind: "tool",
      server: "site-tools",
      package: "npm:@example/site-tools@1.2.3",
      tools: [{ name: "check_links", fingerprint: `sha256:${"1".repeat(64)}` }],
    },
  },
  {
    ref: { kind: "tool", id: "tool:read_meta" },
    item: {
      kind: "tool",
      server: "site-tools",
      package: "npm:@example/site-tools@1.2.3",
      tools: [{ name: "read_meta", fingerprint: `sha256:${"2".repeat(64)}` }],
    },
  },
];

function createMemoryFile() {
  let content;
  let lock = Promise.resolve();
  return {
    async read() {
      return content;
    },
    async replace(next) {
      content = next;
    },
    withLock(operation) {
      const task = lock.then(operation);
      lock = task.then(
        () => undefined,
        () => undefined,
      );
      return task;
    },
  };
}

function createEventFiles() {
  const contents = new Map();
  const locks = new Map();
  return {
    async mkdir() {},
    async read(path) {
      return contents.get(path) ?? null;
    },
    async append(path, text) {
      contents.set(path, (contents.get(path) ?? "") + text);
    },
    async truncate(path, length) {
      contents.set(
        path,
        Buffer.from(contents.get(path) ?? "", "utf8")
          .subarray(0, length)
          .toString("utf8"),
      );
    },
    withLock(path, operation) {
      const task = (locks.get(path) ?? Promise.resolve()).then(operation);
      locks.set(
        path,
        task.then(
          () => undefined,
          () => undefined,
        ),
      );
      return task;
    },
  };
}

function createClock() {
  let tick = 0;
  return () => new Date(Date.UTC(2026, 11, 30, 12, 0, ++tick));
}

function deferred() {
  let resolvePromise;
  const promise = new Promise((resolve) => {
    resolvePromise = resolve;
  });
  return { promise, resolve: resolvePromise };
}

async function createEvents(files, sessionId, now) {
  return openSessionEvents({
    root: resolve("synthetic-reentrant-save-events"),
    sessionId,
    files,
    now,
  });
}

test("answer callbacks can record a later round, claim distinct sets, opt out, and reject safely", async () => {
  const memoryFile = createMemoryFile();
  const memory = openSaveMemory(memoryFile);
  const files = createEventFiles();
  const now = createClock();
  const storedEvents = await createEvents(files, "reentrant-answer", now);
  const firstOpened = deferred();
  const releaseFirst = deferred();
  const laterRoundStored = deferred();
  const presented = [];
  const answers = [];
  let laterRound;
  let coordinator;
  const events = {
    async record(event) {
      const recorded = await storedEvents.record(event);
      if (
        recorded?.type === "round-end" &&
        storedEvents.list().filter((entry) => entry.type === "round-end")
          .length === 3
      ) {
        laterRoundStored.resolve();
      }
      return recorded;
    },
    list: () => storedEvents.list(),
  };

  coordinator = createRoundSaveCoordinator({
    project: "project-reentrant",
    events,
    memory,
    beltItems: () => [],
    candidates: () => candidates,
    present(question, items) {
      presented.push({ question, items });
      if (presented.length === 1) {
        firstOpened.resolve();
        return releaseFirst.promise;
      }
      return { choice: "never-in-project" };
    },
    async onAnswer(question, answer) {
      answers.push({ question, answer });
      if (answers.length === 1) {
        await coordinator.record({
          type: "load",
          item: { kind: "tool", id: "tool:read_meta" },
          cause: "user",
        });
        laterRound = coordinator.record({ type: "round-end" });
        // The later event is persisted before the callback lets the active check finish.
        await laterRoundStored.promise;
      }
    },
  });

  await coordinator.record({
    type: "load",
    item: { kind: "skill", id: "skill:alpha" },
    cause: "user",
  });
  await coordinator.record({
    type: "load",
    item: { kind: "tool", id: "tool:check_links" },
    cause: "user",
  });
  await coordinator.record({ type: "round-end" });
  const firstRound = coordinator.record({ type: "round-end" });
  await firstOpened.promise;

  assert.deepEqual(presented[0].items, [
    { kind: "skill", id: "skill:alpha" },
    { kind: "tool", id: "tool:check_links" },
  ]);
  assert.deepEqual(
    await memory.shouldAsk({
      project: "project-reentrant",
      events: events.list(),
      beltItems: [],
    }),
    {
      ask: false,
      items: [
        { kind: "skill", id: "skill:alpha" },
        { kind: "tool", id: "tool:check_links" },
      ],
      reason: "already-asked",
    },
  );

  releaseFirst.resolve({ choice: "not-now" });
  await Promise.all([firstRound, laterRoundStored.promise]);
  await laterRound;

  assert.equal(presented.length, 2);
  assert.deepEqual(presented[1].items, [
    { kind: "skill", id: "skill:alpha" },
    { kind: "tool", id: "tool:check_links" },
    { kind: "tool", id: "tool:read_meta" },
  ]);
  assert.deepEqual(
    answers.map(({ answer }) => answer),
    [{ choice: "not-now" }, { choice: "never-in-project" }],
  );
  assert.deepEqual(await coordinator.check(), {
    status: "skipped",
    reason: "opted-out",
  });
  assert.equal(presented.length, 2);

  const rejectedEvents = await createEvents(files, "rejected-answer", now);
  const rejectStarted = deferred();
  let failAnswer = true;
  let rejectedCoordinator;
  rejectedCoordinator = createRoundSaveCoordinator({
    project: "project-rejected-handler",
    events: rejectedEvents,
    memory: openSaveMemory(memoryFile),
    beltItems: () => [],
    candidates: () => candidates,
    present: () => ({ choice: "not-now" }),
    async onAnswer() {
      if (failAnswer) {
        failAnswer = false;
        rejectStarted.resolve();
        throw new Error("answer handler failed");
      }
    },
  });
  await rejectedCoordinator.record({
    type: "load",
    item: { kind: "skill", id: "skill:alpha" },
    cause: "user",
  });
  await rejectedCoordinator.record({
    type: "load",
    item: { kind: "tool", id: "tool:check_links" },
    cause: "user",
  });
  await rejectedEvents.record({ type: "round-end" });
  await rejectedEvents.record({ type: "round-end" });
  let handlerError;
  try {
    await rejectedCoordinator.check();
  } catch (error) {
    handlerError = error;
  }
  assert.match(handlerError?.message ?? "", /answer handler failed/);
  await rejectStarted.promise;
  await rejectedCoordinator.record({
    type: "load",
    item: { kind: "tool", id: "tool:read_meta" },
    cause: "user",
  });
  assert.equal((await rejectedCoordinator.check()).status, "presented");
});
