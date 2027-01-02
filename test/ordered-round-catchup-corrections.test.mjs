import test from "node:test";
import assert from "node:assert/strict";
import {
  getOrderedRoundCatchupCorrections,
  getRoundCatchupCorrections,
} from "../packages/core/src/round-catchup-corrections.ts";

const sameTime = "2026-12-31T12:00:00.000Z";
const event = (type, round, extra = {}, time = sameTime) => ({
  type,
  time,
  round,
  ...extra,
});
const load = (id, cause = "user", round = 1, kind = "skill", time = sameTime) =>
  event("load", round, { item: { kind, id }, cause }, time);
const unload = (id, round = 1, kind = "skill", time = sameTime) =>
  event("unload", round, { item: { kind, id } }, time);
const use = (id, round = 1, kind = "skill", time = sameTime) =>
  event("use", round, { item: { kind, id } }, time);
const end = (round, time = sameTime) => event("round-end", round, {}, time);

function countingReader(snapshots) {
  let calls = 0;
  return {
    get calls() {
      return calls;
    },
    async refresh() {
      const snapshot = snapshots[Math.min(calls, snapshots.length - 1)];
      calls += 1;
      return snapshot;
    },
  };
}

test("detects user and automatic load exchanging places with equal timestamps", async () => {
  const previous = [load("a", "user"), load("a", "automatic"), use("a")];
  const current = [load("a", "automatic"), load("a", "user"), use("a")];

  const legacy = await getRoundCatchupCorrections({
    events: countingReader([current]),
    checkpoint: previous,
  });
  assert.deepEqual(legacy.revised, []);
  assert.equal(legacy.rebuildRequired, true);

  const reader = countingReader([current]);
  const ordered = await getOrderedRoundCatchupCorrections({
    events: reader,
    checkpoint: previous,
  });
  assert.equal(reader.calls, 1);
  assert.equal(ordered.rebuildRequired, true);
  assert.deepEqual(ordered.added, []);
  assert.deepEqual(ordered.removed, []);
  assert.equal(ordered.revised.length, 1);
  assert.equal(ordered.revised[0].round, 1);
  assert.equal(ordered.revised[0].completionChanged, false);
  assert.equal(ordered.revised[0].newlyCompleted, false);
  assert.equal(ordered.revised[0].activityChanged, false);
  assert.equal(ordered.revised[0].orderChanged, true);
  assert.deepEqual(ordered.revised[0].orderCorrection, {
    position: 0,
    previousAction: {
      position: 0,
      type: "load",
      item: { kind: "skill", id: "a" },
      cause: "user",
    },
    currentAction: {
      position: 0,
      type: "load",
      item: { kind: "skill", id: "a" },
      cause: "automatic",
    },
  });
  assert.equal(Object.isFrozen(ordered.revised[0].orderCorrection), true);
  assert.equal(
    Object.isFrozen(ordered.revised[0].orderCorrection.previousAction),
    true,
  );
  assert.equal(
    Object.isFrozen(ordered.revised[0].orderCorrection.currentAction),
    true,
  );
});

test("reports first changed local position for repeated identities and untouched suffix", async () => {
  const previous = [
    load("same", "user", 1, "skill"),
    unload("same", 1, "skill"),
    load("same", "automatic", 1, "skill"),
    load("same", "user", 1, "tool"),
    use("same", 1, "skill"),
    use("same", 1, "tool"),
  ];
  const current = [
    load("same", "user", 1, "skill"),
    load("same", "automatic", 1, "skill"),
    unload("same", 1, "skill"),
    load("same", "user", 1, "tool"),
    use("same", 1, "skill"),
    use("same", 1, "tool"),
  ];

  const result = await getOrderedRoundCatchupCorrections({
    events: countingReader([current]),
    checkpoint: previous,
  });
  assert.equal(result.rebuildRequired, true);
  assert.equal(result.revised.length, 1);
  assert.equal(result.revised[0].activityChanged, false);
  assert.equal(result.revised[0].orderChanged, true);
  assert.deepEqual(result.revised[0].orderCorrection, {
    position: 1,
    previousAction: {
      position: 1,
      type: "unload",
      item: { kind: "skill", id: "same" },
    },
    currentAction: {
      position: 1,
      type: "load",
      item: { kind: "skill", id: "same" },
      cause: "automatic",
    },
  });
});

test("distinguishes item kind when identities match", async () => {
  const previous = [
    load("same", "user", 1, "skill"),
    load("same", "automatic", 1, "tool"),
    use("same", 1, "skill"),
  ];
  const current = [
    load("same", "automatic", 1, "tool"),
    load("same", "user", 1, "skill"),
    use("same", 1, "skill"),
  ];

  const result = await getOrderedRoundCatchupCorrections({
    events: countingReader([current]),
    checkpoint: previous,
  });
  assert.equal(result.revised.length, 1);
  assert.equal(result.revised[0].activityChanged, false);
  assert.equal(result.revised[0].orderChanged, true);
  assert.deepEqual(result.revised[0].orderCorrection, {
    position: 0,
    previousAction: {
      position: 0,
      type: "load",
      item: { kind: "skill", id: "same" },
      cause: "user",
    },
    currentAction: {
      position: 0,
      type: "load",
      item: { kind: "tool", id: "same" },
      cause: "automatic",
    },
  });
});

test("ignores global position shifts from an earlier insertion while still finding local reordering", async () => {
  const previous = [
    load("r1", "user", 1),
    end(1),
    load("r2", "user", 2),
    use("r2", 2),
    end(2),
    load("r3", "user", 3),
    load("r3", "automatic", 3),
    end(3),
    load("r4", "user", 4),
  ];
  const current = [
    load("inserted", "automatic", 1),
    load("r1", "user", 1),
    end(1),
    load("r2", "user", 2),
    use("r2", 2),
    end(2),
    load("r3", "automatic", 3),
    load("r3", "user", 3),
    end(3),
    load("r4", "user", 4),
  ];

  const result = await getOrderedRoundCatchupCorrections({
    events: countingReader([current]),
    checkpoint: previous,
  });
  assert.equal(result.rebuildRequired, true);
  assert.deepEqual(
    result.revised.map((entry) => ({
      round: entry.round,
      activityChanged: entry.activityChanged,
      orderChanged: entry.orderChanged,
    })),
    [
      { round: 1, activityChanged: true, orderChanged: false },
      { round: 3, activityChanged: false, orderChanged: true },
    ],
  );
  assert.equal(result.revised[0].orderCorrection, null);
  assert.deepEqual(result.revised[1].orderCorrection, {
    position: 0,
    previousAction: {
      position: 5,
      type: "load",
      item: { kind: "skill", id: "r3" },
      cause: "user",
    },
    currentAction: {
      position: 6,
      type: "load",
      item: { kind: "skill", id: "r3" },
      cause: "automatic",
    },
  });
});

test("handles changed completion markers with and without action reordering", async () => {
  const base = [load("a", "user"), load("a", "automatic")];

  const completedOnly = await getOrderedRoundCatchupCorrections({
    events: countingReader([[...base, end(1)]]),
    checkpoint: base,
  });
  assert.equal(completedOnly.rebuildRequired, false);
  assert.deepEqual(
    completedOnly.revised.map((entry) => ({
      round: entry.round,
      newlyCompleted: entry.newlyCompleted,
      completionChanged: entry.completionChanged,
      activityChanged: entry.activityChanged,
      orderChanged: entry.orderChanged,
      orderCorrection: entry.orderCorrection,
    })),
    [
      {
        round: 1,
        newlyCompleted: true,
        completionChanged: true,
        activityChanged: false,
        orderChanged: false,
        orderCorrection: null,
      },
    ],
  );

  const completedAndReordered = await getOrderedRoundCatchupCorrections({
    events: countingReader([
      [load("a", "automatic"), load("a", "user"), end(1)],
    ]),
    checkpoint: base,
  });
  assert.equal(completedAndReordered.rebuildRequired, true);
  assert.equal(completedAndReordered.revised.length, 1);
  assert.equal(completedAndReordered.revised[0].newlyCompleted, true);
  assert.equal(completedAndReordered.revised[0].completionChanged, true);
  assert.equal(completedAndReordered.revised[0].activityChanged, false);
  assert.equal(completedAndReordered.revised[0].orderChanged, true);
  assert.equal(completedAndReordered.revised[0].orderCorrection.position, 0);

  const reopened = await getOrderedRoundCatchupCorrections({
    events: countingReader([base]),
    checkpoint: [...base, end(1)],
  });
  assert.equal(reopened.rebuildRequired, true);
  assert.deepEqual(
    reopened.removed.map(({ round }) => round),
    [2],
  );
  assert.deepEqual(
    reopened.revised.map((entry) => ({
      round: entry.round,
      newlyCompleted: entry.newlyCompleted,
      completionChanged: entry.completionChanged,
      activityChanged: entry.activityChanged,
      orderChanged: entry.orderChanged,
    })),
    [
      {
        round: 1,
        newlyCompleted: false,
        completionChanged: true,
        activityChanged: false,
        orderChanged: false,
      },
    ],
  );
});

test("distinguishes ordinary membership changes from pure reordering", async () => {
  const replacedCause = await getOrderedRoundCatchupCorrections({
    events: countingReader([[load("a", "automatic"), use("a")]]),
    checkpoint: [load("a", "user"), use("a")],
  });
  assert.equal(replacedCause.revised.length, 1);
  assert.equal(replacedCause.revised[0].activityChanged, true);
  assert.equal(replacedCause.revised[0].orderChanged, false);
  assert.equal(replacedCause.revised[0].orderCorrection, null);

  const appended = await getOrderedRoundCatchupCorrections({
    events: countingReader([[load("a", "user"), use("a")]]),
    checkpoint: [load("a", "user")],
  });
  assert.equal(appended.rebuildRequired, false);
  assert.equal(appended.revised.length, 1);
  assert.equal(appended.revised[0].activityChanged, true);
  assert.equal(appended.revised[0].orderChanged, false);
  assert.equal(appended.revised[0].orderCorrection, null);

  const membershipAndOrder = await getOrderedRoundCatchupCorrections({
    events: countingReader([
      [load("b", "automatic"), load("a", "user"), load("c", "user")],
    ]),
    checkpoint: [load("a", "user"), load("b", "automatic")],
  });
  assert.equal(membershipAndOrder.revised.length, 1);
  assert.equal(membershipAndOrder.revised[0].activityChanged, true);
  assert.equal(membershipAndOrder.revised[0].orderChanged, false);
  assert.equal(membershipAndOrder.revised[0].orderCorrection, null);
});

test("preserves rebuild semantics for identical order and unchanged refreshes", async () => {
  const checkpoint = [load("a", "user"), use("a"), end(1)];
  const rewrittenTime = [
    load("a", "user", 1, "skill", "2027-01-01T00:00:00.000Z"),
    use("a", 1, "skill", "2027-01-01T00:00:00.000Z"),
    end(1, "2027-01-01T00:00:00.000Z"),
  ];
  const rewritten = await getOrderedRoundCatchupCorrections({
    events: countingReader([rewrittenTime]),
    checkpoint,
  });
  assert.equal(rewritten.rebuildRequired, true);
  assert.deepEqual(rewritten.revised, []);

  const unchanged = await getOrderedRoundCatchupCorrections({
    events: countingReader([checkpoint]),
    checkpoint,
  });
  assert.equal(unchanged.rebuildRequired, false);
  assert.deepEqual(unchanged.added, []);
  assert.deepEqual(unchanged.removed, []);
  assert.deepEqual(unchanged.revised, []);
});

test("uses a single reader snapshot and keeps the legacy API shape compatible", async () => {
  const previous = [load("a", "user"), load("a", "automatic")];
  const firstSnapshot = [load("a", "automatic"), load("a", "user")];
  const secondSnapshot = [load("other", "user")];
  const reader = countingReader([firstSnapshot, secondSnapshot]);

  const ordered = await getOrderedRoundCatchupCorrections({
    events: reader,
    checkpoint: previous,
  });
  assert.equal(reader.calls, 1);
  assert.deepEqual(ordered.checkpoint, firstSnapshot);
  assert.equal(ordered.revised.length, 1);
  assert.equal(ordered.revised[0].orderChanged, true);

  const legacy = await getRoundCatchupCorrections({
    events: countingReader([firstSnapshot]),
    checkpoint: previous,
  });
  assert.deepEqual(Object.keys(legacy).sort(), [
    "added",
    "checkpoint",
    "current",
    "rebuildRequired",
    "removed",
    "revised",
  ]);
  const legacyWithRevision = await getRoundCatchupCorrections({
    events: countingReader([[load("a", "automatic"), load("a", "automatic")]]),
    checkpoint: previous,
  });
  assert.deepEqual(Object.keys(legacyWithRevision.revised[0]).sort(), [
    "activityChanged",
    "completionChanged",
    "current",
    "newlyCompleted",
    "previous",
    "round",
  ]);
});
