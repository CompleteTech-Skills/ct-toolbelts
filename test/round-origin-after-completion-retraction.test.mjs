import test from "node:test";
import assert from "node:assert/strict";
import { getEventFirstUseCorrections } from "../packages/core/src/event-first-use-corrections.ts";

const time = (second) =>
  `2026-12-31T12:00:${String(second).padStart(2, "0")}.000Z`;
const load = (item, cause, round, second) => ({
  type: "load",
  item,
  cause,
  round,
  time: time(second),
});
const use = (item, round, second) => ({
  type: "use",
  item,
  round,
  time: time(second),
});
const unload = (item, round, second) => ({
  type: "unload",
  item,
  round,
  time: time(second),
});
const end = (round, second) => ({
  type: "round-end",
  round,
  time: time(second),
});
const reader = (events) => ({
  async refresh() {
    return events;
  },
});

test("reopens truncated final round, distinguishes unfinished from removed uses, re-completes with different item, and agrees with full replay", async () => {
  const userItem = { kind: "skill", id: "user-carried" };
  const reloadedItem = { kind: "tool", id: "reloaded" };
  const replacementItem = { kind: "belt", id: "replacement" };

  // Round 1: user load of userItem (carried to round 2), user load + unload +
  // automatic reload of reloadedItem (carried to round 2).
  // Round 2: first uses of both items, then round-end.
  const initialEvents = [
    load(userItem, "user", 1, 0),
    load(reloadedItem, "user", 1, 1),
    unload(reloadedItem, 1, 2),
    load(reloadedItem, "automatic", 1, 3),
    end(1, 4),
    use(userItem, 2, 5),
    use(reloadedItem, 2, 6),
    end(2, 7),
  ];

  const initial = await getEventFirstUseCorrections({
    events: reader(initialEvents),
  });
  assert.equal(initial.previousCompletedRounds, 0);
  assert.equal(initial.currentCompletedRounds, 2);
  assert.deepEqual(initial.reopenedRounds, []);
  assert.deepEqual(initial.corrections, []);
  assert.deepEqual(initial.unresolved, []);
  assert.deepEqual(initial.completedUses, [
    {
      item: userItem,
      cause: "user",
      loadedRound: 1,
      usedRound: 2,
      usedTime: time(5),
      completed: true,
    },
    {
      item: reloadedItem,
      cause: "automatic",
      loadedRound: 1,
      usedRound: 2,
      usedTime: time(6),
      completed: true,
    },
  ]);

  // Truncate the final round: round 2 loses round-end and the rewritten tail
  // drops reloadedItem's first use while keeping userItem's carried first use.
  const truncatedEvents = [
    load(userItem, "user", 1, 0),
    load(reloadedItem, "user", 1, 1),
    unload(reloadedItem, 1, 2),
    load(reloadedItem, "automatic", 1, 3),
    end(1, 4),
    use(userItem, 2, 5),
  ];

  const afterTruncation = await getEventFirstUseCorrections({
    events: reader(truncatedEvents),
    checkpoint: initial.checkpoint,
  });
  assert.equal(afterTruncation.rebuildRequired, true);
  assert.equal(afterTruncation.previousCompletedRounds, 2);
  assert.equal(afterTruncation.currentCompletedRounds, 1);
  assert.deepEqual(afterTruncation.reopenedRounds, [2]);
  assert.deepEqual(afterTruncation.unfinished, [
    {
      item: userItem,
      cause: "user",
      loadedRound: 1,
      usedRound: 2,
      usedTime: time(5),
      reason: "unfinished-first-use",
      previousCompleted: true,
    },
  ]);
  assert.deepEqual(afterTruncation.removed, [
    {
      item: reloadedItem,
      cause: "automatic",
      loadedRound: 1,
      usedRound: 2,
      usedTime: time(6),
      reason: "removed-by-rewrite",
      previousCompleted: true,
    },
  ]);
  assert.equal(afterTruncation.corrections.length, 2);
  assert.deepEqual(afterTruncation.completedUses, []);
  assert.deepEqual(afterTruncation.unresolved, [
    {
      item: userItem,
      cause: "user",
      loadedRound: 1,
      usedRound: 2,
      usedTime: time(5),
      completed: false,
    },
  ]);

  // Repeat catch-up on the truncated state must be empty.
  const repeatTruncated = await getEventFirstUseCorrections({
    events: reader(truncatedEvents),
    checkpoint: afterTruncation.checkpoint,
  });
  assert.equal(repeatTruncated.rebuildRequired, false);
  assert.deepEqual(repeatTruncated.reopenedRounds, []);
  assert.deepEqual(repeatTruncated.unfinished, []);
  assert.deepEqual(repeatTruncated.removed, []);
  assert.deepEqual(repeatTruncated.corrections, []);
  assert.deepEqual(repeatTruncated.added, []);
  assert.deepEqual(repeatTruncated.catchup.added, []);
  assert.deepEqual(repeatTruncated.catchup.removed, []);
  assert.deepEqual(repeatTruncated.catchup.revised, []);

  // Complete round 2 again with a different item.
  const recompletedEvents = [
    ...truncatedEvents,
    unload(reloadedItem, 2, 6),
    load(replacementItem, "user", 2, 7),
    use(replacementItem, 2, 8),
    end(2, 9),
  ];

  const recompleted = await getEventFirstUseCorrections({
    events: reader(recompletedEvents),
    checkpoint: afterTruncation.checkpoint,
  });
  assert.equal(recompleted.rebuildRequired, false);
  assert.equal(recompleted.currentCompletedRounds, 2);
  assert.deepEqual(recompleted.reopenedRounds, []);
  assert.deepEqual(recompleted.corrections, []);
  assert.deepEqual(recompleted.added, [
    {
      item: replacementItem,
      cause: "user",
      loadedRound: 2,
      usedRound: 2,
      usedTime: time(8),
      completed: true,
    },
  ]);
  assert.deepEqual(recompleted.unresolved, []);

  // Repeat catch-up on the re-completed state must be empty.
  const repeatCompleted = await getEventFirstUseCorrections({
    events: reader(recompletedEvents),
    checkpoint: recompleted.checkpoint,
  });
  assert.equal(repeatCompleted.rebuildRequired, false);
  assert.deepEqual(repeatCompleted.reopenedRounds, []);
  assert.deepEqual(repeatCompleted.corrections, []);
  assert.deepEqual(repeatCompleted.added, []);

  // Incremental state must agree with a full replay from no checkpoint.
  const fullReplay = await getEventFirstUseCorrections({
    events: reader(recompletedEvents),
  });
  assert.deepEqual(recompleted.currentUses, fullReplay.currentUses);
  assert.deepEqual(recompleted.completedUses, fullReplay.completedUses);
  assert.deepEqual(recompleted.unresolved, fullReplay.unresolved);
  assert.equal(
    recompleted.currentCompletedRounds,
    fullReplay.currentCompletedRounds,
  );
  assert.equal(Object.isFrozen(recompleted), true);
  assert.equal(Object.isFrozen(recompleted.corrections), true);
  assert.equal(Object.isFrozen(recompleted.completedUses), true);
});

test("marks all uses in a reopened round unfinished when only round-end is truncated", async () => {
  const item = { kind: "skill", id: "carried" };
  const completed = [
    load(item, "automatic", 1, 0),
    end(1, 1),
    end(2, 2),
    use(item, 3, 3),
    end(3, 4),
  ];
  const checkpoint = (
    await getEventFirstUseCorrections({ events: reader(completed) })
  ).checkpoint;

  const reopened = completed.slice(0, -1);
  const result = await getEventFirstUseCorrections({
    events: reader(reopened),
    checkpoint,
  });
  assert.deepEqual(result.reopenedRounds, [3]);
  assert.deepEqual(result.removed, []);
  assert.deepEqual(result.unfinished, [
    {
      item,
      cause: "automatic",
      loadedRound: 1,
      usedRound: 3,
      usedTime: time(3),
      reason: "unfinished-first-use",
      previousCompleted: true,
    },
  ]);
  assert.equal(result.rebuildRequired, true);
});

test("reports removed-by-rewrite when load cause changes on rewrite", async () => {
  const item = { kind: "skill", id: "rewritten" };
  const previous = [load(item, "user", 1, 0), use(item, 1, 1), end(1, 2)];
  const current = [load(item, "automatic", 1, 0), use(item, 1, 1), end(1, 2)];
  const result = await getEventFirstUseCorrections({
    events: reader(current),
    checkpoint: previous,
  });
  assert.equal(result.rebuildRequired, true);
  assert.deepEqual(result.unfinished, []);
  assert.deepEqual(result.removed, [
    {
      item,
      cause: "user",
      loadedRound: 1,
      usedRound: 1,
      usedTime: time(1),
      reason: "removed-by-rewrite",
      previousCompleted: true,
    },
  ]);
  assert.deepEqual(result.added, [
    {
      item,
      cause: "automatic",
      loadedRound: 1,
      usedRound: 1,
      usedTime: time(1),
      completed: true,
    },
  ]);
});

test("calls refresh once per catch-up and rejects invalid histories", async () => {
  let refreshes = 0;
  const result = await getEventFirstUseCorrections({
    events: {
      async refresh() {
        refreshes += 1;
        return [];
      },
    },
  });
  assert.equal(refreshes, 1);
  assert.deepEqual(result.corrections, []);

  await assert.rejects(
    () =>
      getEventFirstUseCorrections({
        events: reader([use({ kind: "skill", id: "unloaded" }, 1, 0)]),
      }),
    TypeError,
  );
});
