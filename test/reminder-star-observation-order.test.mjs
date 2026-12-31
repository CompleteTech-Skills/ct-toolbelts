import test from "node:test";
import assert from "node:assert/strict";
import { openCommandReminderCount } from "../packages/core/src/command-reminder-count.ts";
import {
  newStarState,
  readStarState,
  writeStarState,
} from "../packages/core/src/star-message.ts";

const BOUNDARIES = [5, 10];
const TIMINGS = ["straight-away", "next-fifth-use"];
const ORDERS = ["star-first", "load-first"];

function makeInstrumentedStarStateFile(initialState) {
  let stored = writeStarState(initialState);
  let locked = Promise.resolve();
  let reads = 0;
  let replaces = 0;
  let locks = 0;
  let activeLocks = 0;
  let waitingLocks = 0;
  let maxActiveLocks = 0;
  let pauseNextRead = null;
  let queuedLockWaiters = [];

  function notifyQueuedWaiters() {
    const waiters = queuedLockWaiters;
    queuedLockWaiters = [];
    for (const resolve of waiters) {
      resolve();
    }
  }

  const file = {
    async read() {
      if (pauseNextRead) {
        const pause = pauseNextRead;
        pauseNextRead = null;
        await pause();
      }
      reads += 1;
      return stored;
    },
    async replace(text) {
      replaces += 1;
      stored = text;
    },
    async withLock(action) {
      locks += 1;
      const mustWait = activeLocks > 0 || waitingLocks > 0;
      if (mustWait) {
        waitingLocks += 1;
        notifyQueuedWaiters();
      }
      const previous = locked;
      let release;
      locked = new Promise((resolve) => {
        release = resolve;
      });
      await previous;
      if (mustWait) {
        waitingLocks -= 1;
      }
      activeLocks += 1;
      maxActiveLocks = Math.max(maxActiveLocks, activeLocks);
      try {
        return await action();
      } finally {
        activeLocks -= 1;
        release();
      }
    },
  };

  return {
    file,
    get state() {
      return readStarState(stored);
    },
    get counts() {
      return {
        reads,
        replaces,
        locks,
        activeLocks,
        waitingLocks,
        maxActiveLocks,
      };
    },
    pauseNextRead() {
      let release;
      let markEntered;
      const entered = new Promise((resolve) => {
        markEntered = resolve;
      });
      const gate = new Promise((resolve) => {
        release = resolve;
      });
      pauseNextRead = () => {
        markEntered();
        return gate;
      };
      return { entered, release };
    },
    waitForQueuedLock() {
      if (waitingLocks > 0) {
        return Promise.resolve();
      }
      return new Promise((resolve) => {
        queuedLockWaiters.push(resolve);
      });
    },
  };
}

function makeUserLoadBatch(use) {
  const time = `2026-12-30T12:00:${String(use).padStart(2, "0")}.000Z`;
  return [
    {
      type: "load",
      item: { kind: "belt", id: `belt:fictional-${use}` },
      cause: "user",
      time,
      round: 1,
    },
    {
      type: "load",
      item: { kind: "skill", id: `skill:fictional-${use}` },
      cause: "user",
      time,
      round: 1,
    },
    {
      type: "load",
      item: { kind: "tool", id: `tool:fictional/item-${use}` },
      cause: "user",
      time,
      round: 1,
    },
  ];
}

function makeAutomaticReloadBatch(use) {
  const time = `2026-12-30T12:30:${String(use).padStart(2, "0")}.000Z`;
  return [
    {
      type: "load",
      item: { kind: "belt", id: `belt:auto-${use}` },
      cause: "automatic",
      time,
      round: 1,
    },
    {
      type: "load",
      item: { kind: "skill", id: `skill:auto-${use}` },
      cause: "automatic",
      time,
      round: 1,
    },
  ];
}

function makeOperation(handle, kind, boundary, timing) {
  if (kind === "star") {
    return () => handle.recordStar(timing);
  }
  return () => handle.recordCommandBatch(makeUserLoadBatch(boundary));
}

async function runScenario({ boundary, timing, order, concurrent }) {
  const initialState = { ...newStarState, uses: boundary - 1 };
  const store = makeInstrumentedStarStateFile(initialState);
  const firstHandle = openCommandReminderCount(store.file);
  const secondHandle = concurrent
    ? openCommandReminderCount(store.file)
    : firstHandle;

  const firstKind = order === "star-first" ? "star" : "load";
  const secondKind = order === "star-first" ? "load" : "star";
  const runFirst = makeOperation(firstHandle, firstKind, boundary, timing);
  const runSecond = makeOperation(secondHandle, secondKind, boundary, timing);

  let firstResult;
  let secondResult;
  if (concurrent) {
    const pause = store.pauseNextRead();
    const firstPromise = runFirst();
    await pause.entered;

    const secondQueued = store.waitForQueuedLock();
    const secondPromise = runSecond();
    await secondQueued;

    assert.equal(store.counts.activeLocks, 1);
    assert.equal(store.counts.waitingLocks, 1);
    assert.equal(store.counts.reads, 0);

    pause.release();
    [firstResult, secondResult] = await Promise.all([
      firstPromise,
      secondPromise,
    ]);
  } else {
    firstResult = await runFirst();
    secondResult = await runSecond();
  }

  const stateAfterPair = store.state;
  const countsAfterPair = { ...store.counts };

  const repeatResult = await secondHandle.recordStar(timing);
  const countsAfterRepeat = { ...store.counts };

  const autoReloadResult = await firstHandle.recordCommandBatch(
    makeAutomaticReloadBatch(boundary),
  );
  const countsAfterAuto = { ...store.counts };

  // Reopen before the next fifth use.
  const reopened = openCommandReminderCount(store.file);
  const reopenedState = await reopened.read();
  const countsAfterReopen = { ...store.counts };

  // Advance through the next fifth use, and when thanks is deferred to that
  // fifth use, continue to the following fifth use for the next author turn.
  const finalUse = reopenedState.thanked ? boundary + 5 : boundary + 10;
  const followUpMessages = [];
  for (let use = boundary + 1; use <= finalUse; use += 1) {
    if (use === boundary + 5) {
      const midAuto = await reopened.recordCommandBatch(
        makeAutomaticReloadBatch(use),
      );
      assert.equal(midAuto.counted, false);
      assert.equal(midAuto.message, null);
      assert.equal(midAuto.state.uses, use - 1);
    }
    const result = await reopened.recordCommandBatch(makeUserLoadBatch(use));
    assert.equal(result.counted, true);
    assert.equal(result.state.uses, use);
    followUpMessages.push({ use, message: result.message });
  }

  const finalState = await reopened.read();
  const allMessages = [
    firstResult.message,
    secondResult.message,
    repeatResult.message,
    autoReloadResult.message,
    ...followUpMessages.map((entry) => entry.message),
  ];

  return {
    firstResult,
    secondResult,
    stateAfterPair,
    repeatResult,
    autoReloadResult,
    reopenedState,
    followUpMessages,
    finalState,
    allMessages,
    countsAfterPair,
    countsAfterRepeat,
    countsAfterAuto,
    countsAfterReopen,
    maxActiveLocks: store.counts.maxActiveLocks,
  };
}

function expectedOutcome(boundary, timing, order) {
  const unstarredMilestoneMessage =
    boundary % 10 === 0 ? "ask-author" : "ask-tool-belts";

  if (order === "star-first" && timing === "straight-away") {
    return {
      firstMessage: "thank",
      secondMessage: "credit-author",
      thankedAfterPair: true,
      nextFifthMessage: "credit-author",
      finalUse: boundary + 5,
    };
  }
  if (order === "load-first" && timing === "straight-away") {
    return {
      firstMessage: unstarredMilestoneMessage,
      secondMessage: "thank",
      thankedAfterPair: true,
      nextFifthMessage: "credit-author",
      finalUse: boundary + 5,
    };
  }
  if (order === "star-first" && timing === "next-fifth-use") {
    return {
      firstMessage: null,
      secondMessage: "thank",
      thankedAfterPair: true,
      nextFifthMessage: "credit-author",
      finalUse: boundary + 5,
    };
  }
  return {
    firstMessage: unstarredMilestoneMessage,
    secondMessage: null,
    thankedAfterPair: false,
    nextFifthMessage: "thank",
    finalUse: boundary + 10,
  };
}

test("overlapping local star observation and user load match sequential order at uses 5 and 10", async (t) => {
  for (const boundary of BOUNDARIES) {
    for (const timing of TIMINGS) {
      for (const order of ORDERS) {
        await t.test(`boundary ${boundary}, ${timing}, ${order}`, async () => {
          const sequential = await runScenario({
            boundary,
            timing,
            order,
            concurrent: false,
          });
          const concurrent = await runScenario({
            boundary,
            timing,
            order,
            concurrent: true,
          });
          const expected = expectedOutcome(boundary, timing, order);

          assert.equal(concurrent.maxActiveLocks, 1);
          assert.deepEqual(concurrent.firstResult, sequential.firstResult);
          assert.deepEqual(concurrent.secondResult, sequential.secondResult);
          assert.deepEqual(
            concurrent.stateAfterPair,
            sequential.stateAfterPair,
          );
          assert.deepEqual(concurrent.repeatResult, sequential.repeatResult);
          assert.deepEqual(
            concurrent.autoReloadResult,
            sequential.autoReloadResult,
          );
          assert.deepEqual(concurrent.reopenedState, sequential.reopenedState);
          assert.deepEqual(
            concurrent.followUpMessages,
            sequential.followUpMessages,
          );
          assert.deepEqual(concurrent.finalState, sequential.finalState);
          assert.deepEqual(concurrent.allMessages, sequential.allMessages);

          assert.equal(concurrent.firstResult.message, expected.firstMessage);
          assert.equal(concurrent.secondResult.message, expected.secondMessage);
          assert.equal(concurrent.countsAfterPair.replaces, 2);

          assert.equal(concurrent.stateAfterPair.uses, boundary);
          assert.equal(concurrent.stateAfterPair.toolBeltsStarred, true);
          assert.equal(
            concurrent.stateAfterPair.thanked,
            expected.thankedAfterPair,
          );

          assert.equal(concurrent.repeatResult.message, null);
          assert.equal(
            concurrent.countsAfterRepeat.replaces,
            concurrent.countsAfterPair.replaces,
          );

          assert.equal(concurrent.autoReloadResult.counted, false);
          assert.equal(concurrent.autoReloadResult.message, null);
          assert.equal(concurrent.autoReloadResult.state.uses, boundary);
          assert.equal(
            concurrent.countsAfterAuto.replaces,
            concurrent.countsAfterRepeat.replaces,
          );

          assert.deepEqual(concurrent.reopenedState, concurrent.stateAfterPair);
          assert.equal(
            concurrent.countsAfterReopen.reads,
            concurrent.countsAfterAuto.reads + 1,
          );
          assert.equal(
            concurrent.countsAfterReopen.replaces,
            concurrent.countsAfterAuto.replaces,
          );

          const nextFifth = concurrent.followUpMessages.find(
            (entry) => entry.use === boundary + 5,
          );
          assert.deepEqual(nextFifth, {
            use: boundary + 5,
            message: expected.nextFifthMessage,
          });

          const nextAuthorTurn = concurrent.followUpMessages.at(-1);
          assert.deepEqual(nextAuthorTurn, {
            use: expected.finalUse,
            message: "credit-author",
          });

          const thanksCount = concurrent.allMessages.filter(
            (message) => message === "thank",
          ).length;
          assert.equal(thanksCount, 1);

          assert.equal(concurrent.finalState.uses, expected.finalUse);
          assert.equal(concurrent.finalState.toolBeltsStarred, true);
          assert.equal(concurrent.finalState.thanked, true);
          assert.equal(concurrent.finalState.dontAskAgain, false);
        });
      }
    }
  }
});
