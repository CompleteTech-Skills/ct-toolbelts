import assert from "node:assert/strict";
import test from "node:test";
import { createRoundSaveCoordinator } from "../packages/core/src/round-save-coordinator.ts";
import { openSaveMemory } from "../packages/core/src/save-question-timing.ts";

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

const sharedCandidates = [
  { ref: { kind: "skill", id: "skill:alpha" }, item: skillAlpha },
  { ref: { kind: "tool", id: "tool:check_links" }, item: toolOne },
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

function createSharedSaveFile(initial) {
  let content = initial;
  let lockChain = Promise.resolve();
  let reads = 0;
  let writes = 0;
  let locks = 0;

  return {
    handle() {
      return {
        async withLock(operation) {
          locks++;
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
          return content;
        },
        async replace(text) {
          writes++;
          content = text;
        },
      };
    },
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

test("preparation callback rejections do not claim, present, or answer, and retry succeeds", async (t) => {
  const cases = [
    { name: "beltItems", error: "belt read failed" },
    { name: "candidates", error: "candidate read failed" },
    { name: "takenNames", error: "taken names read failed" },
    { name: "job", error: "job read failed" },
  ];

  for (const item of cases) {
    await t.test(`${item.name} rejection followed by retry`, async () => {
      const store = createSharedSaveFile();
      const memory = openSaveMemory(store.handle());
      let shouldFail = true;
      let presentCount = 0;
      let answerCount = 0;

      const coord = createRoundSaveCoordinator({
        project: "/projects/alpha",
        events: createEventStore(makeEligibleEvents()),
        memory,
        async beltItems() {
          if (item.name === "beltItems" && shouldFail) {
            throw new Error(item.error);
          }
          return [];
        },
        async candidates() {
          if (item.name === "candidates" && shouldFail) {
            throw new Error(item.error);
          }
          return sharedCandidates;
        },
        async takenNames() {
          if (item.name === "takenNames" && shouldFail) {
            throw new Error(item.error);
          }
          return ["existing-belt"];
        },
        async job() {
          if (item.name === "job" && shouldFail) {
            throw new Error(item.error);
          }
          return "Check site links";
        },
        present() {
          presentCount++;
          return { choice: "not-now" };
        },
        onAnswer() {
          answerCount++;
        },
      });

      await assert.rejects(() => coord.check(), new RegExp(item.error));
      assert.equal(presentCount, 0);
      assert.equal(answerCount, 0);
      assert.equal(store.counts().locks, 0);
      assert.equal(store.counts().writes, 0);

      shouldFail = false;
      const retry = await coord.check();
      assert.equal(retry.status, "presented");
      assert.equal(presentCount, 1);
      assert.equal(answerCount, 1);
      assert.equal(store.counts().writes, 1);
    });
  }
});

test("two coordinators racing during preparation present at most once", async () => {
  const store = createSharedSaveFile();
  const memA = openSaveMemory(store.handle());
  const memB = openSaveMemory(store.handle());
  const bothPrepared = deferred();
  let preparedCount = 0;
  let presentCount = 0;
  let answerCount = 0;

  async function waitInPreparation() {
    preparedCount++;
    if (preparedCount === 2) bothPrepared.resolve();
    await bothPrepared.promise;
    return "Check site links";
  }

  const coordA = createRoundSaveCoordinator({
    project: "/projects/alpha",
    events: createEventStore(makeEligibleEvents("alpha-first")),
    memory: memA,
    beltItems: () => [],
    candidates: () => sharedCandidates,
    takenNames: () => [],
    job: waitInPreparation,
    present() {
      presentCount++;
      return { choice: "not-now" };
    },
    onAnswer() {
      answerCount++;
    },
  });

  const coordB = createRoundSaveCoordinator({
    project: "/projects/alpha",
    events: createEventStore(makeEligibleEvents("tool-first")),
    memory: memB,
    beltItems: () => [],
    candidates: () => sharedCandidates,
    takenNames: () => [],
    job: waitInPreparation,
    present() {
      presentCount++;
      return undefined;
    },
    onAnswer() {
      answerCount++;
    },
  });

  const [outA, outB] = await Promise.all([coordA.check(), coordB.check()]);
  const outcomes = [outA, outB];

  assert.equal(
    outcomes.filter((outcome) => outcome.status === "presented").length,
    1,
  );
  assert.deepEqual(
    outcomes.filter((outcome) => outcome.status === "skipped"),
    [{ status: "skipped", reason: "already-asked" }],
  );
  assert.equal(presentCount, 1);
  assert.equal(answerCount, 1);
  assert.equal(store.counts().writes, 1);
});

test("project opt-out arriving before the final claim skips presentation", async (t) => {
  for (const stage of ["takenNames", "job"]) {
    await t.test(`opt-out during ${stage}`, async () => {
      const store = createSharedSaveFile();
      const memA = openSaveMemory(store.handle());
      const memB = openSaveMemory(store.handle());
      let presentCount = 0;
      let answerCount = 0;

      const coord = createRoundSaveCoordinator({
        project: "/projects/alpha",
        events: createEventStore(makeEligibleEvents()),
        memory: memA,
        beltItems: () => [],
        candidates: () => sharedCandidates,
        async takenNames() {
          if (stage === "takenNames") {
            await memB.optOut("/projects/alpha");
          }
          return [];
        },
        async job() {
          if (stage === "job") {
            await memB.optOut("/projects/alpha");
          }
          return "Check site links";
        },
        present() {
          presentCount++;
          return { choice: "not-now" };
        },
        onAnswer() {
          answerCount++;
        },
      });

      const outcome = await coord.check();
      assert.deepEqual(outcome, { status: "skipped", reason: "opted-out" });
      assert.equal(presentCount, 0);
      assert.equal(answerCount, 0);

      const stored = JSON.parse(store.snapshot());
      const [entry] = Object.values(stored.projects);
      assert.equal(entry.optedOut, true);
      assert.deepEqual(entry.asked, []);
    });
  }
});

test("interrupted or dismissed prompt stays claimed", async () => {
  const store = createSharedSaveFile();
  const memory = openSaveMemory(store.handle());
  let presentCount = 0;
  let answerCount = 0;
  let failPresent = true;

  const coord = createRoundSaveCoordinator({
    project: "/projects/alpha",
    events: createEventStore(makeEligibleEvents()),
    memory,
    beltItems: () => [],
    candidates: () => sharedCandidates,
    takenNames: () => [],
    job: () => "Check site links",
    present() {
      presentCount++;
      if (failPresent) {
        throw new Error("prompt interrupted");
      }
      return undefined;
    },
    onAnswer() {
      answerCount++;
    },
  });

  await assert.rejects(() => coord.check(), /prompt interrupted/);
  assert.equal(presentCount, 1);
  assert.equal(answerCount, 0);
  assert.equal(store.counts().writes, 1);

  failPresent = false;
  const repeat = await coord.check();
  assert.deepEqual(repeat, { status: "skipped", reason: "already-asked" });
  assert.equal(presentCount, 1);
  assert.equal(answerCount, 0);
});
