import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { catchUpSessionEvents } from "../packages/core/src/event-consumer-catchup.ts";
import { projectRoundActivity } from "../packages/core/src/round-activity.ts";
import { summarizeRoundFirstUseCohorts } from "../packages/core/src/round-first-use-cohorts.ts";
import { summarizeRoundFirstUseLatency } from "../packages/core/src/round-first-use-latency.ts";
import {
  nodeEventFiles,
  openSessionEvents,
} from "../packages/core/src/session-events.ts";

function createEventFiles() {
  const base = nodeEventFiles();
  if (process.platform !== "win32") return base;
  return {
    ...base,
    // POSIX mode bits cannot verify private directories on Windows.
    async mkdir(dir) {
      await mkdir(dir, { recursive: true });
    },
  };
}

async function createSession(t, sessionId, now) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "event-consumer-midround-reopen-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const files = createEventFiles();
  const logPath = join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
  return {
    logPath,
    open: () => openSessionEvents({ root, sessionId, files, now }),
  };
}

function projectAll(events) {
  return {
    activity: projectRoundActivity(events),
    cohorts: summarizeRoundFirstUseCohorts(events),
    latency: summarizeRoundFirstUseLatency(events),
  };
}

async function assertOnlySyntheticFields(logPath, expectedCount) {
  const raw = await readFile(logPath, "utf8");
  const lines = raw.trimEnd().split(/\r?\n/);
  assert.equal(lines.length, expectedCount);
  for (const line of lines) {
    const record = JSON.parse(line);
    if (record.type === "round-end") {
      assert.deepEqual(Object.keys(record).sort(), ["round", "time", "type"]);
    } else if (record.type === "load") {
      assert.deepEqual(Object.keys(record).sort(), [
        "cause",
        "item",
        "round",
        "time",
        "type",
      ]);
      assert.deepEqual(Object.keys(record.item).sort(), ["id", "kind"]);
    } else if (record.type === "use" || record.type === "unload") {
      assert.deepEqual(Object.keys(record).sort(), [
        "item",
        "round",
        "time",
        "type",
      ]);
      assert.deepEqual(Object.keys(record.item).sort(), ["id", "kind"]);
    } else {
      assert.fail(`Unexpected event type: ${record.type}`);
    }
  }
}

test("consumers reopened mid-round match uninterrupted replay after catchup", async (t) => {
  let tick = 0;
  const now = () => new Date(Date.UTC(2026, 11, 31, 9, 0, tick++));
  const { open, logPath } = await createSession(
    t,
    "synthetic-midround-reopen",
    now,
  );

  const skillItem = { kind: "skill", id: "synthetic-namesake" };
  const toolItem = { kind: "tool", id: "synthetic-namesake" };

  const writer = await open();
  await writer.record({ type: "load", item: skillItem, cause: "user" });

  // Reader A reopens after only the user load in unfinished round 1.
  const readerA = await open();
  const initialA = await catchUpSessionEvents({
    events: readerA,
    checkpoint: [],
  });
  assert.equal(initialA.rebuildRequired, false);
  assert.deepEqual(initialA.newEvents, writer.list());
  assert.deepEqual(projectAll(initialA.checkpoint), projectAll(writer.list()));
  assert.deepEqual(projectRoundActivity(initialA.checkpoint), [
    {
      round: 1,
      completed: false,
      userLoads: [skillItem],
      automaticLoads: [],
      unloads: [],
      firstUses: [],
    },
  ]);

  // Writer appends an automatic reload of a namesake item of another kind.
  await writer.record({ type: "load", item: toolItem, cause: "automatic" });

  // Reader B reopens after both loads in the same unfinished round 1.
  const readerB = await open();
  const initialB = await catchUpSessionEvents({
    events: readerB,
    checkpoint: [],
  });
  assert.equal(initialB.rebuildRequired, false);
  assert.deepEqual(initialB.newEvents, writer.list());
  assert.deepEqual(projectAll(initialB.checkpoint), projectAll(writer.list()));
  assert.deepEqual(projectRoundActivity(initialB.checkpoint), [
    {
      round: 1,
      completed: false,
      userLoads: [skillItem],
      automaticLoads: [toolItem],
      unloads: [],
      firstUses: [],
    },
  ]);

  // Record first use, duplicate use (must be ignored), and unload before closing round 1.
  const skillFirstUse = await writer.record({ type: "use", item: skillItem });
  assert.notEqual(skillFirstUse, null);
  const duplicateSkillUse = await writer.record({
    type: "use",
    item: skillItem,
  });
  assert.equal(duplicateSkillUse, null);
  const toolFirstUse = await writer.record({ type: "use", item: toolItem });
  assert.notEqual(toolFirstUse, null);
  await writer.record({ type: "unload", item: skillItem });
  await writer.record({ type: "unload", item: toolItem });

  // Check both consumers at the committed mid-round boundary before round-end.
  const midRoundFull = writer.list();
  const midRoundA = await catchUpSessionEvents({
    events: readerA,
    checkpoint: initialA.checkpoint,
  });
  const midRoundB = await catchUpSessionEvents({
    events: readerB,
    checkpoint: initialB.checkpoint,
  });
  assert.equal(midRoundA.rebuildRequired, false);
  assert.equal(midRoundB.rebuildRequired, false);
  assert.deepEqual(midRoundA.newEvents, midRoundFull.slice(1));
  assert.deepEqual(midRoundB.newEvents, midRoundFull.slice(2));
  assert.deepEqual(projectAll(midRoundA.checkpoint), projectAll(midRoundFull));
  assert.deepEqual(projectAll(midRoundB.checkpoint), projectAll(midRoundFull));
  assert.deepEqual(projectRoundActivity(midRoundA.checkpoint), [
    {
      round: 1,
      completed: false,
      userLoads: [skillItem],
      automaticLoads: [toolItem],
      unloads: [skillItem, toolItem],
      firstUses: [skillItem, toolItem],
    },
  ]);

  // Close round 1 and reopen a fresh uninterrupted reader C.
  await writer.record({ type: "round-end" });
  const closedFull = writer.list();
  const finalA = await catchUpSessionEvents({
    events: readerA,
    checkpoint: midRoundA.checkpoint,
  });
  const finalB = await catchUpSessionEvents({
    events: readerB,
    checkpoint: midRoundB.checkpoint,
  });
  const readerC = await open();
  const finalC = await catchUpSessionEvents({
    events: readerC,
    checkpoint: [],
  });

  for (const [result, priorLength] of [
    [finalA, midRoundA.checkpoint.length],
    [finalB, midRoundB.checkpoint.length],
    [finalC, 0],
  ]) {
    assert.equal(result.rebuildRequired, false);
    assert.deepEqual(result.checkpoint, closedFull);
    assert.deepEqual(result.newEvents, closedFull.slice(priorLength));
    assert.deepEqual(projectAll(result.checkpoint), projectAll(closedFull));
  }

  assert.deepEqual(projectRoundActivity(closedFull), [
    {
      round: 1,
      completed: true,
      userLoads: [skillItem],
      automaticLoads: [toolItem],
      unloads: [skillItem, toolItem],
      firstUses: [skillItem, toolItem],
    },
    {
      round: 2,
      completed: false,
      userLoads: [],
      automaticLoads: [],
      unloads: [],
      firstUses: [],
    },
  ]);
  assert.deepEqual(summarizeRoundFirstUseCohorts(closedFull), [
    {
      round: 1,
      cause: "automatic",
      loaded: 1,
      usedInLoadRound: 1,
      usedLater: 0,
      usedBeforeLoad: 0,
      unloadedWithoutUse: 0,
      awaitingUse: 0,
    },
    {
      round: 1,
      cause: "user",
      loaded: 1,
      usedInLoadRound: 1,
      usedLater: 0,
      usedBeforeLoad: 0,
      unloadedWithoutUse: 0,
      awaitingUse: 0,
    },
  ]);
  assert.deepEqual(
    summarizeRoundFirstUseLatency(closedFull).map((entry) => ({
      item: entry.item,
      cause: entry.cause,
      loadedRound: entry.loadedRound,
      firstUseRound: entry.firstUseRound,
      completedRoundsToFirstUse: entry.completedRoundsToFirstUse,
      state: entry.state,
    })),
    [
      {
        item: skillItem,
        cause: "user",
        loadedRound: 1,
        firstUseRound: 1,
        completedRoundsToFirstUse: 0,
        state: "used",
      },
      {
        item: toolItem,
        cause: "automatic",
        loadedRound: 1,
        firstUseRound: 1,
        completedRoundsToFirstUse: 0,
        state: "used",
      },
    ],
  );
  await assertOnlySyntheticFields(logPath, closedFull.length);
});

test("equal timestamps and skipping an empty round preserve log order", async (t) => {
  const fixedTime = "2026-12-31T10:00:00.000Z";
  const now = () => new Date(fixedTime);
  const { open, logPath } = await createSession(
    t,
    "synthetic-equal-time-empty-round",
    now,
  );

  const skillItem = { kind: "skill", id: "synthetic-shared" };
  const toolItem = { kind: "tool", id: "synthetic-shared" };

  const writer = await open();
  await writer.record({ type: "load", item: skillItem, cause: "user" });

  // Reader A captures only the first event and will not catch up until round 3 starts.
  const readerA = await open();
  const initialA = await catchUpSessionEvents({
    events: readerA,
    checkpoint: [],
  });
  assert.equal(initialA.rebuildRequired, false);

  await writer.record({ type: "load", item: toolItem, cause: "automatic" });

  // Reader B captures both loads and will catch up after round 2 (empty) closes.
  const readerB = await open();
  const initialB = await catchUpSessionEvents({
    events: readerB,
    checkpoint: [],
  });
  assert.equal(initialB.rebuildRequired, false);

  // Record first use in reverse order from loads, with identical timestamps.
  assert.notEqual(await writer.record({ type: "use", item: toolItem }), null);
  assert.equal(await writer.record({ type: "use", item: toolItem }), null);
  assert.notEqual(await writer.record({ type: "use", item: skillItem }), null);
  await writer.record({ type: "unload", item: toolItem });
  await writer.record({ type: "unload", item: skillItem });
  // Close round 1, then immediately close an entirely empty round 2.
  await writer.record({ type: "round-end" });
  await writer.record({ type: "round-end" });

  const afterEmptyRound = writer.list();
  assert.equal(
    afterEmptyRound.every((event) => event.time === fixedTime),
    true,
  );

  // Reader B catches up directly across the end of round 1 and the empty round 2.
  const caughtB = await catchUpSessionEvents({
    events: readerB,
    checkpoint: initialB.checkpoint,
  });
  assert.equal(caughtB.rebuildRequired, false);
  assert.deepEqual(caughtB.newEvents, afterEmptyRound.slice(2));
  assert.deepEqual(caughtB.checkpoint, afterEmptyRound);
  assert.deepEqual(projectAll(caughtB.checkpoint), projectAll(afterEmptyRound));

  // Record a single user load in round 3 so reader A skips all of empty round 2.
  await writer.record({ type: "load", item: skillItem, cause: "user" });
  const finalLog = writer.list();
  const caughtA = await catchUpSessionEvents({
    events: readerA,
    checkpoint: initialA.checkpoint,
  });
  assert.equal(caughtA.rebuildRequired, false);
  assert.deepEqual(caughtA.newEvents, finalLog.slice(1));
  assert.deepEqual(caughtA.checkpoint, finalLog);
  assert.deepEqual(projectAll(caughtA.checkpoint), projectAll(finalLog));

  // Uninterrupted reopen must match reader A identically.
  const uninterrupted = await open();
  assert.deepEqual(uninterrupted.list(), finalLog);
  assert.deepEqual(projectAll(uninterrupted.list()), projectAll(finalLog));

  // Ordering comes from the log: tool first-use precedes skill despite equal timestamps.
  assert.deepEqual(projectRoundActivity(finalLog), [
    {
      round: 1,
      completed: true,
      userLoads: [skillItem],
      automaticLoads: [toolItem],
      unloads: [toolItem, skillItem],
      firstUses: [toolItem, skillItem],
    },
    {
      round: 2,
      completed: true,
      userLoads: [],
      automaticLoads: [],
      unloads: [],
      firstUses: [],
    },
    {
      round: 3,
      completed: false,
      userLoads: [skillItem],
      automaticLoads: [],
      unloads: [],
      firstUses: [],
    },
  ]);

  // No extra round or first use is invented for the empty round or duplicate use.
  assert.deepEqual(summarizeRoundFirstUseCohorts(finalLog), [
    {
      round: 1,
      cause: "automatic",
      loaded: 1,
      usedInLoadRound: 1,
      usedLater: 0,
      usedBeforeLoad: 0,
      unloadedWithoutUse: 0,
      awaitingUse: 0,
    },
    {
      round: 1,
      cause: "user",
      loaded: 1,
      usedInLoadRound: 1,
      usedLater: 0,
      usedBeforeLoad: 0,
      unloadedWithoutUse: 0,
      awaitingUse: 0,
    },
    {
      round: 3,
      cause: "user",
      loaded: 1,
      usedInLoadRound: 0,
      usedLater: 0,
      usedBeforeLoad: 1,
      unloadedWithoutUse: 0,
      awaitingUse: 0,
    },
  ]);
  assert.deepEqual(
    summarizeRoundFirstUseLatency(finalLog).map((entry) => ({
      item: entry.item,
      cause: entry.cause,
      loadedRound: entry.loadedRound,
      loadedTime: entry.loadedTime,
      firstUseRound: entry.firstUseRound,
      firstUseTime: entry.firstUseTime,
      completedRoundsToFirstUse: entry.completedRoundsToFirstUse,
      state: entry.state,
    })),
    [
      {
        item: skillItem,
        cause: "user",
        loadedRound: 1,
        loadedTime: fixedTime,
        firstUseRound: 1,
        firstUseTime: fixedTime,
        completedRoundsToFirstUse: 0,
        state: "used",
      },
      {
        item: toolItem,
        cause: "automatic",
        loadedRound: 1,
        loadedTime: fixedTime,
        firstUseRound: 1,
        firstUseTime: fixedTime,
        completedRoundsToFirstUse: 0,
        state: "used",
      },
      {
        item: skillItem,
        cause: "user",
        loadedRound: 3,
        loadedTime: fixedTime,
        firstUseRound: null,
        firstUseTime: null,
        completedRoundsToFirstUse: null,
        state: "awaiting-first-use",
      },
    ],
  );
  await assertOnlySyntheticFields(logPath, finalLog.length);
});
