import test from "node:test";
import assert from "node:assert/strict";
import { summarizeRoundFirstUseOriginChanges } from "../packages/core/src/event-round-first-use-origin-changes.ts";

const time = (second) =>
  `2026-12-30T12:00:${String(second).padStart(2, "0")}.000Z`;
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

test("compares completed first uses, origin changes, and separates unresolved histories", () => {
  const skill = { kind: "skill", id: "shared" };
  const tool = { kind: "tool", id: "shared" };
  const belt = { kind: "belt", id: "awaiting" };
  const events = [
    load(skill, "user", 1, 0),
    use(skill, 1, 1),
    load(tool, "automatic", 1, 2),
    end(1, 3),
    end(2, 4),
    unload(skill, 3, 5),
    load(skill, "automatic", 3, 6),
    use(skill, 3, 7),
    use(tool, 3, 8),
    load(belt, "user", 3, 9),
    end(3, 10),
    load({ kind: "skill", id: "open" }, "automatic", 4, 11),
    use({ kind: "skill", id: "open" }, 4, 12),
  ];

  const result = summarizeRoundFirstUseOriginChanges(events, 1, 3);
  assert.deepEqual(result.rounds, [
    {
      round: 1,
      groups: [{ cause: "user", loadedRound: 1, items: [skill] }],
    },
    {
      round: 3,
      groups: [
        { cause: "automatic", loadedRound: 1, items: [tool] },
        { cause: "automatic", loadedRound: 3, items: [skill] },
      ],
    },
  ]);
  assert.deepEqual(result.changes, {
    added: [{ item: tool, cause: "automatic", loadedRound: 1 }],
    removed: [],
    returningWithChangedCause: [
      {
        item: skill,
        previousCause: "user",
        previousLoadedRound: 1,
        currentCause: "automatic",
        currentLoadedRound: 3,
      },
    ],
  });
  assert.deepEqual(result.unresolved, [
    {
      item: belt,
      cause: "user",
      loadedRound: 3,
      reason: "awaiting-first-use",
    },
    {
      item: { kind: "skill", id: "open" },
      cause: "automatic",
      loadedRound: 4,
      reason: "unfinished-first-use",
    },
  ]);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.rounds[0].groups), true);
  assert.equal(Object.isFrozen(result.unresolved), true);
});

test("reports item membership changes independently of origin changes", () => {
  const retained = { kind: "tool", id: "retained" };
  const removed = { kind: "skill", id: "removed" };
  const added = { kind: "belt", id: "added" };
  const events = [
    load(retained, "user", 1, 0),
    use(retained, 1, 1),
    load(removed, "automatic", 1, 2),
    use(removed, 1, 3),
    end(1, 4),
    unload(retained, 2, 5),
    load(retained, "user", 2, 6),
    use(retained, 2, 7),
    load(added, "automatic", 2, 8),
    use(added, 2, 9),
    end(2, 10),
  ];

  const result = summarizeRoundFirstUseOriginChanges(events, 1, 2);
  assert.deepEqual(result.changes, {
    added: [{ item: added, cause: "automatic", loadedRound: 2 }],
    removed: [{ item: removed, cause: "automatic", loadedRound: 1 }],
    returningWithChangedCause: [],
  });
});

test("requires two distinct completed rounds from one valid history", () => {
  const history = [end(1, 0), end(2, 1)];
  assert.throws(
    () => summarizeRoundFirstUseOriginChanges(history, 1, 1),
    TypeError,
  );
  assert.throws(
    () => summarizeRoundFirstUseOriginChanges(history, 1, 3),
    TypeError,
  );
  assert.throws(
    () =>
      summarizeRoundFirstUseOriginChanges(
        [end(1, 0), use({ kind: "skill", id: "x" }, 2, 1)],
        1,
        2,
      ),
    TypeError,
  );
});
