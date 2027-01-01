import test from "node:test";
import assert from "node:assert/strict";
import { openCommandReminderCount } from "../packages/core/src/command-reminder-count.ts";
import { openStarCommandState } from "../packages/core/src/star-command-state.ts";
import {
  newStarState,
  readStarState,
  writeStarState,
} from "../packages/core/src/star-message.ts";

function userCommand(use) {
  return [
    {
      type: "load",
      item: { kind: "belt", id: `belt:user-${use}` },
      cause: "user",
      time: `2026-12-31T12:00:${String(use).padStart(2, "0")}.000Z`,
      round: use,
    },
  ];
}

function nonCountingCommand(type, cause, round) {
  if (type === "search") {
    return [{ type, time: "2026-12-31T12:01:00.000Z", round }];
  }
  return [
    {
      type: "load",
      item: { kind: "belt", id: `belt:${cause}-${round}` },
      cause,
      time: "2026-12-31T12:01:00.000Z",
      round,
    },
  ];
}

function makeLockedFile(initialState) {
  let stored = writeStarState(initialState);
  let tail = Promise.resolve();
  let failNextReplace = false;
  let replaces = 0;
  const file = {
    async read() {
      return stored;
    },
    async replace(next) {
      replaces += 1;
      if (failNextReplace) {
        failNextReplace = false;
        throw new Error("synthetic replacement failure");
      }
      stored = next;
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
  };
  return {
    file,
    get state() {
      return readStarState(stored);
    },
    get replaces() {
      return replaces;
    },
    failReplacement() {
      failNextReplace = true;
    },
  };
}

async function runScenario({ optOut }) {
  const store = makeLockedFile({ ...newStarState, uses: 4 });
  const reopen = () => openCommandReminderCount(store.file);

  const star = await reopen().recordStar("next-fifth-use");
  assert.equal(star.message, null);
  assert.deepEqual(star.state, {
    ...newStarState,
    uses: 4,
    toolBeltsStarred: true,
  });

  store.failReplacement();
  await assert.rejects(
    reopen().recordCommandBatch(userCommand(5)),
    /synthetic replacement failure/,
  );
  assert.deepEqual(store.state, {
    ...newStarState,
    uses: 4,
    toolBeltsStarred: true,
  });

  let counter = reopen();
  assert.deepEqual(await counter.read(), store.state);
  for (const [label, events] of [
    ["search", nonCountingCommand("search", "user", 5)],
    ["automatic reload", nonCountingCommand("load", "automatic", 6)],
  ]) {
    const before = store.replaces;
    const result = await counter.recordCommandBatch(events);
    assert.equal(result.counted, false, label);
    assert.equal(result.message, null, label);
    assert.equal(result.state.uses, 4, label);
    assert.equal(result.state.thanked, false, label);
    assert.equal(store.replaces, before, `${label} must not write`);
    counter = reopen();
    assert.deepEqual(await counter.read(), store.state);
  }

  if (optOut) {
    await openStarCommandState(store.file).setDontAskAgain();
    assert.equal(store.state.dontAskAgain, true);
  }

  const retry = await reopen().recordCommandBatch(userCommand(5));
  assert.equal(retry.counted, true);
  assert.equal(retry.state.uses, 5);
  assert.equal(retry.message, optOut ? null : "thank");
  assert.equal(retry.state.thanked, !optOut);
  assert.deepEqual(await reopen().read(), retry.state);

  for (let use = 6; use <= 10; use += 1) {
    const result = await reopen().recordCommandBatch(userCommand(use));
    assert.equal(result.counted, true);
    assert.equal(result.state.uses, use);
    assert.equal(
      result.message,
      use === 10 && !optOut ? "credit-author" : null,
    );
  }

  assert.deepEqual(await reopen().read(), {
    ...newStarState,
    uses: 10,
    toolBeltsStarred: true,
    thanked: !optOut,
    dontAskAgain: optOut,
  });
}

test("failed fifth-use replacement preserves deferred thanks through retry", async (t) => {
  await t.test(
    "successful retry thanks once and later credits the author",
    async () => {
      await runScenario({ optOut: false });
    },
  );
  await t.test(
    "opt-out between failure and retry suppresses thanks",
    async () => {
      await runScenario({ optOut: true });
    },
  );
});
