import test from "node:test";
import assert from "node:assert/strict";
import { getRoundCatchupCorrections } from "../packages/core/src/round-catchup-corrections.ts";

const event = (type, round, extra = {}) => ({
  type,
  time: `2026-12-31T00:00:${String(round).padStart(2, "0")}.000Z`,
  round,
  ...extra,
});
const load = (id, cause = "user", round = 1) =>
  event("load", round, { item: { kind: "skill", id }, cause });
const use = (id, round = 1) =>
  event("use", round, { item: { kind: "skill", id } });
const end = (round) => event("round-end", round);
const reader = (events) => ({
  async refresh() {
    return events;
  },
});

test("reports an automatic load replacing a user load in a rebuilt round", async () => {
  const previous = [load("a", "user"), use("a")];
  const current = [load("a", "automatic"), use("a")];
  const result = await getRoundCatchupCorrections({
    events: reader(current),
    checkpoint: previous,
  });
  assert.deepEqual(result.added, []);
  assert.deepEqual(result.removed, []);
  assert.deepEqual(
    result.revised.map(({ round, activityChanged, completionChanged }) => ({
      round,
      activityChanged,
      completionChanged,
    })),
    [{ round: 1, activityChanged: true, completionChanged: false }],
  );
  assert.equal(result.rebuildRequired, true);
});

test("distinguishes a newly finished open round", async () => {
  const result = await getRoundCatchupCorrections({
    events: reader([load("a"), end(1)]),
    checkpoint: [load("a")],
  });
  assert.deepEqual(
    result.revised.map(({ round, newlyCompleted, activityChanged }) => ({
      round,
      newlyCompleted,
      activityChanged,
    })),
    [{ round: 1, newlyCompleted: true, activityChanged: false }],
  );
  assert.deepEqual(
    result.added.map(({ round }) => round),
    [2],
  );
});

test("reports truncation across two completed rounds", async () => {
  const previous = [load("a"), end(1), load("b", "user", 2), end(2)];
  const current = [load("a"), end(1)];
  const result = await getRoundCatchupCorrections({
    events: reader(current),
    checkpoint: previous,
  });
  assert.deepEqual(
    result.removed.map(({ round }) => round),
    [3],
  );
  assert.deepEqual(
    result.revised.map(({ round, completionChanged, activityChanged }) => ({
      round,
      completionChanged,
      activityChanged,
    })),
    [{ round: 2, completionChanged: true, activityChanged: true }],
  );
});

test("reports first use moving into the next round", async () => {
  const checkpoint = [load("a")];
  const result = await getRoundCatchupCorrections({
    events: reader([
      ...checkpoint,
      end(1),
      load("b", "automatic", 2),
      use("b", 2),
    ]),
    checkpoint,
  });
  assert.deepEqual(
    result.added.map(({ round }) => round),
    [2],
  );
  assert.equal(result.rebuildRequired, false);
  assert.deepEqual(
    result.revised.map(({ round, newlyCompleted }) => ({
      round,
      newlyCompleted,
    })),
    [{ round: 1, newlyCompleted: true }],
  );
  assert.deepEqual(result.current.find(({ round }) => round === 2).firstUses, [
    { kind: "skill", id: "b" },
  ]);
});

test("reports a first use when an existing open round advances", async () => {
  const checkpoint = [load("a")];
  const result = await getRoundCatchupCorrections({
    events: reader([load("a"), use("a")]),
    checkpoint,
  });
  assert.deepEqual(
    result.revised.map(({ round, activityChanged }) => ({
      round,
      activityChanged,
    })),
    [{ round: 1, activityChanged: true }],
  );
});

test("repeated unchanged refreshes have no corrections", async () => {
  const checkpoint = [load("a"), use("a")];
  const result = await getRoundCatchupCorrections({
    events: reader(checkpoint),
    checkpoint,
  });
  assert.deepEqual(result.added, []);
  assert.deepEqual(result.removed, []);
  assert.deepEqual(result.revised, []);
  assert.equal(result.rebuildRequired, false);
});

test("retains rebuildRequired when rewritten events project identically", async () => {
  const checkpoint = [event("round-end", 1)];
  const result = await getRoundCatchupCorrections({
    events: reader([{ ...checkpoint[0], time: "2026-12-31T01:00:00.000Z" }]),
    checkpoint,
  });
  assert.equal(result.rebuildRequired, true);
  assert.deepEqual(result.revised, []);
});
