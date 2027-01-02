import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  appendFile,
  mkdir,
  mkdtemp,
  open,
  readFile,
  realpath,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { replayRoundOpeningState } from "../packages/core/src/event-round-opening-state.ts";
import { summarizeUseBeforeRemoval } from "../packages/core/src/event-use-before-removal.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const SHARED_ID = "shared-item";
const TIED_TIME = "2026-12-30T12:00:00.000Z";
const SKILL = Object.freeze({ kind: "skill", id: SHARED_ID });
const TOOL = Object.freeze({ kind: "tool", id: SHARED_ID });
const BELT = Object.freeze({ kind: "belt", id: SHARED_ID });

const ALLOWED_EVENT_KEYS = new Set(["type", "item", "cause", "time", "round"]);
const ALLOWED_ITEM_KEYS = new Set(["kind", "id"]);

function createTempEventFiles() {
  const locks = new Map();
  return {
    async mkdir(path) {
      await mkdir(path, { recursive: true });
    },
    async read(path) {
      try {
        return await readFile(path, "utf8");
      } catch (error) {
        if (error?.code === "ENOENT") return null;
        throw error;
      }
    },
    async append(path, text) {
      await appendFile(path, text, "utf8");
    },
    async truncate(path, byteLength) {
      const handle = await open(path, "r+");
      try {
        await handle.truncate(byteLength);
      } finally {
        await handle.close();
      }
    },
    async withLock(path, action) {
      const previous = locks.get(path) ?? Promise.resolve();
      let release;
      const current = new Promise((resolve) => {
        release = resolve;
      });
      locks.set(path, current);
      await previous;
      try {
        return await action();
      } finally {
        if (locks.get(path) === current) locks.delete(path);
        release();
      }
    },
  };
}

async function createTempRoot(t, label) {
  const root = await realpath(await mkdtemp(join(tmpdir(), `${label}-`)));
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

function eventLogPath(root, sessionId) {
  return join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
}

function qualify(item) {
  return `${item.kind}:${item.id}`;
}

function openingEntryIdentity(entry, events) {
  const loadEvent = events[entry.eventPosition];
  return {
    qualifiedId: qualify(entry.item),
    cause: entry.cause,
    loadedRound: loadEvent.round,
    loadedTime: loadEvent.time,
  };
}

function intervalIdentity(interval) {
  return {
    qualifiedId: interval.qualifiedId,
    cause: interval.cause,
    loadedRound: interval.loadedRound,
    loadedTime: interval.loadedTime,
  };
}

function sortByIdentity(entries) {
  return [...entries].sort(
    (a, b) =>
      a.qualifiedId.localeCompare(b.qualifiedId) ||
      a.loadedRound - b.loadedRound ||
      a.loadedTime.localeCompare(b.loadedTime),
  );
}

function assertBoundaryAgreement(events, report, round, expectedBelts) {
  const state = replayRoundOpeningState(events, round);

  const openingIndividual = state.opening.filter(
    (entry) => entry.item.kind !== "belt",
  );
  const closingIndividual = state.closing.filter(
    (entry) => entry.item.kind !== "belt",
  );
  const openingBelts = state.opening.filter(
    (entry) => entry.item.kind === "belt",
  );
  const closingBelts = state.closing.filter(
    (entry) => entry.item.kind === "belt",
  );

  assert.deepEqual(
    sortByIdentity(
      openingIndividual.map((entry) => openingEntryIdentity(entry, events)),
    ),
    sortByIdentity(
      report.intervals
        .filter(
          (interval) =>
            interval.loadedRound < round &&
            (interval.removedRound === null || interval.removedRound >= round),
        )
        .map(intervalIdentity),
    ),
  );

  assert.deepEqual(
    sortByIdentity(
      closingIndividual.map((entry) => openingEntryIdentity(entry, events)),
    ),
    sortByIdentity(
      report.intervals
        .filter(
          (interval) =>
            interval.loadedRound <= round &&
            (interval.removedRound === null || interval.removedRound > round),
        )
        .map(intervalIdentity),
    ),
  );

  // Belts participate in replayRoundOpeningState membership while remaining
  // excluded from summarizeUseBeforeRemoval individual intervals.
  assert.deepEqual(
    openingBelts.map((entry) => entry.eventPosition),
    expectedBelts.openingPositions,
  );
  assert.deepEqual(
    closingBelts.map((entry) => entry.eventPosition),
    expectedBelts.closingPositions,
  );
  assert.equal(
    report.intervals.some((interval) => interval.item.kind === "belt"),
    false,
  );

  return state;
}

async function assertLogContainsNoConversationText(root, sessionId, expected) {
  const raw = await readFile(eventLogPath(root, sessionId), "utf8");
  const lines = raw.split(/\r?\n/).filter((line) => line.length > 0);
  const records = lines.map((line) => JSON.parse(line));

  assert.deepEqual(records, expected);

  for (const record of records) {
    assert.equal(record.time, TIED_TIME);
    for (const key of Object.keys(record)) {
      assert.equal(ALLOWED_EVENT_KEYS.has(key), true);
    }
    if ("item" in record) {
      for (const key of Object.keys(record.item)) {
        assert.equal(ALLOWED_ITEM_KEYS.has(key), true);
      }
      assert.equal(record.item.id, SHARED_ID);
    }
  }
}

test("reopened event log keeps round opening membership and first-use lifetimes aligned across tied timestamps", async (t) => {
  const root = await createTempRoot(t, "round-opening-use-intervals");
  const files = createTempEventFiles();
  const sessionId = "synthetic-tied-timestamp-session";
  const tiedClock = () => new Date(TIED_TIME);
  const openStore = () =>
    openSessionEvents({ root, sessionId, files, now: tiedClock });

  const live = await openStore();

  const reopenAndVerify = async (round, expectedBeltsByRound) => {
    const liveEvents = live.list();
    const liveReport = summarizeUseBeforeRemoval(liveEvents);
    const reopened = await openStore();
    const reopenedEvents = reopened.list();
    const reopenedReport = summarizeUseBeforeRemoval(reopenedEvents);

    assert.deepEqual(reopenedEvents, liveEvents);
    assert.deepEqual(reopenedReport, liveReport);

    const states = [];
    for (let r = 1; r <= round; r += 1) {
      const liveState = replayRoundOpeningState(liveEvents, r);
      const reopenedState = assertBoundaryAgreement(
        reopenedEvents,
        reopenedReport,
        r,
        expectedBeltsByRound[r],
      );
      assert.deepEqual(reopenedState, liveState);
      states.push(reopenedState);
    }

    return { events: reopenedEvents, report: reopenedReport, states };
  };

  // Round 1: explicit loads for skill, tool, and belt sharing one id, repeated
  // loads before removal, and use of skill and belt just before round end.
  await live.record({ type: "load", item: SKILL, cause: "user" }); // pos 0
  await live.record({ type: "load", item: TOOL, cause: "user" }); // pos 1
  await live.record({ type: "load", item: BELT, cause: "user" }); // pos 2
  await live.record({ type: "load", item: SKILL, cause: "automatic" }); // pos 3 (repeated)
  await live.record({ type: "load", item: BELT, cause: "automatic" }); // pos 4 (repeated)
  await live.record({ type: "load", item: TOOL, cause: "user" }); // pos 5 (repeated)
  await live.record({ type: "use", item: SKILL }); // pos 6
  await live.record({ type: "use", item: BELT }); // pos 7
  await live.record({ type: "round-end" }); // pos 8

  const expectedBelts = {
    1: { openingPositions: [], closingPositions: [2] },
  };
  const b1 = await reopenAndVerify(1, expectedBelts);
  assert.equal(b1.report.completedRounds, 1);
  assert.equal(b1.report.currentRound, 2);
  assert.equal(b1.report.totals.excludedBeltIntervals, 1);
  assert.equal(b1.states[0].completed, true);
  assert.deepEqual(
    b1.states[0].added.map((entry) => ({
      item: qualify(entry.item),
      cause: entry.cause,
      eventPosition: entry.eventPosition,
    })),
    [
      { item: "skill:shared-item", cause: "user", eventPosition: 0 },
      { item: "tool:shared-item", cause: "user", eventPosition: 1 },
      { item: "belt:shared-item", cause: "user", eventPosition: 2 },
    ],
  );
  assert.deepEqual(b1.report.intervals, [
    {
      item: SKILL,
      qualifiedId: "skill:shared-item",
      cause: "user",
      loadedRound: 1,
      loadedTime: TIED_TIME,
      firstUsedRound: 1,
      firstUsedTime: TIED_TIME,
      priorUseRound: null,
      useCount: 1,
      removedRound: null,
      removedTime: null,
      repeatedLoads: 1,
      outcome: "still-loaded-used",
    },
    {
      item: TOOL,
      qualifiedId: "tool:shared-item",
      cause: "user",
      loadedRound: 1,
      loadedTime: TIED_TIME,
      firstUsedRound: null,
      firstUsedTime: null,
      priorUseRound: null,
      useCount: 0,
      removedRound: null,
      removedTime: null,
      repeatedLoads: 1,
      outcome: "still-loaded-unused",
    },
  ]);

  // Round 2: immediate removal after round 1 ends (tied timestamp makes line
  // order decisive), automatic reload of skill with a repeated user load, and
  // explicit reload of belt. Duplicate use of skill is not persisted.
  await live.record({ type: "unload", item: SKILL }); // pos 9
  await live.record({ type: "unload", item: BELT }); // pos 10
  await live.record({ type: "load", item: SKILL, cause: "automatic" }); // pos 11
  await live.record({ type: "load", item: SKILL, cause: "user" }); // pos 12 (repeated)
  await live.record({ type: "load", item: BELT, cause: "user" }); // pos 13
  const duplicateSkillUse = await live.record({ type: "use", item: SKILL });
  assert.equal(duplicateSkillUse, null);
  await live.record({ type: "round-end" }); // pos 14

  expectedBelts[2] = { openingPositions: [2], closingPositions: [13] };
  const b2 = await reopenAndVerify(2, expectedBelts);
  assert.equal(b2.report.completedRounds, 2);
  assert.equal(b2.report.currentRound, 3);
  assert.equal(b2.report.totals.excludedBeltIntervals, 2);
  assert.equal(b2.states[1].completed, true);
  // Items already active at round 2 opening do not appear in added even after
  // unload + reload within round 2.
  assert.deepEqual(b2.states[1].added, []);
  assert.deepEqual(
    b2.states[1].closing.map((entry) => ({
      item: qualify(entry.item),
      cause: entry.cause,
      eventPosition: entry.eventPosition,
    })),
    [
      { item: "tool:shared-item", cause: "user", eventPosition: 1 },
      { item: "skill:shared-item", cause: "automatic", eventPosition: 11 },
      { item: "belt:shared-item", cause: "user", eventPosition: 13 },
    ],
  );
  assert.deepEqual(
    b2.report.intervals.filter((entry) => entry.item.kind === "skill"),
    [
      {
        item: SKILL,
        qualifiedId: "skill:shared-item",
        cause: "user",
        loadedRound: 1,
        loadedTime: TIED_TIME,
        firstUsedRound: 1,
        firstUsedTime: TIED_TIME,
        priorUseRound: null,
        useCount: 1,
        removedRound: 2,
        removedTime: TIED_TIME,
        repeatedLoads: 1,
        outcome: "used-before-removal",
      },
      {
        item: SKILL,
        qualifiedId: "skill:shared-item",
        cause: "automatic",
        loadedRound: 2,
        loadedTime: TIED_TIME,
        firstUsedRound: null,
        firstUsedTime: null,
        priorUseRound: 1,
        useCount: 0,
        removedRound: null,
        removedTime: null,
        repeatedLoads: 1,
        outcome: "still-loaded-used",
      },
    ],
  );

  // Round 3: empty completed round preserves opening and closing membership.
  await live.record({ type: "round-end" }); // pos 15

  expectedBelts[3] = { openingPositions: [13], closingPositions: [13] };
  const b3 = await reopenAndVerify(3, expectedBelts);
  assert.equal(b3.report.completedRounds, 3);
  assert.equal(b3.report.currentRound, 4);
  assert.equal(b3.states[2].completed, true);
  assert.deepEqual(b3.states[2].added, []);
  assert.deepEqual(b3.states[2].opening, b3.states[2].closing);
  assert.deepEqual(b3.states[2].opening, b2.states[1].closing);

  // Round 4: remove unused tool and explicitly reload it before round end.
  await live.record({ type: "unload", item: TOOL }); // pos 16
  await live.record({ type: "load", item: TOOL, cause: "user" }); // pos 17
  await live.record({ type: "round-end" }); // pos 18

  expectedBelts[4] = { openingPositions: [13], closingPositions: [13] };
  const b4 = await reopenAndVerify(4, expectedBelts);
  assert.equal(b4.report.completedRounds, 4);
  assert.equal(b4.report.currentRound, 5);
  assert.equal(b4.states[3].completed, true);
  assert.deepEqual(b4.states[3].added, []);
  assert.deepEqual(
    b4.report.intervals.filter((entry) => entry.item.kind === "tool"),
    [
      {
        item: TOOL,
        qualifiedId: "tool:shared-item",
        cause: "user",
        loadedRound: 1,
        loadedTime: TIED_TIME,
        firstUsedRound: null,
        firstUsedTime: null,
        priorUseRound: null,
        useCount: 0,
        removedRound: 4,
        removedTime: TIED_TIME,
        repeatedLoads: 1,
        outcome: "removed-before-first-use",
      },
      {
        item: TOOL,
        qualifiedId: "tool:shared-item",
        cause: "user",
        loadedRound: 4,
        loadedTime: TIED_TIME,
        firstUsedRound: null,
        firstUsedTime: null,
        priorUseRound: null,
        useCount: 0,
        removedRound: null,
        removedTime: null,
        repeatedLoads: 0,
        outcome: "still-loaded-unused",
      },
    ],
  );

  // Round 5: unfinished tail with first use of reloaded tool and belt removal.
  await live.record({ type: "use", item: TOOL }); // pos 19
  await live.record({ type: "unload", item: BELT }); // pos 20

  expectedBelts[5] = { openingPositions: [13], closingPositions: [] };
  const b5 = await reopenAndVerify(5, expectedBelts);
  assert.equal(b5.report.completedRounds, 4);
  assert.equal(b5.report.currentRound, 5);
  assert.equal(b5.states[4].completed, false);
  assert.deepEqual(b5.states[4].added, []);
  assert.deepEqual(
    b5.states[4].opening.map((entry) => ({
      item: qualify(entry.item),
      cause: entry.cause,
      eventPosition: entry.eventPosition,
    })),
    [
      { item: "skill:shared-item", cause: "automatic", eventPosition: 11 },
      { item: "belt:shared-item", cause: "user", eventPosition: 13 },
      { item: "tool:shared-item", cause: "user", eventPosition: 17 },
    ],
  );
  assert.deepEqual(
    b5.states[4].closing.map((entry) => ({
      item: qualify(entry.item),
      cause: entry.cause,
      eventPosition: entry.eventPosition,
    })),
    [
      { item: "skill:shared-item", cause: "automatic", eventPosition: 11 },
      { item: "tool:shared-item", cause: "user", eventPosition: 17 },
    ],
  );
  assert.deepEqual(b5.report.totals, {
    intervals: 4,
    removedBeforeFirstUse: 1,
    usedBeforeRemoval: 1,
    stillLoadedUnused: 0,
    stillLoadedUsed: 2,
    excludedBeltIntervals: 2,
    byCause: {
      user: {
        removedBeforeFirstUse: 1,
        usedBeforeRemoval: 1,
        stillLoadedUnused: 0,
        stillLoadedUsed: 1,
      },
      automatic: {
        removedBeforeFirstUse: 0,
        usedBeforeRemoval: 0,
        stillLoadedUnused: 0,
        stillLoadedUsed: 1,
      },
    },
  });

  // First use stays attached to the original skill lifetime and to the second
  // tool lifetime, never leaking across kinds or onto another interval.
  const [skillFirst, skillSecond, toolFirst, toolSecond] = [
    b5.report.intervals[0],
    b5.report.intervals[2],
    b5.report.intervals[1],
    b5.report.intervals[3],
  ];
  assert.equal(skillFirst.firstUsedRound, 1);
  assert.equal(skillFirst.priorUseRound, null);
  assert.equal(skillSecond.firstUsedRound, null);
  assert.equal(skillSecond.priorUseRound, 1);
  assert.equal(toolFirst.firstUsedRound, null);
  assert.equal(toolFirst.priorUseRound, null);
  assert.equal(toolSecond.firstUsedRound, 5);
  assert.equal(toolSecond.priorUseRound, null);

  assert.equal(b5.events.length, 21);
  await assertLogContainsNoConversationText(root, sessionId, b5.events);
});
