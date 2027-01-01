import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { openPinStore } from "../packages/core/src/pin-store.ts";
import { createPinManagementScreen } from "../packages/picker/src/pin-management-screen.ts";

const ALL_AGENTS = ["claude-code", "codex", "antigravity", "pi"];
const BELT = "team/shared-belt";
const UNRELATED_BELT = "team/keep-me";
const PROJECT_A = resolve("/synthetic/workspace/project-a");
const PROJECT_OTHER = resolve("/synthetic/workspace/project-other");

function deferred() {
  let resolvePromise;
  let rejectPromise;
  const promise = new Promise((res, rej) => {
    resolvePromise = res;
    rejectPromise = rej;
  });
  return { promise, resolve: resolvePromise, reject: rejectPromise };
}

function pinKey(pin) {
  return JSON.stringify([pin.belt, pin.agent, pin.project]);
}

function initialPins() {
  return [
    { belt: UNRELATED_BELT, agent: "pi", project: PROJECT_OTHER },
    { belt: UNRELATED_BELT, agent: "claude-code", project: null },
    { belt: BELT, agent: "claude-code", project: PROJECT_A },
  ];
}

function createSharedMemoryCacheFile(pins = initialPins()) {
  let content = JSON.stringify({ format: 1, pins });
  let lockQueue = Promise.resolve();
  let activeLocks = 0;
  let maxConcurrentLocks = 0;
  let reads = 0;
  const writes = [];
  const lockEvents = [];
  let nextLockedReadHook = null;
  let nextReplaceError = null;

  const file = {
    async withLock(operation) {
      const previous = lockQueue;
      let releaseLock;
      lockQueue = new Promise((res) => {
        releaseLock = res;
      });
      await previous;
      activeLocks += 1;
      maxConcurrentLocks = Math.max(maxConcurrentLocks, activeLocks);
      lockEvents.push("enter");
      try {
        return await operation();
      } finally {
        activeLocks -= 1;
        lockEvents.push("exit");
        releaseLock();
      }
    },
    async read() {
      reads += 1;
      if (activeLocks > 0 && nextLockedReadHook !== null) {
        const hook = nextLockedReadHook;
        nextLockedReadHook = null;
        await hook({ readNumber: reads, content });
      }
      return content;
    },
    async replace(text) {
      if (nextReplaceError !== null) {
        const error = nextReplaceError;
        nextReplaceError = null;
        throw error;
      }
      writes.push(text);
      content = text;
    },
  };

  return {
    file,
    get content() {
      return content;
    },
    get activeLocks() {
      return activeLocks;
    },
    get maxConcurrentLocks() {
      return maxConcurrentLocks;
    },
    get reads() {
      return reads;
    },
    get writes() {
      return writes;
    },
    get lockEvents() {
      return lockEvents;
    },
    pauseNextLockedRead() {
      const entered = deferred();
      const release = deferred();
      nextLockedReadHook = async () => {
        entered.resolve();
        await release.promise;
      };
      return {
        entered: entered.promise,
        release: () => release.resolve(),
      };
    },
    failNextReplace(error) {
      nextReplaceError = error;
    },
  };
}

function createSessions(shared) {
  const storeA = openPinStore(shared.file);
  const storeB = openPinStore(shared.file);
  const sessionA = createPinManagementScreen(storeA, {
    belt: BELT,
    madeIn: "claude-code",
    project: PROJECT_A,
  });
  const sessionB = createPinManagementScreen(storeB, {
    belt: BELT,
    madeIn: "codex",
    project: PROJECT_A,
  });
  return { storeA, storeB, sessionA, sessionB };
}

async function assertSessionMatrix(reopened, expectedPins, expectedSessions) {
  assert.deepEqual(await reopened.list(), expectedPins);
  for (const agent of ALL_AGENTS) {
    assert.deepEqual(
      await reopened.forSession(agent, PROJECT_A),
      expectedSessions[agent].projectA,
      `${agent} in PROJECT_A`,
    );
    assert.deepEqual(
      await reopened.forSession(agent, PROJECT_OTHER),
      expectedSessions[agent].otherProject,
      `${agent} in PROJECT_OTHER`,
    );
    assert.deepEqual(
      await reopened.forSession(agent, null),
      expectedSessions[agent].projectless,
      `${agent} projectless`,
    );
  }
}

const FINAL_SESSION_MATRIX = {
  "claude-code": {
    projectA: [UNRELATED_BELT],
    otherProject: [UNRELATED_BELT],
    projectless: [UNRELATED_BELT],
  },
  codex: {
    projectA: [BELT],
    otherProject: [BELT],
    projectless: [BELT],
  },
  antigravity: {
    projectA: [],
    otherProject: [],
    projectless: [],
  },
  pi: {
    projectA: [],
    otherProject: [UNRELATED_BELT],
    projectless: [],
  },
};

test("paused project-specific unpin holds the lock until queued other-agent and global pins finish", async () => {
  const shared = createSharedMemoryCacheFile();
  const { sessionA, sessionB } = createSessions(shared);
  const targetPin = { belt: BELT, agent: "claude-code", project: PROJECT_A };

  const pause = shared.pauseNextLockedRead();
  const removePromise = sessionA.actions["pin-remove"]({
    pin: [pinKey(targetPin)],
  });
  await pause.entered;

  assert.equal(shared.activeLocks, 1);
  assert.equal(shared.writes.length, 0);

  const addOtherAgentPromise = sessionB.actions["pin-save"]({
    scope: ["project"],
  });
  const addGlobalPromise = sessionB.actions["pin-save"]({
    scope: ["every-session"],
  });

  // Yield to confirm queued operations wait behind the held lock.
  await new Promise((res) => setImmediate(res));
  assert.equal(shared.activeLocks, 1);
  assert.equal(shared.writes.length, 0);

  pause.release();
  await Promise.all([removePromise, addOtherAgentPromise, addGlobalPromise]);

  assert.equal(shared.activeLocks, 0);
  assert.equal(shared.maxConcurrentLocks, 1);
  assert.equal(shared.writes.length, 3);
  assert.deepEqual(shared.lockEvents, [
    "enter",
    "exit",
    "enter",
    "exit",
    "enter",
    "exit",
  ]);

  const reopened = openPinStore(shared.file);
  await assertSessionMatrix(
    reopened,
    [
      { belt: UNRELATED_BELT, agent: "pi", project: PROJECT_OTHER },
      { belt: UNRELATED_BELT, agent: "claude-code", project: null },
      { belt: BELT, agent: "codex", project: PROJECT_A },
      { belt: BELT, agent: "codex", project: null },
    ],
    FINAL_SESSION_MATRIX,
  );
});

const RELEASE_ORDERS = [
  {
    name: "remove then addOtherAgent then addGlobal",
    order: ["remove", "addOtherAgent", "addGlobal"],
    expectedPins: [
      { belt: UNRELATED_BELT, agent: "pi", project: PROJECT_OTHER },
      { belt: UNRELATED_BELT, agent: "claude-code", project: null },
      { belt: BELT, agent: "codex", project: PROJECT_A },
      { belt: BELT, agent: "codex", project: null },
    ],
  },
  {
    name: "addOtherAgent then addGlobal then remove",
    order: ["addOtherAgent", "addGlobal", "remove"],
    expectedPins: [
      { belt: UNRELATED_BELT, agent: "pi", project: PROJECT_OTHER },
      { belt: UNRELATED_BELT, agent: "claude-code", project: null },
      { belt: BELT, agent: "codex", project: PROJECT_A },
      { belt: BELT, agent: "codex", project: null },
    ],
  },
  {
    name: "addGlobal then remove then addOtherAgent",
    order: ["addGlobal", "remove", "addOtherAgent"],
    expectedPins: [
      { belt: UNRELATED_BELT, agent: "pi", project: PROJECT_OTHER },
      { belt: UNRELATED_BELT, agent: "claude-code", project: null },
      { belt: BELT, agent: "codex", project: null },
      { belt: BELT, agent: "codex", project: PROJECT_A },
    ],
  },
];

for (const scenario of RELEASE_ORDERS) {
  test(`controlled release order preserves all expected pins and unrelated entries: ${scenario.name}`, async () => {
    const shared = createSharedMemoryCacheFile();
    const { sessionA, sessionB } = createSessions(shared);
    const targetPin = { belt: BELT, agent: "claude-code", project: PROJECT_A };

    const runners = {
      remove: () =>
        sessionA.actions["pin-remove"]({ pin: [pinKey(targetPin)] }),
      addOtherAgent: () => sessionB.actions["pin-save"]({ scope: ["project"] }),
      addGlobal: () =>
        sessionB.actions["pin-save"]({ scope: ["every-session"] }),
    };

    const pause = shared.pauseNextLockedRead();
    const inFlight = [runners[scenario.order[0]]()];
    await pause.entered;

    for (const label of scenario.order.slice(1)) {
      inFlight.push(runners[label]());
    }

    // Yield so every edit attempts to acquire the held lock before release.
    await new Promise((res) => setImmediate(res));
    assert.equal(shared.activeLocks, 1);
    assert.equal(shared.writes.length, 0);

    pause.release();
    await Promise.all(inFlight);
    assert.equal(shared.activeLocks, 0);
    assert.equal(shared.maxConcurrentLocks, 1);
    assert.equal(shared.writes.length, 3);

    const reopened = openPinStore(shared.file);
    await assertSessionMatrix(
      reopened,
      scenario.expectedPins,
      FINAL_SESSION_MATRIX,
    );
  });
}

test("repeated removal makes no extra write and leaves other pins intact", async () => {
  const shared = createSharedMemoryCacheFile();
  const { sessionA, sessionB } = createSessions(shared);
  const targetPin = { belt: BELT, agent: "claude-code", project: PROJECT_A };

  await sessionA.actions["pin-remove"]({ pin: [pinKey(targetPin)] });
  await sessionB.actions["pin-save"]({ scope: ["project"] });
  await sessionB.actions["pin-save"]({ scope: ["every-session"] });
  const writesAfterEdits = shared.writes.length;

  const repeatScreen = await sessionA.actions["pin-remove"]({
    pin: [pinKey(targetPin)],
  });
  assert.match(repeatScreen.main, /That pin is no longer available\./);
  assert.equal(shared.writes.length, writesAfterEdits);

  const reopened = openPinStore(shared.file);
  assert.equal(await reopened.unpin(targetPin), false);
  assert.equal(shared.writes.length, writesAfterEdits);

  await assertSessionMatrix(
    reopened,
    [
      { belt: UNRELATED_BELT, agent: "pi", project: PROJECT_OTHER },
      { belt: UNRELATED_BELT, agent: "claude-code", project: null },
      { belt: BELT, agent: "codex", project: PROJECT_A },
      { belt: BELT, agent: "codex", project: null },
    ],
    FINAL_SESSION_MATRIX,
  );
});

test("failed replacement leaves stored pins unchanged and a subsequent edit succeeds", async () => {
  const shared = createSharedMemoryCacheFile();
  const { sessionA, sessionB } = createSessions(shared);
  const targetPin = { belt: BELT, agent: "claude-code", project: PROJECT_A };

  const untouchedMatrix = {
    "claude-code": {
      projectA: [UNRELATED_BELT, BELT],
      otherProject: [UNRELATED_BELT],
      projectless: [UNRELATED_BELT],
    },
    codex: {
      projectA: [],
      otherProject: [],
      projectless: [],
    },
    antigravity: {
      projectA: [],
      otherProject: [],
      projectless: [],
    },
    pi: {
      projectA: [],
      otherProject: [UNRELATED_BELT],
      projectless: [],
    },
  };

  shared.failNextReplace(new Error("simulated replace failure on save"));
  await assert.rejects(
    () => sessionB.actions["pin-save"]({ scope: ["project"] }),
    /simulated replace failure on save/,
  );
  assert.equal(shared.activeLocks, 0);
  assert.equal(shared.writes.length, 0);
  await assertSessionMatrix(
    openPinStore(shared.file),
    initialPins(),
    untouchedMatrix,
  );

  shared.failNextReplace(new Error("simulated replace failure on remove"));
  await assert.rejects(
    () => sessionA.actions["pin-remove"]({ pin: [pinKey(targetPin)] }),
    /simulated replace failure on remove/,
  );
  assert.equal(shared.activeLocks, 0);
  assert.equal(shared.writes.length, 0);
  await assertSessionMatrix(
    openPinStore(shared.file),
    initialPins(),
    untouchedMatrix,
  );

  // Follow with successful edits from both sessions.
  await sessionA.actions["pin-remove"]({ pin: [pinKey(targetPin)] });
  await sessionB.actions["pin-save"]({ scope: ["project"] });
  await sessionB.actions["pin-save"]({ scope: ["every-session"] });

  assert.equal(shared.writes.length, 3);
  await assertSessionMatrix(
    openPinStore(shared.file),
    [
      { belt: UNRELATED_BELT, agent: "pi", project: PROJECT_OTHER },
      { belt: UNRELATED_BELT, agent: "claude-code", project: null },
      { belt: BELT, agent: "codex", project: PROJECT_A },
      { belt: BELT, agent: "codex", project: null },
    ],
    FINAL_SESSION_MATRIX,
  );
});
