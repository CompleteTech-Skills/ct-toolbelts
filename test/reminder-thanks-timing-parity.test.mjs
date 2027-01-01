import test from "node:test";
import assert from "node:assert/strict";
import { openCommandReminderCount } from "../packages/core/src/command-reminder-count.ts";
import { openStarCommandState } from "../packages/core/src/star-command-state.ts";
import {
  newStarState,
  readStarState,
  writeStarState,
} from "../packages/core/src/star-message.ts";

function memoryFile() {
  let stored = writeStarState(newStarState);
  let tail = Promise.resolve();
  let writes = 0;
  return {
    file: {
      async read() {
        return stored;
      },
      async replace(text) {
        stored = text;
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
      return readStarState(stored);
    },
    get writes() {
      return writes;
    },
  };
}

function userUse(use) {
  const time = `2026-12-30T12:00:${String(use).padStart(2, "0")}.000Z`;
  return [
    {
      type: "load",
      item: { kind: "belt", id: `belt-${use}` },
      cause: "user",
      time,
      round: use,
    },
    {
      type: "load",
      item: { kind: "skill", id: `skill-${use}` },
      cause: "user",
      time,
      round: use,
    },
    {
      type: "load",
      item: { kind: "tool", id: `tool-${use}` },
      cause: "user",
      time,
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

async function advance(pair, use) {
  const results = await Promise.all(
    pair.map((entry) => entry.handle.recordCommandBatch(userUse(use))),
  );
  assert.deepEqual(
    results.map((result) => result.state.uses),
    [use, use],
  );
  assert.deepEqual(
    results.map((result) => result.counted),
    [true, true],
  );
  return results.map((result) => result.message);
}

async function reopen(pair) {
  for (const entry of pair) {
    entry.handle = openCommandReminderCount(entry.store.file);
    assert.equal((await entry.handle.read()).uses, pair[0].store.state.uses);
  }
}

test("thanks timing changes only the thanks moment across identical recorded histories", async () => {
  const pair = [
    { timing: "straight-away", store: memoryFile() },
    { timing: "next-fifth-use", store: memoryFile() },
  ].map((entry) => ({
    ...entry,
    handle: openCommandReminderCount(entry.store.file),
  }));
  const messages = pair.map(() => []);

  for (let use = 1; use <= 4; use += 1) {
    assert.deepEqual(await advance(pair, use), [null, null]);
    // Search and automatic reload intervals are recorded but never count as uses.
    for (const entry of pair) {
      assert.equal((await entry.handle.recordCommandBatch([])).counted, false);
      assert.equal(
        (await entry.handle.recordCommandBatch(automaticReload(use))).counted,
        false,
      );
    }
  }

  // The project star is first observed immediately before use 5.
  const beforeProject = await Promise.all(
    pair.map((entry) => entry.handle.recordStar(entry.timing)),
  );
  assert.deepEqual(
    beforeProject.map((result) => result.message),
    ["thank", null],
  );
  messages[0].push(beforeProject[0].message);
  messages[1].push(beforeProject[1].message);
  await reopen(pair);

  const onProject = await advance(pair, 5);
  assert.deepEqual(onProject, ["credit-author", "thank"]);
  messages[0].push(onProject[0]);
  messages[1].push(onProject[1]);
  const repeatedObservation = await Promise.all(
    pair.map((entry) => entry.handle.recordStar(entry.timing)),
  );
  assert.deepEqual(
    repeatedObservation.map((result) => result.message),
    [null, null],
  );
  await reopen(pair);

  const afterProject = await advance(pair, 6);
  assert.deepEqual(afterProject, [null, null]);

  // Use 9, 10 and 11 bracket the author milestone; intervening observations
  // and automatic reloads leave both local use counts aligned.
  for (let use = 7; use <= 9; use += 1) {
    await advance(pair, use);
    if (use === 9) {
      const justBeforeAuthor = await Promise.all(
        pair.map((entry) => entry.handle.recordStar(entry.timing)),
      );
      assert.deepEqual(
        justBeforeAuthor.map((result) => result.message),
        [null, null],
      );
    }
    for (const entry of pair) {
      assert.equal(
        (await entry.handle.recordCommandBatch(automaticReload(use))).counted,
        false,
      );
      assert.equal((await entry.handle.recordCommandBatch([])).counted, false);
    }
  }
  const onAuthor = await advance(pair, 10);
  assert.deepEqual(onAuthor, ["credit-author", "credit-author"]);
  const observedOnAuthor = await Promise.all(
    pair.map((entry) => entry.handle.recordStar(entry.timing)),
  );
  assert.deepEqual(
    observedOnAuthor.map((result) => result.message),
    [null, null],
  );
  const afterAuthor = await advance(pair, 11);
  assert.deepEqual(afterAuthor, [null, null]);
  const observedAfterAuthor = await Promise.all(
    pair.map((entry) => entry.handle.recordStar(entry.timing)),
  );
  assert.deepEqual(
    observedAfterAuthor.map((result) => result.message),
    [null, null],
  );

  for (let use = 12; use <= 30; use += 1) {
    const result = await advance(pair, use);
    const expected = use % 5 === 0 ? "credit-author" : null;
    assert.deepEqual(result, [expected, expected]);
    if (use % 5 === 0) {
      messages[0].push(result[0]);
      messages[1].push(result[1]);
    }
  }

  assert.deepEqual(messages, [
    [
      "thank",
      "credit-author",
      "credit-author",
      "credit-author",
      "credit-author",
      "credit-author",
    ],
    [
      null,
      "thank",
      "credit-author",
      "credit-author",
      "credit-author",
      "credit-author",
    ],
  ]);
  assert.deepEqual(
    messages.map(
      (history) => history.filter((message) => message === "thank").length,
    ),
    [1, 1],
  );
  assert.deepEqual(
    pair.map((entry) => entry.store.state.uses),
    [30, 30],
  );

  const optedOutPair = [
    { timing: "straight-away", store: memoryFile() },
    { timing: "next-fifth-use", store: memoryFile() },
  ].map((entry) => ({
    ...entry,
    handle: openCommandReminderCount(entry.store.file),
  }));
  for (let use = 1; use <= 4; use += 1) await advance(optedOutPair, use);
  await Promise.all(
    optedOutPair.map((entry) =>
      openStarCommandState(entry.store.file).setDontAskAgain(),
    ),
  );
  const optedOutObservations = await Promise.all(
    optedOutPair.map((entry) => entry.handle.recordStar(entry.timing)),
  );
  assert.deepEqual(
    optedOutObservations.map((result) => result.message),
    [null, null],
  );
  await reopen(optedOutPair);
  for (let use = 5; use <= 10; use += 1) {
    assert.deepEqual(await advance(optedOutPair, use), [null, null]);
  }
  assert.deepEqual(
    optedOutPair.map((entry) => entry.store.state.uses),
    [10, 10],
  );
  assert.deepEqual(
    optedOutPair.map((entry) => entry.store.state.dontAskAgain),
    [true, true],
  );
});
