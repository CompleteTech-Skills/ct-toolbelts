import test from "node:test";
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
import { summarizeEventRoundCauseUseLag } from "../packages/core/src/event-round-cause-use-lag.ts";
import { summarizeUnusedLoadHistory } from "../packages/core/src/event-unused-load-history.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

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

function sessionFilePath(root, sessionId) {
  return join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
}

function assertMetadataOnlyEvents(events) {
  for (const event of events) {
    const expectedKeys =
      event.type === "load"
        ? ["cause", "item", "round", "time", "type"]
        : event.type === "round-end"
          ? ["round", "time", "type"]
          : ["item", "round", "time", "type"];
    assert.deepEqual(Object.keys(event).sort(), expectedKeys);
    if ("item" in event) {
      assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
    }
    const serialized = JSON.stringify(event);
    assert.equal(serialized.includes("conversation"), false);
    assert.equal(serialized.includes("prompt"), false);
    assert.equal(serialized.includes("message"), false);
  }
}

function expectedLagState(outcome) {
  if (outcome === "used" || outcome === "open-used") return "used";
  if (outcome === "unloaded-unused") return "unloaded-unused";
  return "awaiting-first-use";
}

function assertReconciled(lag, history, expectedTimeline) {
  assert.equal(lag.originComparison.matches, true);
  assert.equal(lag.originComparison.matrixMatches, true);

  assert.equal(lag.completedRounds, history.completedRounds);
  assert.equal(lag.currentRound, history.currentRound);
  assert.equal(lag.unfinishedRound, history.unfinishedRound);

  assert.equal(lag.completedRounds, expectedTimeline.completedRounds);
  assert.equal(lag.currentRound, expectedTimeline.currentRound);
  assert.equal(lag.unfinishedRound, expectedTimeline.unfinishedRound);

  assert.equal(lag.occurrences.length, history.lifetimes.length);
  assert.equal(lag.occurrences.length, expectedTimeline.occurrences.length);

  const occurrenceCountByItem = new Map();
  let userLatencySum = 0;
  let autoLatencySum = 0;

  for (let index = 0; index < history.lifetimes.length; index++) {
    const lagEntry = lag.occurrences[index];
    const lifetime = history.lifetimes[index];
    const expected = expectedTimeline.occurrences[index];
    const key = `${lifetime.item.kind}\0${lifetime.item.id}`;
    const occurrenceNumber = (occurrenceCountByItem.get(key) ?? 0) + 1;
    occurrenceCountByItem.set(key, occurrenceNumber);

    const expectedLatency =
      lifetime.usedRound === null
        ? null
        : lifetime.usedRound - lifetime.loadedRound;

    assert.deepEqual(lagEntry, {
      occurrence: occurrenceNumber,
      item: lifetime.item,
      cause: lifetime.cause,
      isReload: occurrenceNumber > 1,
      loadedRound: lifetime.loadedRound,
      firstUseRound: lifetime.usedRound,
      completedRoundsToFirstUse: expectedLatency,
      state: expectedLagState(lifetime.outcome),
    });

    assert.deepEqual(
      {
        item: lagEntry.item,
        occurrence: lagEntry.occurrence,
        cause: lagEntry.cause,
        isReload: lagEntry.isReload,
        loadedRound: lagEntry.loadedRound,
        firstUseRound: lagEntry.firstUseRound,
        completedRoundsToFirstUse: lagEntry.completedRoundsToFirstUse,
        state: lagEntry.state,
        unloadedRound: lifetime.unloadedRound,
        priorUseRound: lifetime.priorUseRound,
        outcome: lifetime.outcome,
      },
      expected,
    );

    if (expectedLatency !== null) {
      if (lagEntry.cause === "user") userLatencySum += expectedLatency;
      else autoLatencySum += expectedLatency;
    }
  }

  const totalUnloadedUnused =
    lag.byCause.user.unloadedUnused + lag.byCause.automatic.unloadedUnused;
  const totalPending = lag.byCause.user.pending + lag.byCause.automatic.pending;

  assert.equal(totalUnloadedUnused, history.unusedUnloaded.length);
  assert.equal(totalPending, history.openUnused.length);
  assert.equal(lag.byCause.user.totalCompletedRoundsToFirstUse, userLatencySum);
  assert.equal(
    lag.byCause.automatic.totalCompletedRoundsToFirstUse,
    autoLatencySum,
  );
  assert.deepEqual(lag.byCause, expectedTimeline.byCause);
}

test("event-round-cause-use-lag reconciles with unused load history across quiet rounds and two automatic reloads", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "round-lag-after-idle-reloads-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const files = createTempEventFiles();
  const sessionId = "synthetic-round-lag-idle-reloads";
  let tick = 0;
  const now = () => new Date(Date.UTC(2026, 11, 30, 12, 0, tick++));
  const reopen = () => openSessionEvents({ root, sessionId, files, now });

  const primary = { kind: "skill", id: "shared-item" };
  const namesake = { kind: "tool", id: "shared-item" };

  let session = await reopen();

  // Check helper that verifies live state, reopened state, and raw disk JSONL agree.
  async function verifyCheckpoint(expectedTimeline) {
    const liveEvents = session.list();
    assertMetadataOnlyEvents(liveEvents);
    const liveLag = summarizeEventRoundCauseUseLag(liveEvents);
    const liveHistory = summarizeUnusedLoadHistory(liveEvents);
    assertReconciled(liveLag, liveHistory, expectedTimeline);

    const reopened = await reopen();
    const reopenedEvents = reopened.list();
    assertMetadataOnlyEvents(reopenedEvents);
    const reopenedLag = summarizeEventRoundCauseUseLag(reopenedEvents);
    const reopenedHistory = summarizeUnusedLoadHistory(reopenedEvents);
    assert.deepEqual(reopenedLag, liveLag);
    assert.deepEqual(reopenedHistory, liveHistory);
    assertReconciled(reopenedLag, reopenedHistory, expectedTimeline);

    const raw = await readFile(sessionFilePath(root, sessionId), "utf8");
    const diskEvents = raw
      .split(/\r?\n/u)
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line));
    assertMetadataOnlyEvents(diskEvents);
    assert.deepEqual(summarizeEventRoundCauseUseLag(diskEvents), liveLag);
    assert.deepEqual(summarizeUnusedLoadHistory(diskEvents), liveHistory);

    session = reopened;
    return { liveLag, liveHistory };
  }

  // Round 1: primary lifetime 1 (initial user load), unloaded unused before round end.
  await session.record({ type: "load", item: primary, cause: "user" });
  await session.record({ type: "unload", item: primary });
  await session.record({ type: "round-end" });

  await verifyCheckpoint({
    completedRounds: 1,
    currentRound: 2,
    unfinishedRound: false,
    occurrences: [
      {
        item: primary,
        occurrence: 1,
        cause: "user",
        isReload: false,
        loadedRound: 1,
        firstUseRound: null,
        completedRoundsToFirstUse: null,
        state: "unloaded-unused",
        unloadedRound: 1,
        priorUseRound: null,
        outcome: "unloaded-unused",
      },
    ],
    byCause: {
      user: {
        totalLoads: 1,
        initialLoads: 1,
        reloadLoads: 0,
        usedTotal: 0,
        usedInitial: 0,
        usedReloads: 0,
        unloadedUnused: 1,
        pending: 0,
        totalCompletedRoundsToFirstUse: 0,
      },
      automatic: {
        totalLoads: 0,
        initialLoads: 0,
        reloadLoads: 0,
        usedTotal: 0,
        usedInitial: 0,
        usedReloads: 0,
        unloadedUnused: 0,
        pending: 0,
        totalCompletedRoundsToFirstUse: 0,
      },
    },
  });

  // Round 2: primary lifetime 2 (first automatic reload) interleaved with ordinary user load of namesake tool.
  await session.record({ type: "load", item: primary, cause: "automatic" });
  await session.record({ type: "load", item: namesake, cause: "user" });
  await session.record({ type: "round-end" });

  // Rounds 3 and 4: quiet rounds with no load, use, or unload events.
  await session.record({ type: "round-end" });
  await session.record({ type: "round-end" });

  await verifyCheckpoint({
    completedRounds: 4,
    currentRound: 5,
    unfinishedRound: false,
    occurrences: [
      {
        item: primary,
        occurrence: 1,
        cause: "user",
        isReload: false,
        loadedRound: 1,
        firstUseRound: null,
        completedRoundsToFirstUse: null,
        state: "unloaded-unused",
        unloadedRound: 1,
        priorUseRound: null,
        outcome: "unloaded-unused",
      },
      {
        item: primary,
        occurrence: 2,
        cause: "automatic",
        isReload: true,
        loadedRound: 2,
        firstUseRound: null,
        completedRoundsToFirstUse: null,
        state: "awaiting-first-use",
        unloadedRound: null,
        priorUseRound: null,
        outcome: "open-unused",
      },
      {
        item: namesake,
        occurrence: 1,
        cause: "user",
        isReload: false,
        loadedRound: 2,
        firstUseRound: null,
        completedRoundsToFirstUse: null,
        state: "awaiting-first-use",
        unloadedRound: null,
        priorUseRound: null,
        outcome: "open-unused",
      },
    ],
    byCause: {
      user: {
        totalLoads: 2,
        initialLoads: 2,
        reloadLoads: 0,
        usedTotal: 0,
        usedInitial: 0,
        usedReloads: 0,
        unloadedUnused: 1,
        pending: 1,
        totalCompletedRoundsToFirstUse: 0,
      },
      automatic: {
        totalLoads: 1,
        initialLoads: 0,
        reloadLoads: 1,
        usedTotal: 0,
        usedInitial: 0,
        usedReloads: 0,
        unloadedUnused: 0,
        pending: 1,
        totalCompletedRoundsToFirstUse: 0,
      },
    },
  });

  // Round 5: primary lifetime 2 gets its first use 3 completed rounds after load, then unloads.
  await session.record({ type: "use", item: primary });
  await session.record({ type: "unload", item: primary });
  await session.record({ type: "round-end" });

  // Round 6: another quiet round before the second automatic reload.
  await session.record({ type: "round-end" });

  await verifyCheckpoint({
    completedRounds: 6,
    currentRound: 7,
    unfinishedRound: false,
    occurrences: [
      {
        item: primary,
        occurrence: 1,
        cause: "user",
        isReload: false,
        loadedRound: 1,
        firstUseRound: null,
        completedRoundsToFirstUse: null,
        state: "unloaded-unused",
        unloadedRound: 1,
        priorUseRound: null,
        outcome: "unloaded-unused",
      },
      {
        item: primary,
        occurrence: 2,
        cause: "automatic",
        isReload: true,
        loadedRound: 2,
        firstUseRound: 5,
        completedRoundsToFirstUse: 3,
        state: "used",
        unloadedRound: 5,
        priorUseRound: null,
        outcome: "used",
      },
      {
        item: namesake,
        occurrence: 1,
        cause: "user",
        isReload: false,
        loadedRound: 2,
        firstUseRound: null,
        completedRoundsToFirstUse: null,
        state: "awaiting-first-use",
        unloadedRound: null,
        priorUseRound: null,
        outcome: "open-unused",
      },
    ],
    byCause: {
      user: {
        totalLoads: 2,
        initialLoads: 2,
        reloadLoads: 0,
        usedTotal: 0,
        usedInitial: 0,
        usedReloads: 0,
        unloadedUnused: 1,
        pending: 1,
        totalCompletedRoundsToFirstUse: 0,
      },
      automatic: {
        totalLoads: 1,
        initialLoads: 0,
        reloadLoads: 1,
        usedTotal: 1,
        usedInitial: 0,
        usedReloads: 1,
        unloadedUnused: 0,
        pending: 0,
        totalCompletedRoundsToFirstUse: 3,
      },
    },
  });

  // Round 7 (incomplete last round): primary lifetime 3 (second automatic reload) stays pending.
  await session.record({ type: "load", item: primary, cause: "automatic" });
  // Duplicate use in the same session must be suppressed without transferring use to occurrence 3.
  assert.equal(await session.record({ type: "use", item: primary }), null);
  // First use of the namesake tool happens in the incomplete last round, 5 rounds after its load.
  await session.record({ type: "use", item: namesake });

  const { liveLag, liveHistory } = await verifyCheckpoint({
    completedRounds: 6,
    currentRound: 7,
    unfinishedRound: true,
    occurrences: [
      {
        item: primary,
        occurrence: 1,
        cause: "user",
        isReload: false,
        loadedRound: 1,
        firstUseRound: null,
        completedRoundsToFirstUse: null,
        state: "unloaded-unused",
        unloadedRound: 1,
        priorUseRound: null,
        outcome: "unloaded-unused",
      },
      {
        item: primary,
        occurrence: 2,
        cause: "automatic",
        isReload: true,
        loadedRound: 2,
        firstUseRound: 5,
        completedRoundsToFirstUse: 3,
        state: "used",
        unloadedRound: 5,
        priorUseRound: null,
        outcome: "used",
      },
      {
        item: namesake,
        occurrence: 1,
        cause: "user",
        isReload: false,
        loadedRound: 2,
        firstUseRound: 7,
        completedRoundsToFirstUse: 5,
        state: "used",
        unloadedRound: null,
        priorUseRound: null,
        outcome: "open-used",
      },
      {
        item: primary,
        occurrence: 3,
        cause: "automatic",
        isReload: true,
        loadedRound: 7,
        firstUseRound: null,
        completedRoundsToFirstUse: null,
        state: "awaiting-first-use",
        unloadedRound: null,
        priorUseRound: 5,
        outcome: "open-unused",
      },
    ],
    byCause: {
      user: {
        totalLoads: 2,
        initialLoads: 2,
        reloadLoads: 0,
        usedTotal: 1,
        usedInitial: 1,
        usedReloads: 0,
        unloadedUnused: 1,
        pending: 0,
        totalCompletedRoundsToFirstUse: 5,
      },
      automatic: {
        totalLoads: 2,
        initialLoads: 0,
        reloadLoads: 2,
        usedTotal: 1,
        usedInitial: 0,
        usedReloads: 1,
        unloadedUnused: 0,
        pending: 1,
        totalCompletedRoundsToFirstUse: 3,
      },
    },
  });

  // Confirm groups separate same-ID items by kind.
  assert.deepEqual(
    liveLag.groups.map((group) => group.item),
    [primary, namesake],
  );
  assert.equal(liveLag.groups[0].occurrences.length, 3);
  assert.equal(liveLag.groups[1].occurrences.length, 1);

  // Confirm occurrence 3 records prior use from round 5 without transferring it as a current-lifetime use.
  assert.equal(liveHistory.lifetimes[3].priorUseRound, 5);
  assert.equal(liveHistory.lifetimes[3].usedRound, null);
  assert.equal(liveHistory.lifetimes[3].outcome, "open-unused");
  assert.equal(liveLag.groups[0].occurrences[2].firstUseRound, null);
  assert.equal(
    liveLag.groups[0].occurrences[2].completedRoundsToFirstUse,
    null,
  );
  assert.equal(liveLag.groups[0].occurrences[2].state, "awaiting-first-use");
  assert.deepEqual(
    liveHistory.open.map((entry) => [entry.item, entry.outcome]),
    [
      [namesake, "open-used"],
      [primary, "open-unused"],
    ],
  );
});
