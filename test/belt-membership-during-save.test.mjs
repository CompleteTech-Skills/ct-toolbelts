import assert from "node:assert/strict";
import test from "node:test";
import { createRoundSaveCoordinator } from "../packages/core/src/round-save-coordinator.ts";
import {
  openSaveMemory,
  setKey,
} from "../packages/core/src/save-question-timing.ts";

const COMMIT_A = "a".repeat(40);
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;

const REF_ALPHA = { kind: "skill", id: "skill:alpha" };
const REF_BETA = { kind: "skill", id: "skill:beta" };
const REF_CHECK = { kind: "tool", id: "tool:check_links" };
const REF_META = { kind: "tool", id: "tool:read_meta" };
const REF_UNRELATED = { kind: "skill", id: "skill:unrelated-belt-item" };

const CANDIDATES = [
  {
    ref: REF_ALPHA,
    item: {
      kind: "skill",
      name: "site-check",
      repo: "github.com/example/skills",
      path: "skills/site-check",
      commit: COMMIT_A,
    },
  },
  {
    ref: REF_BETA,
    item: {
      kind: "skill",
      name: "link-audit",
      repo: "github.com/example/skills",
      path: "skills/link-audit",
      commit: COMMIT_A,
    },
  },
  {
    ref: REF_CHECK,
    item: {
      kind: "tool",
      server: "site-tools",
      package: "npm:@example/site-tools@1.2.3",
      tools: [{ name: "check_links", fingerprint: FP_1 }],
    },
  },
  {
    ref: REF_META,
    item: {
      kind: "tool",
      server: "site-tools",
      package: "npm:@example/site-tools@1.2.3",
      tools: [{ name: "read_meta", fingerprint: FP_2 }],
    },
  },
];

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createMemoryFile(initial) {
  let content = initial;
  let lockChain = Promise.resolve();
  return {
    async read() {
      return content;
    },
    async replace(text) {
      content = text;
    },
    async withLock(operation) {
      const previous = lockChain;
      let release;
      lockChain = new Promise((resolve) => {
        release = resolve;
      });
      await previous;
      try {
        return await operation();
      } finally {
        release();
      }
    },
    snapshot() {
      return content;
    },
  };
}

function createFakeEventStore(initial = []) {
  const events = [...initial];
  let round = 1;
  let seq = 0;
  return {
    async record(input) {
      seq++;
      const stored = Object.freeze({
        ...input,
        time: new Date(Date.UTC(2026, 11, 30, 10, 0, seq)).toISOString(),
        round,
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

async function seedTwoRounds(events, items) {
  for (const item of items) {
    await events.record({ type: "load", item, cause: "user" });
  }
  await events.record({ type: "round-end" });
  await events.record({ type: "round-end" });
}

function readAskedKeys(file) {
  const raw = file.snapshot();
  if (!raw) return [];
  const parsed = JSON.parse(raw);
  const [entry] = Object.values(parsed.projects);
  return entry ? entry.asked : [];
}

test("belt arriving during candidate lookup leaves too few items and skips without marking original set asked", async () => {
  const file = createMemoryFile(undefined);
  const memory = openSaveMemory(file);
  const events = createFakeEventStore();
  await seedTwoRounds(events, [REF_ALPHA, REF_CHECK]);

  const candidatesEntered = deferred();
  const resumeCandidates = deferred();
  let currentBeltItems = [];
  const presented = [];

  const coordinator = createRoundSaveCoordinator({
    project: "/projects/alpha",
    events,
    memory,
    beltItems: () => currentBeltItems,
    async candidates() {
      candidatesEntered.resolve();
      await resumeCandidates.promise;
      return CANDIDATES;
    },
    present(question, eligibleItems) {
      presented.push({ question, eligibleItems });
      return { choice: "not-now" };
    },
  });

  const pending = coordinator.check();
  await candidatesEntered.promise;
  // A belt covering one of the two added items arrives while candidates() is pending.
  currentBeltItems = [REF_CHECK];
  resumeCandidates.resolve();

  const skipped = await pending;
  assert.deepEqual(skipped, { status: "skipped", reason: "too-few" });
  assert.equal(presented.length, 0);
  assert.deepEqual(readAskedKeys(file), []);

  // Later belt removal allows the repeated check to ask about the full set once.
  currentBeltItems = [];
  const afterRemoval = await coordinator.check();
  assert.equal(afterRemoval.status, "presented");
  assert.deepEqual(afterRemoval.items, [REF_ALPHA, REF_CHECK]);
  assert.equal(presented.length, 1);
  assert.deepEqual(
    presented[0].question.items.map((item) => item.ref),
    [REF_ALPHA, REF_CHECK],
  );
  assert.deepEqual(readAskedKeys(file), [setKey([REF_ALPHA, REF_CHECK])]);

  // A repeated check with no changes stays silent.
  const repeat = await coordinator.check();
  assert.deepEqual(repeat, { status: "skipped", reason: "already-asked" });
  assert.equal(presented.length, 1);
});

test("belt arriving during preparation narrows the offer while keeping question, eligible refs, and remembered set consistent", async () => {
  const file = createMemoryFile(undefined);
  const memory = openSaveMemory(file);
  const events = createFakeEventStore();
  await seedTwoRounds(events, [REF_ALPHA, REF_BETA, REF_CHECK]);

  const candidatesEntered = deferred();
  const resumeCandidates = deferred();
  let currentBeltItems = [];
  const presented = [];

  const coordinator = createRoundSaveCoordinator({
    project: "/projects/alpha",
    events,
    memory,
    beltItems: () => currentBeltItems,
    async candidates() {
      candidatesEntered.resolve();
      await resumeCandidates.promise;
      return CANDIDATES;
    },
    present(question, eligibleItems) {
      presented.push({ question, eligibleItems });
      return { choice: "not-now" };
    },
  });

  const pending = coordinator.check();
  await candidatesEntered.promise;
  // A belt covering REF_BETA arrives while candidates() is pending; two items remain.
  currentBeltItems = [REF_BETA];
  resumeCandidates.resolve();

  const outcome = await pending;
  assert.equal(outcome.status, "presented");
  assert.deepEqual(outcome.items, [REF_ALPHA, REF_CHECK]);
  assert.equal(presented.length, 1);
  assert.deepEqual(presented[0].eligibleItems, [REF_ALPHA, REF_CHECK]);
  assert.deepEqual(
    presented[0].question.items.map((item) => item.ref),
    [REF_ALPHA, REF_CHECK],
  );
  assert.deepEqual(readAskedKeys(file), [setKey([REF_ALPHA, REF_CHECK])]);

  // Repeated check with the belt still loaded sees the narrowed set as already asked.
  const repeatWithBelt = await coordinator.check();
  assert.deepEqual(repeatWithBelt, {
    status: "skipped",
    reason: "already-asked",
  });
  assert.equal(presented.length, 1);

  // Removing the belt later exposes the original 3-item set, which was never asked.
  currentBeltItems = [];
  const afterRemoval = await coordinator.check();
  assert.equal(afterRemoval.status, "presented");
  assert.deepEqual(afterRemoval.items, [REF_ALPHA, REF_BETA, REF_CHECK]);
  assert.equal(presented.length, 2);
  assert.deepEqual(
    presented[1].question.items.map((item) => item.ref),
    [REF_ALPHA, REF_BETA, REF_CHECK],
  );
  assert.deepEqual(readAskedKeys(file), [
    setKey([REF_ALPHA, REF_CHECK]),
    setKey([REF_ALPHA, REF_BETA, REF_CHECK]),
  ]);
});

test("belt removal skips when refreshed candidates still omit an eligible item", async () => {
  const file = createMemoryFile(undefined);
  const memory = openSaveMemory(file);
  const events = createFakeEventStore();
  await seedTwoRounds(events, [REF_ALPHA, REF_BETA, REF_CHECK]);

  const takenNamesEntered = deferred();
  const resumeTakenNames = deferred();
  let currentBeltItems = [REF_CHECK];
  let candidateCalls = 0;
  const presented = [];
  const available = CANDIDATES.filter(
    (candidate) => candidate.ref !== REF_CHECK,
  );

  const coordinator = createRoundSaveCoordinator({
    project: "/projects/alpha",
    events,
    memory,
    beltItems: () => currentBeltItems,
    candidates: () => {
      candidateCalls++;
      return available;
    },
    async takenNames() {
      takenNamesEntered.resolve();
      await resumeTakenNames.promise;
      return [];
    },
    present(question, eligibleItems) {
      presented.push({ question, eligibleItems });
      return { choice: "not-now" };
    },
  });

  const pending = coordinator.check();
  await takenNamesEntered.promise;
  currentBeltItems = [];
  resumeTakenNames.resolve();

  const outcome = await pending;
  assert.deepEqual(outcome, { status: "skipped", reason: "too-few" });
  assert.equal(candidateCalls, 2);
  assert.equal(presented.length, 0);
  assert.deepEqual(readAskedKeys(file), []);
});

test("belt removal refreshes candidates before offering the expanded eligible set", async () => {
  const file = createMemoryFile(undefined);
  const memory = openSaveMemory(file);
  const events = createFakeEventStore();
  await seedTwoRounds(events, [REF_ALPHA, REF_BETA, REF_CHECK]);

  const takenNamesEntered = deferred();
  const resumeTakenNames = deferred();
  let currentBeltItems = [REF_CHECK];
  let candidateCalls = 0;
  const presented = [];

  const coordinator = createRoundSaveCoordinator({
    project: "/projects/alpha",
    events,
    memory,
    beltItems: () => currentBeltItems,
    candidates: () => {
      candidateCalls++;
      return candidateCalls === 1
        ? CANDIDATES.filter((candidate) => candidate.ref !== REF_CHECK)
        : CANDIDATES;
    },
    async takenNames() {
      takenNamesEntered.resolve();
      await resumeTakenNames.promise;
      return [];
    },
    present(question, eligibleItems) {
      presented.push({ question, eligibleItems });
      return { choice: "not-now" };
    },
  });

  const pending = coordinator.check();
  await takenNamesEntered.promise;
  currentBeltItems = [];
  resumeTakenNames.resolve();

  const outcome = await pending;
  assert.deepEqual(outcome, {
    status: "presented",
    items: [REF_ALPHA, REF_BETA, REF_CHECK],
    optedOut: false,
  });
  assert.equal(candidateCalls, 2);
  assert.deepEqual(presented[0].eligibleItems, [
    REF_ALPHA,
    REF_BETA,
    REF_CHECK,
  ]);
  assert.deepEqual(
    presented[0].question.items.map((item) => item.ref),
    [REF_ALPHA, REF_BETA, REF_CHECK],
  );
  assert.deepEqual(readAskedKeys(file), [
    setKey([REF_ALPHA, REF_BETA, REF_CHECK]),
  ]);
});

test("belt arriving during takenNames or job lookup is also rechecked before claiming", async (t) => {
  for (const stage of ["takenNames", "job"]) {
    await t.test(`belt arrives during ${stage}`, async () => {
      const file = createMemoryFile(undefined);
      const memory = openSaveMemory(file);
      const events = createFakeEventStore();
      await seedTwoRounds(events, [REF_ALPHA, REF_CHECK]);

      const entered = deferred();
      const resume = deferred();
      let currentBeltItems = [];
      let presentCount = 0;

      const coordinator = createRoundSaveCoordinator({
        project: "/projects/alpha",
        events,
        memory,
        beltItems: () => currentBeltItems,
        candidates: () => CANDIDATES,
        async takenNames() {
          if (stage === "takenNames") {
            entered.resolve();
            await resume.promise;
          }
          return [];
        },
        async job() {
          if (stage === "job") {
            entered.resolve();
            await resume.promise;
          }
          return "Check links";
        },
        present() {
          presentCount++;
          return { choice: "not-now" };
        },
      });

      const pending = coordinator.check();
      await entered.promise;
      currentBeltItems = [REF_ALPHA];
      resume.resolve();

      const outcome = await pending;
      assert.deepEqual(outcome, { status: "skipped", reason: "too-few" });
      assert.equal(presentCount, 0);
      assert.deepEqual(readAskedKeys(file), []);
    });
  }
});

test("project opt-out wins even when belt membership changes during preparation", async () => {
  const file = createMemoryFile(undefined);
  const memA = openSaveMemory(file);
  const memB = openSaveMemory(file);
  const events = createFakeEventStore();
  await seedTwoRounds(events, [REF_ALPHA, REF_BETA, REF_CHECK]);

  const candidatesEntered = deferred();
  const resumeCandidates = deferred();
  let currentBeltItems = [];
  let presentCount = 0;

  const coordinator = createRoundSaveCoordinator({
    project: "/projects/alpha",
    events,
    memory: memA,
    beltItems: () => currentBeltItems,
    async candidates() {
      candidatesEntered.resolve();
      await resumeCandidates.promise;
      return CANDIDATES;
    },
    present() {
      presentCount++;
      return { choice: "not-now" };
    },
  });

  const pending = coordinator.check();
  await candidatesEntered.promise;
  // Both a narrowing belt change and a project opt-out happen while pending.
  currentBeltItems = [REF_BETA];
  await memB.optOut("/projects/alpha");
  resumeCandidates.resolve();

  const outcome = await pending;
  assert.deepEqual(outcome, { status: "skipped", reason: "opted-out" });
  assert.equal(presentCount, 0);
  assert.deepEqual(readAskedKeys(file), []);

  // Removing the belt does not override the project opt-out.
  currentBeltItems = [];
  const afterRemoval = await coordinator.check();
  assert.deepEqual(afterRemoval, { status: "skipped", reason: "opted-out" });
  assert.equal(presentCount, 0);
});

test("unrelated belt arriving during preparation never suppresses the question", async () => {
  const file = createMemoryFile(undefined);
  const memory = openSaveMemory(file);
  const events = createFakeEventStore();
  await seedTwoRounds(events, [REF_ALPHA, REF_CHECK]);

  const candidatesEntered = deferred();
  const resumeCandidates = deferred();
  let currentBeltItems = [];
  const presented = [];

  const coordinator = createRoundSaveCoordinator({
    project: "/projects/alpha",
    events,
    memory,
    beltItems: () => currentBeltItems,
    async candidates() {
      candidatesEntered.resolve();
      await resumeCandidates.promise;
      return CANDIDATES;
    },
    present(question, eligibleItems) {
      presented.push({ question, eligibleItems });
      return { choice: "not-now" };
    },
  });

  const pending = coordinator.check();
  await candidatesEntered.promise;
  currentBeltItems = [REF_UNRELATED];
  resumeCandidates.resolve();

  const outcome = await pending;
  assert.equal(outcome.status, "presented");
  assert.deepEqual(outcome.items, [REF_ALPHA, REF_CHECK]);
  assert.equal(presented.length, 1);
  assert.deepEqual(
    presented[0].question.items.map((item) => item.ref),
    [REF_ALPHA, REF_CHECK],
  );
  assert.deepEqual(readAskedKeys(file), [setKey([REF_ALPHA, REF_CHECK])]);
});
