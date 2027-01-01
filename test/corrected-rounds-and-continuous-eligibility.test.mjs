import assert from "node:assert/strict";
import test from "node:test";
import { getRoundCatchupCorrections } from "../packages/core/src/round-catchup-corrections.ts";
import { explainSaveQuestionFirstEligibleRound } from "../packages/core/src/save-question-first-eligible-round.ts";

const item = (id, kind = "skill") => ({ kind, id });
const event = (type, round, value, cause) => ({
  type,
  time: `2026-12-31T00:00:${String(round).padStart(2, "0")}.000Z`,
  round,
  ...(value ? { item: value } : {}),
  ...(cause ? { cause } : {}),
});
const load = (id, round, cause = "user", kind = "skill") =>
  event("load", round, item(id, kind), cause);
const unload = (id, round, kind = "skill") =>
  event("unload", round, item(id, kind));
const use = (id, round, kind = "skill") => event("use", round, item(id, kind));
const end = (round) => event("round-end", round);
const reader = (events) => ({
  async refresh() {
    return events;
  },
});

const BELT_ITEMS = [item("member")];
const FINAL_ITEMS = [item("a"), item("b")];
const LONGER_DELAY = 3;

function prefixThroughRound(events, round) {
  const boundary = events.findIndex(
    (entry) => entry.type === "round-end" && entry.round === round,
  );
  assert.notEqual(boundary, -1, `missing round-end for round ${round}`);
  return events.slice(0, boundary + 1);
}

// Hand-written expectations for each completed round prefix (rounds 1..6).
const BASELINE_TABLE = [
  {
    round: 1,
    items: FINAL_ITEMS,
    default: {
      firstEligibleRound: null,
      latestUninterruptedRunStartRound: null,
    },
    delayed: {
      firstEligibleRound: null,
      latestUninterruptedRunStartRound: null,
    },
  },
  {
    round: 2,
    items: FINAL_ITEMS,
    default: { firstEligibleRound: 2, latestUninterruptedRunStartRound: 2 },
    delayed: {
      firstEligibleRound: null,
      latestUninterruptedRunStartRound: null,
    },
  },
  {
    round: 3,
    items: FINAL_ITEMS,
    default: { firstEligibleRound: 2, latestUninterruptedRunStartRound: 2 },
    delayed: { firstEligibleRound: 3, latestUninterruptedRunStartRound: 3 },
  },
  {
    round: 4,
    items: FINAL_ITEMS,
    default: { firstEligibleRound: 2, latestUninterruptedRunStartRound: 2 },
    delayed: { firstEligibleRound: 3, latestUninterruptedRunStartRound: 3 },
  },
  {
    round: 5,
    items: FINAL_ITEMS,
    default: { firstEligibleRound: 2, latestUninterruptedRunStartRound: 2 },
    delayed: { firstEligibleRound: 3, latestUninterruptedRunStartRound: 3 },
  },
  {
    round: 6,
    items: FINAL_ITEMS,
    default: { firstEligibleRound: 2, latestUninterruptedRunStartRound: 2 },
    delayed: { firstEligibleRound: 3, latestUninterruptedRunStartRound: 3 },
  },
];

const LEAVE_AND_RETURN_TABLE = [
  {
    round: 1,
    items: FINAL_ITEMS,
    default: {
      firstEligibleRound: null,
      latestUninterruptedRunStartRound: null,
    },
    delayed: {
      firstEligibleRound: null,
      latestUninterruptedRunStartRound: null,
    },
  },
  {
    round: 2,
    items: FINAL_ITEMS,
    default: { firstEligibleRound: 2, latestUninterruptedRunStartRound: 2 },
    delayed: {
      firstEligibleRound: null,
      latestUninterruptedRunStartRound: null,
    },
  },
  {
    round: 3,
    items: FINAL_ITEMS,
    default: { firstEligibleRound: 2, latestUninterruptedRunStartRound: 2 },
    delayed: { firstEligibleRound: 3, latestUninterruptedRunStartRound: 3 },
  },
  {
    round: 4,
    items: [item("a")],
    default: {
      firstEligibleRound: null,
      latestUninterruptedRunStartRound: null,
    },
    delayed: {
      firstEligibleRound: null,
      latestUninterruptedRunStartRound: null,
    },
  },
  {
    round: 5,
    items: FINAL_ITEMS,
    default: { firstEligibleRound: 2, latestUninterruptedRunStartRound: 5 },
    delayed: { firstEligibleRound: 3, latestUninterruptedRunStartRound: 5 },
  },
  {
    round: 6,
    items: FINAL_ITEMS,
    default: { firstEligibleRound: 2, latestUninterruptedRunStartRound: 5 },
    delayed: { firstEligibleRound: 3, latestUninterruptedRunStartRound: 5 },
  },
];

function makeBaseline() {
  return [
    load("a", 1),
    load("b", 1),
    load("member", 1),
    use("a", 1),
    use("b", 1),
    end(1),
    end(2),
    end(3),
    end(4),
    end(5),
    end(6),
  ];
}

function makeLeaveAndReturn() {
  return [
    load("a", 1),
    load("b", 1),
    load("member", 1),
    use("a", 1),
    use("b", 1),
    end(1),
    end(2),
    end(3),
    unload("b", 4),
    end(4),
    load("b", 5),
    end(5),
    end(6),
  ];
}

function makeFirstUseTimingMoved() {
  return [
    load("a", 1),
    load("b", 1),
    load("member", 1),
    use("a", 1),
    end(1),
    end(2),
    use("b", 3),
    end(3),
    end(4),
    end(5),
    end(6),
  ];
}

function checkPrefixTable(events, table) {
  for (const row of table) {
    const prefix = prefixThroughRound(events, row.round);
    const defaultResult = explainSaveQuestionFirstEligibleRound({
      events: prefix,
      beltItems: BELT_ITEMS,
    });
    assert.deepEqual(
      defaultResult,
      {
        items: row.items,
        afterRounds: 2,
        completedRounds: row.round,
        firstEligibleRound: row.default.firstEligibleRound,
        latestUninterruptedRunStartRound:
          row.default.latestUninterruptedRunStartRound,
      },
      `default timing mismatch at round ${row.round}`,
    );

    const delayedResult = explainSaveQuestionFirstEligibleRound({
      events: prefix,
      beltItems: BELT_ITEMS,
      afterRounds: LONGER_DELAY,
    });
    assert.deepEqual(
      delayedResult,
      {
        items: row.items,
        afterRounds: LONGER_DELAY,
        completedRounds: row.round,
        firstEligibleRound: row.delayed.firstEligibleRound,
        latestUninterruptedRunStartRound:
          row.delayed.latestUninterruptedRunStartRound,
      },
      `delayed timing mismatch at round ${row.round}`,
    );
  }
}

test("temporary removal and return separates first eligible round from continuous run", async () => {
  const baseline = makeBaseline();
  const corrected = makeLeaveAndReturn();
  const baselineSnapshot = structuredClone(baseline);
  const correctedSnapshot = structuredClone(corrected);

  const catchup = await getRoundCatchupCorrections({
    events: reader(corrected),
    checkpoint: baseline,
  });

  assert.equal(catchup.rebuildRequired, true);
  assert.deepEqual(catchup.added, []);
  assert.deepEqual(catchup.removed, []);
  assert.deepEqual(
    catchup.revised.map(
      ({ round, activityChanged, completionChanged, newlyCompleted }) => ({
        round,
        activityChanged,
        completionChanged,
        newlyCompleted,
      }),
    ),
    [
      {
        round: 4,
        activityChanged: true,
        completionChanged: false,
        newlyCompleted: false,
      },
      {
        round: 5,
        activityChanged: true,
        completionChanged: false,
        newlyCompleted: false,
      },
    ],
  );
  assert.deepEqual(catchup.revised[0].current.unloads, [item("b")]);
  assert.deepEqual(catchup.revised[1].current.userLoads, [item("b")]);

  checkPrefixTable(baseline, BASELINE_TABLE);
  checkPrefixTable(catchup.checkpoint, LEAVE_AND_RETURN_TABLE);

  const baselineFinal = explainSaveQuestionFirstEligibleRound({
    events: baseline,
    beltItems: BELT_ITEMS,
  });
  const correctedFinal = explainSaveQuestionFirstEligibleRound({
    events: catchup.checkpoint,
    beltItems: BELT_ITEMS,
  });
  assert.deepEqual(correctedFinal.items, baselineFinal.items);
  assert.equal(correctedFinal.completedRounds, baselineFinal.completedRounds);
  assert.equal(correctedFinal.firstEligibleRound, 2);
  assert.equal(correctedFinal.latestUninterruptedRunStartRound, 5);

  assert.deepEqual(baseline, baselineSnapshot);
  assert.deepEqual(corrected, correctedSnapshot);
});

test("first-use timing correction leaves first eligible round and continuous run unchanged", async () => {
  const baseline = makeBaseline();
  const corrected = makeFirstUseTimingMoved();

  const catchup = await getRoundCatchupCorrections({
    events: reader(corrected),
    checkpoint: baseline,
  });

  assert.equal(catchup.rebuildRequired, true);
  assert.deepEqual(catchup.added, []);
  assert.deepEqual(catchup.removed, []);
  assert.deepEqual(
    catchup.revised.map(
      ({ round, activityChanged, completionChanged, newlyCompleted }) => ({
        round,
        activityChanged,
        completionChanged,
        newlyCompleted,
      }),
    ),
    [
      {
        round: 1,
        activityChanged: true,
        completionChanged: false,
        newlyCompleted: false,
      },
      {
        round: 3,
        activityChanged: true,
        completionChanged: false,
        newlyCompleted: false,
      },
    ],
  );
  assert.deepEqual(catchup.revised[0].previous.firstUses, FINAL_ITEMS);
  assert.deepEqual(catchup.revised[0].current.firstUses, [item("a")]);
  assert.deepEqual(catchup.revised[1].previous.firstUses, []);
  assert.deepEqual(catchup.revised[1].current.firstUses, [item("b")]);

  checkPrefixTable(catchup.checkpoint, BASELINE_TABLE);

  const baselineFinal = explainSaveQuestionFirstEligibleRound({
    events: baseline,
    beltItems: BELT_ITEMS,
  });
  const correctedFinal = explainSaveQuestionFirstEligibleRound({
    events: catchup.checkpoint,
    beltItems: BELT_ITEMS,
  });
  assert.deepEqual(correctedFinal, baselineFinal);
});
