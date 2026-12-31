import test from "node:test";
import assert from "node:assert/strict";
import { openCommandReminderCount } from "../packages/core/src/command-reminder-count.ts";
import {
  newStarState,
  readStarState,
  writeStarState,
} from "../packages/core/src/star-message.ts";

function createMemoryStateFile(initialState = newStarState) {
  let text = writeStarState(initialState);
  let tail = Promise.resolve();
  let writes = 0;

  return {
    file: {
      async read() {
        return text;
      },
      async replace(next) {
        text = next;
        writes += 1;
      },
      async withLock(action) {
        const previous = tail;
        let release;
        tail = new Promise((resolve) => {
          release = resolve;
        });
        await previous;
        try {
          return await action();
        } finally {
          release();
        }
      },
    },
    get state() {
      return readStarState(text);
    },
    get writes() {
      return writes;
    },
    saveOptOut() {
      text = writeStarState({ ...readStarState(text), dontAskAgain: true });
      writes += 1;
    },
  };
}

const timestamp = (step) =>
  new Date(Date.UTC(2026, 11, 30, 12, 0, step)).toISOString();

function load(cause, id, step) {
  return {
    type: "load",
    item: { kind: "skill", id },
    cause,
    time: timestamp(step),
    round: 1,
  };
}

async function advance(counter, from, to) {
  const recorded = [];
  for (let use = from + 1; use <= to; use++) {
    const ignored = await counter.recordCommandBatch([
      load("automatic", `reload-${use}`, use * 2),
      {
        type: "unload",
        item: { kind: "skill", id: `old-${use}` },
        time: timestamp(use * 2 + 1),
        round: 1,
      },
    ]);
    assert.equal(ignored.counted, false);
    assert.equal(ignored.message, null);
    assert.equal(ignored.state.uses, use - 1);

    const result = await counter.recordCommandBatch([
      load("user", `user-load-${use}`, use * 2 + 2),
    ]);
    assert.equal(result.counted, true);
    assert.equal(result.state.uses, use);
    recorded.push([use, result.message]);
  }
  return recorded;
}

async function reachDeferredStar(store, optOut) {
  const counter = openCommandReminderCount(store.file);
  const beforeObservation = await advance(counter, 23, 37);
  const observed = await counter.recordStar("next-fifth-use");
  assert.equal(observed.message, null);
  assert.equal(observed.state.uses, 37);
  assert.equal(observed.state.toolBeltsStarred, true);
  assert.equal(observed.state.thanked, false);

  const beforeOptOut = await advance(counter, 37, 38);
  if (optOut) store.saveOptOut();
  return { beforeObservation, beforeOptOut };
}

test("saved opt-out suppresses deferred thanks and author messages after reopen", async () => {
  const optedOut = createMemoryStateFile({ ...newStarState, uses: 23 });
  const prior = await reachDeferredStar(optedOut, true);
  let counter = openCommandReminderCount(optedOut.file);
  assert.equal((await counter.read()).dontAskAgain, true);

  const writesAfterSavedOptOut = optedOut.writes;
  assert.equal((await counter.recordStar("straight-away")).message, null);
  assert.equal((await counter.recordStar("next-fifth-use")).message, null);
  assert.equal(optedOut.writes, writesAfterSavedOptOut);

  const afterReopen = await advance(counter, 38, 50);
  assert.deepEqual(
    afterReopen.filter(([, message]) => message !== null),
    [],
  );
  assert.deepEqual(optedOut.state, {
    version: 1,
    uses: 50,
    toolBeltsStarred: true,
    thanked: false,
    dontAskAgain: true,
  });
  assert.deepEqual(
    prior.beforeObservation.filter(([, m]) => m !== null),
    [
      [25, "ask-tool-belts"],
      [30, "ask-author"],
    ],
  );
  assert.deepEqual(prior.beforeOptOut, [[38, null]]);

  const deferredWithoutOptOut = createMemoryStateFile({
    ...newStarState,
    uses: 23,
  });
  await reachDeferredStar(deferredWithoutOptOut, false);
  counter = openCommandReminderCount(deferredWithoutOptOut.file);
  const deferredMessages = await advance(counter, 38, 50);
  assert.deepEqual(
    deferredMessages.filter(([, message]) => message !== null),
    [
      [40, "thank"],
      [45, "credit-author"],
      [50, "credit-author"],
    ],
  );

  const immediateThanks = createMemoryStateFile({
    ...newStarState,
    uses: 23,
  });
  await advance(openCommandReminderCount(immediateThanks.file), 23, 37);
  counter = openCommandReminderCount(immediateThanks.file);
  const immediateNotice = await counter.recordStar("straight-away");
  assert.equal(immediateNotice.message, "thank");
  await advance(counter, 37, 38);
  immediateThanks.saveOptOut();
  counter = openCommandReminderCount(immediateThanks.file);
  assert.equal((await counter.recordStar("straight-away")).message, null);
  const afterImmediateOptOut = await advance(counter, 38, 50);
  assert.deepEqual(
    afterImmediateOptOut.filter(([, message]) => message !== null),
    [],
  );
  assert.equal(immediateThanks.state.thanked, true);
  assert.equal(immediateThanks.state.uses, 50);
});
