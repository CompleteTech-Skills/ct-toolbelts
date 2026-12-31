import test from "node:test";
import assert from "node:assert/strict";
import { openCommandReminderCount } from "../packages/core/src/command-reminder-count.ts";
import {
  newStarState,
  readStarState,
  writeStarState,
} from "../packages/core/src/star-message.ts";

function makeStore(initialState) {
  let stored = writeStarState(initialState);
  let writes = 0;
  return {
    file: {
      async read() {
        return stored;
      },
      async replace(value) {
        writes += 1;
        stored = value;
      },
      async withLock(action) {
        return action();
      },
    },
    get state() {
      return readStarState(stored);
    },
    get writes() {
      return writes;
    },
  };
}

const load = (id, cause = "user") => ({
  type: "load",
  item: { kind: "belt", id },
  cause,
  time: "2026-12-30T12:00:00.000Z",
  round: 1,
});

test("invalid members cannot advance or remind at the fifth-use boundary", async () => {
  const store = makeStore({ ...newStarState, uses: 4 });
  let counter = openCommandReminderCount(store.file);
  const writesAtBoundary = store.writes;

  for (const batch of [
    [
      {
        type: "load",
        item: { kind: "belt", id: "missing-cause" },
        time: "2026-12-30T12:00:00.000Z",
        round: 1,
      },
      load("valid-after"),
    ],
    [
      load("valid-before"),
      {
        type: "load",
        item: { kind: "mystery", id: "bad-kind" },
        cause: "user",
        time: "2026-12-30T12:00:00.000Z",
        round: 1,
      },
    ],
  ]) {
    await assert.rejects(counter.recordCommandBatch(batch), TypeError);
    assert.equal(store.state.uses, 4);
    assert.equal(store.writes, writesAtBoundary);
  }

  const search = await counter.recordCommandBatch([
    { type: "search", time: "2026-12-30T12:00:00.000Z", round: 1 },
  ]);
  assert.equal(search.counted, false);
  assert.equal(search.message, null);
  assert.equal(search.state.uses, 4);
  assert.equal(store.writes, writesAtBoundary);

  const searchAndLoad = await counter.recordCommandBatch([
    { type: "search", time: "2026-12-30T12:00:00.000Z", round: 1 },
    load("search-neighbor"),
  ]);
  assert.equal(searchAndLoad.counted, true);
  assert.equal(searchAndLoad.state.uses, 5);
  assert.equal(searchAndLoad.message, "ask-tool-belts");
  assert.equal(store.writes, writesAtBoundary + 1);

  const corrected = await counter.recordCommandBatch([
    load("corrected-one"),
    load("corrected-two"),
  ]);
  assert.equal(corrected.counted, true);
  assert.equal(corrected.state.uses, 6);
  assert.equal(corrected.message, null);
  assert.equal(store.writes, writesAtBoundary + 2);

  const automatic = await counter.recordCommandBatch([
    load("automatic", "automatic"),
  ]);
  assert.equal(automatic.counted, false);
  assert.equal(automatic.message, null);
  assert.equal(automatic.state.uses, 6);
  assert.equal(store.writes, writesAtBoundary + 2);

  counter = openCommandReminderCount(store.file);
  assert.equal((await counter.read()).uses, 6);
});
