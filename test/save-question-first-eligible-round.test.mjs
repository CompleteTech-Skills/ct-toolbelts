import assert from "node:assert/strict";
import test from "node:test";
import { explainSaveQuestionFirstEligibleRound } from "../packages/core/src/save-question-first-eligible-round.ts";

const item = (id, kind = "skill") => ({ kind, id });
const event = (type, round, value, cause) => ({
  type,
  round,
  time: `2026-12-31T00:00:${String(round).padStart(2, "0")}.000Z`,
  ...(value ? { item: value } : {}),
  ...(cause ? { cause } : {}),
});
const load = (id, round = 1, cause = "user", kind = "skill") =>
  event("load", round, item(id, kind), cause);
const unload = (id, round = 1, kind = "skill") =>
  event("unload", round, item(id, kind));
const end = (round) => event("round-end", round);

function directReplay(events, beltItems, afterRounds) {
  const boundaries = [];
  for (let index = 0; index < events.length; index++) {
    if (events[index].type === "round-end") {
      boundaries.push(events.slice(0, index + 1));
    }
  }
  const current = boundaries.at(-1);
  if (!current) return { firstEligibleRound: null, latestRunStartRound: null };
  const currentItems = addedItemsForTest(current, beltItems);
  if (currentItems.length < 2) {
    return { firstEligibleRound: null, latestRunStartRound: null };
  }
  const eligibleRounds = boundaries.flatMap((prefix, index) => {
    const set = addedItemsForTest(prefix, beltItems);
    return index + 1 >= afterRounds && sameSet(set, currentItems)
      ? [index + 1]
      : [];
  });
  const firstEligibleRound = eligibleRounds[0] ?? null;
  let latestRunStartRound = null;
  if (eligibleRounds.at(-1) === boundaries.length) {
    latestRunStartRound = boundaries.length;
    while (
      latestRunStartRound > 1 &&
      eligibleRounds.includes(latestRunStartRound - 1)
    ) {
      latestRunStartRound--;
    }
  }
  return { firstEligibleRound, latestRunStartRound };
}

function addedItemsForTest(events, beltItems) {
  const membership = new Set(
    beltItems.map((value) => `${value.kind}\0${value.id}`),
  );
  const added = new Map();
  for (const entry of events) {
    if (entry.type === "load" && entry.cause === "user") {
      const key = `${entry.item.kind}\0${entry.item.id}`;
      if (!membership.has(key)) added.set(key, entry.item);
    } else if (entry.type === "unload") {
      added.delete(`${entry.item.kind}\0${entry.item.id}`);
    }
  }
  return [...added.values()].sort((a, b) =>
    a.kind === b.kind ? a.id.localeCompare(b.id) : a.kind.localeCompare(b.kind),
  );
}

function sameSet(a, b) {
  return (
    a.length === b.length &&
    a.every(
      (value, index) =>
        value.kind === b[index].kind && value.id === b[index].id,
    )
  );
}

test("reports first eligibility and the latest uninterrupted run after a set returns", () => {
  const events = [
    load("a", 1),
    load("b", 1),
    end(1),
    end(2),
    unload("a", 3),
    end(3),
    load("a", 4),
    end(4),
    end(5),
  ];
  const result = explainSaveQuestionFirstEligibleRound({
    events,
    beltItems: [],
  });
  assert.deepEqual(result, {
    items: [item("a"), item("b")],
    afterRounds: 2,
    completedRounds: 5,
    firstEligibleRound: 2,
    latestUninterruptedRunStartRound: 4,
  });
  assert.deepEqual(
    [result.firstEligibleRound, result.latestUninterruptedRunStartRound],
    Object.values(directReplay(events, [], 2)),
  );
});

test("matches direct prefix replay with automatic reloads, empty rounds, and fixed belt membership", () => {
  const events = [
    load("a", 1),
    load("b", 1),
    load("member", 1),
    end(1),
    unload("a", 2),
    end(2),
    load("a", 3, "automatic"),
    end(3),
    end(4),
    load("a", 5, "user"),
    end(5),
    load("member", 6, "user"),
    end(6),
  ];
  const beltItems = [item("member")];
  for (const afterRounds of [1, 2, 3, 6]) {
    const result = explainSaveQuestionFirstEligibleRound({
      events,
      beltItems,
      afterRounds,
    });
    const expected = directReplay(events, beltItems, afterRounds);
    assert.equal(result.firstEligibleRound, expected.firstEligibleRound);
    assert.equal(
      result.latestUninterruptedRunStartRound,
      expected.latestRunStartRound,
    );
  }
});

test("ignores an unfinished final round and returns null when the current set is ineligible", () => {
  const events = [load("a"), load("b"), end(1), end(2), unload("b", 3)];
  assert.deepEqual(
    explainSaveQuestionFirstEligibleRound({ events, beltItems: [] }),
    {
      items: [item("a"), item("b")],
      afterRounds: 2,
      completedRounds: 2,
      firstEligibleRound: 2,
      latestUninterruptedRunStartRound: 2,
    },
  );
  assert.equal(
    explainSaveQuestionFirstEligibleRound({
      events: [load("a"), end(1), end(2)],
      beltItems: [],
    }).firstEligibleRound,
    null,
  );
});

test("requires a positive integer threshold", () => {
  assert.throws(
    () =>
      explainSaveQuestionFirstEligibleRound({
        events: [],
        beltItems: [],
        afterRounds: 0,
      }),
    RangeError,
  );
});
