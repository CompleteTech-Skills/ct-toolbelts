import test from "node:test";
import assert from "node:assert/strict";
import { openCommandReminderCount } from "../packages/core/src/command-reminder-count.ts";
import { openStarCommandState } from "../packages/core/src/star-command-state.ts";
import {
  newStarState,
  readStarState,
  writeStarState,
} from "../packages/core/src/star-message.ts";

function memoryFile(uses = 7) {
  let stored = writeStarState({ ...newStarState, uses });
  let tail = Promise.resolve();
  return {
    file: {
      async read() {
        return stored;
      },
      async replace(text) {
        stored = text;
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
      return readStarState(stored);
    },
  };
}

function userUse(use) {
  return [
    {
      type: "load",
      item: { kind: "belt", id: `belt-${use}` },
      cause: "user",
      time: `2026-12-30T12:00:${String(use).padStart(2, "0")}.000Z`,
      round: use,
    },
  ];
}

function automaticReload(use) {
  return [
    {
      type: "load",
      item: { kind: "belt", id: `automatic-${use}` },
      cause: "automatic",
      time: `2026-12-30T12:30:${String(use).padStart(2, "0")}.000Z`,
      round: use,
    },
  ];
}

async function advanceThrough(handle, store, start, end, expectedAtFifths) {
  const messages = [];
  for (let use = start + 1; use <= end; use += 1) {
    handle = openCommandReminderCount(store.file);
    const result = await handle.recordCommandBatch(userUse(use));
    assert.equal(result.counted, true);
    assert.equal(result.state.uses, use);
    assert.equal(
      result.message,
      use % 5 === 0 ? expectedAtFifths : null,
      `user use ${use}`,
    );
    messages.push(result.message);

    handle = openCommandReminderCount(store.file);
    const reload = await handle.recordCommandBatch(automaticReload(use));
    assert.equal(reload.counted, false);
    assert.equal(reload.message, null);
    assert.equal(reload.state.uses, use);
  }
  return messages;
}

test("switching thanks timing after a pending star observation survives reloads", async () => {
  const store = memoryFile();
  let handle = openCommandReminderCount(store.file);

  const firstObservation = await handle.recordStar("next-fifth-use");
  assert.equal(firstObservation.message, null);
  assert.deepEqual(store.state, {
    version: 1,
    uses: 7,
    toolBeltsStarred: true,
    thanked: false,
    dontAskAgain: false,
  });

  handle = openCommandReminderCount(store.file);
  assert.deepEqual(await handle.read(), store.state);
  const switchedObservation = await handle.recordStar("straight-away");
  assert.equal(switchedObservation.message, "thank");
  assert.equal(switchedObservation.state.thanked, true);

  const messages = await advanceThrough(handle, store, 7, 15, "credit-author");
  assert.deepEqual(
    messages.filter((message) => message !== null),
    ["credit-author", "credit-author"],
  );
  assert.equal(store.state.uses, 15);
  assert.equal(store.state.thanked, true);
  assert.equal(
    (await openCommandReminderCount(store.file).recordStar("next-fifth-use"))
      .message,
    null,
  );
});

test("switching back after thanks and opting out never repeats the thank-you", async () => {
  const emittedStore = memoryFile();
  let emittedHandle = openCommandReminderCount(emittedStore.file);
  assert.equal(
    (await emittedHandle.recordStar("straight-away")).message,
    "thank",
  );

  emittedHandle = openCommandReminderCount(emittedStore.file);
  assert.equal(
    (await emittedHandle.recordStar("next-fifth-use")).message,
    null,
  );
  emittedHandle = openCommandReminderCount(emittedStore.file);
  assert.equal((await emittedHandle.recordStar("straight-away")).message, null);
  const emittedMessages = await advanceThrough(
    emittedHandle,
    emittedStore,
    7,
    15,
    "credit-author",
  );
  assert.deepEqual(
    emittedMessages.filter((message) => message !== null),
    ["credit-author", "credit-author"],
  );

  const optedOutStore = memoryFile();
  let optedOutHandle = openCommandReminderCount(optedOutStore.file);
  assert.equal(
    (await optedOutHandle.recordStar("next-fifth-use")).message,
    null,
  );
  await openStarCommandState(optedOutStore.file).setDontAskAgain();
  optedOutHandle = openCommandReminderCount(optedOutStore.file);
  assert.equal(
    (await optedOutHandle.recordStar("straight-away")).message,
    null,
  );
  const optedOutMessages = await advanceThrough(
    optedOutHandle,
    optedOutStore,
    7,
    15,
    null,
  );
  assert.deepEqual(optedOutMessages, Array(8).fill(null));
  assert.deepEqual(optedOutStore.state, {
    version: 1,
    uses: 15,
    toolBeltsStarred: true,
    thanked: false,
    dontAskAgain: true,
  });
});
