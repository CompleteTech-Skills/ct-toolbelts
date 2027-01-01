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
import { catchUpSessionEvents } from "../packages/core/src/event-consumer-catchup.ts";
import { createEventLogRoundSeek } from "../packages/core/src/event-log-round-seek.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const BASE_TIME_MS = Date.UTC(2026, 11, 30, 12, 0, 0);

function sessionFilePath(root, sessionId) {
  return join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
}

function createClock(startTick = 0) {
  let tick = startTick;
  return () => new Date(BASE_TIME_MS + tick++ * 1000);
}

async function createTempRoot(t) {
  const raw = await mkdtemp(join(tmpdir(), "event-reopen-first-use-loss-"));
  const root = await realpath(raw);
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

function createFaultableEventFiles() {
  const locks = new Map();
  let nextAppendError = null;
  const stats = {
    appendAttempts: 0,
    appendFailures: 0,
    bytesCommitted: 0,
  };

  return {
    stats,
    failNextAppend(error) {
      nextAppendError = error;
    },
    async mkdir(dir) {
      await mkdir(dir, { recursive: true });
    },
    async read(file) {
      try {
        return await readFile(file, "utf8");
      } catch (error) {
        if (error && error.code === "ENOENT") return null;
        throw error;
      }
    },
    async append(file, text) {
      stats.appendAttempts++;
      if (nextAppendError !== null) {
        const error = nextAppendError;
        nextAppendError = null;
        stats.appendFailures++;
        throw error;
      }
      await appendFile(file, text, "utf8");
      stats.bytesCommitted += Buffer.byteLength(text, "utf8");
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

async function readDiskText(file) {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if (error && error.code === "ENOENT") return "";
    throw error;
  }
}

async function readDiskEvents(file) {
  const raw = await readDiskText(file);
  if (raw.length === 0) return { raw, events: [] };
  assert.equal(raw.endsWith("\n") || raw.endsWith("\r\n"), true);
  const events = raw
    .split(/\r?\n/u)
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line));
  return { raw, events };
}

function assertSyntheticEventSchema(raw, events) {
  const allowedKinds = new Set(["skill", "tool", "belt"]);
  const allowedCauses = new Set(["user", "automatic"]);

  for (const event of events) {
    assert.equal(typeof event, "object");
    assert.notEqual(event, null);
    assert.equal(Array.isArray(event), false);

    const expectedKeys =
      event.type === "round-end"
        ? ["round", "time", "type"]
        : event.type === "load"
          ? ["cause", "item", "round", "time", "type"]
          : ["item", "round", "time", "type"];
    assert.deepEqual(Object.keys(event).sort(), expectedKeys);

    if ("item" in event) {
      assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
      assert.equal(allowedKinds.has(event.item.kind), true);
      assert.equal(typeof event.item.id, "string");
      assert.equal(event.item.id.length > 0, true);
    }
    if (event.type === "load") {
      assert.equal(allowedCauses.has(event.cause), true);
    }

    assert.equal(typeof event.time, "string");
    assert.equal(Number.isFinite(Date.parse(event.time)), true);
    assert.equal(new Date(event.time).toISOString(), event.time);
    assert.equal(Number.isSafeInteger(event.round) && event.round >= 1, true);
  }

  assert.equal(
    /conversation|message|prompt|transcript|content|body/iu.test(raw),
    false,
  );
}

function summarize(events) {
  return events.map((event) => [
    event.type,
    event.item?.kind ?? null,
    event.item?.id ?? null,
    event.cause ?? null,
    event.round,
  ]);
}

test("reopening after a failed first-use append preserves committed replay, deduplicates retry, retains reload cause, and matches round seek and catchup views", async (t) => {
  const root = await createTempRoot(t);
  const files = createFaultableEventFiles();
  const sessionId = "synthetic-session-first-use-write-loss";
  const path = sessionFilePath(root, sessionId);
  const now = createClock(0);

  const primarySkill = { kind: "skill", id: "skill:synthetic-primary" };
  const unrelatedTool = {
    kind: "tool",
    id: "server-beta/check-synthetic-unrelated",
  };

  // Phase 1: record initial loads and capture the last good checkpoint.
  const writer = await openSessionEvents({ root, sessionId, files, now });
  await writer.record({ type: "load", item: primarySkill, cause: "user" });
  await writer.record({
    type: "load",
    item: unrelatedTool,
    cause: "automatic",
  });

  const checkpoint1 = await catchUpSessionEvents({ events: writer });
  assert.equal(checkpoint1.rebuildRequired, false);
  assert.deepEqual(checkpoint1.newEvents, writer.list());

  const incrementalSeek = createEventLogRoundSeek(checkpoint1.checkpoint);
  const beforeFaultDisk = await readDiskEvents(path);
  const bytesBeforeFault = files.stats.bytesCommitted;
  assert.equal(beforeFaultDisk.events.length, 2);
  assertSyntheticEventSchema(beforeFaultDisk.raw, beforeFaultDisk.events);

  // Phase 2: inject a deterministic write error before committing first use.
  const writeError = Object.assign(
    new Error("deterministic append failure before commit"),
    { code: "EIO" },
  );
  files.failNextAppend(writeError);

  await assert.rejects(
    () => writer.record({ type: "use", item: primarySkill }),
    (error) =>
      error === writeError &&
      error.code === "EIO" &&
      /deterministic append failure before commit/.test(error.message),
  );

  // No bytes were committed and replay/views still show only the loaded state.
  const afterFaultDisk = await readDiskEvents(path);
  assert.equal(afterFaultDisk.raw, beforeFaultDisk.raw);
  assert.equal(files.stats.bytesCommitted, bytesBeforeFault);
  assert.equal(files.stats.appendFailures, 1);
  assert.deepEqual(writer.list(), beforeFaultDisk.events);
  assert.deepEqual(await writer.refresh(), beforeFaultDisk.events);

  const catchupAfterFault = await catchUpSessionEvents({
    events: writer,
    checkpoint: checkpoint1.checkpoint,
  });
  assert.equal(catchupAfterFault.rebuildRequired, false);
  assert.deepEqual(catchupAfterFault.newEvents, []);
  assert.deepEqual(catchupAfterFault.checkpoint, checkpoint1.checkpoint);
  assert.deepEqual(incrementalSeek.getRound(1), {
    status: "unfinished",
    events: checkpoint1.checkpoint,
  });

  // Phase 3: reopen another reader and retry the same first use.
  const reopened = await openSessionEvents({ root, sessionId, files, now });
  assert.deepEqual(reopened.list(), beforeFaultDisk.events);

  const retriedUse = await reopened.record({ type: "use", item: primarySkill });
  assert.notEqual(retriedUse, null);
  assert.equal(retriedUse.type, "use");
  assert.deepEqual(retriedUse.item, primarySkill);
  assert.equal(retriedUse.round, 1);

  // Repeating the same use for that load lifetime appends nothing.
  const attemptsAfterRetry = files.stats.appendAttempts;
  assert.equal(
    await reopened.record({ type: "use", item: primarySkill }),
    null,
  );
  assert.equal(files.stats.appendAttempts, attemptsAfterRetry);

  // Use the unrelated server-qualified tool once and finish round 1.
  const toolUse = await reopened.record({ type: "use", item: unrelatedTool });
  assert.notEqual(toolUse, null);
  assert.deepEqual(toolUse.item, unrelatedTool);
  assert.equal(toolUse.round, 1);
  assert.equal(
    await reopened.record({ type: "use", item: unrelatedTool }),
    null,
  );

  const round1End = await reopened.record({ type: "round-end" });
  assert.equal(round1End.round, 1);

  // Original writer observes committed state when refreshed.
  assert.deepEqual(await writer.refresh(), reopened.list());

  const catchupAfterRound1 = await catchUpSessionEvents({
    events: reopened,
    checkpoint: checkpoint1.checkpoint,
  });
  assert.equal(catchupAfterRound1.rebuildRequired, false);
  assert.deepEqual(
    summarize(catchupAfterRound1.newEvents),
    summarize([retriedUse, toolUse, round1End]),
  );
  for (const event of catchupAfterRound1.newEvents) {
    incrementalSeek.append(event);
  }
  assert.deepEqual(incrementalSeek.getRound(1), {
    status: "completed",
    events: catchupAfterRound1.checkpoint,
  });
  assert.deepEqual(incrementalSeek.getRound(2), {
    status: "unfinished",
    events: [],
  });
  assert.deepEqual(incrementalSeek.getRound(3), { status: "missing" });

  // Phase 4: unload and automatically reload primarySkill in round 2.
  const unloadPrimary = await reopened.record({
    type: "unload",
    item: primarySkill,
  });
  assert.equal(unloadPrimary.round, 2);

  const autoReloadPrimary = await reopened.record({
    type: "load",
    item: primarySkill,
    cause: "automatic",
  });
  assert.equal(autoReloadPrimary.round, 2);
  assert.equal(autoReloadPrimary.cause, "automatic");

  // First use remains deduplicated after reload for the same item.
  const attemptsBeforeReloadUse = files.stats.appendAttempts;
  assert.equal(
    await reopened.record({ type: "use", item: primarySkill }),
    null,
  );
  assert.equal(files.stats.appendAttempts, attemptsBeforeReloadUse);

  const round2End = await reopened.record({ type: "round-end" });
  assert.equal(round2End.round, 2);

  // Phase 5: final reopen and compare sequential replay, round seek, and catchup.
  const finalReader = await openSessionEvents({ root, sessionId, files, now });
  const finalDisk = await readDiskEvents(path);
  assertSyntheticEventSchema(finalDisk.raw, finalDisk.events);

  const sequentialReplay = finalReader.list();
  assert.deepEqual(sequentialReplay, finalDisk.events);

  const catchupFinal = await catchUpSessionEvents({
    events: finalReader,
    checkpoint: catchupAfterRound1.checkpoint,
  });
  assert.equal(catchupFinal.rebuildRequired, false);
  assert.deepEqual(
    summarize(catchupFinal.newEvents),
    summarize([unloadPrimary, autoReloadPrimary, round2End]),
  );
  assert.deepEqual(catchupFinal.checkpoint, sequentialReplay);

  for (const event of catchupFinal.newEvents) {
    incrementalSeek.append(event);
  }
  const freshSeek = createEventLogRoundSeek(sequentialReplay);

  const round1View = incrementalSeek.getRound(1);
  const round2View = incrementalSeek.getRound(2);
  assert.deepEqual(round1View, freshSeek.getRound(1));
  assert.deepEqual(round2View, freshSeek.getRound(2));
  assert.equal(round1View.status, "completed");
  assert.equal(round2View.status, "completed");
  assert.deepEqual(incrementalSeek.getRound(3), {
    status: "unfinished",
    events: [],
  });
  assert.deepEqual(incrementalSeek.getRound(4), { status: "missing" });
  assert.deepEqual(
    [...round1View.events, ...round2View.events],
    sequentialReplay,
  );

  // Verify exact event history, single first use per item, and distinct load causes.
  assert.deepEqual(summarize(sequentialReplay), [
    ["load", "skill", primarySkill.id, "user", 1],
    ["load", "tool", unrelatedTool.id, "automatic", 1],
    ["use", "skill", primarySkill.id, null, 1],
    ["use", "tool", unrelatedTool.id, null, 1],
    ["round-end", null, null, null, 1],
    ["unload", "skill", primarySkill.id, null, 2],
    ["load", "skill", primarySkill.id, "automatic", 2],
    ["round-end", null, null, null, 2],
  ]);

  const primaryUses = sequentialReplay.filter(
    (event) =>
      event.type === "use" &&
      event.item.kind === primarySkill.kind &&
      event.item.id === primarySkill.id,
  );
  assert.equal(primaryUses.length, 1);
  const unrelatedUses = sequentialReplay.filter(
    (event) =>
      event.type === "use" &&
      event.item.kind === unrelatedTool.kind &&
      event.item.id === unrelatedTool.id,
  );
  assert.equal(unrelatedUses.length, 1);

  const primaryLoads = sequentialReplay.filter(
    (event) =>
      event.type === "load" &&
      event.item.kind === primarySkill.kind &&
      event.item.id === primarySkill.id,
  );
  assert.deepEqual(
    primaryLoads.map((event) => ({ round: event.round, cause: event.cause })),
    [
      { round: 1, cause: "user" },
      { round: 2, cause: "automatic" },
    ],
  );
});

test("failed first-use append does not block an unrelated server-qualified tool in the same round", async (t) => {
  const root = await createTempRoot(t);
  const files = createFaultableEventFiles();
  const sessionId = "synthetic-session-unrelated-tool-isolation";
  const path = sessionFilePath(root, sessionId);
  const now = createClock(100);

  const primarySkill = { kind: "skill", id: "skill:synthetic-isolated" };
  const unrelatedTool = {
    kind: "tool",
    id: "server-gamma/inspect-synthetic-item",
  };

  const writer = await openSessionEvents({ root, sessionId, files, now });
  await writer.record({ type: "load", item: primarySkill, cause: "user" });
  await writer.record({
    type: "load",
    item: unrelatedTool,
    cause: "automatic",
  });

  const checkpoint = await catchUpSessionEvents({ events: writer });
  const beforeFault = await readDiskEvents(path);

  files.failNextAppend(
    Object.assign(new Error("deterministic write error"), { code: "ENOSPC" }),
  );
  await assert.rejects(
    () => writer.record({ type: "use", item: primarySkill }),
    /deterministic write error/,
  );
  assert.equal((await readDiskEvents(path)).raw, beforeFault.raw);

  // An unrelated reader can still record first use for the distinct tool ID.
  const reader = await openSessionEvents({ root, sessionId, files, now });
  const toolUse = await reader.record({ type: "use", item: unrelatedTool });
  assert.equal(toolUse.round, 1);
  assert.deepEqual(toolUse.item, unrelatedTool);

  // Using an unloaded item is rejected without committing any bytes.
  const diskBeforeDenied = await readDiskEvents(path);
  const attemptsBeforeDenied = files.stats.appendAttempts;
  await assert.rejects(
    () =>
      reader.record({
        type: "use",
        item: { kind: "tool", id: "server-gamma/not-loaded" },
      }),
    /Cannot use an item that is not loaded/,
  );
  assert.equal(files.stats.appendAttempts, attemptsBeforeDenied);
  assert.equal((await readDiskEvents(path)).raw, diskBeforeDenied.raw);

  const catchup = await catchUpSessionEvents({
    events: reader,
    checkpoint: checkpoint.checkpoint,
  });
  assert.equal(catchup.rebuildRequired, false);
  assert.deepEqual(summarize(catchup.newEvents), [
    ["use", "tool", unrelatedTool.id, null, 1],
  ]);

  const seek = createEventLogRoundSeek(catchup.checkpoint);
  assert.deepEqual(seek.getRound(1), {
    status: "unfinished",
    events: reader.list(),
  });
  assertSyntheticEventSchema(diskBeforeDenied.raw, reader.list());
});
