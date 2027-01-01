import test from "node:test";
import assert from "node:assert/strict";
import { openStarCommandState } from "../packages/core/src/star-command-state.ts";
import {
  countCommand,
  messageForUse,
  newStarState,
  noticeStar,
  readStarState,
  writeStarState,
} from "../packages/core/src/star-message.ts";

const MAX = Number.MAX_SAFE_INTEGER;
const LAST_MILESTONE = MAX - (MAX % 5);
const START = LAST_MILESTONE - 1;

function userLoad(id) {
  return {
    type: "load",
    item: { kind: "skill", id },
    cause: "user",
    time: "2026-12-31T00:00:00.000Z",
    round: 1,
  };
}

function automaticReload(id) {
  return {
    type: "load",
    item: { kind: "skill", id },
    cause: "automatic",
    time: "2026-12-31T00:00:01.000Z",
    round: 1,
  };
}

function makeMemoryStarStateFile(initialState) {
  let stored = writeStarState(initialState);
  let lockTail = Promise.resolve();
  let activeLocks = 0;
  let maxActiveLocks = 0;
  let waitingLocks = 0;
  let queuedWaiter;
  let pauseNextRead = null;

  const file = {
    async read() {
      if (pauseNextRead) {
        const pause = pauseNextRead;
        pauseNextRead = null;
        await pause();
      }
      return stored;
    },
    async replace(text) {
      stored = text;
    },
    async withLock(action) {
      const previous = lockTail;
      let release;
      lockTail = new Promise((resolve) => {
        release = resolve;
      });
      if (activeLocks > 0 || waitingLocks > 0) {
        waitingLocks += 1;
        queuedWaiter?.();
      }
      await previous;
      if (waitingLocks > 0) waitingLocks -= 1;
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
      if (waitingLocks > 0) return Promise.resolve();
      return new Promise((resolve) => {
        queuedWaiter = resolve;
      });
    },
    get maxActiveLocks() {
      return maxActiveLocks;
    },
  };
}

async function persistedUserLoad(command, store, current, id) {
  const pureCount = countCommand(current, [userLoad(id)]);
  const pure = messageForUse(pureCount.state);
  const persisted = await command.completeCommand([userLoad(id)]);
  assert.deepEqual(persisted.state, pure.state);
  assert.equal(persisted.counted, pureCount.counted);
  assert.equal(persisted.message, pure.message);
  assert.deepEqual(store.state, pure.state);
  return pure.state;
}

test("persisted star counter exhausts safely after its last fifth-use milestone", async (t) => {
  assert.equal(LAST_MILESTONE, MAX - 1);
  assert.equal(LAST_MILESTONE % 5, 0);

  for (const timing of ["straight-away", "next-fifth-use"]) {
    await t.test(`${timing} thank-you timing`, async () => {
      const store = makeMemoryStarStateFile({
        ...newStarState,
        uses: START,
      });
      let command = openStarCommandState(store.file);
      let pureState = store.state;

      const pureNotice = noticeStar(pureState, timing);
      const notice = await command.recordStar(timing);
      pureState = pureNotice.state;
      assert.deepEqual(notice.state, pureState);
      assert.equal(notice.message, pureNotice.message);
      assert.deepEqual(store.state, pureState);
      assert.equal(pureState.thanked, timing === "straight-away");

      pureState = await persistedUserLoad(
        command,
        store,
        pureState,
        `last-milestone-${timing}`,
      );
      assert.equal(pureState.uses, LAST_MILESTONE);
      assert.equal(
        timing === "next-fifth-use" ? pureState.thanked : true,
        true,
      );

      command = openStarCommandState(store.file);
      assert.deepEqual(await command.read(), pureState);
      const autoPure = countCommand(pureState, [automaticReload("auto")]);
      const autoResult = await command.completeCommand([
        automaticReload("auto"),
      ]);
      assert.equal(autoPure.counted, false);
      assert.deepEqual(autoResult.state, autoPure.state);
      assert.equal(autoResult.message, null);
      assert.deepEqual(store.state, autoPure.state);
      pureState = autoPure.state;

      const nonLoad = [
        {
          type: "round-end",
          time: "2026-12-31T00:00:02.000Z",
          round: 1,
        },
      ];
      const nonLoadPure = countCommand(pureState, nonLoad);
      const nonLoadResult = await command.completeCommand(nonLoad);
      assert.deepEqual(nonLoadResult.state, nonLoadPure.state);
      assert.equal(nonLoadResult.counted, false);
      assert.equal(nonLoadResult.message, null);
      assert.deepEqual(store.state, pureState);

      const firstGate = store.pauseNextRead();
      const finalLoad = command.completeCommand([userLoad(`final-${timing}`)]);
      await firstGate.entered;
      let secondSettled = false;
      const queuedLoad = command
        .completeCommand([userLoad(`queued-overflow-${timing}`)])
        .finally(() => {
          secondSettled = true;
        });
      await store.waitForQueuedLock();
      assert.equal(secondSettled, false);
      firstGate.release();

      const finalPureCount = countCommand(pureState, [
        userLoad(`final-${timing}`),
      ]);
      const finalPure = messageForUse(finalPureCount.state);
      const finalResult = await finalLoad;
      assert.deepEqual(finalResult.state, finalPure.state);
      assert.equal(finalResult.state.uses, MAX);
      assert.equal(finalResult.message, finalPure.message);
      assert.deepEqual(store.state, finalPure.state);
      pureState = finalPure.state;

      await assert.rejects(queuedLoad, {
        name: "TypeError",
        message: "Star use count is out of range",
      });
      assert.throws(
        () => countCommand(pureState, [userLoad(`queued-overflow-${timing}`)]),
        { name: "TypeError", message: "Star use count is out of range" },
      );
      assert.deepEqual(store.state, pureState);

      await assert.rejects(
        command.completeCommand([userLoad(`after-overflow-${timing}`)]),
        { name: "TypeError", message: "Star use count is out of range" },
      );
      command = openStarCommandState(store.file);
      assert.deepEqual(await command.read(), pureState);
      assert.equal(
        (await command.completeCommand([automaticReload("after-error")]))
          .counted,
        false,
      );
      assert.deepEqual(store.state, pureState);

      const optedOutPure = { ...pureState, dontAskAgain: true };
      const optedOut = await command.setDontAskAgain();
      assert.deepEqual(optedOut, optedOutPure);
      assert.deepEqual(store.state, optedOutPure);
      const optedOutNoise = await command.completeCommand([
        automaticReload(`opted-out-${timing}`),
      ]);
      assert.equal(optedOutNoise.counted, false);
      assert.equal(optedOutNoise.message, null);
      assert.deepEqual(await command.read(), optedOutPure);
      assert.equal(store.maxActiveLocks, 1);
    });
  }
});
