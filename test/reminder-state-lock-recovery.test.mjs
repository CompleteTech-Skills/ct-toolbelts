import test from "node:test";
import assert from "node:assert/strict";
import { openCommandReminderCount } from "../packages/core/src/command-reminder-count.ts";
import { openStarCommandState } from "../packages/core/src/star-command-state.ts";
import {
  newStarState,
  readStarState,
  writeStarState,
} from "../packages/core/src/star-message.ts";

const MILESTONES = [5, 10, 15, 20, 25, 30];

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function makeStarStateFile(initialState) {
  let stored = writeStarState(initialState);
  let tail = Promise.resolve();
  let attempts = 0;
  let callbacks = 0;
  let reads = 0;
  let replaces = 0;
  let failNextAcquisition = null;

  const file = {
    async read() {
      reads += 1;
      return stored;
    },
    async replace(next) {
      replaces += 1;
      stored = next;
    },
    async withLock(action) {
      attempts += 1;
      const previous = tail;
      let release;
      tail = new Promise((resolve) => {
        release = resolve;
      });
      await previous;
      try {
        if (failNextAcquisition) {
          const failure = failNextAcquisition;
          failNextAcquisition = null;
          failure.started.resolve();
          await failure.gate.promise;
          throw new Error("synthetic lock acquisition failure");
        }
        callbacks += 1;
        return await action();
      } finally {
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
      return { attempts, callbacks, reads, replaces };
    },
    failNextLockAcquisition() {
      const started = deferred();
      const gate = deferred();
      failNextAcquisition = { started, gate };
      return { started: started.promise, release: gate.resolve };
    },
  };
}

function userLoad(id, use) {
  return {
    type: "load",
    item: { kind: "belt", id },
    cause: "user",
    time: `2026-12-31T12:00:${String(use).padStart(2, "0")}.000Z`,
    round: use,
  };
}

function nonCountingCommand(use) {
  return [
    {
      type: "load",
      item: { kind: "belt", id: `automatic-${use}` },
      cause: "automatic",
      time: `2026-12-31T12:10:${String(use).padStart(2, "0")}.000Z`,
      round: use,
    },
  ];
}

function expectedUnstarredMessage(use) {
  return use % 10 === 0 ? "ask-author" : "ask-tool-belts";
}

test("a rejected lock acquisition does not poison queued commands or lose the next milestone", async (t) => {
  for (const milestone of MILESTONES) {
    await t.test(`use ${milestone}`, async () => {
      const store = makeStarStateFile({
        ...newStarState,
        uses: milestone - 2,
      });
      const counter = openCommandReminderCount(store.file);
      const failedLock = store.failNextLockAcquisition();

      const rejectedCommand = counter.recordCommandBatch([
        userLoad(`failed-${milestone}`, milestone - 1),
      ]);
      await failedLock.started;
      const queuedNonCounting = counter.recordCommandBatch(
        nonCountingCommand(milestone),
      );
      const queuedUserLoad = counter.recordCommandBatch([
        userLoad(`queued-${milestone}`, milestone),
      ]);
      failedLock.release();

      await assert.rejects(
        rejectedCommand,
        /synthetic lock acquisition failure/,
      );
      const [silentResult, queuedResult] = await Promise.all([
        queuedNonCounting,
        queuedUserLoad,
      ]);
      assert.equal(silentResult.counted, false);
      assert.equal(silentResult.message, null);
      assert.equal(silentResult.state.uses, milestone - 2);
      assert.equal(queuedResult.counted, true);
      assert.equal(queuedResult.state.uses, milestone - 1);
      assert.equal(queuedResult.message, null);

      const nextMilestone = await counter.recordCommandBatch([
        userLoad(`milestone-${milestone}`, milestone + 1),
      ]);
      assert.equal(nextMilestone.state.uses, milestone);
      assert.equal(nextMilestone.message, expectedUnstarredMessage(milestone));

      const repeated = await counter.recordCommandBatch([
        userLoad(`after-${milestone}`, milestone + 2),
      ]);
      assert.equal(repeated.state.uses, milestone + 1);
      assert.equal(repeated.message, null);

      const reopened = openCommandReminderCount(store.file);
      assert.equal((await reopened.read()).uses, milestone + 1);
      assert.deepEqual(store.counts, {
        attempts: 6,
        callbacks: 5,
        reads: 5,
        replaces: 3,
      });
      assert.deepEqual(store.state, {
        ...newStarState,
        uses: milestone + 1,
      });
    });
  }
});

test("queued opt-out and either explicit thanks timing survive lock acquisition failure", async (t) => {
  for (const timing of ["straight-away", "next-fifth-use"]) {
    await t.test(`${timing} timing`, async () => {
      const milestone = 10;
      const store = makeStarStateFile({
        ...newStarState,
        uses: milestone - 1,
      });
      const commandCounter = openCommandReminderCount(store.file);
      const state = openStarCommandState(store.file);
      const failedLock = store.failNextLockAcquisition();

      const rejectedCommand = commandCounter.recordCommandBatch([
        userLoad("failed-before-opt-out", milestone),
      ]);
      await failedLock.started;
      const queuedNonCounting = commandCounter.recordCommandBatch(
        nonCountingCommand(milestone),
      );
      const queuedOptOut = state.setDontAskAgain();
      const queuedStarNotice = commandCounter.recordStar(timing);
      const queuedMilestone = commandCounter.recordCommandBatch([
        userLoad("milestone-after-opt-out", milestone + 1),
      ]);
      failedLock.release();

      await assert.rejects(
        rejectedCommand,
        /synthetic lock acquisition failure/,
      );
      const [silentResult, optedOutState, notice, milestoneResult] =
        await Promise.all([
          queuedNonCounting,
          queuedOptOut,
          queuedStarNotice,
          queuedMilestone,
        ]);
      assert.equal(silentResult.counted, false);
      assert.equal(silentResult.state.uses, milestone - 1);
      assert.equal(optedOutState.dontAskAgain, true);
      assert.equal(notice.state.toolBeltsStarred, true);
      assert.equal(notice.state.dontAskAgain, true);
      assert.equal(notice.message, null);
      assert.equal(milestoneResult.counted, true);
      assert.equal(milestoneResult.state.uses, milestone);
      assert.equal(milestoneResult.message, null);

      const reopened = openCommandReminderCount(store.file);
      assert.deepEqual(await reopened.read(), {
        ...newStarState,
        uses: milestone,
        toolBeltsStarred: true,
        dontAskAgain: true,
      });
      assert.deepEqual(store.counts, {
        attempts: 6,
        callbacks: 5,
        reads: 5,
        replaces: 3,
      });
    });
  }
});
