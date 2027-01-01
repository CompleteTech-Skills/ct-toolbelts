import assert from "node:assert/strict";
import test from "node:test";
import {
  addedItems,
  completedRoundPrefix,
  openSaveMemory,
  setKey,
} from "../packages/core/src/save-question-timing.ts";

function inMemoryCacheFile() {
  let content;
  let lock = Promise.resolve();

  return {
    async read() {
      return content;
    },
    async replace(text) {
      content = text;
    },
    async withLock(action) {
      const previous = lock;
      let release;
      lock = new Promise((resolve) => {
        release = resolve;
      });
      await previous;
      try {
        return await action();
      } finally {
        release();
      }
    },
    snapshot() {
      return content;
    },
  };
}

function makeEvents(entries) {
  let round = 1;
  let tick = 0;
  return Object.freeze(
    entries.map((entry) => {
      const time = new Date(
        Date.UTC(2026, 11, 30, 14, 0, tick++),
      ).toISOString();
      const stored = Object.freeze({
        ...entry,
        ...(entry.item ? { item: Object.freeze({ ...entry.item }) } : {}),
        time,
        round,
      });
      if (entry.type === "round-end") {
        round++;
      }
      return stored;
    }),
  );
}

const sharedId = "shared-check";
const sharedSkill = Object.freeze({ kind: "skill", id: sharedId });
const sharedTool = Object.freeze({ kind: "tool", id: sharedId });
const extraSkill = Object.freeze({ kind: "skill", id: "extra-lint" });
const autoTool = Object.freeze({ kind: "tool", id: "auto-helper" });

const baseHistory = makeEvents([
  { type: "load", item: sharedSkill, cause: "user" },
  { type: "load", item: sharedTool, cause: "user" },
  { type: "round-end" },
  { type: "load", item: extraSkill, cause: "user" },
  { type: "round-end" },
]);

test("rotating belt membership over a fixed two-round history yields exact pairs and suppresses the claimed pair on reverse return", async () => {
  const project = "synthetic-membership-rotation";
  const store = inMemoryCacheFile();
  const memory = openSaveMemory(store);

  // Round 1 prefix alone is too early to ask, even with two eligible items.
  const firstRoundOnly = completedRoundPrefix(baseHistory.slice(0, 3));
  assert.deepEqual(
    await memory.shouldAsk({
      project,
      events: firstRoundOnly,
      beltItems: [extraSkill],
    }),
    { ask: false, items: [sharedSkill, sharedTool], reason: "too-early" },
  );

  // Rotation 1: extraSkill belongs to the belt -> eligible pair is skill+tool sharing the same ID.
  const rotation1 = await memory.shouldAsk({
    project,
    events: baseHistory,
    beltItems: [extraSkill],
  });
  assert.deepEqual(rotation1, {
    ask: true,
    items: [sharedSkill, sharedTool],
    reason: "ask",
  });

  // Persist the first claim and confirm the same pair in reverse order cannot claim twice.
  assert.deepEqual(await memory.claimAsk(project, rotation1.items), {
    claimed: true,
  });
  const afterFirstClaim = store.snapshot();
  assert.deepEqual(await memory.claimAsk(project, [sharedTool, sharedSkill]), {
    claimed: false,
    reason: "already-asked",
  });
  assert.equal(store.snapshot(), afterFirstClaim);

  // Rotation 2: sharedSkill belongs to the belt -> sharedTool with the same ID stays eligible.
  assert.deepEqual(
    await memory.shouldAsk({
      project,
      events: baseHistory,
      beltItems: [sharedSkill],
    }),
    { ask: true, items: [extraSkill, sharedTool], reason: "ask" },
  );

  // Rotation 3: sharedTool belongs to the belt -> sharedSkill with the same ID stays eligible.
  assert.deepEqual(
    await memory.shouldAsk({
      project,
      events: baseHistory,
      beltItems: [sharedTool],
    }),
    { ask: true, items: [extraSkill, sharedSkill], reason: "ask" },
  );

  // The three rotated eligible pairs produce distinct set keys, while order does not change a key.
  assert.equal(
    setKey([sharedSkill, sharedTool]),
    setKey([sharedTool, sharedSkill]),
  );
  assert.equal(
    new Set([
      setKey([sharedSkill, sharedTool]),
      setKey([extraSkill, sharedTool]),
      setKey([extraSkill, sharedSkill]),
    ]).size,
    3,
  );

  // Reopen the in-memory store and revisit the first rotation with reversed load order.
  const reopened = openSaveMemory(store);
  const reversedHistory = makeEvents([
    { type: "load", item: sharedTool, cause: "user" },
    { type: "load", item: extraSkill, cause: "user" },
    { type: "round-end" },
    { type: "load", item: sharedSkill, cause: "user" },
    { type: "round-end" },
  ]);

  assert.deepEqual(
    await reopened.shouldAsk({
      project,
      events: baseHistory,
      beltItems: [extraSkill],
    }),
    { ask: false, items: [sharedSkill, sharedTool], reason: "already-asked" },
  );
  assert.deepEqual(
    await reopened.shouldAsk({
      project,
      events: reversedHistory,
      beltItems: [extraSkill],
    }),
    { ask: false, items: [sharedSkill, sharedTool], reason: "already-asked" },
  );
  assert.deepEqual(
    await reopened.claimAsk(project, [sharedTool, sharedSkill]),
    { claimed: false, reason: "already-asked" },
  );
  assert.equal(store.snapshot(), afterFirstClaim);

  // Other rotations remain eligible after reopening because only the first pair was claimed.
  assert.deepEqual(
    await reopened.shouldAsk({
      project,
      events: baseHistory,
      beltItems: [sharedSkill],
    }),
    { ask: true, items: [extraSkill, sharedTool], reason: "ask" },
  );
  assert.deepEqual(
    await reopened.shouldAsk({
      project,
      events: baseHistory,
      beltItems: [sharedTool],
    }),
    { ask: true, items: [extraSkill, sharedSkill], reason: "ask" },
  );
});

test("belt rotation leaving only one individual item returns too-few", async () => {
  const project = "synthetic-rotation-single-item";
  const store = inMemoryCacheFile();
  const memory = openSaveMemory(store);

  assert.deepEqual(
    await memory.shouldAsk({
      project,
      events: baseHistory,
      beltItems: [sharedSkill, sharedTool],
    }),
    { ask: false, items: [extraSkill], reason: "too-few" },
  );

  assert.deepEqual(
    await memory.shouldAsk({
      project,
      events: baseHistory,
      beltItems: [extraSkill, sharedTool],
    }),
    { ask: false, items: [sharedSkill], reason: "too-few" },
  );

  assert.equal(store.snapshot(), undefined);
});

test("automatic reload after unload stays excluded across belt membership rotations", async () => {
  const project = "synthetic-rotation-auto-reload";
  const memory = openSaveMemory(inMemoryCacheFile());

  const historyWithAutoReload = makeEvents([
    { type: "load", item: sharedSkill, cause: "user" },
    { type: "load", item: sharedTool, cause: "user" },
    { type: "load", item: autoTool, cause: "user" },
    { type: "round-end" },
    { type: "unload", item: autoTool },
    { type: "load", item: autoTool, cause: "automatic" },
    // Redundant automatic load without unload must not drop an already-user-loaded item.
    { type: "load", item: sharedSkill, cause: "automatic" },
    { type: "load", item: extraSkill, cause: "user" },
    { type: "round-end" },
  ]);

  assert.deepEqual(addedItems(historyWithAutoReload, [extraSkill]), [
    sharedSkill,
    sharedTool,
  ]);
  assert.deepEqual(
    await memory.shouldAsk({
      project,
      events: historyWithAutoReload,
      beltItems: [extraSkill],
    }),
    { ask: true, items: [sharedSkill, sharedTool], reason: "ask" },
  );
  assert.deepEqual(
    await memory.shouldAsk({
      project,
      events: historyWithAutoReload,
      beltItems: [sharedSkill],
    }),
    { ask: true, items: [extraSkill, sharedTool], reason: "ask" },
  );
  assert.deepEqual(
    await memory.shouldAsk({
      project,
      events: historyWithAutoReload,
      beltItems: [sharedSkill, sharedTool],
    }),
    { ask: false, items: [extraSkill], reason: "too-few" },
  );
});

test("project opt-out suppresses all belt rotations after reopening the in-memory store", async () => {
  const optedOutProject = "synthetic-rotation-opt-out";
  const otherProject = "synthetic-rotation-other-project";
  const store = inMemoryCacheFile();
  const memory = openSaveMemory(store);

  assert.equal(
    (
      await memory.shouldAsk({
        project: optedOutProject,
        events: baseHistory,
        beltItems: [extraSkill],
      })
    ).ask,
    true,
  );

  await memory.optOut(optedOutProject);
  const afterOptOut = store.snapshot();

  const reopened = openSaveMemory(store);
  const rotations = [
    { beltItems: [extraSkill], expected: [sharedSkill, sharedTool] },
    { beltItems: [sharedSkill], expected: [extraSkill, sharedTool] },
    { beltItems: [sharedTool], expected: [extraSkill, sharedSkill] },
    { beltItems: [sharedSkill, sharedTool], expected: [extraSkill] },
  ];

  for (const { beltItems, expected } of rotations) {
    assert.deepEqual(
      await reopened.shouldAsk({
        project: optedOutProject,
        events: baseHistory,
        beltItems,
      }),
      { ask: false, items: expected, reason: "opted-out" },
    );
  }

  assert.deepEqual(
    await reopened.claimAsk(optedOutProject, [sharedSkill, sharedTool]),
    { claimed: false, reason: "opted-out" },
  );
  assert.equal(store.snapshot(), afterOptOut);

  // Another project in the same reopened store is unaffected.
  assert.deepEqual(
    await reopened.shouldAsk({
      project: otherProject,
      events: baseHistory,
      beltItems: [extraSkill],
    }),
    { ask: true, items: [sharedSkill, sharedTool], reason: "ask" },
  );
});
