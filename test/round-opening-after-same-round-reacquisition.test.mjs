import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildLoadUseRoundMatrix } from "../packages/core/src/event-load-use-round-matrix.ts";
import { replayRoundOpeningState } from "../packages/core/src/event-round-opening-state.ts";
import {
  nodeEventFiles,
  openSessionEvents,
} from "../packages/core/src/session-events.ts";

const baseTime = Date.parse("2026-12-30T12:00:00.000Z");

const reacquired = Object.freeze({ kind: "tool", id: "item-001" });
const steady = Object.freeze({ kind: "skill", id: "item-002" });
const transient = Object.freeze({ kind: "belt", id: "item-003" });
const pending = Object.freeze({ kind: "skill", id: "item-004" });

function itemKey(item) {
  return `${item.kind}\0${item.id}`;
}

function assertNoConversationFields(events) {
  for (const event of events) {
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
      assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
    } else {
      assert.deepEqual(Object.keys(event).sort(), [
        "item",
        "round",
        "time",
        "type",
      ]);
      assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
    }
  }
}

function assertMatrixContainsCountsOnly(matrix) {
  const serialized = JSON.stringify(matrix);
  for (const forbidden of [
    reacquired.id,
    steady.id,
    transient.id,
    pending.id,
    "2026-12-30",
    "skill",
    "tool",
    "belt",
  ]) {
    assert.equal(serialized.includes(forbidden), false);
  }
}

async function createLogFixture(t, sessionId) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "round-opening-reacq-")),
  );
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  let tick = 0;
  const now = () => new Date(baseTime + tick++ * 1000);

  function openLog() {
    const files = nodeEventFiles();
    // Directory privacy checks require POSIX permissions.
    if (process.platform === "win32") {
      files.mkdir = async (path) => {
        await mkdir(path, { recursive: true });
      };
    }
    return openSessionEvents({ root, sessionId, files, now });
  }

  async function reopenAndReadPersisted(expectedCount) {
    const reopened = await openLog();
    const history = reopened.list();
    assert.equal(history.length, expectedCount);

    const names = await readdir(root);
    assert.equal(names.length, 1);
    assert.match(names[0], /\.jsonl$/);
    const raw = await readFile(join(root, names[0]), "utf8");
    const persisted = raw
      .trimEnd()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line));

    assert.deepEqual(persisted, history);
    assertNoConversationFields(persisted);
    return { history, persisted };
  }

  return { openLog, reopenAndReadPersisted };
}

/**
 * Independent reference replay directly over persisted append-order rows.
 */
function replayReference(persisted) {
  const active = new Map();
  const lifetimes = [];
  const rounds = new Map();
  let currentRound = 1;
  let completedRounds = 0;
  let lastType = null;

  function ensureRound(round) {
    if (!rounds.has(round)) {
      rounds.set(round, {
        round,
        completed: false,
        opening: [...active.values()].map((entry) => ({
          item: entry.item,
          eventPosition: entry.eventPosition,
          cause: entry.cause,
        })),
        added: [],
        closing: [],
      });
    }
    return rounds.get(round);
  }

  for (let position = 0; position < persisted.length; position++) {
    const event = persisted[position];
    assert.equal(event.round, currentRound);
    lastType = event.type;
    const state = ensureRound(event.round);

    if (event.type === "load") {
      const key = itemKey(event.item);
      if (!active.has(key)) {
        const entry = {
          item: event.item,
          eventPosition: position,
          cause: event.cause,
          loadedRound: event.round,
          usedRound: null,
          unloadedRound: null,
        };
        active.set(key, entry);
        lifetimes.push(entry);
        const inOpening = state.opening.some(
          (openingEntry) => itemKey(openingEntry.item) === key,
        );
        const alreadyAdded = state.added.some(
          (addedEntry) => itemKey(addedEntry.item) === key,
        );
        if (!inOpening && !alreadyAdded) {
          state.added.push({
            item: event.item,
            eventPosition: position,
            cause: event.cause,
          });
        }
      }
    } else if (event.type === "use") {
      const key = itemKey(event.item);
      const entry = active.get(key);
      assert.ok(entry);
      if (entry.usedRound === null) {
        entry.usedRound = event.round;
      }
    } else if (event.type === "unload") {
      const key = itemKey(event.item);
      const entry = active.get(key);
      if (entry) {
        entry.unloadedRound = event.round;
        active.delete(key);
      }
    } else {
      state.completed = true;
      state.closing = [...active.values()].map((entry) => ({
        item: entry.item,
        eventPosition: entry.eventPosition,
        cause: entry.cause,
      }));
      completedRounds = event.round;
      currentRound = event.round + 1;
    }
  }

  const unfinishedRound = lastType !== null && lastType !== "round-end";
  if (unfinishedRound) {
    ensureRound(currentRound).closing = [...active.values()].map((entry) => ({
      item: entry.item,
      eventPosition: entry.eventPosition,
      cause: entry.cause,
    }));
  }

  return { completedRounds, currentRound, unfinishedRound, rounds, lifetimes };
}

function summarizeReferenceMatrix(reference) {
  const lastRound = reference.unfinishedRound
    ? reference.currentRound
    : reference.completedRounds;
  const useRounds = [];
  for (let round = 1; round <= lastRound; round++) {
    useRounds.push(round);
  }
  const completed = [];
  for (let round = 1; round <= reference.completedRounds; round++) {
    completed.push(round);
  }

  const makeEmptyCounts = () =>
    Object.fromEntries(useRounds.map((round) => [String(round), 0]));

  const rowMap = new Map();
  const totals = {
    totalLoads: 0,
    usedTotal: 0,
    unloadedUsed: 0,
    openUsed: 0,
    unloadedUnused: 0,
    openUnused: 0,
    firstUseByRound: makeEmptyCounts(),
  };

  for (const lifetime of reference.lifetimes) {
    const key = `${lifetime.loadedRound}\0${lifetime.cause}`;
    if (!rowMap.has(key)) {
      rowMap.set(key, {
        loadRound: lifetime.loadedRound,
        cause: lifetime.cause,
        totalLoads: 0,
        firstUseByRound: makeEmptyCounts(),
        usedTotal: 0,
        unloadedUsed: 0,
        openUsed: 0,
        unloadedUnused: 0,
        openUnused: 0,
      });
    }
    const row = rowMap.get(key);
    row.totalLoads += 1;
    totals.totalLoads += 1;

    if (lifetime.usedRound !== null) {
      row.usedTotal += 1;
      totals.usedTotal += 1;
      row.firstUseByRound[String(lifetime.usedRound)] += 1;
      totals.firstUseByRound[String(lifetime.usedRound)] += 1;
    }

    const isOpen = lifetime.unloadedRound === null;
    const isUsed = lifetime.usedRound !== null;
    if (isOpen && isUsed) {
      row.openUsed += 1;
      totals.openUsed += 1;
    } else if (!isOpen && isUsed) {
      row.unloadedUsed += 1;
      totals.unloadedUsed += 1;
    } else if (isOpen && !isUsed) {
      row.openUnused += 1;
      totals.openUnused += 1;
    } else {
      row.unloadedUnused += 1;
      totals.unloadedUnused += 1;
    }
  }

  const causeOrder = { user: 0, automatic: 1 };
  const rows = [...rowMap.values()].sort(
    (a, b) =>
      a.loadRound - b.loadRound || causeOrder[a.cause] - causeOrder[b.cause],
  );

  return {
    completedRounds: reference.completedRounds,
    currentRound: reference.currentRound,
    unfinishedRound: reference.unfinishedRound,
    roundStatus: {
      completed,
      unfinished: reference.unfinishedRound ? reference.currentRound : null,
    },
    useRounds,
    rows,
    totals,
  };
}

function assertPersistedAgreement(history, persisted) {
  const reference = replayReference(persisted);
  for (const round of [1, 2, 3, 4]) {
    assert.deepEqual(
      replayRoundOpeningState(history, round),
      reference.rounds.get(round),
    );
  }

  const matrixFromHistory = buildLoadUseRoundMatrix(history);
  const matrixFromPersisted = buildLoadUseRoundMatrix(persisted);
  const expectedMatrix = summarizeReferenceMatrix(reference);
  assert.deepEqual(matrixFromHistory, matrixFromPersisted);
  assert.deepEqual(matrixFromHistory, expectedMatrix);
  assertMatrixContainsCountsOnly(matrixFromHistory);

  // Adjacent round boundaries agree across the empty completed round and pending tail.
  const round2 = replayRoundOpeningState(history, 2);
  const round3 = replayRoundOpeningState(history, 3);
  const round4 = replayRoundOpeningState(history, 4);
  assert.deepEqual(round2.closing, round3.opening);
  assert.deepEqual(round3.opening, round3.closing);
  assert.deepEqual(round3.added, []);
  assert.equal(round3.completed, true);
  assert.deepEqual(round3.closing, round4.opening);
  assert.equal(round4.completed, false);

  return {
    round1: replayRoundOpeningState(history, 1),
    round2,
    round3,
    round4,
    matrix: matrixFromHistory,
  };
}

test("same-round double reacquisition agrees across replay, log reopen, empty round, pending tail, and matrix", async (t) => {
  const variantA = await createLogFixture(t, "synthetic-reacq-a");
  const variantB = await createLogFixture(t, "synthetic-reacq-b");

  // Variant A: first use occurs after both reacquisitions (attributed to second load: user).
  let logA = await variantA.openLog();
  await logA.record({ type: "load", item: reacquired, cause: "user" }); // 0
  await logA.record({ type: "load", item: steady, cause: "automatic" }); // 1
  await logA.record({ type: "round-end" }); // 2
  await logA.record({ type: "unload", item: reacquired }); // 3
  await logA.record({ type: "load", item: reacquired, cause: "automatic" }); // 4
  await logA.record({ type: "load", item: transient, cause: "user" }); // 5
  await logA.record({ type: "unload", item: reacquired }); // 6
  await logA.record({ type: "load", item: reacquired, cause: "user" }); // 7
  await logA.record({ type: "use", item: reacquired }); // 8
  await logA.record({ type: "unload", item: transient }); // 9
  await logA.record({ type: "round-end" }); // 10
  await logA.record({ type: "round-end" }); // 11 (empty completed round 3)
  await logA.record({ type: "load", item: pending, cause: "automatic" }); // 12 (pending tail round 4)

  const reopenedA = await variantA.reopenAndReadPersisted(13);
  const resultA = assertPersistedAgreement(
    reopenedA.history,
    reopenedA.persisted,
  );

  assert.deepEqual(resultA.round2, {
    round: 2,
    completed: true,
    opening: [
      { item: reacquired, eventPosition: 0, cause: "user" },
      { item: steady, eventPosition: 1, cause: "automatic" },
    ],
    added: [{ item: transient, eventPosition: 5, cause: "user" }],
    closing: [
      { item: steady, eventPosition: 1, cause: "automatic" },
      { item: reacquired, eventPosition: 7, cause: "user" },
    ],
  });
  assert.deepEqual(resultA.round4, {
    round: 4,
    completed: false,
    opening: [
      { item: steady, eventPosition: 1, cause: "automatic" },
      { item: reacquired, eventPosition: 7, cause: "user" },
    ],
    added: [{ item: pending, eventPosition: 12, cause: "automatic" }],
    closing: [
      { item: steady, eventPosition: 1, cause: "automatic" },
      { item: reacquired, eventPosition: 7, cause: "user" },
      { item: pending, eventPosition: 12, cause: "automatic" },
    ],
  });
  assert.deepEqual(resultA.matrix.rows, [
    {
      loadRound: 1,
      cause: "user",
      totalLoads: 1,
      firstUseByRound: { 1: 0, 2: 0, 3: 0, 4: 0 },
      usedTotal: 0,
      unloadedUsed: 0,
      openUsed: 0,
      unloadedUnused: 1,
      openUnused: 0,
    },
    {
      loadRound: 1,
      cause: "automatic",
      totalLoads: 1,
      firstUseByRound: { 1: 0, 2: 0, 3: 0, 4: 0 },
      usedTotal: 0,
      unloadedUsed: 0,
      openUsed: 0,
      unloadedUnused: 0,
      openUnused: 1,
    },
    {
      loadRound: 2,
      cause: "user",
      totalLoads: 2,
      firstUseByRound: { 1: 0, 2: 1, 3: 0, 4: 0 },
      usedTotal: 1,
      unloadedUsed: 0,
      openUsed: 1,
      unloadedUnused: 1,
      openUnused: 0,
    },
    {
      loadRound: 2,
      cause: "automatic",
      totalLoads: 1,
      firstUseByRound: { 1: 0, 2: 0, 3: 0, 4: 0 },
      usedTotal: 0,
      unloadedUsed: 0,
      openUsed: 0,
      unloadedUnused: 1,
      openUnused: 0,
    },
    {
      loadRound: 4,
      cause: "automatic",
      totalLoads: 1,
      firstUseByRound: { 1: 0, 2: 0, 3: 0, 4: 0 },
      usedTotal: 0,
      unloadedUsed: 0,
      openUsed: 0,
      unloadedUnused: 0,
      openUnused: 1,
    },
  ]);

  // Variant B: first use moves between the two reacquisitions (attributed to first load: automatic).
  let logB = await variantB.openLog();
  await logB.record({ type: "load", item: reacquired, cause: "user" }); // 0
  await logB.record({ type: "load", item: steady, cause: "automatic" }); // 1
  await logB.record({ type: "round-end" }); // 2
  await logB.record({ type: "unload", item: reacquired }); // 3
  await logB.record({ type: "load", item: reacquired, cause: "automatic" }); // 4
  await logB.record({ type: "use", item: reacquired }); // 5
  await logB.record({ type: "load", item: transient, cause: "user" }); // 6
  await logB.record({ type: "unload", item: reacquired }); // 7
  await logB.record({ type: "load", item: reacquired, cause: "user" }); // 8
  await logB.record({ type: "unload", item: transient }); // 9
  await logB.record({ type: "round-end" }); // 10
  await logB.record({ type: "round-end" }); // 11 (empty completed round 3)
  await logB.record({ type: "load", item: pending, cause: "automatic" }); // 12 (pending tail round 4)

  const reopenedB = await variantB.reopenAndReadPersisted(13);
  const resultB = assertPersistedAgreement(
    reopenedB.history,
    reopenedB.persisted,
  );

  assert.deepEqual(resultB.round2, {
    round: 2,
    completed: true,
    opening: [
      { item: reacquired, eventPosition: 0, cause: "user" },
      { item: steady, eventPosition: 1, cause: "automatic" },
    ],
    added: [{ item: transient, eventPosition: 6, cause: "user" }],
    closing: [
      { item: steady, eventPosition: 1, cause: "automatic" },
      { item: reacquired, eventPosition: 8, cause: "user" },
    ],
  });
  assert.deepEqual(resultB.round4, {
    round: 4,
    completed: false,
    opening: [
      { item: steady, eventPosition: 1, cause: "automatic" },
      { item: reacquired, eventPosition: 8, cause: "user" },
    ],
    added: [{ item: pending, eventPosition: 12, cause: "automatic" }],
    closing: [
      { item: steady, eventPosition: 1, cause: "automatic" },
      { item: reacquired, eventPosition: 8, cause: "user" },
      { item: pending, eventPosition: 12, cause: "automatic" },
    ],
  });
  assert.deepEqual(resultB.matrix.rows, [
    {
      loadRound: 1,
      cause: "user",
      totalLoads: 1,
      firstUseByRound: { 1: 0, 2: 0, 3: 0, 4: 0 },
      usedTotal: 0,
      unloadedUsed: 0,
      openUsed: 0,
      unloadedUnused: 1,
      openUnused: 0,
    },
    {
      loadRound: 1,
      cause: "automatic",
      totalLoads: 1,
      firstUseByRound: { 1: 0, 2: 0, 3: 0, 4: 0 },
      usedTotal: 0,
      unloadedUsed: 0,
      openUsed: 0,
      unloadedUnused: 0,
      openUnused: 1,
    },
    {
      loadRound: 2,
      cause: "user",
      totalLoads: 2,
      firstUseByRound: { 1: 0, 2: 0, 3: 0, 4: 0 },
      usedTotal: 0,
      unloadedUsed: 0,
      openUsed: 0,
      unloadedUnused: 1,
      openUnused: 1,
    },
    {
      loadRound: 2,
      cause: "automatic",
      totalLoads: 1,
      firstUseByRound: { 1: 0, 2: 1, 3: 0, 4: 0 },
      usedTotal: 1,
      unloadedUsed: 1,
      openUsed: 0,
      unloadedUnused: 0,
      openUnused: 0,
    },
    {
      loadRound: 4,
      cause: "automatic",
      totalLoads: 1,
      firstUseByRound: { 1: 0, 2: 0, 3: 0, 4: 0 },
      usedTotal: 0,
      unloadedUsed: 0,
      openUsed: 0,
      unloadedUnused: 0,
      openUnused: 1,
    },
  ]);

  // Moving the first use between acquisitions keeps final membership and causes identical.
  const membership = (entries) =>
    entries.map(({ item, cause }) => ({ item, cause }));
  assert.deepEqual(
    membership(resultA.round2.closing),
    membership(resultB.round2.closing),
  );
  assert.deepEqual(
    membership(resultA.round3.opening),
    membership(resultB.round3.opening),
  );
  assert.deepEqual(
    membership(resultA.round4.closing),
    membership(resultB.round4.closing),
  );
  assert.deepEqual(resultA.matrix.roundStatus, resultB.matrix.roundStatus);
  assert.deepEqual(resultA.matrix.totals, {
    totalLoads: 6,
    usedTotal: 1,
    unloadedUsed: 0,
    openUsed: 1,
    unloadedUnused: 3,
    openUnused: 2,
    firstUseByRound: { 1: 0, 2: 1, 3: 0, 4: 0 },
  });
  assert.deepEqual(resultB.matrix.totals, {
    totalLoads: 6,
    usedTotal: 1,
    unloadedUsed: 1,
    openUsed: 0,
    unloadedUnused: 2,
    openUnused: 3,
    firstUseByRound: { 1: 0, 2: 1, 3: 0, 4: 0 },
  });
});
