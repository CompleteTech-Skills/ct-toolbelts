import test from "node:test";
import assert from "node:assert/strict";
import { projectEventRoundOrderLoss } from "../packages/core/src/event-round-order-loss.ts";
import { summarizeRoundFirstUseOriginChanges } from "../packages/core/src/event-round-first-use-origin-changes.ts";
import { projectRoundActivity } from "../packages/core/src/round-activity.ts";

const target = Object.freeze({ kind: "skill", id: "synthetic-target" });
const survivor = Object.freeze({ kind: "tool", id: "synthetic-survivor" });

const at = (second) =>
  `2026-12-30T12:00:${String(second).padStart(2, "0")}.000Z`;
const load = (item, cause, round, second) => ({
  type: "load",
  item,
  cause,
  round,
  time: at(second),
});
const use = (item, round, second) => ({
  type: "use",
  item,
  round,
  time: at(second),
});
const unload = (item, round, second) => ({
  type: "unload",
  item,
  round,
  time: at(second),
});
const end = (round, second) => ({
  type: "round-end",
  round,
  time: at(second),
});

function summarizeSets(activity) {
  const toSet = (items) =>
    new Set(items.map((item) => `${item.kind}:${item.id}`));
  return activity.map((round) => ({
    round: round.round,
    completed: round.completed,
    userLoads: toSet(round.userLoads),
    automaticLoads: toSet(round.automaticLoads),
    unloads: toSet(round.unloads),
    firstUses: toSet(round.firstUses),
  }));
}

function buildPair({ completed }) {
  const prefix = [
    load(target, "user", 1, 0),
    load(survivor, "automatic", 1, 1),
    use(target, 1, 2),
    unload(target, 1, 3),
    end(1, 4),
  ];
  const beforeReload = [
    ...prefix,
    load(target, "user", 2, 5),
    use(target, 2, 6),
    unload(target, 2, 7),
    load(target, "automatic", 2, 8),
    use(survivor, 2, 9),
  ];
  const afterReload = [
    ...prefix,
    load(target, "user", 2, 5),
    unload(target, 2, 6),
    load(target, "automatic", 2, 7),
    use(target, 2, 8),
    use(survivor, 2, 9),
  ];
  if (completed) {
    beforeReload.push(end(2, 10));
    afterReload.push(end(2, 10));
  }
  return { beforeReload, afterReload };
}

test("same round summaries cannot recover first-use origin across a reload", () => {
  const { beforeReload, afterReload } = buildPair({ completed: true });

  const activityBefore = projectRoundActivity(beforeReload);
  const activityAfter = projectRoundActivity(afterReload);
  assert.deepEqual(activityBefore, activityAfter);
  assert.deepEqual(summarizeSets(activityBefore), summarizeSets(activityAfter));

  const orderBefore = projectEventRoundOrderLoss(beforeReload);
  const orderAfter = projectEventRoundOrderLoss(afterReload);
  assert.deepEqual(
    orderBefore.map(({ round, completed }) => [round, completed]),
    [
      [1, true],
      [2, true],
      [3, false],
    ],
  );
  assert.deepEqual(
    orderAfter.map(({ round, completed }) => [round, completed]),
    [
      [1, true],
      [2, true],
      [3, false],
    ],
  );

  // Round 2 event positions show use(target) moving from position 6 to 8.
  assert.deepEqual(
    orderBefore[1].events.map(({ position, type, item, cause }) => [
      position,
      type,
      item?.id ?? null,
      cause ?? null,
    ]),
    [
      [5, "load", "synthetic-target", "user"],
      [6, "use", "synthetic-target", null],
      [7, "unload", "synthetic-target", null],
      [8, "load", "synthetic-target", "automatic"],
      [9, "use", "synthetic-survivor", null],
      [10, "round-end", null, null],
    ],
  );
  assert.deepEqual(
    orderAfter[1].events.map(({ position, type, item, cause }) => [
      position,
      type,
      item?.id ?? null,
      cause ?? null,
    ]),
    [
      [5, "load", "synthetic-target", "user"],
      [6, "unload", "synthetic-target", null],
      [7, "load", "synthetic-target", "automatic"],
      [8, "use", "synthetic-target", null],
      [9, "use", "synthetic-survivor", null],
      [10, "round-end", null, null],
    ],
  );
  assert.notDeepEqual(orderBefore[1].events, orderAfter[1].events);

  const originBefore = summarizeRoundFirstUseOriginChanges(beforeReload, 1, 2);
  const originAfter = summarizeRoundFirstUseOriginChanges(afterReload, 1, 2);

  // Round 1 groups match and survivor keeps its round 1 automatic origin in both.
  assert.deepEqual(originBefore.rounds[0], originAfter.rounds[0]);
  assert.deepEqual(originBefore.rounds[0], {
    round: 1,
    groups: [{ cause: "user", loadedRound: 1, items: [target] }],
  });
  assert.deepEqual(originBefore.rounds[1], {
    round: 2,
    groups: [
      { cause: "automatic", loadedRound: 1, items: [survivor] },
      { cause: "user", loadedRound: 2, items: [target] },
    ],
  });
  assert.deepEqual(originAfter.rounds[1], {
    round: 2,
    groups: [
      { cause: "automatic", loadedRound: 1, items: [survivor] },
      { cause: "automatic", loadedRound: 2, items: [target] },
    ],
  });

  // Facts unrecoverable from unordered sets: target's returning cause change
  // and whether the automatic reload remains awaiting first use.
  assert.deepEqual(originBefore.changes, {
    added: [{ item: survivor, cause: "automatic", loadedRound: 1 }],
    removed: [],
    returningWithChangedCause: [],
  });
  assert.deepEqual(originAfter.changes, {
    added: [{ item: survivor, cause: "automatic", loadedRound: 1 }],
    removed: [],
    returningWithChangedCause: [
      {
        item: target,
        previousCause: "user",
        previousLoadedRound: 1,
        currentCause: "automatic",
        currentLoadedRound: 2,
      },
    ],
  });
  assert.deepEqual(originBefore.unresolved, [
    {
      item: target,
      cause: "automatic",
      loadedRound: 2,
      reason: "awaiting-first-use",
    },
  ]);
  assert.deepEqual(originAfter.unresolved, []);
});

test("unfinished final round blocks origin attribution until completion is appended", () => {
  const open = buildPair({ completed: false });

  // Unordered round summaries still match while round 2 is unfinished.
  assert.deepEqual(
    projectRoundActivity(open.beforeReload),
    projectRoundActivity(open.afterReload),
  );
  assert.deepEqual(
    summarizeSets(projectRoundActivity(open.beforeReload)),
    summarizeSets(projectRoundActivity(open.afterReload)),
  );

  const openOrderBefore = projectEventRoundOrderLoss(open.beforeReload);
  const openOrderAfter = projectEventRoundOrderLoss(open.afterReload);
  assert.deepEqual(
    openOrderBefore.map(({ round, completed }) => [round, completed]),
    [
      [1, true],
      [2, false],
    ],
  );
  assert.deepEqual(
    openOrderAfter.map(({ round, completed }) => [round, completed]),
    [
      [1, true],
      [2, false],
    ],
  );
  assert.deepEqual(
    openOrderBefore[1].events.map(({ position, type }) => [position, type]),
    [
      [5, "load"],
      [6, "use"],
      [7, "unload"],
      [8, "load"],
      [9, "use"],
    ],
  );
  assert.deepEqual(
    openOrderAfter[1].events.map(({ position, type }) => [position, type]),
    [
      [5, "load"],
      [6, "unload"],
      [7, "load"],
      [8, "use"],
      [9, "use"],
    ],
  );

  assert.throws(
    () => summarizeRoundFirstUseOriginChanges(open.beforeReload, 1, 2),
    TypeError,
  );
  assert.throws(
    () => summarizeRoundFirstUseOriginChanges(open.afterReload, 1, 2),
    TypeError,
  );

  // Appending round-end completes round 2 and restores the exact origin split.
  const completion = end(2, 10);
  const closedBefore = [...open.beforeReload, completion];
  const closedAfter = [...open.afterReload, completion];
  const closedPair = buildPair({ completed: true });

  const closedOrderBefore = projectEventRoundOrderLoss(closedBefore);
  const closedOrderAfter = projectEventRoundOrderLoss(closedAfter);
  assert.deepEqual(
    closedOrderBefore.map(({ round, completed }) => [round, completed]),
    [
      [1, true],
      [2, true],
      [3, false],
    ],
  );
  assert.deepEqual(
    closedOrderAfter.map(({ round, completed }) => [round, completed]),
    [
      [1, true],
      [2, true],
      [3, false],
    ],
  );
  assert.deepEqual(closedOrderBefore[1].events.at(-1), {
    position: 10,
    type: "round-end",
  });
  assert.deepEqual(closedOrderAfter[1].events.at(-1), {
    position: 10,
    type: "round-end",
  });

  assert.deepEqual(
    summarizeRoundFirstUseOriginChanges(closedBefore, 1, 2),
    summarizeRoundFirstUseOriginChanges(closedPair.beforeReload, 1, 2),
  );
  assert.deepEqual(
    summarizeRoundFirstUseOriginChanges(closedAfter, 1, 2),
    summarizeRoundFirstUseOriginChanges(closedPair.afterReload, 1, 2),
  );
});
