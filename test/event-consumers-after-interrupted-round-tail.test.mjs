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
import { projectRoundActivity } from "../packages/core/src/round-activity.ts";
import { getRoundCatchupCorrections } from "../packages/core/src/round-catchup-corrections.ts";
import { summarizeRoundFirstUseCohorts } from "../packages/core/src/round-first-use-cohorts.ts";
import { summarizeRoundFirstUseLatency } from "../packages/core/src/round-first-use-latency.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const reloadedSkill = { kind: "skill", id: "caf\u00e9-\u03b1-reload" };
const pendingTool = { kind: "tool", id: "\u5de5\u5177-\u4e2d-\u{1f680}" };
const usedBelt = { kind: "belt", id: "b\u00e9-\u7a33-\u{1f9f5}" };
const unrelatedItem = { kind: "skill", id: "other-\u03b2-\u4e2d" };

const targetSessionId = "synthetic-target-round-tail";
const unrelatedSessionId = "synthetic-unrelated-session";
const conversationText = "synthetic private conversation text";

const sessionPath = (root, sessionId) =>
  join(root, `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`);

function createClock(startTick = 0) {
  let tick = startTick;
  return () => new Date(Date.UTC(2026, 11, 31, 12, 0, tick++));
}

function createFileFixture() {
  const locks = new Map();
  const truncations = [];

  const files = {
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
    append: (path, text) => appendFile(path, text, "utf8"),
    async truncate(path, byteLength) {
      truncations.push({ path, byteLength });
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

  return { files, truncations };
}

async function writeTargetPrefix(root, files, clock) {
  const writer = await openSessionEvents({
    root,
    sessionId: targetSessionId,
    files,
    now: clock,
  });
  await writer.record({ type: "load", item: usedBelt, cause: "user" });
  await writer.record({ type: "use", item: usedBelt });
  await writer.record({ type: "load", item: reloadedSkill, cause: "user" });
  await writer.record({ type: "unload", item: reloadedSkill });
  await writer.record({
    type: "load",
    item: reloadedSkill,
    cause: "automatic",
  });
  await writer.record({ type: "load", item: pendingTool, cause: "user" });
  return writer;
}

async function writeUnrelatedSession(root, files) {
  const writer = await openSessionEvents({
    root,
    sessionId: unrelatedSessionId,
    files,
    now: createClock(500),
  });
  await writer.record({ type: "load", item: unrelatedItem, cause: "user" });
  await writer.record({ type: "use", item: unrelatedItem });
  await writer.record({ type: "round-end" });
  return writer;
}

function summarizeReaders(events) {
  return {
    activity: projectRoundActivity(events),
    latency: summarizeRoundFirstUseLatency(events),
    cohorts: summarizeRoundFirstUseCohorts(events),
  };
}

function assertEventSchema(events) {
  for (const event of events) {
    assert.deepEqual(
      Object.keys(event).sort(),
      event.type === "load"
        ? ["cause", "item", "round", "time", "type"]
        : event.type === "round-end"
          ? ["round", "time", "type"]
          : ["item", "round", "time", "type"],
    );
  }
}

function assertNoConversationText(value) {
  assert.equal(JSON.stringify(value).includes(conversationText), false);
}

test("round and first-use readers match full read for every interruption point in final round-end record", async (t) => {
  const rawRoot = await mkdtemp(join(tmpdir(), "event-consumers-round-tail-"));
  const root = await realpath(rawRoot);
  t.after(async () => rm(root, { recursive: true, force: true }));

  // Build the canonical clean run to obtain the exact round-end record bytes.
  const cleanRoot = join(root, "clean");
  const cleanFixture = createFileFixture();
  const cleanClock = createClock(0);
  const cleanWriter = await writeTargetPrefix(
    cleanRoot,
    cleanFixture.files,
    cleanClock,
  );
  const unrelatedClean = await writeUnrelatedSession(
    cleanRoot,
    cleanFixture.files,
  );
  const unrelatedCleanPath = sessionPath(cleanRoot, unrelatedSessionId);
  const unrelatedCleanBytes = await readFile(unrelatedCleanPath);
  const unrelatedCleanEvents = unrelatedClean.list();

  const targetCleanPath = sessionPath(cleanRoot, targetSessionId);
  const prefixBytes = await readFile(targetCleanPath);
  const savedCatchup = await catchUpSessionEvents({ events: cleanWriter });
  const savedCheckpoint = savedCatchup.checkpoint;
  assert.equal(savedCatchup.rebuildRequired, false);

  const cleanRound1End = await cleanWriter.record({ type: "round-end" });
  assert.equal(cleanRound1End?.round, 1);
  const afterRound1Bytes = await readFile(targetCleanPath);
  assert.deepEqual(
    afterRound1Bytes.subarray(0, prefixBytes.length),
    prefixBytes,
  );
  const finalRoundEndBytes = afterRound1Bytes.subarray(prefixBytes.length);
  assert.equal(
    finalRoundEndBytes.at(-1),
    0x0a,
    "expected trailing newline on serialized round-end record",
  );
  assert.ok(finalRoundEndBytes.length > 2);

  // Append next valid events in round 2 after the round-1 boundary.
  const cleanPendingUse = await cleanWriter.record({
    type: "use",
    item: pendingTool,
  });
  assert.equal(cleanPendingUse?.round, 2);
  const cleanReloadUse = await cleanWriter.record({
    type: "use",
    item: reloadedSkill,
  });
  assert.equal(cleanReloadUse?.round, 2);
  assert.equal(
    await cleanWriter.record({ type: "use", item: pendingTool }),
    null,
  );
  const cleanRound2End = await cleanWriter.record({ type: "round-end" });
  assert.equal(cleanRound2End?.round, 2);

  const cleanFinalEvents = cleanWriter.list();
  const cleanFinalBytes = await readFile(targetCleanPath);
  const cleanReaders = summarizeReaders(cleanFinalEvents);

  // Baseline checks on the clean run.
  assert.equal(
    cleanFinalEvents.filter((e) => e.type === "round-end" && e.round === 1)
      .length,
    1,
  );
  assert.equal(
    cleanFinalEvents.filter((e) => e.type === "round-end" && e.round === 2)
      .length,
    1,
  );
  assert.deepEqual(
    cleanReaders.activity.map((r) => [r.round, r.completed]),
    [
      [1, true],
      [2, true],
      [3, false],
    ],
  );
  assertEventSchema(cleanFinalEvents);
  assertNoConversationText(cleanFinalEvents);
  assertNoConversationText(cleanReaders);

  // Verify every single byte interruption point in the final round-end record.
  for (let cut = 1; cut < finalRoundEndBytes.length; cut++) {
    await t.test(
      `cut at byte ${cut} of ${finalRoundEndBytes.length}`,
      async () => {
        const caseRoot = join(root, `cut-${cut}`);
        const fixture = createFileFixture();
        const clock = createClock(0);
        await writeTargetPrefix(caseRoot, fixture.files, clock);
        await writeUnrelatedSession(caseRoot, fixture.files);

        const targetPath = sessionPath(caseRoot, targetSessionId);
        const unrelatedPath = sessionPath(caseRoot, unrelatedSessionId);
        assert.deepEqual(await readFile(targetPath), prefixBytes);
        assert.deepEqual(await readFile(unrelatedPath), unrelatedCleanBytes);

        // Simulate an interrupted final round-end record.
        await appendFile(targetPath, finalRoundEndBytes.subarray(0, cut));

        // Reopen via the actual session writer.
        const reopened = await openSessionEvents({
          root: caseRoot,
          sessionId: targetSessionId,
          files: fixture.files,
          now: clock,
        });

        const isCompleteWithoutNewline = cut === finalRoundEndBytes.length - 1;
        if (isCompleteWithoutNewline) {
          // Complete valid JSON without trailing newline is preserved.
          assert.deepEqual(fixture.truncations, []);
          assert.deepEqual(reopened.list(), [
            ...savedCheckpoint,
            cleanRound1End,
          ]);
        } else {
          // Incomplete JSON tail is truncated back to the saved prefix.
          assert.deepEqual(fixture.truncations, [
            { path: targetPath, byteLength: prefixBytes.length },
          ]);
          assert.deepEqual(await readFile(targetPath), prefixBytes);
          assert.deepEqual(reopened.list(), savedCheckpoint);
        }

        // Catch up from the saved prefix right after reopen.
        const reopenCatchup = await catchUpSessionEvents({
          events: reopened,
          checkpoint: savedCheckpoint,
        });
        assert.equal(reopenCatchup.rebuildRequired, false);
        assert.deepEqual(
          reopenCatchup.newEvents,
          isCompleteWithoutNewline ? [cleanRound1End] : [],
        );

        // Pending items keep their identities and load causes after recovery.
        const reopenLatency = summarizeRoundFirstUseLatency(
          reopenCatchup.checkpoint,
        );
        assert.deepEqual(
          reopenLatency
            .filter((entry) => entry.state === "awaiting-first-use")
            .map((entry) => [entry.item, entry.cause]),
          [
            [reloadedSkill, "automatic"],
            [pendingTool, "user"],
          ],
        );

        // Conversation content is rejected without mutating the log.
        const beforeRefused = await readFile(targetPath);
        await assert.rejects(
          reopened.record({
            type: "use",
            item: pendingTool,
            text: conversationText,
          }),
          /Invalid session event/,
        );
        assert.deepEqual(await readFile(targetPath), beforeRefused);

        // Append the next valid events using the actual session writer.
        if (!isCompleteWithoutNewline) {
          const round1End = await reopened.record({ type: "round-end" });
          assert.deepEqual(round1End, cleanRound1End);
        } else {
          // The interrupted write already persisted round 1's timestamp.
          clock();
        }
        const pendingUse = await reopened.record({
          type: "use",
          item: pendingTool,
        });
        assert.deepEqual(pendingUse, cleanPendingUse);
        const reloadUse = await reopened.record({
          type: "use",
          item: reloadedSkill,
        });
        assert.deepEqual(reloadUse, cleanReloadUse);
        assert.equal(
          await reopened.record({ type: "use", item: pendingTool }),
          null,
        );
        const round2End = await reopened.record({ type: "round-end" });
        assert.deepEqual(round2End, cleanRound2End);

        // On-disk bytes match the clean run exactly.
        assert.deepEqual(await readFile(targetPath), cleanFinalBytes);

        // Compare catch-up from saved prefix with a fresh full read.
        const caughtUp = await catchUpSessionEvents({
          events: reopened,
          checkpoint: savedCheckpoint,
        });
        const fullReader = await openSessionEvents({
          root: caseRoot,
          sessionId: targetSessionId,
          files: fixture.files,
          now: createClock(900),
        });
        const fullRead = await catchUpSessionEvents({ events: fullReader });

        assert.equal(caughtUp.rebuildRequired, false);
        assert.equal(fullRead.rebuildRequired, false);
        assert.deepEqual(caughtUp.checkpoint, fullRead.checkpoint);
        assert.deepEqual(caughtUp.checkpoint, cleanFinalEvents);
        assert.deepEqual(
          caughtUp.newEvents,
          cleanFinalEvents.slice(savedCheckpoint.length),
        );

        // Round and first-use readers agree between catch-up and full read.
        const caughtUpReaders = summarizeReaders(caughtUp.checkpoint);
        const fullReadReaders = summarizeReaders(fullRead.checkpoint);
        assert.deepEqual(caughtUpReaders, fullReadReaders);
        assert.deepEqual(caughtUpReaders, cleanReaders);

        // Round catch-up corrections match full read and report round 1 closed once.
        const corrections = await getRoundCatchupCorrections({
          events: reopened,
          checkpoint: savedCheckpoint,
        });
        assert.equal(corrections.rebuildRequired, false);
        assert.deepEqual(corrections.checkpoint, fullRead.checkpoint);
        assert.deepEqual(corrections.current, fullReadReaders.activity);
        const round1Correction = corrections.revised.find(
          (entry) => entry.round === 1,
        );
        assert.equal(round1Correction?.newlyCompleted, true);
        assert.equal(round1Correction?.completionChanged, true);
        assert.equal(round1Correction?.activityChanged, false);
        assert.equal(
          caughtUp.checkpoint.filter(
            (e) => e.type === "round-end" && e.round === 1,
          ).length,
          1,
        );

        // Schema and privacy checks hold on recovered results.
        assertEventSchema(caughtUp.checkpoint);
        assertNoConversationText(caughtUp.checkpoint);
        assertNoConversationText(caughtUpReaders);

        // Unrelated session remains byte-for-byte and logically unchanged.
        assert.deepEqual(await readFile(unrelatedPath), unrelatedCleanBytes);
        const unrelatedAfter = await openSessionEvents({
          root: caseRoot,
          sessionId: unrelatedSessionId,
          files: fixture.files,
          now: createClock(950),
        });
        assert.deepEqual(unrelatedAfter.list(), unrelatedCleanEvents);
      },
    );
  }
});
