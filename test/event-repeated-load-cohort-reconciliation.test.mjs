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
import { summarizeRoundItemTurnover } from "../packages/core/src/event-round-item-turnover.ts";
import { summarizeUnusedLoadHistory } from "../packages/core/src/event-unused-load-history.ts";
import { summarizeRoundFirstUseCohorts } from "../packages/core/src/round-first-use-cohorts.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const BASE_TIME_MS = Date.UTC(2026, 11, 30, 12, 0, 0);

function createClock() {
  let tick = 0;
  return () => new Date(BASE_TIME_MS + tick++ * 1000);
}

function createTempEventFiles() {
  const locks = new Map();
  return {
    async mkdir(dir) {
      await mkdir(dir, { recursive: true });
    },
    async read(file) {
      try {
        return await readFile(file, "utf8");
      } catch (error) {
        if (error?.code === "ENOENT") return null;
        throw error;
      }
    },
    async append(file, text) {
      await appendFile(file, text, "utf8");
    },
    async truncate(file, byteLength) {
      const handle = await open(file, "r+");
      try {
        await handle.truncate(byteLength);
      } finally {
        await handle.close();
      }
    },
    async withLock(file, action) {
      const previous = locks.get(file) ?? Promise.resolve();
      let release;
      const current = new Promise((resolve) => {
        release = resolve;
      });
      locks.set(file, current);
      await previous;
      try {
        return await action();
      } finally {
        if (locks.get(file) === current) locks.delete(file);
        release();
      }
    },
  };
}

async function createTempRoot(t, prefix) {
  const raw = await mkdtemp(join(tmpdir(), prefix));
  const root = await realpath(raw);
  t.after(async () => {
    for (let attempt = 0; ; attempt++) {
      try {
        await rm(root, { recursive: true, force: true });
        return;
      } catch (error) {
        if (error?.code !== "ENOTEMPTY" || attempt === 4) throw error;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    }
  });
  return root;
}

function sessionFilePath(root, sessionId) {
  return join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
}

function assertMetadataOnlyStoredEvents(events) {
  const validKinds = new Set(["skill", "tool", "belt"]);
  const validCauses = new Set(["user", "automatic"]);

  for (const event of events) {
    assert.equal(typeof event, "object");
    assert.notEqual(event, null);
    assert.equal(Array.isArray(event), false);

    if (event.type === "round-end") {
      assert.deepEqual(Object.keys(event).sort(), ["round", "time", "type"]);
    } else if (event.type === "load") {
      assert.deepEqual(Object.keys(event).sort(), [
        "cause",
        "item",
        "round",
        "time",
        "type",
      ]);
      assert.equal(validCauses.has(event.cause), true);
    } else if (event.type === "use" || event.type === "unload") {
      assert.deepEqual(Object.keys(event).sort(), [
        "item",
        "round",
        "time",
        "type",
      ]);
    } else {
      assert.fail(`Unexpected event type: ${String(event.type)}`);
    }

    if ("item" in event) {
      assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
      assert.equal(validKinds.has(event.item.kind), true);
      assert.equal(typeof event.item.id, "string");
      assert.ok(event.item.id.length > 0);
    }

    assert.equal(typeof event.time, "string");
    assert.equal(new Date(event.time).toISOString(), event.time);
    assert.equal(Number.isSafeInteger(event.round) && event.round >= 1, true);
  }
}

function itemKey(item) {
  return `${item.kind}\0${item.id}`;
}

/**
 * Derive expected per-command cohort rows directly from the recorded events.
 * Every load command creates its own command record and supersedes any prior
 * active command record for the same (kind, id) identity.
 */
function deriveExpectedCohorts(events) {
  const buckets = new Map();
  const activeByItem = new Map();
  const priorUsed = new Set();
  const records = [];

  for (const event of events) {
    if (event.type === "load") {
      const bKey = `${event.round}\0${event.cause}`;
      if (!buckets.has(bKey)) {
        buckets.set(bKey, {
          round: event.round,
          cause: event.cause,
          loaded: 0,
          usedInLoadRound: 0,
          usedLater: 0,
          usedBeforeLoad: 0,
          unloadedWithoutUse: 0,
          awaitingUse: 0,
        });
      }
      const bucket = buckets.get(bKey);
      bucket.loaded += 1;

      const key = itemKey(event.item);
      const superseded = activeByItem.get(key);
      if (superseded) superseded.closed = true;

      const rec = {
        bucket,
        usedBeforeLoad: priorUsed.has(key),
        usedRound: null,
        closed: false,
      };
      records.push(rec);
      activeByItem.set(key, rec);
    } else if (event.type === "use") {
      const key = itemKey(event.item);
      const active = activeByItem.get(key);
      if (active && active.usedRound === null) {
        active.usedRound = event.round;
      }
      priorUsed.add(key);
    } else if (event.type === "unload") {
      const key = itemKey(event.item);
      const active = activeByItem.get(key);
      if (active) {
        active.closed = true;
        activeByItem.delete(key);
      }
    }
  }

  for (const rec of records) {
    if (rec.usedBeforeLoad) rec.bucket.usedBeforeLoad += 1;
    else if (rec.usedRound !== null) {
      if (rec.usedRound === rec.bucket.round) rec.bucket.usedInLoadRound += 1;
      else rec.bucket.usedLater += 1;
    } else if (rec.closed) rec.bucket.unloadedWithoutUse += 1;
    else rec.bucket.awaitingUse += 1;
  }

  return [...buckets.values()].sort(
    (a, b) => a.round - b.round || a.cause.localeCompare(b.cause),
  );
}

/**
 * Derive expected per-lifetime rows for turnover and unused-load summaries
 * independently of the cohort model. Repeated loads while an item is already
 * active increment counters on the existing lifetime without opening a new one.
 */
function deriveExpectedLifetimes(events) {
  const active = new Map();
  const lifetimeSeq = new Map();
  const everUsedRound = new Map();
  const lifetimes = [];
  const rounds = [];
  let currentRound = null;
  let completedRounds = 0;
  let nextRound = 1;
  let lastType = null;

  const ensureRound = (round) => {
    if (!currentRound) {
      currentRound = {
        round,
        arrived: [],
        departed: [],
        loadedAndRemoved: [],
        userLoads: 0,
        automaticLoads: 0,
        repeatedLoads: 0,
        firstUses: 0,
      };
    }
    return currentRound;
  };

  const toTurnoverEntry = (entry, round, completed) => ({
    item: entry.item,
    lifetime: entry.lifetime,
    cause: entry.cause,
    loadedRound: entry.loadedRound,
    unloadedRound: entry.unloadedRound,
    usedInSession: entry.usedInSession,
    repeatedLoadCount: entry.repeatedLoads,
    loadedAndRemovedInSameRound:
      entry.unloadedRound !== null && entry.unloadedRound === entry.loadedRound,
    carriedFromPreviousRound: entry.loadedRound < round,
    carriedToNextRound: completed && entry.unloadedRound === null,
  });

  const closeRoundView = (state, completed) => ({
    round: state.round,
    completed,
    arrived: state.arrived.map((e) =>
      toTurnoverEntry(e, state.round, completed),
    ),
    departed: state.departed.map((e) =>
      toTurnoverEntry(e, state.round, completed),
    ),
    loadedAndRemoved: state.loadedAndRemoved.map((e) =>
      toTurnoverEntry(e, state.round, completed),
    ),
    carriedOut: [...active.values()].map((e) =>
      toTurnoverEntry(e, state.round, completed),
    ),
    counts: {
      arrived: state.arrived.length,
      departed: state.departed.length,
      loadedAndRemoved: state.loadedAndRemoved.length,
      carriedOut: active.size,
      userLoads: state.userLoads,
      automaticLoads: state.automaticLoads,
      repeatedLoads: state.repeatedLoads,
      firstUses: state.firstUses,
    },
  });

  for (const event of events) {
    lastType = event.type;
    const roundState = ensureRound(event.round);

    if (event.type === "load") {
      if (event.cause === "user") roundState.userLoads += 1;
      else roundState.automaticLoads += 1;

      const key = itemKey(event.item);
      const existing = active.get(key);
      if (existing) {
        existing.repeatedLoads += 1;
        roundState.repeatedLoads += 1;
      } else {
        const lifetime = (lifetimeSeq.get(key) ?? 0) + 1;
        lifetimeSeq.set(key, lifetime);
        const priorRound = everUsedRound.get(key) ?? null;
        const entry = {
          item: event.item,
          lifetime,
          cause: event.cause,
          loadedRound: event.round,
          loadedTime: event.time,
          usedRound: null,
          usedTime: null,
          unloadedRound: null,
          unloadedTime: null,
          repeatedLoads: 0,
          priorUseRound: priorRound,
          usedInSession: priorRound !== null,
        };
        active.set(key, entry);
        lifetimes.push(entry);
        roundState.arrived.push(entry);
      }
    } else if (event.type === "use") {
      const key = itemKey(event.item);
      const existing = active.get(key);
      if (existing && existing.usedRound === null) {
        existing.usedRound = event.round;
        existing.usedTime = event.time;
      }
      if (!everUsedRound.has(key)) {
        everUsedRound.set(key, event.round);
        if (existing) existing.usedInSession = true;
        roundState.firstUses += 1;
      }
    } else if (event.type === "unload") {
      const key = itemKey(event.item);
      const existing = active.get(key);
      if (existing) {
        existing.unloadedRound = event.round;
        existing.unloadedTime = event.time;
        active.delete(key);
        roundState.departed.push(existing);
        if (existing.loadedRound === event.round) {
          roundState.loadedAndRemoved.push(existing);
        }
      }
    } else {
      rounds.push(closeRoundView(roundState, true));
      completedRounds = event.round;
      nextRound = event.round + 1;
      currentRound = null;
    }
  }

  const unusedLifetimes = lifetimes.map((e) => {
    const isOpen = e.unloadedRound === null;
    const isUsed = e.usedRound !== null;
    const outcome = isOpen
      ? isUsed
        ? "open-used"
        : "open-unused"
      : isUsed
        ? "used"
        : "unloaded-unused";
    return {
      item: e.item,
      cause: e.cause,
      loadedRound: e.loadedRound,
      loadedTime: e.loadedTime,
      usedRound: e.usedRound,
      usedTime: e.usedTime,
      unloadedRound: e.unloadedRound,
      unloadedTime: e.unloadedTime,
      repeatedLoads: e.repeatedLoads,
      priorUseRound: e.priorUseRound,
      outcome,
    };
  });

  return {
    turnover: {
      completedRounds,
      currentRound: nextRound,
      rounds,
      unfinished: currentRound ? closeRoundView(currentRound, false) : null,
    },
    unusedHistory: {
      completedRounds,
      currentRound: nextRound,
      unfinishedRound: lastType !== null && lastType !== "round-end",
      lifetimes: unusedLifetimes,
      unusedUnloaded: unusedLifetimes.filter(
        (e) => e.outcome === "unloaded-unused",
      ),
      open: unusedLifetimes.filter((e) => e.unloadedRound === null),
      openUnused: unusedLifetimes.filter((e) => e.outcome === "open-unused"),
    },
  };
}

function snapshotSummaries(events) {
  return {
    cohorts: summarizeRoundFirstUseCohorts(events),
    turnover: summarizeRoundItemTurnover(events),
    unusedHistory: summarizeUnusedLoadHistory(events),
  };
}

function buildScenario(firstCause, secondCause) {
  const skill = { kind: "skill", id: "shared-item-id" };
  const tool = { kind: "tool", id: "shared-item-id" };
  const items = [skill, tool];
  const steps = [];

  for (const item of items) {
    // Round 1: arrival -> repeated load before first use -> use -> repeated load after use.
    steps.push({ type: "load", item, cause: firstCause });
    steps.push({ type: "load", item, cause: secondCause });
    steps.push({ type: "use", item });
    steps.push({ type: "load", item, cause: firstCause });
  }
  steps.push({ type: "round-end" });

  // Round 2: unload both items and close the round.
  for (const item of items) {
    steps.push({ type: "unload", item });
  }
  steps.push({ type: "round-end" });

  // Round 3: later return after prior session use (check both open and completed).
  for (const item of items) {
    steps.push({ type: "load", item, cause: secondCause });
  }
  steps.push({ type: "round-end" });

  return { items, steps };
}

for (const scenario of [
  {
    name: "automatic arrival followed by user load before use, post-use reload, unload, and user return",
    sessionId: "synthetic-repeated-load-auto-first",
    firstCause: "automatic",
    secondCause: "user",
  },
  {
    name: "reverse cause order: user arrival followed by automatic load before use, post-use reload, unload, and automatic return",
    sessionId: "synthetic-repeated-load-user-first",
    firstCause: "user",
    secondCause: "automatic",
  },
]) {
  test(scenario.name, async (t) => {
    const root = await createTempRoot(t, "event-repeated-load-reconcile-");
    const files = createTempEventFiles();
    const now = createClock();
    const { items, steps } = buildScenario(
      scenario.firstCause,
      scenario.secondCause,
    );

    const open = () =>
      openSessionEvents({ root, sessionId: scenario.sessionId, files, now });

    let session = await open();
    let seenOpenBoundary = false;
    let seenCompletedBoundary = false;

    for (const step of steps) {
      await session.record(step);

      const liveEvents = session.list();
      const beforeReopen = snapshotSummaries(liveEvents);

      // Reopen the temporary event store and confirm identical replay and summaries.
      session = await open();
      const reopenedEvents = session.list();
      assert.deepEqual(reopenedEvents, liveEvents);
      assertMetadataOnlyStoredEvents(reopenedEvents);

      const afterReopen = snapshotSummaries(reopenedEvents);
      assert.deepEqual(afterReopen, beforeReopen);

      // Independently derived per-command cohorts and per-lifetime summaries must match.
      assert.deepEqual(
        afterReopen.cohorts,
        deriveExpectedCohorts(reopenedEvents),
      );
      const expectedLifetimes = deriveExpectedLifetimes(reopenedEvents);
      assert.deepEqual(afterReopen.turnover, expectedLifetimes.turnover);
      assert.deepEqual(
        afterReopen.unusedHistory,
        expectedLifetimes.unusedHistory,
      );

      if (step.type === "round-end") seenCompletedBoundary = true;
      else seenOpenBoundary = true;
    }

    assert.equal(seenOpenBoundary, true);
    assert.equal(seenCompletedBoundary, true);

    // Check explicit final hand-computed expectations separating command vs lifetime rows.
    const finalSummaries = snapshotSummaries(session.list());
    const { firstCause, secondCause } = scenario;

    // 1. First-use cohorts count every load command separately (2 items x 4 loads = 8 command rows):
    //    - round 1 firstCause: 2 initial arrivals closed without use by repeated load + 2 post-use reloads (usedBeforeLoad)
    //    - round 1 secondCause: 2 repeated loads that were active when first use occurred (usedInLoadRound)
    //    - round 3 secondCause: 2 returns after prior session use (usedBeforeLoad)
    assert.deepEqual(
      finalSummaries.cohorts,
      [
        {
          round: 1,
          cause: firstCause,
          loaded: 4,
          usedInLoadRound: 0,
          usedLater: 0,
          usedBeforeLoad: 2,
          unloadedWithoutUse: 2,
          awaitingUse: 0,
        },
        {
          round: 1,
          cause: secondCause,
          loaded: 2,
          usedInLoadRound: 2,
          usedLater: 0,
          usedBeforeLoad: 0,
          unloadedWithoutUse: 0,
          awaitingUse: 0,
        },
        {
          round: 3,
          cause: secondCause,
          loaded: 2,
          usedInLoadRound: 0,
          usedLater: 0,
          usedBeforeLoad: 2,
          unloadedWithoutUse: 0,
          awaitingUse: 0,
        },
      ].sort((a, b) => a.round - b.round || a.cause.localeCompare(b.cause)),
    );

    // 2. Round item turnover tracks 2 distinct lifetimes per item identity (4 total):
    //    Round 1 keeps the original arrival cause and absorbs 2 repeated loads per item.
    assert.equal(finalSummaries.turnover.completedRounds, 3);
    assert.equal(finalSummaries.turnover.currentRound, 4);
    assert.equal(finalSummaries.turnover.unfinished, null);

    const round1 = finalSummaries.turnover.rounds[0];
    assert.equal(round1.counts.arrived, 2);
    assert.equal(round1.counts.departed, 0);
    assert.equal(round1.counts.carriedOut, 2);
    assert.equal(round1.counts.repeatedLoads, 4);
    assert.equal(round1.counts.firstUses, 2);
    assert.equal(
      round1.counts[firstCause === "user" ? "userLoads" : "automaticLoads"],
      4,
    );
    assert.equal(
      round1.counts[secondCause === "user" ? "userLoads" : "automaticLoads"],
      2,
    );
    assert.deepEqual(
      round1.arrived.map((e) => [
        e.item,
        e.lifetime,
        e.cause,
        e.usedInSession,
        e.repeatedLoadCount,
        e.carriedToNextRound,
      ]),
      items.map((item) => [item, 1, firstCause, true, 2, true]),
    );

    const round2 = finalSummaries.turnover.rounds[1];
    assert.equal(round2.counts.arrived, 0);
    assert.equal(round2.counts.departed, 2);
    assert.equal(round2.counts.carriedOut, 0);
    assert.deepEqual(
      round2.departed.map((e) => [
        e.item,
        e.lifetime,
        e.cause,
        e.loadedRound,
        e.unloadedRound,
        e.usedInSession,
        e.repeatedLoadCount,
        e.carriedFromPreviousRound,
        e.carriedToNextRound,
      ]),
      items.map((item) => [item, 1, firstCause, 1, 2, true, 2, true, false]),
    );

    const round3 = finalSummaries.turnover.rounds[2];
    assert.equal(round3.counts.arrived, 2);
    assert.equal(round3.counts.departed, 0);
    assert.equal(round3.counts.carriedOut, 2);
    assert.equal(round3.counts.repeatedLoads, 0);
    assert.equal(round3.counts.firstUses, 0);
    assert.deepEqual(
      round3.arrived.map((e) => [
        e.item,
        e.lifetime,
        e.cause,
        e.usedInSession,
        e.repeatedLoadCount,
        e.carriedFromPreviousRound,
        e.carriedToNextRound,
      ]),
      items.map((item) => [item, 2, secondCause, true, 0, false, true]),
    );

    // 3. Unused-load history tracks the same 4 distinct lifetimes with priorUseRound set on return.
    assert.equal(finalSummaries.unusedHistory.completedRounds, 3);
    assert.equal(finalSummaries.unusedHistory.unfinishedRound, false);
    assert.equal(finalSummaries.unusedHistory.unusedUnloaded.length, 0);
    assert.equal(finalSummaries.unusedHistory.open.length, 2);
    assert.equal(finalSummaries.unusedHistory.openUnused.length, 2);
    assert.deepEqual(
      finalSummaries.unusedHistory.lifetimes.map((e) => [
        e.item,
        e.cause,
        e.loadedRound,
        e.usedRound,
        e.unloadedRound,
        e.repeatedLoads,
        e.priorUseRound,
        e.outcome,
      ]),
      [
        ...items.map((item) => [item, firstCause, 1, 1, 2, 2, null, "used"]),
        ...items.map((item) => [
          item,
          secondCause,
          3,
          null,
          null,
          0,
          1,
          "open-unused",
        ]),
      ],
    );

    // Confirm raw persisted log contains no sessionId and uses only expected JSONL metadata.
    const raw = await readFile(
      sessionFilePath(root, scenario.sessionId),
      "utf8",
    );
    assert.equal(raw.includes(scenario.sessionId), false);
    const parsedLines = raw
      .split(/\r?\n/)
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line));
    assertMetadataOnlyStoredEvents(parsedLines);
  });
}
