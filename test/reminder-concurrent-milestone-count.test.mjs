import test from "node:test";
import assert from "node:assert/strict";
import { openCommandReminderCount } from "../packages/core/src/command-reminder-count.ts";
import {
  newStarState,
  readStarState,
  writeStarState,
} from "../packages/core/src/star-message.ts";

const MILESTONES = [5, 10, 15, 20, 25, 30];

function makeControlledStarStateFile(initialState) {
  let stored = writeStarState(initialState);
  let locked = Promise.resolve();
  let reads = 0;
  let replaces = 0;
  let locks = 0;
  let activeLocks = 0;
  let maxActiveLocks = 0;
  let pauseNextRead = null;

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
      const previous = locked;
      let release;
      locked = new Promise((resolve) => {
        release = resolve;
      });
      await previous;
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
      return { reads, replaces, locks, maxActiveLocks };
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
  };
}

function makeMixedBeltBatch(milestone) {
  const time = "2026-12-30T12:00:00.000Z";
  return [
    {
      type: "load",
      item: { kind: "belt", id: `belt:mixed-${milestone}` },
      cause: "user",
      time,
      round: 1,
    },
    {
      type: "load",
      item: { kind: "skill", id: `skill:mixed-${milestone}` },
      cause: "user",
      time,
      round: 1,
    },
    {
      type: "load",
      item: { kind: "tool", id: `tool:srv/mixed-${milestone}` },
      cause: "user",
      time,
      round: 1,
    },
  ];
}

function makeSingleItemBatch(milestone) {
  return [
    {
      type: "load",
      item: { kind: "skill", id: `skill:single-${milestone}` },
      cause: "user",
      time: "2026-12-30T12:00:01.000Z",
      round: 1,
    },
  ];
}

function makeAutomaticReloadBatch(milestone) {
  const time = "2026-12-30T12:00:02.000Z";
  return [
    {
      type: "load",
      item: { kind: "belt", id: `belt:auto-${milestone}` },
      cause: "automatic",
      time,
      round: 1,
    },
    {
      type: "load",
      item: { kind: "skill", id: `skill:auto-${milestone}` },
      cause: "automatic",
      time,
      round: 1,
    },
    {
      type: "load",
      item: { kind: "tool", id: `tool:srv/auto-${milestone}` },
      cause: "automatic",
      time,
      round: 1,
    },
  ];
}

function expectedMessageFor(milestone, state) {
  if (state.dontAskAgain) return null;
  if (state.toolBeltsStarred) {
    return state.thanked ? "credit-author" : "thank";
  }
  return milestone % 10 === 0 ? "ask-author" : "ask-tool-belts";
}

async function runSerialPair(initialState, firstBatch, secondBatch) {
  const store = makeControlledStarStateFile(initialState);
  const handle = openCommandReminderCount(store.file);
  const firstResult = await handle.recordCommandBatch(firstBatch);
  const secondResult = await handle.recordCommandBatch(secondBatch);
  const reopened = openCommandReminderCount(store.file);
  const reopenedState = await reopened.read();
  return { firstResult, secondResult, reopenedState, counts: store.counts };
}

async function runConcurrentPair(initialState, firstBatch, secondBatch) {
  const store = makeControlledStarStateFile(initialState);
  const firstHandle = openCommandReminderCount(store.file);
  const secondHandle = openCommandReminderCount(store.file);

  const pause = store.pauseNextRead();
  const firstPromise = firstHandle.recordCommandBatch(firstBatch);
  await pause.entered;

  const secondPromise = secondHandle.recordCommandBatch(secondBatch);
  pause.release();

  const [firstResult, secondResult] = await Promise.all([
    firstPromise,
    secondPromise,
  ]);
  const countsBeforeRead = { ...store.counts };

  const reopened = openCommandReminderCount(store.file);
  const reopenedState = await reopened.read();
  const countsAfterRead = { ...store.counts };

  assert.equal(store.counts.maxActiveLocks, 1);
  assert.equal(countsAfterRead.reads, countsBeforeRead.reads + 1);
  assert.equal(countsAfterRead.locks, countsBeforeRead.locks + 1);
  assert.equal(countsAfterRead.replaces, countsBeforeRead.replaces);

  return {
    firstResult,
    secondResult,
    reopenedState,
    countsBeforeRead,
    countsAfterRead,
  };
}

test("two simultaneous qualifying commands cannot both claim the same milestone message across uses 5 to 30", async (t) => {
  for (const milestone of MILESTONES) {
    const initialState = { ...newStarState, uses: milestone - 1 };
    const expectedMessage = expectedMessageFor(milestone, initialState);
    const mixedBelt = makeMixedBeltBatch(milestone);
    const singleItem = makeSingleItemBatch(milestone);

    const orders = [
      { name: "mixed-first", first: mixedBelt, second: singleItem },
      { name: "single-first", first: singleItem, second: mixedBelt },
    ];

    for (const order of orders) {
      await t.test(`milestone ${milestone} (${order.name})`, async () => {
        const serial = await runSerialPair(
          initialState,
          order.first,
          order.second,
        );
        const concurrent = await runConcurrentPair(
          initialState,
          order.first,
          order.second,
        );

        assert.deepEqual(concurrent.firstResult, serial.firstResult);
        assert.deepEqual(concurrent.secondResult, serial.secondResult);
        assert.deepEqual(concurrent.reopenedState, serial.reopenedState);

        assert.equal(concurrent.countsBeforeRead.replaces, 2);
        assert.equal(concurrent.firstResult.counted, true);
        assert.equal(concurrent.secondResult.counted, true);
        assert.equal(concurrent.firstResult.state.uses, milestone);
        assert.equal(concurrent.secondResult.state.uses, milestone + 1);
        assert.equal(concurrent.reopenedState.uses, milestone + 1);

        assert.equal(concurrent.firstResult.message, expectedMessage);
        assert.equal(concurrent.secondResult.message, null);

        const claimedMessages = [
          concurrent.firstResult.message,
          concurrent.secondResult.message,
        ].filter((msg) => msg !== null);
        assert.deepEqual(claimedMessages, [expectedMessage]);
      });
    }
  }
});

test("automatic reloads competing with a qualifying command do not claim or advance the milestone", async (t) => {
  for (const milestone of MILESTONES) {
    const initialState = { ...newStarState, uses: milestone - 1 };
    const expectedMessage = expectedMessageFor(milestone, initialState);
    const mixedBelt = makeMixedBeltBatch(milestone);
    const singleItem = makeSingleItemBatch(milestone);
    const autoReload = makeAutomaticReloadBatch(milestone);

    const orders = [
      {
        name: "mixed-first-vs-auto",
        first: mixedBelt,
        second: autoReload,
        qualifyingFirst: true,
      },
      {
        name: "auto-first-vs-mixed",
        first: autoReload,
        second: mixedBelt,
        qualifyingFirst: false,
      },
      {
        name: "single-first-vs-auto",
        first: singleItem,
        second: autoReload,
        qualifyingFirst: true,
      },
      {
        name: "auto-first-vs-single",
        first: autoReload,
        second: singleItem,
        qualifyingFirst: false,
      },
    ];

    for (const order of orders) {
      await t.test(`milestone ${milestone} (${order.name})`, async () => {
        const serial = await runSerialPair(
          initialState,
          order.first,
          order.second,
        );
        const concurrent = await runConcurrentPair(
          initialState,
          order.first,
          order.second,
        );

        assert.deepEqual(concurrent.firstResult, serial.firstResult);
        assert.deepEqual(concurrent.secondResult, serial.secondResult);
        assert.deepEqual(concurrent.reopenedState, serial.reopenedState);

        assert.equal(concurrent.countsBeforeRead.replaces, 1);
        assert.equal(concurrent.reopenedState.uses, milestone);

        const qualifyingResult = order.qualifyingFirst
          ? concurrent.firstResult
          : concurrent.secondResult;
        const autoResult = order.qualifyingFirst
          ? concurrent.secondResult
          : concurrent.firstResult;

        assert.equal(qualifyingResult.counted, true);
        assert.equal(qualifyingResult.state.uses, milestone);
        assert.equal(qualifyingResult.message, expectedMessage);

        assert.equal(autoResult.counted, false);
        assert.equal(autoResult.message, null);
      });
    }
  }
});

test("already observed star allows only one qualifying command to claim the milestone message", async (t) => {
  const starStates = [
    { label: "starred-and-thanked", toolBeltsStarred: true, thanked: true },
    { label: "starred-pending-thanks", toolBeltsStarred: true, thanked: false },
  ];

  for (const starFlags of starStates) {
    for (const milestone of MILESTONES) {
      const initialState = {
        ...newStarState,
        uses: milestone - 1,
        toolBeltsStarred: starFlags.toolBeltsStarred,
        thanked: starFlags.thanked,
      };
      const expectedMessage = expectedMessageFor(milestone, initialState);
      const mixedBelt = makeMixedBeltBatch(milestone);
      const singleItem = makeSingleItemBatch(milestone);

      const orders = [
        { name: "mixed-first", first: mixedBelt, second: singleItem },
        { name: "single-first", first: singleItem, second: mixedBelt },
      ];

      for (const order of orders) {
        await t.test(
          `${starFlags.label} milestone ${milestone} (${order.name})`,
          async () => {
            const serial = await runSerialPair(
              initialState,
              order.first,
              order.second,
            );
            const concurrent = await runConcurrentPair(
              initialState,
              order.first,
              order.second,
            );

            assert.deepEqual(concurrent.firstResult, serial.firstResult);
            assert.deepEqual(concurrent.secondResult, serial.secondResult);
            assert.deepEqual(concurrent.reopenedState, serial.reopenedState);

            assert.equal(concurrent.countsBeforeRead.replaces, 2);
            assert.equal(concurrent.firstResult.counted, true);
            assert.equal(concurrent.secondResult.counted, true);
            assert.equal(concurrent.firstResult.state.uses, milestone);
            assert.equal(concurrent.secondResult.state.uses, milestone + 1);
            assert.equal(concurrent.firstResult.state.toolBeltsStarred, true);
            assert.equal(concurrent.firstResult.state.thanked, true);
            assert.equal(concurrent.secondResult.state.thanked, true);
            assert.equal(concurrent.reopenedState.thanked, true);

            assert.equal(concurrent.firstResult.message, expectedMessage);
            assert.equal(concurrent.secondResult.message, null);
          },
        );
      }

      const autoReload = makeAutomaticReloadBatch(milestone);
      await t.test(
        `${starFlags.label} milestone ${milestone} (auto-first-vs-mixed)`,
        async () => {
          const serial = await runSerialPair(
            initialState,
            autoReload,
            mixedBelt,
          );
          const concurrent = await runConcurrentPair(
            initialState,
            autoReload,
            mixedBelt,
          );

          assert.deepEqual(concurrent.firstResult, serial.firstResult);
          assert.deepEqual(concurrent.secondResult, serial.secondResult);
          assert.deepEqual(concurrent.reopenedState, serial.reopenedState);

          assert.equal(concurrent.countsBeforeRead.replaces, 1);
          assert.equal(concurrent.firstResult.counted, false);
          assert.equal(concurrent.firstResult.message, null);
          assert.equal(concurrent.secondResult.counted, true);
          assert.equal(concurrent.secondResult.state.uses, milestone);
          assert.equal(concurrent.secondResult.message, expectedMessage);
          assert.equal(concurrent.reopenedState.uses, milestone);
          assert.equal(concurrent.reopenedState.thanked, true);
        },
      );
    }
  }
});
