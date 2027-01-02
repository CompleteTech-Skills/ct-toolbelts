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
import { summarizeEventRoundCauseUseLag } from "../packages/core/src/event-round-cause-use-lag.ts";
import { replayRoundOpeningState } from "../packages/core/src/event-round-opening-state.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const FIXED_TIME = "2026-12-30T12:00:00.000Z";
const fixedNow = () => new Date(FIXED_TIME);

const SKILL_ALPHA = Object.freeze({ kind: "skill", id: "alpha" });
const TOOL_ALPHA = Object.freeze({ kind: "tool", id: "alpha" });
const BELT_BETA = Object.freeze({ kind: "belt", id: "beta" });

function itemKey(item) {
  return `${item.kind}\0${item.id}`;
}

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

function sessionLogPath(root, sessionId) {
  return join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
}

function assertMinimalEventShape(event) {
  assert.equal(typeof event, "object");
  assert.notEqual(event, null);
  assert.equal(Array.isArray(event), false);

  const expectedKeys =
    event.type === "round-end"
      ? ["type", "time", "round"]
      : event.type === "load"
        ? ["type", "item", "cause", "time", "round"]
        : event.type === "unload" || event.type === "use"
          ? ["type", "item", "time", "round"]
          : [];

  assert.ok(expectedKeys.length > 0, `unexpected event type: ${event.type}`);
  assert.deepEqual(Object.keys(event).sort(), [...expectedKeys].sort());
  assert.equal(event.time, FIXED_TIME);
  assert.ok(Number.isSafeInteger(event.round) && event.round >= 1);

  if (event.type !== "round-end") {
    assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
    assert.ok(["skill", "tool", "belt"].includes(event.item.kind));
    assert.equal(typeof event.item.id, "string");
    assert.ok(event.item.id.length > 0);
  }
  if (event.type === "load") {
    assert.ok(event.cause === "user" || event.cause === "automatic");
  }
}

async function readPersistedEvents(root, sessionId) {
  const raw = await readFile(sessionLogPath(root, sessionId), "utf8");
  const lines = raw.split(/\r?\n/).filter((line) => line.length > 0);
  const parsed = lines.map((line) => JSON.parse(line));
  for (const event of parsed) {
    assertMinimalEventShape(event);
  }
  return parsed;
}

/**
 * Independent reference projection that tracks each lifetime occurrence by its
 * opening event position and computes per-round opening/added/closing state
 * and completed rounds to first use without calling the production helpers.
 */
function computeExpectedHistory(events) {
  const active = new Map();
  const occurrences = [];
  const occurrenceCounts = new Map();
  const rounds = [];

  let currentRound = 1;
  let roundOpening = [];
  let roundAdded = new Map();
  let roundStarted = false;

  const snapshotActive = () =>
    [...active.values()].map((entry) => ({
      item: entry.item,
      eventPosition: entry.openingEventPosition,
      cause: entry.cause,
    }));

  const ensureRoundStarted = () => {
    if (!roundStarted) {
      roundOpening = snapshotActive();
      roundAdded = new Map();
      roundStarted = true;
    }
  };

  for (let position = 0; position < events.length; position++) {
    const event = events[position];
    assert.equal(event.round, currentRound);
    ensureRoundStarted();

    if (event.type === "load") {
      const key = itemKey(event.item);
      if (!active.has(key)) {
        const nextOccurrence = (occurrenceCounts.get(key) ?? 0) + 1;
        occurrenceCounts.set(key, nextOccurrence);
        const record = {
          openingEventPosition: position,
          occurrence: nextOccurrence,
          item: { kind: event.item.kind, id: event.item.id },
          cause: event.cause,
          isReload: nextOccurrence > 1,
          loadedRound: currentRound,
          firstUseRound: null,
          completedRoundsToFirstUse: null,
          unloaded: false,
        };
        active.set(key, record);
        occurrences.push(record);

        const wasOpen = roundOpening.some(
          (entry) => itemKey(entry.item) === key,
        );
        if (!wasOpen && !roundAdded.has(key)) {
          roundAdded.set(key, {
            item: record.item,
            eventPosition: position,
            cause: record.cause,
          });
        }
      }
    } else if (event.type === "use") {
      const key = itemKey(event.item);
      const record = active.get(key);
      assert.ok(record, `use without active load at position ${position}`);
      if (record.firstUseRound === null) {
        record.firstUseRound = currentRound;
        record.completedRoundsToFirstUse = currentRound - record.loadedRound;
      }
    } else if (event.type === "unload") {
      const key = itemKey(event.item);
      const record = active.get(key);
      if (record) {
        record.unloaded = true;
        active.delete(key);
      }
    } else if (event.type === "round-end") {
      rounds.push({
        round: currentRound,
        completed: true,
        opening: roundOpening,
        added: [...roundAdded.values()],
        closing: snapshotActive(),
      });
      currentRound += 1;
      roundOpening = [];
      roundAdded = new Map();
      roundStarted = false;
    }
  }

  const unfinishedRound = roundStarted;
  if (roundStarted) {
    rounds.push({
      round: currentRound,
      completed: false,
      opening: roundOpening,
      added: [...roundAdded.values()],
      closing: snapshotActive(),
    });
  }

  const completedRounds = currentRound - 1;
  const projectedOccurrences = occurrences.map((record) => ({
    openingEventPosition: record.openingEventPosition,
    occurrence: record.occurrence,
    item: record.item,
    cause: record.cause,
    isReload: record.isReload,
    loadedRound: record.loadedRound,
    firstUseRound: record.firstUseRound,
    completedRoundsToFirstUse: record.completedRoundsToFirstUse,
    state:
      record.firstUseRound !== null
        ? "used"
        : record.unloaded
          ? "unloaded-unused"
          : "awaiting-first-use",
  }));

  const byCause = {
    user: {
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
  };

  for (const occ of projectedOccurrences) {
    const bucket = byCause[occ.cause];
    bucket.totalLoads += 1;
    if (occ.isReload) bucket.reloadLoads += 1;
    else bucket.initialLoads += 1;

    if (occ.state === "used") {
      bucket.usedTotal += 1;
      bucket.totalCompletedRoundsToFirstUse += occ.completedRoundsToFirstUse;
      if (occ.isReload) bucket.usedReloads += 1;
      else bucket.usedInitial += 1;
    } else if (occ.state === "unloaded-unused") {
      bucket.unloadedUnused += 1;
    } else {
      bucket.pending += 1;
    }
  }

  return {
    completedRounds,
    currentRound,
    unfinishedRound,
    rounds,
    occurrences: projectedOccurrences,
    byCause,
  };
}

function assertReconciled(events, expected) {
  const lag = summarizeEventRoundCauseUseLag(events);

  assert.equal(lag.completedRounds, expected.completedRounds);
  assert.equal(lag.currentRound, expected.currentRound);
  assert.equal(lag.unfinishedRound, expected.unfinishedRound);
  assert.deepEqual(lag.byCause, expected.byCause);
  assert.equal(lag.originComparison.matches, true);
  assert.equal(lag.originComparison.matrixMatches, true);

  assert.equal(lag.occurrences.length, expected.occurrences.length);
  for (let i = 0; i < expected.occurrences.length; i++) {
    const exp = expected.occurrences[i];
    const actual = lag.occurrences[i];
    assert.deepEqual(actual, {
      occurrence: exp.occurrence,
      item: exp.item,
      cause: exp.cause,
      isReload: exp.isReload,
      loadedRound: exp.loadedRound,
      firstUseRound: exp.firstUseRound,
      completedRoundsToFirstUse: exp.completedRoundsToFirstUse,
      state: exp.state,
    });

    // Opening event position in the loaded round matches our independent tracker.
    const roundState = replayRoundOpeningState(events, exp.loadedRound);
    const matchingEntry = [
      ...roundState.opening,
      ...roundState.added,
      ...roundState.closing,
    ].find(
      (entry) =>
        itemKey(entry.item) === itemKey(exp.item) &&
        entry.eventPosition === exp.openingEventPosition,
    );
    assert.ok(
      matchingEntry || exp.state === "unloaded-unused",
      `expected eventPosition ${exp.openingEventPosition} in round ${exp.loadedRound} for ${exp.item.kind}:${exp.item.id}`,
    );
    if (matchingEntry) {
      assert.equal(matchingEntry.cause, exp.cause);
    }
  }

  for (const expectedRound of expected.rounds) {
    assert.deepEqual(
      replayRoundOpeningState(events, expectedRound.round),
      expectedRound,
    );
  }

  // Adjacent round boundaries must match closing -> opening.
  for (let i = 1; i < expected.rounds.length; i++) {
    const prev = replayRoundOpeningState(events, expected.rounds[i - 1].round);
    const next = replayRoundOpeningState(events, expected.rounds[i].round);
    assert.deepEqual(prev.closing, next.opening);
  }

  return lag;
}

test("reconciles cause-use lag and round opening state across interleaved mirrored sessions", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "event-replay-interleaved-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const files = createTempEventFiles();
  const reopen = (sessionId) =>
    openSessionEvents({ root, sessionId, files, now: fixedNow });

  const sessionA = await reopen("session-a");
  const sessionB = await reopen("session-b");

  // Step 1: Start round 1 in both sessions with shared synthetic identifiers.
  // Session A uses user loads for skill:alpha and belt:beta; Session B uses automatic loads.
  await sessionA.record({ type: "load", item: SKILL_ALPHA, cause: "user" });
  await sessionA.record({ type: "load", item: TOOL_ALPHA, cause: "automatic" });
  await sessionA.record({ type: "load", item: BELT_BETA, cause: "user" });

  await sessionB.record({
    type: "load",
    item: SKILL_ALPHA,
    cause: "automatic",
  });
  await sessionB.record({ type: "load", item: TOOL_ALPHA, cause: "automatic" });
  await sessionB.record({ type: "load", item: BELT_BETA, cause: "automatic" });

  // Checkpoint 1: Reopen both mid-round 1.
  const a1 = await reopen("session-a");
  const b1 = await reopen("session-b");
  assert.deepEqual(a1.list(), sessionA.list());
  assert.deepEqual(b1.list(), sessionB.list());
  assertReconciled(a1.list(), computeExpectedHistory(a1.list()));
  assertReconciled(b1.list(), computeExpectedHistory(b1.list()));

  // Step 2: End round 1 ONLY in session A while session B unloads and reacquires skill:alpha.
  await sessionA.record({ type: "round-end" });

  await sessionB.record({ type: "unload", item: SKILL_ALPHA });
  await sessionB.record({
    type: "load",
    item: SKILL_ALPHA,
    cause: "automatic",
  });

  // Checkpoint 2: Reopen at different round states (A completed round 1, B still in round 1).
  const a2 = await reopen("session-a");
  const b2 = await reopen("session-b");
  const a2Expected = computeExpectedHistory(a2.list());
  const b2Expected = computeExpectedHistory(b2.list());
  assert.equal(a2Expected.completedRounds, 1);
  assert.equal(a2Expected.unfinishedRound, false);
  assert.equal(b2Expected.completedRounds, 0);
  assert.equal(b2Expected.unfinishedRound, true);
  assertReconciled(a2.list(), a2Expected);
  assertReconciled(b2.list(), b2Expected);

  // Step 3: Session A unloads and automatically reloads skill:alpha in round 2 and uses immediately (lag 0).
  // Then session A completes rounds 2, 3 (empty), and 4 (empty).
  await sessionA.record({ type: "unload", item: SKILL_ALPHA });
  await sessionA.record({
    type: "load",
    item: SKILL_ALPHA,
    cause: "automatic",
  });
  await sessionA.record({ type: "use", item: SKILL_ALPHA });
  await sessionA.record({ type: "use", item: BELT_BETA });
  await sessionA.record({ type: "round-end" });
  await sessionA.record({ type: "round-end" });
  await sessionA.record({ type: "round-end" });

  // Session B finishes round 1, then passes through empty rounds 2 and 3.
  await sessionB.record({ type: "round-end" });
  await sessionB.record({ type: "round-end" });
  await sessionB.record({ type: "round-end" });

  // Checkpoint 3: Reopen A after round 4 (empty rounds completed) and B before round 4 use.
  const a3 = await reopen("session-a");
  const b3 = await reopen("session-b");
  const a3Expected = computeExpectedHistory(a3.list());
  const b3Expected = computeExpectedHistory(b3.list());
  assert.equal(a3Expected.completedRounds, 4);
  assert.equal(b3Expected.completedRounds, 3);
  assertReconciled(a3.list(), a3Expected);
  assertReconciled(b3.list(), b3Expected);

  // Step 4: Session B uses skill:alpha (3 completed rounds after automatic reload) and belt:beta, then ends round 4.
  await sessionB.record({ type: "use", item: SKILL_ALPHA });
  await sessionB.record({ type: "use", item: BELT_BETA });
  await sessionB.record({ type: "round-end" });

  // Checkpoint 4: Final reopen and full inspection of persisted JSONL event fields.
  const aFinal = await reopen("session-a");
  const bFinal = await reopen("session-b");
  const aPersisted = await readPersistedEvents(root, "session-a");
  const bPersisted = await readPersistedEvents(root, "session-b");

  assert.deepEqual(aFinal.list(), aPersisted);
  assert.deepEqual(bFinal.list(), bPersisted);

  const aExpected = computeExpectedHistory(aPersisted);
  const bExpected = computeExpectedHistory(bPersisted);
  const aLag = assertReconciled(aPersisted, aExpected);
  const bLag = assertReconciled(bPersisted, bExpected);

  // Both sessions end with identical active sets and use counts.
  const aActiveIds = replayRoundOpeningState(aPersisted, 4).closing.map((e) =>
    itemKey(e.item),
  );
  const bActiveIds = replayRoundOpeningState(bPersisted, 4).closing.map((e) =>
    itemKey(e.item),
  );
  assert.deepEqual([...aActiveIds].sort(), [...bActiveIds].sort());
  assert.deepEqual([...aActiveIds].sort(), [
    itemKey(BELT_BETA),
    itemKey(SKILL_ALPHA),
    itemKey(TOOL_ALPHA),
  ]);

  assert.equal(aLag.completedRounds, 4);
  assert.equal(bLag.completedRounds, 4);
  assert.equal(
    aLag.originComparison.latencyUsedTotal,
    bLag.originComparison.latencyUsedTotal,
  );
  assert.equal(aLag.originComparison.latencyUsedTotal, 2);
  assert.equal(
    aLag.originComparison.latencyUsedInitial,
    bLag.originComparison.latencyUsedInitial,
  );
  assert.equal(aLag.originComparison.latencyUsedInitial, 1);
  assert.equal(
    aLag.originComparison.latencyUnloadedUnused,
    bLag.originComparison.latencyUnloadedUnused,
  );
  assert.equal(aLag.originComparison.latencyUnloadedUnused, 1);
  assert.equal(
    aLag.originComparison.latencyPending,
    bLag.originComparison.latencyPending,
  );
  assert.equal(aLag.originComparison.latencyPending, 1);

  // Different delays from automatic reload of skill:alpha to first use (0 vs 3).
  const aReload = aExpected.occurrences.find(
    (occ) => itemKey(occ.item) === itemKey(SKILL_ALPHA) && occ.isReload,
  );
  const bReload = bExpected.occurrences.find(
    (occ) => itemKey(occ.item) === itemKey(SKILL_ALPHA) && occ.isReload,
  );
  assert.equal(aReload.openingEventPosition, 5);
  assert.equal(aReload.cause, "automatic");
  assert.equal(aReload.completedRoundsToFirstUse, 0);
  assert.equal(bReload.openingEventPosition, 4);
  assert.equal(bReload.cause, "automatic");
  assert.equal(bReload.completedRoundsToFirstUse, 3);

  assert.equal(aLag.byCause.automatic.totalCompletedRoundsToFirstUse, 0);
  assert.equal(bLag.byCause.automatic.totalCompletedRoundsToFirstUse, 6);

  // Empty rounds keep the exact same opening and closing state with no additions.
  for (const emptyRound of [3, 4]) {
    const state = replayRoundOpeningState(aPersisted, emptyRound);
    assert.equal(state.completed, true);
    assert.deepEqual(state.added, []);
    assert.deepEqual(state.opening, state.closing);
  }
  for (const emptyRound of [2, 3]) {
    const state = replayRoundOpeningState(bPersisted, emptyRound);
    assert.equal(state.completed, true);
    assert.deepEqual(state.added, []);
    assert.deepEqual(state.opening, state.closing);
  }
});

test("duplicate loads and refused uses do not alter opening positions or persisted history", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "event-replay-interleaved-refused-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const files = createTempEventFiles();
  const session = await openSessionEvents({
    root,
    sessionId: "refused-check",
    files,
    now: fixedNow,
  });

  // Using an unloaded item fails with no persisted side effects.
  await assert.rejects(
    () => session.record({ type: "use", item: SKILL_ALPHA }),
    /Cannot use an item that is not loaded/,
  );
  assert.deepEqual(session.list(), []);

  await session.record({ type: "load", item: SKILL_ALPHA, cause: "user" });
  await session.record({
    type: "load",
    item: SKILL_ALPHA,
    cause: "automatic",
  });
  await session.record({ type: "use", item: SKILL_ALPHA });
  const duplicateUse = await session.record({
    type: "use",
    item: SKILL_ALPHA,
  });
  assert.equal(duplicateUse, null);
  await session.record({ type: "round-end" });

  const persisted = await readPersistedEvents(root, "refused-check");
  assert.equal(persisted.length, 4);

  const expected = computeExpectedHistory(persisted);
  const lag = assertReconciled(persisted, expected);
  assert.equal(lag.occurrences.length, 1);
  assert.equal(expected.occurrences[0].openingEventPosition, 0);
  assert.equal(expected.occurrences[0].cause, "user");
  assert.equal(expected.occurrences[0].completedRoundsToFirstUse, 0);

  const openingState = replayRoundOpeningState(persisted, 1);
  assert.deepEqual(openingState.closing, [
    { item: SKILL_ALPHA, eventPosition: 0, cause: "user" },
  ]);
});
