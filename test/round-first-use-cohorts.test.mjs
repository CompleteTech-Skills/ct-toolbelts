import assert from "node:assert/strict";
import test from "node:test";
import { summarizeRoundFirstUseCohorts } from "../packages/core/src/round-first-use-cohorts.ts";

function load(round, kind, id, cause = "user") {
  return {
    type: "load",
    item: { kind, id },
    cause,
    time: `2026-01-01T00:00:0${round}.000Z`,
    round,
  };
}

function use(round, kind, id) {
  return {
    type: "use",
    item: { kind, id },
    time: `2026-01-01T00:00:0${round}.000Z`,
    round,
  };
}

function unload(round, kind, id) {
  return {
    type: "unload",
    item: { kind, id },
    time: `2026-01-01T00:00:0${round}.000Z`,
    round,
  };
}

function end(round) {
  return { type: "round-end", time: `2026-01-01T00:00:0${round}.000Z`, round };
}

test("returns no cohorts for empty or load-free rounds", () => {
  assert.deepEqual(summarizeRoundFirstUseCohorts([]), []);
  assert.deepEqual(summarizeRoundFirstUseCohorts([end(1), end(2)]), []);
});

test("groups manual and automatic loads and finds uses several rounds later", () => {
  const result = summarizeRoundFirstUseCohorts([
    load(1, "skill", "alpha", "user"),
    load(1, "tool", "beta", "automatic"),
    end(1),
    end(2),
    end(3),
    use(4, "skill", "alpha"),
    end(4),
    use(5, "tool", "beta"),
  ]);
  assert.deepEqual(result, [
    {
      round: 1,
      cause: "automatic",
      loaded: 1,
      usedInLoadRound: 0,
      usedLater: 1,
      usedBeforeLoad: 0,
      unloadedWithoutUse: 0,
      awaitingUse: 0,
    },
    {
      round: 1,
      cause: "user",
      loaded: 1,
      usedInLoadRound: 0,
      usedLater: 1,
      usedBeforeLoad: 0,
      unloadedWithoutUse: 0,
      awaitingUse: 0,
    },
  ]);
});

test("separates used, unloaded-unused, and still-open lifetimes across reloads and kinds", () => {
  const history = [
    load(1, "skill", "shared"),
    load(1, "tool", "shared"),
    use(1, "skill", "shared"),
    unload(1, "tool", "shared"),
    load(2, "tool", "shared", "automatic"),
    unload(2, "tool", "shared"),
    load(3, "tool", "shared", "user"),
  ];
  const result = summarizeRoundFirstUseCohorts(history);
  assert.deepEqual(result, [
    {
      round: 1,
      cause: "user",
      loaded: 2,
      usedInLoadRound: 1,
      usedLater: 0,
      usedBeforeLoad: 0,
      unloadedWithoutUse: 1,
      awaitingUse: 0,
    },
    {
      round: 2,
      cause: "automatic",
      loaded: 1,
      usedInLoadRound: 0,
      usedLater: 0,
      usedBeforeLoad: 0,
      unloadedWithoutUse: 1,
      awaitingUse: 0,
    },
    {
      round: 3,
      cause: "user",
      loaded: 1,
      usedInLoadRound: 0,
      usedLater: 0,
      usedBeforeLoad: 0,
      unloadedWithoutUse: 0,
      awaitingUse: 1,
    },
  ]);
  for (const cohort of result) {
    assert.equal(
      cohort.loaded,
      cohort.usedInLoadRound +
        cohort.usedLater +
        cohort.usedBeforeLoad +
        cohort.unloadedWithoutUse +
        cohort.awaitingUse,
    );
  }
});

test("counts a reload after prior use separately when the log suppresses reuse", () => {
  const history = [
    load(1, "skill", "alpha"),
    use(1, "skill", "alpha"),
    unload(1, "skill", "alpha"),
    load(2, "skill", "alpha", "automatic"),
    // session-events suppresses this second use for an already-used item.
    unload(2, "skill", "alpha"),
  ];

  assert.deepEqual(summarizeRoundFirstUseCohorts(history), [
    {
      round: 1,
      cause: "user",
      loaded: 1,
      usedInLoadRound: 1,
      usedLater: 0,
      usedBeforeLoad: 0,
      unloadedWithoutUse: 0,
      awaitingUse: 0,
    },
    {
      round: 2,
      cause: "automatic",
      loaded: 1,
      usedInLoadRound: 0,
      usedLater: 0,
      usedBeforeLoad: 1,
      unloadedWithoutUse: 0,
      awaitingUse: 0,
    },
  ]);
});

test("closes an earlier lifetime when an item is loaded again before unload", () => {
  const history = [
    load(1, "skill", "alpha"),
    load(2, "skill", "alpha", "automatic"),
    use(2, "skill", "alpha"),
    unload(2, "skill", "alpha"),
  ];
  const result = summarizeRoundFirstUseCohorts(history);

  assert.equal(result[0].awaitingUse, 0);
  assert.equal(result[0].unloadedWithoutUse, 1);
  assert.equal(result[1].usedInLoadRound, 1);
});

test("replay after reopening produces the same pure result", () => {
  const history = [load(1, "skill", "alpha"), end(1), use(2, "skill", "alpha")];
  const reopenedHistory = structuredClone(history);
  assert.deepEqual(
    summarizeRoundFirstUseCohorts(reopenedHistory),
    summarizeRoundFirstUseCohorts(history),
  );
});
