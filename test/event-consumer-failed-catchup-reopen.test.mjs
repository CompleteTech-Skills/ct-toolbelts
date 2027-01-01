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
import { openSessionEvents } from "../packages/core/src/session-events.ts";
import { catchUpSessionEvents } from "../packages/core/src/event-consumer-catchup.ts";
import { projectRoundActivity } from "../packages/core/src/round-activity.ts";
import { getRoundCatchupCorrections } from "../packages/core/src/round-catchup-corrections.ts";

const itemA = { kind: "skill", id: "skill:alpha" };
const itemB = { kind: "tool", id: "tool:server/beta" };

function eventFilePath(root, sessionId) {
  return join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
}

function createControlledEventFiles() {
  const locks = new Map();
  let readHook = null;
  let appendCount = 0;
  let truncateCount = 0;

  return {
    files: {
      async mkdir(path) {
        await mkdir(path, { recursive: true });
      },
      async read(path) {
        if (readHook) await readHook(path);
        try {
          return await readFile(path, "utf8");
        } catch (error) {
          if (error?.code === "ENOENT") return null;
          throw error;
        }
      },
      async append(path, text) {
        appendCount += 1;
        await appendFile(path, text, "utf8");
      },
      async truncate(path, byteLength) {
        truncateCount += 1;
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
    },
    setReadHook(hook) {
      readHook = hook;
    },
    mutationCounts() {
      return { appendCount, truncateCount };
    },
  };
}

function createClock(startIso = "2026-12-30T12:00:00.000Z") {
  let ms = Date.parse(startIso);
  return () => {
    const current = new Date(ms);
    ms += 1000;
    return current;
  };
}

async function createTempRoot(t, prefix) {
  const raw = await mkdtemp(join(tmpdir(), prefix));
  const root = await realpath(raw);
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

function assertOnlyDocumentedFields(rawText) {
  assert.ok(rawText.endsWith("\n"), "persisted log must end with newline");
  const lines = rawText.split("\n").slice(0, -1);
  assert.ok(lines.length > 0, "persisted log must contain records");

  for (const line of lines) {
    assert.ok(line.length > 0, "persisted log must not contain blank lines");
    const record = JSON.parse(line);
    const keys = Object.keys(record).sort();

    if (record.type === "load") {
      assert.deepEqual(keys, ["cause", "item", "round", "time", "type"]);
      assert.ok(record.cause === "user" || record.cause === "automatic");
      assert.deepEqual(Object.keys(record.item).sort(), ["id", "kind"]);
    } else if (record.type === "unload" || record.type === "use") {
      assert.deepEqual(keys, ["item", "round", "time", "type"]);
      assert.deepEqual(Object.keys(record.item).sort(), ["id", "kind"]);
    } else if (record.type === "round-end") {
      assert.deepEqual(keys, ["round", "time", "type"]);
    } else {
      assert.fail(`Unexpected event type: ${String(record.type)}`);
    }

    assert.equal(typeof record.time, "string");
    assert.equal(new Date(record.time).toISOString(), record.time);
    assert.ok(Number.isSafeInteger(record.round) && record.round >= 1);
  }
}

function summarizeCompletedAndFirstUses(events) {
  const rounds = projectRoundActivity(events);
  return {
    completedRounds: rounds
      .filter((round) => round.completed)
      .map((round) => round.round),
    firstUses: rounds.map((round) => ({
      round: round.round,
      items: round.firstUses.map(({ kind, id }) => ({ kind, id })),
    })),
    loads: rounds.map((round) => ({
      round: round.round,
      userLoads: round.userLoads.map(({ kind, id }) => ({ kind, id })),
      automaticLoads: round.automaticLoads.map(({ kind, id }) => ({
        kind,
        id,
      })),
    })),
  };
}

test("failed catchup read does not acknowledge unseen events across unload, automatic reload, and reopen", async (t) => {
  const root = await createTempRoot(t, "event-failed-catchup-reopen-");
  const sessionId = "failed-catchup-session";
  const path = eventFilePath(root, sessionId);
  const store = createControlledEventFiles();
  const now = createClock();
  const open = () =>
    openSessionEvents({ root, sessionId, files: store.files, now });

  // Writer records the initial user load.
  const writer = await open();
  const userLoad = await writer.record({
    type: "load",
    item: itemA,
    cause: "user",
  });
  assert.equal(userLoad?.cause, "user");
  assert.equal(userLoad?.round, 1);

  // Consumer 1 (paused reader) and Consumer 2 (continuous reader) sync at the user load.
  const pausedReader = await open();
  const liveConsumer = await open();

  let pausedCatchup = await catchUpSessionEvents({
    events: pausedReader,
    checkpoint: [],
  });
  assert.equal(pausedCatchup.rebuildRequired, false);
  assert.equal(pausedCatchup.newEvents.length, 1);
  let pausedCheckpoint = pausedCatchup.checkpoint;

  let liveCatchup = await catchUpSessionEvents({
    events: liveConsumer,
    checkpoint: [],
  });
  assert.equal(liveCatchup.rebuildRequired, false);
  let liveCheckpoint = liveCatchup.checkpoint;

  // Writer ends round 1, unloads the item, automatically reloads it, records first use, and ends round 2.
  const round1End = await writer.record({ type: "round-end" });
  const unloadA = await writer.record({ type: "unload", item: itemA });
  const autoReloadA = await writer.record({
    type: "load",
    item: itemA,
    cause: "automatic",
  });
  const useA = await writer.record({ type: "use", item: itemA });
  const round2End = await writer.record({ type: "round-end" });

  assert.equal(round1End?.round, 1);
  assert.equal(unloadA?.round, 2);
  assert.equal(autoReloadA?.cause, "automatic");
  assert.equal(autoReloadA?.round, 2);
  assert.equal(useA?.round, 2);
  assert.equal(round2End?.round, 2);

  // Consumer 2 never pauses and catches up cleanly.
  liveCatchup = await catchUpSessionEvents({
    events: liveConsumer,
    checkpoint: liveCheckpoint,
  });
  assert.equal(liveCatchup.rebuildRequired, false);
  assert.equal(liveCatchup.newEvents.length, 5);
  liveCheckpoint = liveCatchup.checkpoint;

  // Interrupt the paused reader during catchup with a controlled read failure.
  const readFailure = new Error("simulated storage read failure");
  const snapshotBeforeFailure = await readFile(path, "utf8");
  const mutationsBeforeFailure = store.mutationCounts();
  let readAttemptsDuringFailure = 0;

  store.setReadHook(async () => {
    readAttemptsDuringFailure += 1;
    throw readFailure;
  });

  await assert.rejects(
    catchUpSessionEvents({
      events: pausedReader,
      checkpoint: pausedCheckpoint,
    }),
    (error) => error === readFailure,
  );
  assert.equal(readAttemptsDuringFailure, 1);

  // A failed read must not acknowledge unseen events or mutate the durable file.
  assert.deepEqual(pausedReader.list(), [userLoad]);
  assert.deepEqual(pausedCheckpoint, [userLoad]);
  assert.deepEqual(store.mutationCounts(), mutationsBeforeFailure);
  assert.equal(await readFile(path, "utf8"), snapshotBeforeFailure);

  // Clear the read failure, reopen a fresh handle, and compare with Consumer 2 and a clean replay.
  store.setReadHook(null);

  const reopenedReader = await open();
  pausedCatchup = await catchUpSessionEvents({
    events: reopenedReader,
    checkpoint: pausedCheckpoint,
  });
  assert.equal(pausedCatchup.rebuildRequired, false);
  assert.deepEqual(pausedCatchup.newEvents, [
    round1End,
    unloadA,
    autoReloadA,
    useA,
    round2End,
  ]);
  pausedCheckpoint = pausedCatchup.checkpoint;

  // Also ensure the original paused handle sees the same unseen events once it retries.
  const retriedPaused = await catchUpSessionEvents({
    events: pausedReader,
    checkpoint: [userLoad],
  });
  assert.equal(retriedPaused.rebuildRequired, false);
  assert.deepEqual(retriedPaused.checkpoint, pausedCheckpoint);

  const cleanReplay = await open();
  const cleanHistory = cleanReplay.list();
  const cleanSummary = summarizeCompletedAndFirstUses(cleanHistory);

  assert.deepEqual(pausedCheckpoint, cleanHistory);
  assert.deepEqual(liveCheckpoint, cleanHistory);
  assert.deepEqual(
    summarizeCompletedAndFirstUses(pausedCheckpoint),
    cleanSummary,
  );
  assert.deepEqual(
    summarizeCompletedAndFirstUses(liveCheckpoint),
    cleanSummary,
  );
  assert.deepEqual(cleanSummary.completedRounds, [1, 2]);
  assert.deepEqual(cleanSummary.firstUses, [
    { round: 1, items: [] },
    { round: 2, items: [itemA] },
    { round: 3, items: [] },
  ]);
  assert.deepEqual(cleanSummary.loads, [
    { round: 1, userLoads: [itemA], automaticLoads: [] },
    { round: 2, userLoads: [], automaticLoads: [itemA] },
    { round: 3, userLoads: [], automaticLoads: [] },
  ]);

  // Verify persisted records contain only the documented event fields.
  const persistedText = await readFile(path, "utf8");
  assertOnlyDocumentedFields(persistedText);
});

test("round catchup corrections reject on failed read and match clean replay after reopening", async (t) => {
  const root = await createTempRoot(t, "event-failed-corrections-reopen-");
  const sessionId = "failed-corrections-session";
  const path = eventFilePath(root, sessionId);
  const store = createControlledEventFiles();
  const now = createClock();
  const open = () =>
    openSessionEvents({ root, sessionId, files: store.files, now });

  const writer = await open();
  const initialLoad = await writer.record({
    type: "load",
    item: itemA,
    cause: "user",
  });

  const pausedReader = await open();
  const liveConsumer = await open();

  let pausedCheckpoint = (
    await getRoundCatchupCorrections({
      events: pausedReader,
      checkpoint: [],
    })
  ).checkpoint;
  let liveCheckpoint = (
    await getRoundCatchupCorrections({
      events: liveConsumer,
      checkpoint: [],
    })
  ).checkpoint;

  // Writer completes round 1, unloads and automatically reloads itemA, uses itemA, and loads/uses itemB.
  await writer.record({ type: "round-end" });
  await writer.record({ type: "unload", item: itemA });
  await writer.record({ type: "load", item: itemA, cause: "automatic" });
  await writer.record({ type: "use", item: itemA });
  await writer.record({ type: "load", item: itemB, cause: "user" });
  await writer.record({ type: "use", item: itemB });
  await writer.record({ type: "round-end" });

  // Live consumer observes the full progression without interruption.
  const liveCorrections = await getRoundCatchupCorrections({
    events: liveConsumer,
    checkpoint: liveCheckpoint,
  });
  liveCheckpoint = liveCorrections.checkpoint;
  assert.equal(liveCorrections.rebuildRequired, false);

  // Interrupt paused reader on catchup.
  const fault = new Error("read interrupted during corrections");
  store.setReadHook(async () => {
    throw fault;
  });
  await assert.rejects(
    getRoundCatchupCorrections({
      events: pausedReader,
      checkpoint: pausedCheckpoint,
    }),
    (error) => error === fault,
  );
  assert.deepEqual(pausedReader.list(), [initialLoad]);
  assert.deepEqual(pausedCheckpoint, [initialLoad]);

  // Recover by reopening a fresh reader with the last acknowledged checkpoint.
  store.setReadHook(null);
  const reopened = await open();
  const recovered = await getRoundCatchupCorrections({
    events: reopened,
    checkpoint: pausedCheckpoint,
  });
  assert.equal(recovered.rebuildRequired, false);
  assert.deepEqual(
    recovered.revised.map(({ round, newlyCompleted, activityChanged }) => ({
      round,
      newlyCompleted,
      activityChanged,
    })),
    [{ round: 1, newlyCompleted: true, activityChanged: false }],
  );
  assert.deepEqual(
    recovered.added.map(({ round, completed }) => ({ round, completed })),
    [
      { round: 2, completed: true },
      { round: 3, completed: false },
    ],
  );

  const cleanReplay = await open();
  assert.deepEqual(
    summarizeCompletedAndFirstUses(recovered.checkpoint),
    summarizeCompletedAndFirstUses(cleanReplay.list()),
  );
  assert.deepEqual(
    summarizeCompletedAndFirstUses(liveCheckpoint),
    summarizeCompletedAndFirstUses(cleanReplay.list()),
  );

  const persistedText = await readFile(path, "utf8");
  assertOnlyDocumentedFields(persistedText);
});

test("subsequent writes after a failed read remain ordered and deduplicate first uses on reopen", async (t) => {
  const root = await createTempRoot(t, "event-failed-catchup-later-writes-");
  const sessionId = "failed-catchup-later-writes";
  const path = eventFilePath(root, sessionId);
  const store = createControlledEventFiles();
  const now = createClock();
  const open = () =>
    openSessionEvents({ root, sessionId, files: store.files, now });

  const writer = await open();
  await writer.record({ type: "load", item: itemA, cause: "user" });

  const pausedReader = await open();
  const initialCheckpoint = (
    await catchUpSessionEvents({ events: pausedReader, checkpoint: [] })
  ).checkpoint;

  // Writer completes round 1 and reloads itemA automatically.
  await writer.record({ type: "round-end" });
  await writer.record({ type: "unload", item: itemA });
  await writer.record({ type: "load", item: itemA, cause: "automatic" });

  // First catchup fails.
  const firstFault = new Error("transient read failure");
  store.setReadHook(async () => {
    throw firstFault;
  });
  await assert.rejects(
    catchUpSessionEvents({
      events: pausedReader,
      checkpoint: initialCheckpoint,
    }),
    (error) => error === firstFault,
  );
  assert.equal(pausedReader.list().length, 1);

  // Writer advances further while the reader is still behind.
  store.setReadHook(null);
  const firstUse = await writer.record({ type: "use", item: itemA });
  assert.notEqual(firstUse, null);
  const duplicateUse = await writer.record({ type: "use", item: itemA });
  assert.equal(duplicateUse, null);
  await writer.record({ type: "round-end" });

  // Reopen cleanly and verify the paused reader recovers every unseen event once.
  const reopened = await open();
  const recovered = await catchUpSessionEvents({
    events: reopened,
    checkpoint: initialCheckpoint,
  });
  assert.equal(recovered.rebuildRequired, false);
  assert.equal(recovered.newEvents.length, 5);
  assert.deepEqual(
    recovered.newEvents.map((event) => ({
      type: event.type,
      round: event.round,
      ...(event.type === "load" ? { cause: event.cause } : {}),
    })),
    [
      { type: "round-end", round: 1 },
      { type: "unload", round: 2 },
      { type: "load", round: 2, cause: "automatic" },
      { type: "use", round: 2 },
      { type: "round-end", round: 2 },
    ],
  );

  const cleanReplay = await open();
  assert.deepEqual(recovered.checkpoint, cleanReplay.list());
  assert.deepEqual(
    summarizeCompletedAndFirstUses(recovered.checkpoint),
    summarizeCompletedAndFirstUses(cleanReplay.list()),
  );
  assertOnlyDocumentedFields(await readFile(path, "utf8"));
});
