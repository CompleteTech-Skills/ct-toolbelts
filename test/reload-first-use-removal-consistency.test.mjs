import test from "node:test";
import assert from "node:assert/strict";
import { summarizeReloadUseOrigin } from "../packages/core/src/event-reload-use-origin.ts";
import { summarizeUseBeforeRemoval } from "../packages/core/src/event-use-before-removal.ts";

const skill = { kind: "skill", id: "shared-id" };
const tool = { kind: "tool", id: "shared-id" };

const timeline = [
  {
    type: "load",
    item: skill,
    cause: "user",
    round: 1,
    time: "2026-12-30T10:00:00.000Z",
  },
  {
    type: "load",
    item: tool,
    cause: "user",
    round: 1,
    time: "2026-12-30T10:01:00.000Z",
  },
  { type: "use", item: tool, round: 1, time: "2026-12-30T10:02:00.000Z" },
  { type: "unload", item: skill, round: 1, time: "2026-12-30T10:03:00.000Z" },
  { type: "unload", item: tool, round: 1, time: "2026-12-30T10:04:00.000Z" },
  { type: "round-end", round: 1, time: "2026-12-30T10:05:00.000Z" },
  {
    type: "load",
    item: skill,
    cause: "automatic",
    round: 2,
    time: "2026-12-30T10:06:00.000Z",
  },
  { type: "round-end", round: 2, time: "2026-12-30T10:07:00.000Z" },
  { type: "use", item: skill, round: 3, time: "2026-12-30T10:08:00.000Z" },
  { type: "unload", item: skill, round: 3, time: "2026-12-30T10:09:00.000Z" },
  { type: "round-end", round: 3, time: "2026-12-30T10:10:00.000Z" },
  {
    type: "load",
    item: skill,
    cause: "automatic",
    round: 4,
    time: "2026-12-30T10:11:00.000Z",
  },
];

const snapshots = [
  {
    name: "after round one",
    end: 6,
    completedRounds: 1,
    currentRound: 2,
    unfinishedRound: false,
  },
  {
    name: "after round two",
    end: 8,
    completedRounds: 2,
    currentRound: 3,
    unfinishedRound: false,
  },
  {
    name: "after round three",
    end: 11,
    completedRounds: 3,
    currentRound: 4,
    unfinishedRound: false,
  },
  {
    name: "unfinished round four",
    end: 12,
    completedRounds: 3,
    currentRound: 4,
    unfinishedRound: true,
  },
];

function intervalFacts(report) {
  return report.intervals.map((entry) => ({
    item: entry.item,
    cause: entry.cause,
    loadedRound: entry.loadedRound,
    loadedTime: entry.loadedTime,
    firstUsedRound: entry.firstUsedRound,
    firstUsedTime: entry.firstUsedTime,
    priorUseRound: entry.priorUseRound,
    removedRound: entry.removedRound,
    removedTime: entry.removedTime,
    outcome: entry.outcome,
  }));
}

test("reload first-use origin agrees with the lifetime that ended at removal", async (t) => {
  for (const snapshot of snapshots) {
    await t.test(snapshot.name, () => {
      const events = timeline.slice(0, snapshot.end);
      const origin = summarizeReloadUseOrigin(events);
      const removal = summarizeUseBeforeRemoval(events);

      assert.equal(origin.completedRounds, snapshot.completedRounds);
      assert.equal(origin.currentRound, snapshot.currentRound);
      assert.equal(origin.unfinishedRound, snapshot.unfinishedRound);
      assert.equal(removal.completedRounds, snapshot.completedRounds);
      assert.equal(removal.currentRound, snapshot.currentRound);
      const priorUseOnly = removal.intervals.filter(
        (entry) =>
          entry.priorUseRound !== null && entry.firstUsedRound === null,
      ).length;
      assert.deepEqual(
        [
          origin.totals.totalLifetimes,
          origin.totals.usedTotal,
          origin.totals.completedUsed,
          origin.totals.completedUnused,
          origin.totals.openUsed,
          origin.totals.openUnused,
        ],
        [
          removal.totals.intervals,
          removal.totals.usedBeforeRemoval +
            removal.totals.stillLoadedUsed -
            priorUseOnly,
          removal.totals.usedBeforeRemoval,
          removal.totals.removedBeforeFirstUse,
          removal.totals.stillLoadedUsed - priorUseOnly,
          removal.totals.stillLoadedUnused + priorUseOnly,
        ],
      );

      assert.deepEqual(intervalFacts(removal), [
        {
          item: skill,
          cause: "user",
          loadedRound: 1,
          loadedTime: timeline[0].time,
          firstUsedRound: null,
          firstUsedTime: null,
          priorUseRound: null,
          removedRound: 1,
          removedTime: timeline[3].time,
          outcome: "removed-before-first-use",
        },
        {
          item: tool,
          cause: "user",
          loadedRound: 1,
          loadedTime: timeline[1].time,
          firstUsedRound: 1,
          firstUsedTime: timeline[2].time,
          priorUseRound: null,
          removedRound: 1,
          removedTime: timeline[4].time,
          outcome: "used-before-removal",
        },
        ...(snapshot.end >= 8
          ? [
              {
                item: skill,
                cause: "automatic",
                loadedRound: 2,
                loadedTime: timeline[6].time,
                firstUsedRound: snapshot.end >= 9 ? 3 : null,
                firstUsedTime: snapshot.end >= 9 ? timeline[8].time : null,
                priorUseRound: null,
                removedRound: snapshot.end >= 10 ? 3 : null,
                removedTime: snapshot.end >= 10 ? timeline[9].time : null,
                outcome:
                  snapshot.end >= 10
                    ? "used-before-removal"
                    : snapshot.end >= 9
                      ? "still-loaded-used"
                      : "still-loaded-unused",
              },
            ]
          : []),
        ...(snapshot.end >= 12
          ? [
              {
                item: skill,
                cause: "automatic",
                loadedRound: 4,
                loadedTime: timeline[11].time,
                firstUsedRound: null,
                firstUsedTime: null,
                priorUseRound: 3,
                removedRound: null,
                removedTime: null,
                outcome: "still-loaded-used",
              },
            ]
          : []),
      ]);

      assert.equal(origin.totals.firstUseInInitial, snapshot.end >= 3 ? 1 : 0);
      assert.equal(origin.totals.firstUseAfterUser, snapshot.end >= 9 ? 1 : 0);
      assert.equal(origin.totals.firstUseAfterAutomatic, 0);
      if (snapshot.end >= 12) {
        assert.deepEqual(origin.transitions, [
          {
            previousCause: "user",
            currentCause: "automatic",
            previousUsed: false,
            currentUsed: true,
            total: 1,
            completedUsed: 1,
            completedUnused: 0,
            openUsed: 0,
            openUnused: 0,
          },
          {
            previousCause: "automatic",
            currentCause: "automatic",
            previousUsed: true,
            currentUsed: false,
            total: 1,
            completedUsed: 0,
            completedUnused: 0,
            openUsed: 0,
            openUnused: 1,
          },
        ]);
        assert.equal(removal.intervals[3].priorUseRound, 3);
        assert.equal(removal.intervals[3].firstUsedRound, null);
      }
    });
  }
});
