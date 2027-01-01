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

const SHARED_ID = "synthetic-item-01";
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

function makeClock() {
  let seconds = 0;
  return () => new Date(Date.UTC(2026, 11, 30, 12, 0, seconds++));
}

function memberKey(item) {
  return `${item.kind}:${item.id}`;
}

function openingIdentity(entry, events) {
  const loadEvent = events[entry.eventPosition];
  return {
    qualifiedId: memberKey(entry.item),
    cause: entry.cause,
    loadedRound: loadEvent.round,
    loadedTime: loadEvent.time,
  };
}

function lifetimeIdentity(interval) {
  return {
    qualifiedId: interval.qualifiedId,
    cause: interval.cause,
    loadedRound: interval.loadedRound,
    loadedTime: interval.loadedTime,
  };
}

function sortByQualifiedAndRound(entries) {
  return [...entries].sort(
    (a, b) =>
      a.qualifiedId.localeCompare(b.qualifiedId) ||
      a.loadedRound - b.loadedRound ||
      a.loadedTime.localeCompare(b.loadedTime),
  );
}

function assertMembershipMatchesUseHistory(events, report, round) {
  const state = replayRoundOpeningState(events, round);
  const openingFromEvents = sortByQualifiedAndRound(
    state.opening.map((entry) => openingIdentity(entry, events)),
  );
  const closingFromEvents = sortByQualifiedAndRound(
    state.closing.map((entry) => openingIdentity(entry, events)),
  );
  const openingFromHistory = sortByQualifiedAndRound(
    report.intervals
      .filter(
        (interval) =>
          interval.loadedRound < round &&
          (interval.removedRound === null || interval.removedRound >= round),
      )
      .map(lifetimeIdentity),
  );
  const closingFromHistory = sortByQualifiedAndRound(
    report.intervals
      .filter(
        (interval) =>
          interval.loadedRound <= round &&
          (interval.removedRound === null || interval.removedRound > round),
      )
      .map(lifetimeIdentity),
  );
  assert.deepEqual(openingFromEvents, openingFromHistory);
  assert.deepEqual(closingFromEvents, closingFromHistory);
  return state;
}

async function assertLogHasNoConversationText(root, sessionId) {
  const filePath = join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
  const raw = await readFile(filePath, "utf8");
  const lines = raw
    .split(/\r?\n/)
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line));
  for (const record of lines) {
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

const scenarios = [
  {
    name: "user load before boundary then automatic reload after boundary",
    firstCause: "user",
    reloadCause: "automatic",
    otherKindCause: "automatic",
  },
  {
    name: "automatic load before boundary then user reload after boundary",
    firstCause: "automatic",
    reloadCause: "user",
    otherKindCause: "user",
  },
];

test("prior-round use across empty round and cause-switched reload", async (t) => {
  for (const scenario of scenarios) {
    await t.test(scenario.name, async (t) => {
      const root = await createTempRoot(t, "prior-round-cause-switch");
      const files = createTempEventFiles();
      const clock = makeClock();
      const sessionId = `synthetic-${scenario.firstCause}-to-${scenario.reloadCause}`;
      const primary = { kind: "skill", id: SHARED_ID };
      const otherKind = { kind: "tool", id: SHARED_ID };
      const openStore = () =>
        openSessionEvents({ root, sessionId, files, now: clock });

      const live = await openStore();
      const boundaries = [];

      const captureBoundary = async (round) => {
        const uninterruptedEvents = live.list();
        const uninterruptedReport =
          summarizeUseBeforeRemoval(uninterruptedEvents);
        const uninterruptedStates = [];
        for (let r = 1; r <= round; r += 1) {
          uninterruptedStates.push(
            assertMembershipMatchesUseHistory(
              uninterruptedEvents,
              uninterruptedReport,
              r,
            ),
          );
        }

        const reopened = await openStore();
        const reopenedEvents = reopened.list();
        const reopenedReport = summarizeUseBeforeRemoval(reopenedEvents);
        const reopenedStates = [];
        for (let r = 1; r <= round; r += 1) {
          reopenedStates.push(
            assertMembershipMatchesUseHistory(
              reopenedEvents,
              reopenedReport,
              r,
            ),
          );
        }

        assert.deepEqual(reopenedEvents, uninterruptedEvents);
        assert.deepEqual(reopenedReport, uninterruptedReport);
        assert.deepEqual(reopenedStates, uninterruptedStates);

        boundaries.push({
          round,
          events: reopenedEvents,
          report: reopenedReport,
          states: reopenedStates,
        });
      };

      // Round 1: load primary and same-named item of another kind, use primary once.
      await live.record({
        type: "load",
        item: primary,
        cause: scenario.firstCause,
      });
      await live.record({
        type: "load",
        item: otherKind,
        cause: scenario.otherKindCause,
      });
      const firstUse = await live.record({ type: "use", item: primary });
      assert.notEqual(firstUse, null);
      await live.record({ type: "round-end" });
      await captureBoundary(1);

      // Round 2: empty round preserves opening membership and prior use.
      await live.record({ type: "round-end" });
      await captureBoundary(2);

      // Round 3: remove primary immediately after the boundary and reload with switched cause.
      await live.record({ type: "unload", item: primary });
      await live.record({
        type: "load",
        item: primary,
        cause: scenario.reloadCause,
      });
      await live.record({ type: "round-end" });
      await captureBoundary(3);

      // Round 4: duplicate use is suppressed, then remove primary without another use.
      assert.equal(await live.record({ type: "use", item: primary }), null);
      await live.record({ type: "unload", item: primary });
      await live.record({ type: "round-end" });
      await captureBoundary(4);

      await assertLogHasNoConversationText(root, sessionId);

      // Adjacent round closing and opening snapshots agree across the full log.
      const finalBoundary = boundaries[boundaries.length - 1];
      for (let r = 1; r < 4; r += 1) {
        assert.deepEqual(
          finalBoundary.states[r - 1].closing,
          finalBoundary.states[r].opening,
        );
      }

      // Empty round 2 has no additions and preserves round 1 closing set.
      assert.deepEqual(finalBoundary.states[1].added, []);
      assert.deepEqual(
        finalBoundary.states[1].closing,
        finalBoundary.states[0].closing,
      );

      // Round 3 opening carries the first cause; closing reflects the reloaded cause and new event position.
      assert.deepEqual(
        finalBoundary.states[2].opening.map((entry) => ({
          qualifiedId: memberKey(entry.item),
          cause: entry.cause,
        })),
        [
          { qualifiedId: `skill:${SHARED_ID}`, cause: scenario.firstCause },
          { qualifiedId: `tool:${SHARED_ID}`, cause: scenario.otherKindCause },
        ],
      );
      assert.deepEqual(finalBoundary.states[2].added, []);
      assert.deepEqual(
        finalBoundary.states[2].closing.map((entry) => ({
          qualifiedId: memberKey(entry.item),
          cause: entry.cause,
          eventPosition: entry.eventPosition,
        })),
        [
          {
            qualifiedId: `tool:${SHARED_ID}`,
            cause: scenario.otherKindCause,
            eventPosition: 1,
          },
          {
            qualifiedId: `skill:${SHARED_ID}`,
            cause: scenario.reloadCause,
            eventPosition: 6,
          },
        ],
      );

      // Round 4 closes with only the untouched same-named item of the other kind.
      assert.deepEqual(
        finalBoundary.states[3].closing.map((entry) => ({
          qualifiedId: memberKey(entry.item),
          cause: entry.cause,
        })),
        [{ qualifiedId: `tool:${SHARED_ID}`, cause: scenario.otherKindCause }],
      );

      // Verify use history per lifetime.
      const finalReport = finalBoundary.report;
      assert.equal(finalReport.completedRounds, 4);
      assert.equal(finalReport.currentRound, 5);
      assert.equal(finalReport.intervals.length, 3);

      const primaryLifetimes = finalReport.intervals.filter(
        (entry) => entry.qualifiedId === `skill:${SHARED_ID}`,
      );
      assert.equal(primaryLifetimes.length, 2);
      assert.equal(primaryLifetimes[0].cause, scenario.firstCause);
      assert.equal(primaryLifetimes[0].loadedRound, 1);
      assert.equal(primaryLifetimes[0].firstUsedRound, 1);
      assert.equal(primaryLifetimes[0].priorUseRound, null);
      assert.equal(primaryLifetimes[0].useCount, 1);
      assert.equal(primaryLifetimes[0].removedRound, 3);
      assert.equal(primaryLifetimes[0].outcome, "used-before-removal");

      assert.equal(primaryLifetimes[1].cause, scenario.reloadCause);
      assert.equal(primaryLifetimes[1].loadedRound, 3);
      assert.equal(primaryLifetimes[1].firstUsedRound, null);
      assert.equal(primaryLifetimes[1].priorUseRound, 1);
      assert.equal(primaryLifetimes[1].useCount, 0);
      assert.equal(primaryLifetimes[1].removedRound, 4);
      assert.equal(primaryLifetimes[1].outcome, "used-before-removal");

      const otherKindLifetimes = finalReport.intervals.filter(
        (entry) => entry.qualifiedId === `tool:${SHARED_ID}`,
      );
      assert.equal(otherKindLifetimes.length, 1);
      assert.equal(otherKindLifetimes[0].cause, scenario.otherKindCause);
      assert.equal(otherKindLifetimes[0].loadedRound, 1);
      assert.equal(otherKindLifetimes[0].firstUsedRound, null);
      assert.equal(otherKindLifetimes[0].priorUseRound, null);
      assert.equal(otherKindLifetimes[0].useCount, 0);
      assert.equal(otherKindLifetimes[0].removedRound, null);
      assert.equal(otherKindLifetimes[0].outcome, "still-loaded-unused");

      assert.deepEqual(finalReport.removedBeforeFirstUse, []);
      assert.deepEqual(finalReport.stillLoadedUsed, []);
      assert.equal(finalReport.totals.usedBeforeRemoval, 2);
      assert.equal(finalReport.totals.stillLoadedUnused, 1);
      assert.equal(finalReport.totals.byCause.user.usedBeforeRemoval, 1);
      assert.equal(finalReport.totals.byCause.automatic.usedBeforeRemoval, 1);
      assert.equal(
        finalReport.totals.byCause[scenario.otherKindCause].stillLoadedUnused,
        1,
      );
      assert.equal(
        finalReport.totals.byCause[scenario.firstCause].stillLoadedUnused,
        0,
      );
      assert.equal(finalReport.totals.excludedBeltIntervals, 0);
      assert.equal(
        finalBoundary.events.filter((event) => event.type === "use").length,
        1,
      );

      // Replaying final history matches reopening each earlier boundary snapshot.
      for (const boundary of boundaries) {
        const finalSlice = finalBoundary.events.slice(
          0,
          boundary.events.length,
        );
        assert.deepEqual(
          summarizeUseBeforeRemoval(finalSlice),
          boundary.report,
        );
        for (let r = 1; r <= boundary.round; r += 1) {
          assert.deepEqual(
            replayRoundOpeningState(finalSlice, r),
            boundary.states[r - 1],
          );
        }
      }
    });
  }
});
