import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { createRoundSaveCoordinator } from "../packages/core/src/round-save-coordinator.ts";
import { openSaveMemory } from "../packages/core/src/save-question-timing.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const COMMIT_A = "a".repeat(40);
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;

const skillAlpha = {
  kind: "skill",
  name: "site-check",
  repo: "github.com/example/skills",
  path: "skills/site-check",
  commit: COMMIT_A,
};

const toolOne = {
  kind: "tool",
  server: "site-tools",
  package: "npm:@example/site-tools@1.2.3",
  tools: [{ name: "check_links", fingerprint: FP_1 }],
};

const toolTwo = {
  kind: "tool",
  server: "site-tools",
  package: "npm:@example/site-tools@1.2.3",
  tools: [{ name: "read_meta", fingerprint: FP_2 }],
};

const allCandidates = [
  { ref: { kind: "skill", id: "skill:alpha" }, item: skillAlpha },
  { ref: { kind: "tool", id: "tool:check_links" }, item: toolOne },
  { ref: { kind: "tool", id: "tool:read_meta" }, item: toolTwo },
];

function createMemoryFile(initial) {
  let content = initial;
  let lock = Promise.resolve();
  return {
    async read() {
      return content;
    },
    async replace(text) {
      content = text;
    },
    withLock(operation) {
      const task = lock.then(operation);
      lock = task.then(
        () => undefined,
        () => undefined,
      );
      return task;
    },
    snapshot() {
      return content;
    },
  };
}

function createMemoryEventFiles() {
  const contents = new Map();
  const locks = new Map();
  return {
    async mkdir() {},
    async read(path) {
      return contents.has(path) ? contents.get(path) : null;
    },
    async append(path, text) {
      const current = contents.get(path) ?? "";
      contents.set(path, current + text);
    },
    async truncate(path, byteLength) {
      const current = contents.get(path) ?? "";
      const buffer = Buffer.from(current, "utf8");
      contents.set(path, buffer.subarray(0, byteLength).toString("utf8"));
    },
    withLock(path, action) {
      const previous = locks.get(path) ?? Promise.resolve();
      const task = previous.then(action);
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
  return () => {
    tick++;
    return new Date(Date.UTC(2026, 11, 30, 12, 0, tick));
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("retains original members while open, never re-prompts the same set, and allows the enlarged set after not-now", async () => {
  const memoryFile = createMemoryFile(undefined);
  const memory = openSaveMemory(memoryFile);
  const files = createMemoryEventFiles();
  const now = createClock();
  const root = resolve("synthetic-events-not-now");
  const events = await openSessionEvents({
    root,
    sessionId: "session-open-not-now",
    files,
    now,
  });

  const firstGate = deferred();
  const firstOpened = deferred();
  const secondGate = deferred();
  const secondOpened = deferred();
  const presented = [];
  const answers = [];

  const coordinator = createRoundSaveCoordinator({
    project: "project-alpha",
    events,
    memory,
    beltItems: () => [],
    candidates: () => allCandidates,
    job: () => "Check website links",
    present(question, items) {
      presented.push({ question, items });
      if (presented.length === 1) {
        firstOpened.resolve();
        return firstGate.promise;
      }
      if (presented.length === 2) {
        secondOpened.resolve();
        return secondGate.promise;
      }
      return { choice: "not-now" };
    },
    onAnswer(question, answer) {
      answers.push({ question, answer });
    },
  });

  await coordinator.record({
    type: "load",
    item: { kind: "skill", id: "skill:alpha" },
    cause: "user",
  });
  await coordinator.record({
    type: "use",
    item: { kind: "skill", id: "skill:alpha" },
  });
  await coordinator.record({
    type: "load",
    item: { kind: "tool", id: "tool:check_links" },
    cause: "user",
  });
  await coordinator.record({ type: "round-end" });

  // Round 2 opens the first save question and leaves it waiting on firstGate.
  const openRound = coordinator.record({ type: "round-end" });
  await firstOpened.promise;

  assert.equal(presented.length, 1);
  assert.deepEqual(
    presented[0].question.items.map((item) => ({
      ref: item.ref,
      checked: item.checked,
    })),
    [
      { ref: { kind: "skill", id: "skill:alpha" }, checked: true },
      { ref: { kind: "tool", id: "tool:check_links" }, checked: false },
    ],
  );
  assert.deepEqual(presented[0].items, [
    { kind: "skill", id: "skill:alpha" },
    { kind: "tool", id: "tool:check_links" },
  ]);

  // The original set is claimed as asked immediately when presented.
  const originalEvents = events.list();
  const originalRecheck = await memory.shouldAsk({
    project: "project-alpha",
    events: originalEvents,
    beltItems: [],
  });
  assert.equal(originalRecheck.ask, false);
  assert.equal(originalRecheck.reason, "already-asked");

  // While the first question stays open, record one more individual addition and round 3 end.
  const thirdAdded = await coordinator.record({
    type: "load",
    item: { kind: "tool", id: "tool:read_meta" },
    cause: "user",
  });
  assert.equal(thirdAdded?.type, "load");

  const nextRound = coordinator.record({ type: "round-end" });
  // Wait for the round-3 event to be persisted in the real event log.
  const roundThreeStored = deferred();
  const pollEvents = () => {
    const roundEnds = events
      .list()
      .filter((event) => event.type === "round-end");
    if (roundEnds.length >= 3) {
      roundThreeStored.resolve();
    } else {
      queueMicrotask(pollEvents);
    }
  };
  pollEvents();
  await roundThreeStored.promise;

  // No concurrent second prompt has opened while the first dialog is still open.
  assert.equal(presented.length, 1);
  assert.deepEqual(
    presented[0].question.items.map((item) => item.ref),
    [
      { kind: "skill", id: "skill:alpha" },
      { kind: "tool", id: "tool:check_links" },
    ],
  );
  assert.equal(answers.length, 0);

  // Release the first answer as "not-now"; the queued round-3 check evaluates the enlarged set.
  firstGate.resolve({ choice: "not-now" });
  await openRound;
  await secondOpened.promise;

  // First question retained its original two members; second question offers all three.
  assert.equal(presented.length, 2);
  assert.deepEqual(
    presented[0].question.items.map((item) => item.ref),
    [
      { kind: "skill", id: "skill:alpha" },
      { kind: "tool", id: "tool:check_links" },
    ],
  );
  assert.deepEqual(
    presented[1].question.items.map((item) => ({
      ref: item.ref,
      checked: item.checked,
    })),
    [
      { ref: { kind: "skill", id: "skill:alpha" }, checked: true },
      { ref: { kind: "tool", id: "tool:check_links" }, checked: false },
      { ref: { kind: "tool", id: "tool:read_meta" }, checked: false },
    ],
  );
  assert.deepEqual(presented[1].items, [
    { kind: "skill", id: "skill:alpha" },
    { kind: "tool", id: "tool:check_links" },
    { kind: "tool", id: "tool:read_meta" },
  ]);

  assert.equal(answers.length, 1);
  assert.deepEqual(answers[0].answer, { choice: "not-now" });
  assert.deepEqual(
    answers[0].question.items.map((item) => item.ref),
    [
      { kind: "skill", id: "skill:alpha" },
      { kind: "tool", id: "tool:check_links" },
    ],
  );

  // Release the second answer as "not-now" as well.
  secondGate.resolve({ choice: "not-now" });
  await nextRound;

  assert.equal(answers.length, 2);
  assert.equal(presented.length, 2);

  // Checking the coordinator again does not re-prompt the enlarged set.
  const enlargedAgain = await coordinator.check();
  assert.deepEqual(enlargedAgain, {
    status: "skipped",
    reason: "already-asked",
  });
  assert.equal(presented.length, 2);

  // A new session with the original two-item set (in reverse order) never prompts twice.
  const reopenedMemory = openSaveMemory(memoryFile);
  const repeatEvents = await openSessionEvents({
    root,
    sessionId: "session-repeat-original",
    files,
    now,
  });
  let repeatPresented = 0;
  const repeatCoordinator = createRoundSaveCoordinator({
    project: "project-alpha",
    events: repeatEvents,
    memory: reopenedMemory,
    beltItems: () => [],
    candidates: () => allCandidates,
    present() {
      repeatPresented++;
      return { choice: "not-now" };
    },
  });
  await repeatCoordinator.record({
    type: "load",
    item: { kind: "tool", id: "tool:check_links" },
    cause: "user",
  });
  await repeatCoordinator.record({
    type: "load",
    item: { kind: "skill", id: "skill:alpha" },
    cause: "user",
  });
  await repeatCoordinator.record({ type: "round-end" });
  await repeatCoordinator.record({ type: "round-end" });
  assert.equal(repeatPresented, 0);
  const repeatCheck = await repeatCoordinator.check();
  assert.deepEqual(repeatCheck, {
    status: "skipped",
    reason: "already-asked",
  });

  // No project opt-out was inferred from either "not-now" answer.
  const stored = JSON.parse(memoryFile.snapshot());
  const projectEntry = Object.values(stored.projects)[0];
  assert.equal(projectEntry.optedOut, false);
  assert.equal(projectEntry.asked.length, 2);
});

test("explicit opt-out while a later round finishes suppresses only that project", async () => {
  const memoryFile = createMemoryFile(undefined);
  const memory = openSaveMemory(memoryFile);
  const files = createMemoryEventFiles();
  const now = createClock();
  const root = resolve("synthetic-events-opt-out");

  const eventsAlpha = await openSessionEvents({
    root,
    sessionId: "session-alpha-opt-out",
    files,
    now,
  });
  const firstGate = deferred();
  const firstOpened = deferred();
  const presentedAlpha = [];
  const answersAlpha = [];

  const coordinatorAlpha = createRoundSaveCoordinator({
    project: "project-alpha",
    events: eventsAlpha,
    memory,
    beltItems: () => [],
    candidates: () => allCandidates,
    present(question, items) {
      presentedAlpha.push({ question, items });
      firstOpened.resolve();
      return firstGate.promise;
    },
    onAnswer(question, answer) {
      answersAlpha.push({ question, answer });
    },
  });

  await coordinatorAlpha.record({
    type: "load",
    item: { kind: "skill", id: "skill:alpha" },
    cause: "user",
  });
  await coordinatorAlpha.record({
    type: "load",
    item: { kind: "tool", id: "tool:check_links" },
    cause: "user",
  });
  await coordinatorAlpha.record({ type: "round-end" });

  // Open the first save question for project-alpha and hold it open.
  const openRound = coordinatorAlpha.record({ type: "round-end" });
  await firstOpened.promise;
  assert.equal(presentedAlpha.length, 1);

  // While open, add a third item and finish round 3.
  await coordinatorAlpha.record({
    type: "load",
    item: { kind: "tool", id: "tool:read_meta" },
    cause: "user",
  });
  const nextRound = coordinatorAlpha.record({ type: "round-end" });

  const roundThreeStored = deferred();
  const pollAlpha = () => {
    const roundEnds = eventsAlpha
      .list()
      .filter((event) => event.type === "round-end");
    if (roundEnds.length >= 3) {
      roundThreeStored.resolve();
    } else {
      queueMicrotask(pollAlpha);
    }
  };
  pollAlpha();
  await roundThreeStored.promise;

  // Release the first answer with an explicit project opt-out.
  firstGate.resolve({ choice: "never-in-project" });
  await Promise.all([openRound, nextRound]);

  // First question retained its original members, and the queued round-3 question was suppressed.
  assert.equal(presentedAlpha.length, 1);
  assert.deepEqual(
    presentedAlpha[0].question.items.map((item) => item.ref),
    [
      { kind: "skill", id: "skill:alpha" },
      { kind: "tool", id: "tool:check_links" },
    ],
  );
  assert.equal(answersAlpha.length, 1);
  assert.deepEqual(answersAlpha[0].answer, { choice: "never-in-project" });

  const alphaLater = await coordinatorAlpha.check();
  assert.deepEqual(alphaLater, { status: "skipped", reason: "opted-out" });
  assert.equal(presentedAlpha.length, 1);

  // Another project sharing the same save memory is still eligible and prompts normally.
  const eventsBeta = await openSessionEvents({
    root,
    sessionId: "session-beta-unaffected",
    files,
    now,
  });
  const presentedBeta = [];
  const coordinatorBeta = createRoundSaveCoordinator({
    project: "project-beta",
    events: eventsBeta,
    memory: openSaveMemory(memoryFile),
    beltItems: () => [],
    candidates: () => allCandidates,
    present(question, items) {
      presentedBeta.push({ question, items });
      return { choice: "not-now" };
    },
  });

  await coordinatorBeta.record({
    type: "load",
    item: { kind: "skill", id: "skill:alpha" },
    cause: "user",
  });
  await coordinatorBeta.record({
    type: "load",
    item: { kind: "tool", id: "tool:check_links" },
    cause: "user",
  });
  await coordinatorBeta.record({ type: "round-end" });
  await coordinatorBeta.record({ type: "round-end" });

  assert.equal(presentedBeta.length, 1);
  assert.deepEqual(
    presentedBeta[0].question.items.map((item) => item.ref),
    [
      { kind: "skill", id: "skill:alpha" },
      { kind: "tool", id: "tool:check_links" },
    ],
  );
});
