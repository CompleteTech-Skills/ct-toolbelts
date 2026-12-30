import assert from "node:assert/strict";
import test from "node:test";
import { createRoundSaveCoordinator } from "../packages/core/src/round-save-coordinator.ts";
import {
  openSaveMemory,
  setKey,
} from "../packages/core/src/save-question-timing.ts";

const COMMIT_A = "a".repeat(40);
const FP_1 = `sha256:${"1".repeat(64)}`;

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

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createSharedControlledFile(options = {}) {
  let content = options.initial;
  let lockChain = Promise.resolve();
  let reads = 0;
  let writes = 0;
  let locks = 0;

  function makeHandle() {
    return {
      async withLock(operation) {
        locks++;
        if (options.beforeLock) await options.beforeLock();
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
      async read() {
        reads++;
        if (options.beforeRead) await options.beforeRead(reads);
        return content;
      },
      async replace(text) {
        writes++;
        if (options.beforeReplace) await options.beforeReplace(writes, text);
        content = text;
      },
    };
  }

  return {
    handle: makeHandle,
    snapshot() {
      return content;
    },
    counts() {
      return { reads, writes, locks };
    },
  };
}

function createEventStore(events) {
  const list = [...events];
  return {
    async record(event) {
      const stored = Object.freeze({
        ...event,
        time: "2026-12-30T10:00:00.000Z",
        round: 2,
      });
      list.push(stored);
      return stored;
    },
    list() {
      return Object.freeze([...list]);
    },
  };
}

function makeEligibleEvents(order = "alpha-first") {
  const loadAlpha = {
    type: "load",
    item: { kind: "skill", id: "skill:alpha" },
    cause: "user",
    time: "2026-12-30T10:00:00.000Z",
    round: 1,
  };
  const loadTool = {
    type: "load",
    item: { kind: "tool", id: "tool:check_links" },
    cause: "user",
    time: "2026-12-30T10:00:01.000Z",
    round: 1,
  };
  const round1 = {
    type: "round-end",
    time: "2026-12-30T10:00:02.000Z",
    round: 1,
  };
  const round2 = {
    type: "round-end",
    time: "2026-12-30T10:00:03.000Z",
    round: 2,
  };
  return order === "alpha-first"
    ? [loadAlpha, loadTool, round1, round2]
    : [loadTool, loadAlpha, round1, round2];
}

const sharedCandidates = [
  { ref: { kind: "skill", id: "skill:alpha" }, item: skillAlpha },
  { ref: { kind: "tool", id: "tool:check_links" }, item: toolOne },
];

test("two coordinators sharing one file present only once when both pass shouldAsk", async () => {
  const bothEligible = deferred();
  const bothCandidates = deferred();
  let readCount = 0;
  let candidateCount = 0;

  const store = createSharedControlledFile({
    async beforeRead() {
      readCount++;
      // Hold both initial unlocked shouldAsk reads so both see empty memory.
      if (readCount <= 2) {
        if (readCount === 2) bothEligible.resolve();
        await bothEligible.promise;
      }
    },
  });

  const memA = openSaveMemory(store.handle());
  const memB = openSaveMemory(store.handle());
  const presented = [];

  async function gatedCandidates() {
    candidateCount++;
    if (candidateCount === 2) bothCandidates.resolve();
    await bothCandidates.promise;
    return sharedCandidates;
  }

  const coordA = createRoundSaveCoordinator({
    project: "/projects/alpha",
    events: createEventStore(makeEligibleEvents("alpha-first")),
    memory: memA,
    beltItems: () => [],
    candidates: gatedCandidates,
    present(question, items) {
      presented.push({ who: "A", items });
      return { choice: "not-now" };
    },
  });

  const coordB = createRoundSaveCoordinator({
    project: "/projects/alpha",
    events: createEventStore(makeEligibleEvents("tool-first")),
    memory: memB,
    beltItems: () => [],
    candidates: gatedCandidates,
    present(question, items) {
      presented.push({ who: "B", items });
      return undefined;
    },
  });

  const [outA, outB] = await Promise.all([coordA.check(), coordB.check()]);

  const outcomes = [outA, outB];
  const presentedOutcomes = outcomes.filter((o) => o.status === "presented");
  const skippedOutcomes = outcomes.filter((o) => o.status === "skipped");

  assert.equal(presented.length, 1);
  assert.equal(presentedOutcomes.length, 1);
  assert.equal(skippedOutcomes.length, 1);
  assert.equal(skippedOutcomes[0].reason, "already-asked");
  assert.equal(store.counts().writes, 1);
  assert.ok(store.counts().locks >= 2);
});

test("separate projects remain independent under concurrent claims", async () => {
  const store = createSharedControlledFile();
  const memA = openSaveMemory(store.handle());
  const memB = openSaveMemory(store.handle());
  const presented = [];

  const coordA = createRoundSaveCoordinator({
    project: "/projects/alpha",
    events: createEventStore(makeEligibleEvents("alpha-first")),
    memory: memA,
    beltItems: () => [],
    candidates: () => sharedCandidates,
    present(question, items) {
      presented.push({ project: "alpha", items });
      return undefined;
    },
  });

  const coordB = createRoundSaveCoordinator({
    project: "/projects/beta",
    events: createEventStore(makeEligibleEvents("tool-first")),
    memory: memB,
    beltItems: () => [],
    candidates: () => sharedCandidates,
    present(question, items) {
      presented.push({ project: "beta", items });
      return undefined;
    },
  });

  const [outA, outB] = await Promise.all([coordA.check(), coordB.check()]);
  assert.equal(outA.status, "presented");
  assert.equal(outB.status, "presented");
  assert.equal(presented.length, 2);
  assert.equal(store.counts().writes, 2);

  // Dismissal still counts as asked for each project.
  const repeatA = await coordA.check();
  const repeatB = await coordB.check();
  assert.deepEqual(repeatA, { status: "skipped", reason: "already-asked" });
  assert.deepEqual(repeatB, { status: "skipped", reason: "already-asked" });
  assert.equal(presented.length, 2);
});

test("rechecks project opt-out under lock before presenting", async () => {
  const store = createSharedControlledFile();
  const memA = openSaveMemory(store.handle());
  const memB = openSaveMemory(store.handle());
  let presentCount = 0;

  const coord = createRoundSaveCoordinator({
    project: "/projects/alpha",
    events: createEventStore(makeEligibleEvents()),
    memory: memA,
    beltItems: () => [],
    async candidates() {
      // Simulate another session opting out after shouldAsk succeeded.
      await memB.optOut("/projects/alpha");
      return sharedCandidates;
    },
    present() {
      presentCount++;
      return { choice: "not-now" };
    },
  });

  const outcome = await coord.check();
  assert.deepEqual(outcome, { status: "skipped", reason: "opted-out" });
  assert.equal(presentCount, 0);

  // The opted-out claim must not add the item set to asked.
  const stored = JSON.parse(store.snapshot());
  const [entry] = Object.values(stored.projects);
  assert.equal(entry.optedOut, true);
  assert.deepEqual(entry.asked, []);
});

test("claimAsk treats item sets as order-independent and leaves damaged memory untouched", async () => {
  const store = createSharedControlledFile();
  const mem = openSaveMemory(store.handle());
  const orderOne = [
    { kind: "tool", id: "tool:check_links" },
    { kind: "skill", id: "skill:alpha" },
  ];
  const orderTwo = [
    { kind: "skill", id: "skill:alpha" },
    { kind: "tool", id: "tool:check_links" },
  ];

  const first = await mem.claimAsk("/projects/alpha", orderOne);
  assert.deepEqual(first, { claimed: true });
  const second = await mem.claimAsk("/projects/alpha", orderTwo);
  assert.deepEqual(second, { claimed: false, reason: "already-asked" });
  assert.equal(store.counts().writes, 1);
  const stored = JSON.parse(store.snapshot());
  assert.deepEqual(Object.values(stored.projects)[0].asked, [setKey(orderOne)]);

  const damaged = "{corrupt";
  const badStore = createSharedControlledFile({ initial: damaged });
  const badMem = openSaveMemory(badStore.handle());
  const badClaim = await badMem.claimAsk("/projects/alpha", orderOne);
  assert.deepEqual(badClaim, { claimed: false, reason: "memory-unreadable" });
  assert.equal(badStore.snapshot(), damaged);
  assert.equal(badStore.counts().writes, 0);
});

test("does not prompt when claim fails to persist or acquire lock", async (t) => {
  await t.test("write failure prevents prompt", async () => {
    const store = createSharedControlledFile({
      async beforeReplace() {
        throw new Error("disk full");
      },
    });
    const mem = openSaveMemory(store.handle());
    let presentCount = 0;

    const coord = createRoundSaveCoordinator({
      project: "/projects/alpha",
      events: createEventStore(makeEligibleEvents()),
      memory: mem,
      beltItems: () => [],
      candidates: () => sharedCandidates,
      present() {
        presentCount++;
        return undefined;
      },
    });

    await assert.rejects(() => coord.check(), /disk full/);
    assert.equal(presentCount, 0);
  });

  await t.test("lock failure prevents prompt", async () => {
    const store = createSharedControlledFile({
      async beforeLock() {
        throw new Error("lock busy");
      },
    });
    const mem = openSaveMemory(store.handle());
    let presentCount = 0;

    const coord = createRoundSaveCoordinator({
      project: "/projects/alpha",
      events: createEventStore(makeEligibleEvents()),
      memory: mem,
      beltItems: () => [],
      candidates: () => sharedCandidates,
      present() {
        presentCount++;
        return undefined;
      },
    });

    await assert.rejects(() => coord.check(), /lock busy/);
    assert.equal(presentCount, 0);
  });
});

test("preserves legacy injected stores without claimAsk", async () => {
  const calls = [];
  const legacyMemory = {
    async shouldAsk() {
      calls.push("shouldAsk");
      return {
        ask: true,
        reason: "ask",
        items: [
          { kind: "skill", id: "skill:alpha" },
          { kind: "tool", id: "tool:check_links" },
        ],
      };
    },
    async markAsked(project, items) {
      calls.push({ markAsked: project, items });
    },
    async optOut(project) {
      calls.push({ optOut: project });
    },
  };

  let presentCount = 0;
  const coord = createRoundSaveCoordinator({
    project: "/projects/legacy",
    events: createEventStore(makeEligibleEvents()),
    memory: legacyMemory,
    beltItems: () => [],
    candidates: () => sharedCandidates,
    present() {
      presentCount++;
      calls.push("present");
      return { choice: "not-now" };
    },
  });

  const outcome = await coord.check();
  assert.equal(outcome.status, "presented");
  assert.equal(presentCount, 1);
  assert.equal(calls[0], "shouldAsk");
  assert.deepEqual(calls[1], {
    markAsked: "/projects/legacy",
    items: [
      { kind: "skill", id: "skill:alpha" },
      { kind: "tool", id: "tool:check_links" },
    ],
  });
  assert.equal(calls[2], "present");
});

test("does not claim when fewer than two matching candidates exist", async () => {
  const store = createSharedControlledFile();
  const mem = openSaveMemory(store.handle());
  let presentCount = 0;

  const coord = createRoundSaveCoordinator({
    project: "/projects/alpha",
    events: createEventStore(makeEligibleEvents()),
    memory: mem,
    beltItems: () => [],
    candidates: () => [sharedCandidates[0]],
    present() {
      presentCount++;
      return undefined;
    },
  });

  const outcome = await coord.check();
  assert.deepEqual(outcome, { status: "skipped", reason: "too-few" });
  assert.equal(presentCount, 0);
  assert.equal(store.counts().locks, 0);
  assert.equal(store.counts().writes, 0);
});
