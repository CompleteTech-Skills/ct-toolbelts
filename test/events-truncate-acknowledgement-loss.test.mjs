import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join, parse, resolve } from "node:path";
import test from "node:test";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const BASE_TIME_MS = Date.UTC(2026, 0, 1, 0, 0, 0);
const SYNTHETIC_ROOT = resolve(
  join(parse(process.cwd()).root, "synthetic-events"),
);

const SKILL_ALPHA = Object.freeze({
  kind: "skill",
  id: "skill:synthetic-alpha",
});
const TOOL_ALPHA = Object.freeze({ kind: "tool", id: "tool:synthetic-alpha" });
const SKILL_BETA = Object.freeze({ kind: "skill", id: "skill:synthetic-beta" });
const BELT_ALPHA = Object.freeze({ kind: "belt", id: "belt:synthetic-alpha" });

const TORN_TAIL =
  '{"type":"load","item":{"kind":"skill","id":"skill:synthetic-torn';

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

function createInMemoryEventFiles() {
  const dirs = new Set();
  const buffers = new Map();
  const locks = new Map();
  const ackLossPaths = new Set();
  const truncateCalls = [];
  const appendCalls = [];

  const files = {
    async mkdir(dir) {
      dirs.add(dir);
    },
    async read(file) {
      const buf = buffers.get(file);
      return buf === undefined ? null : buf.toString("utf8");
    },
    async append(file, text) {
      const chunk = Buffer.from(text, "utf8");
      const current = buffers.get(file) ?? Buffer.alloc(0);
      buffers.set(file, Buffer.concat([current, chunk]));
      appendCalls.push({ file, bytes: chunk.length });
    },
    async truncate(file, byteLength) {
      const current = buffers.get(file) ?? Buffer.alloc(0);
      if (
        !Number.isSafeInteger(byteLength) ||
        byteLength < 0 ||
        byteLength > current.length
      ) {
        throw new RangeError(`Invalid truncate length: ${byteLength}`);
      }
      const beforeBytes = current.length;
      // Shorten the stored byte buffer before any acknowledgement error.
      buffers.set(file, Buffer.from(current.subarray(0, byteLength)));
      const shouldReject = ackLossPaths.delete(file);
      truncateCalls.push({
        file,
        byteLength,
        beforeBytes,
        afterBytes: byteLength,
        rejected: shouldReject,
      });
      if (shouldReject) {
        throw new Error("synthetic truncate acknowledgement loss");
      }
    },
    async withLock(file, action) {
      const previous = locks.get(file) ?? Promise.resolve();
      let release;
      const current = new Promise((done) => {
        release = done;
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

  return {
    files,
    truncateCalls,
    appendCalls,
    armTruncateAckLoss(file) {
      ackLossPaths.add(file);
    },
    injectRawBytes(file, text) {
      const chunk = Buffer.from(text, "utf8");
      const current = buffers.get(file) ?? Buffer.alloc(0);
      buffers.set(file, Buffer.concat([current, chunk]));
    },
    getBuffer(file) {
      const buf = buffers.get(file);
      return buf ? Buffer.from(buf) : Buffer.alloc(0);
    },
    hasDir(dir) {
      return dirs.has(dir);
    },
  };
}

function summarize(events) {
  return events.map((event) => ({
    type: event.type,
    item: "item" in event ? event.item : null,
    cause: "cause" in event ? event.cause : null,
    round: event.round,
  }));
}

function assertOnlyDocumentedFields(events) {
  for (const event of events) {
    const keys = Object.keys(event).sort();
    const expected =
      event.type === "load"
        ? ["cause", "item", "round", "time", "type"]
        : event.type === "round-end"
          ? ["round", "time", "type"]
          : ["item", "round", "time", "type"];
    assert.deepEqual(keys, expected);
    if ("item" in event) {
      assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
      assert.match(event.item.id, /^(skill|tool|belt):synthetic-/);
    }
    if (event.type === "load") {
      assert.ok(event.cause === "user" || event.cause === "automatic");
    }
    assert.equal(Number.isSafeInteger(event.round), true);
    assert.ok(event.round >= 1);
  }
}

async function seedPrefix(recorder) {
  const results = [];
  results.push(
    await recorder.record({ type: "load", item: SKILL_ALPHA, cause: "user" }),
  );
  results.push(
    await recorder.record({
      type: "load",
      item: TOOL_ALPHA,
      cause: "automatic",
    }),
  );
  results.push(await recorder.record({ type: "use", item: SKILL_ALPHA }));
  results.push(await recorder.record({ type: "use", item: SKILL_ALPHA }));
  return results;
}

async function runPostRecoverySequence(recorder) {
  const outcomes = [];
  outcomes.push(
    await recorder.record({ type: "load", item: BELT_ALPHA, cause: "user" }),
  );
  outcomes.push(
    await recorder.record({
      type: "load",
      item: SKILL_BETA,
      cause: "automatic",
    }),
  );
  outcomes.push(
    await recorder.record({
      type: "load",
      item: TOOL_ALPHA,
      cause: "automatic",
    }),
  );
  outcomes.push(await recorder.record({ type: "use", item: SKILL_ALPHA }));
  outcomes.push(await recorder.record({ type: "use", item: TOOL_ALPHA }));
  outcomes.push(await recorder.record({ type: "use", item: TOOL_ALPHA }));
  outcomes.push(await recorder.record({ type: "round-end" }));
  outcomes.push(
    await recorder.record({ type: "load", item: SKILL_ALPHA, cause: "user" }),
  );
  outcomes.push(await recorder.record({ type: "use", item: SKILL_ALPHA }));
  outcomes.push(await recorder.record({ type: "use", item: BELT_ALPHA }));
  return outcomes;
}

test("truncate acknowledgement loss during record never replays repair against a newer round and matches uninterrupted history", async () => {
  const recoveryStore = createInMemoryEventFiles();
  const controlStore = createInMemoryEventFiles();
  const recoverySessionId = "session-truncate-ack-loss-record";
  const controlSessionId = "session-truncate-ack-loss-control-record";
  const recoveryPath = sessionFilePath(SYNTHETIC_ROOT, recoverySessionId);

  const original = await openSessionEvents({
    root: SYNTHETIC_ROOT,
    sessionId: recoverySessionId,
    files: recoveryStore.files,
    now: createClock(0),
  });
  const control = await openSessionEvents({
    root: SYNTHETIC_ROOT,
    sessionId: controlSessionId,
    files: controlStore.files,
    now: createClock(0),
  });

  assert.equal(recoveryStore.hasDir(SYNTHETIC_ROOT), true);

  const recoverySeed = await seedPrefix(original);
  const controlSeed = await seedPrefix(control);
  assert.deepEqual(
    recoverySeed.map((entry) => (entry === null ? null : entry.round)),
    controlSeed.map((entry) => (entry === null ? null : entry.round)),
  );
  assert.equal(
    recoverySeed[3],
    null,
    "duplicate first use should be suppressed",
  );

  const committedPrefixBytes = recoveryStore.getBuffer(recoveryPath);
  const committedPrefixSummary = summarize(original.list());
  const appendsBeforeRepair = recoveryStore.appendCalls.length;

  recoveryStore.injectRawBytes(recoveryPath, TORN_TAIL);
  assert.ok(
    recoveryStore.getBuffer(recoveryPath).length > committedPrefixBytes.length,
  );

  recoveryStore.armTruncateAckLoss(recoveryPath);

  await assert.rejects(
    () => original.record({ type: "round-end" }),
    /synthetic truncate acknowledgement loss/,
  );

  assert.equal(recoveryStore.truncateCalls.length, 1);
  assert.equal(recoveryStore.truncateCalls[0].rejected, true);
  assert.equal(
    recoveryStore.truncateCalls[0].afterBytes,
    committedPrefixBytes.length,
  );
  assert.deepEqual(
    recoveryStore.getBuffer(recoveryPath),
    committedPrefixBytes,
    "byte buffer should already be truncated to the committed prefix",
  );
  assert.equal(
    recoveryStore.appendCalls.length,
    appendsBeforeRepair,
    "failed repair acknowledgement must not append",
  );
  assert.deepEqual(summarize(original.list()), committedPrefixSummary);

  const reopened = await openSessionEvents({
    root: SYNTHETIC_ROOT,
    sessionId: recoverySessionId,
    files: recoveryStore.files,
    now: createClock(100),
  });
  assert.equal(
    recoveryStore.truncateCalls.length,
    1,
    "reopening after completed truncation must not replay repair",
  );
  assert.deepEqual(summarize(reopened.list()), committedPrefixSummary);

  const reopenedRoundEnd = await reopened.record({ type: "round-end" });
  const controlRoundEnd = await control.record({ type: "round-end" });
  assert.equal(reopenedRoundEnd.round, 1);
  assert.equal(controlRoundEnd.round, 1);
  assert.equal(
    recoveryStore.truncateCalls.length,
    1,
    "appending a valid round-end must not replay repair",
  );

  const refreshed = await original.refresh();
  assert.equal(
    recoveryStore.truncateCalls.length,
    1,
    "refreshing the original recorder must not replay repair against the newer round",
  );
  assert.deepEqual(summarize(refreshed), [
    ...committedPrefixSummary,
    { type: "round-end", item: null, cause: null, round: 1 },
  ]);

  const recoveryOutcomes = await runPostRecoverySequence(original);
  const controlOutcomes = await runPostRecoverySequence(control);

  assert.equal(
    recoveryStore.truncateCalls.length,
    1,
    "subsequent operations must not replay repair",
  );
  assert.equal(controlStore.truncateCalls.length, 0);

  assert.deepEqual(
    recoveryOutcomes.map((entry) =>
      entry === null ? null : summarize([entry])[0],
    ),
    controlOutcomes.map((entry) =>
      entry === null ? null : summarize([entry])[0],
    ),
  );
  assert.equal(recoveryOutcomes[0].cause, "user");
  assert.equal(recoveryOutcomes[0].round, 2);
  assert.equal(recoveryOutcomes[1].cause, "automatic");
  assert.equal(recoveryOutcomes[1].round, 2);
  assert.equal(recoveryOutcomes[2].cause, "automatic");
  assert.equal(recoveryOutcomes[2].round, 2);
  assert.equal(recoveryOutcomes[3], null, "prior-round use remains suppressed");
  assert.equal(recoveryOutcomes[4].round, 2);
  assert.equal(
    recoveryOutcomes[5],
    null,
    "same-round repeat use is suppressed",
  );
  assert.equal(recoveryOutcomes[6].type, "round-end");
  assert.equal(recoveryOutcomes[6].round, 2);
  assert.equal(recoveryOutcomes[7].cause, "user");
  assert.equal(recoveryOutcomes[7].round, 3);
  assert.equal(
    recoveryOutcomes[8],
    null,
    "use suppression persists in round 3",
  );
  assert.equal(recoveryOutcomes[9].round, 3);

  const finalOriginal = original.list();
  const finalReopened = await reopened.refresh();
  const finalControl = control.list();
  assert.deepEqual(summarize(finalOriginal), summarize(finalControl));
  assert.deepEqual(summarize(finalReopened), summarize(finalControl));
  assert.equal(
    finalOriginal.filter(
      (event) => event.type === "use" && event.item.id === SKILL_ALPHA.id,
    ).length,
    1,
  );
  assertOnlyDocumentedFields(finalOriginal);
  assertOnlyDocumentedFields(finalControl);
});

test("truncate acknowledgement loss during refresh never replays repair and preserves prefix once", async () => {
  const recoveryStore = createInMemoryEventFiles();
  const controlStore = createInMemoryEventFiles();
  const recoverySessionId = "session-truncate-ack-loss-refresh";
  const controlSessionId = "session-truncate-ack-loss-control-refresh";
  const recoveryPath = sessionFilePath(SYNTHETIC_ROOT, recoverySessionId);

  const original = await openSessionEvents({
    root: SYNTHETIC_ROOT,
    sessionId: recoverySessionId,
    files: recoveryStore.files,
    now: createClock(0),
  });
  const control = await openSessionEvents({
    root: SYNTHETIC_ROOT,
    sessionId: controlSessionId,
    files: controlStore.files,
    now: createClock(0),
  });

  await seedPrefix(original);
  await seedPrefix(control);

  const committedPrefixBytes = recoveryStore.getBuffer(recoveryPath);
  const committedPrefixSummary = summarize(original.list());

  recoveryStore.injectRawBytes(recoveryPath, TORN_TAIL);
  recoveryStore.armTruncateAckLoss(recoveryPath);

  await assert.rejects(
    () => original.refresh(),
    /synthetic truncate acknowledgement loss/,
  );

  assert.equal(recoveryStore.truncateCalls.length, 1);
  assert.equal(recoveryStore.truncateCalls[0].rejected, true);
  assert.deepEqual(recoveryStore.getBuffer(recoveryPath), committedPrefixBytes);
  assert.deepEqual(summarize(original.list()), committedPrefixSummary);

  const secondHandle = await openSessionEvents({
    root: SYNTHETIC_ROOT,
    sessionId: recoverySessionId,
    files: recoveryStore.files,
    now: createClock(200),
  });
  await secondHandle.record({ type: "round-end" });
  await control.record({ type: "round-end" });

  const refreshed = await original.refresh();
  assert.equal(recoveryStore.truncateCalls.length, 1);
  assert.deepEqual(summarize(refreshed), [
    ...committedPrefixSummary,
    { type: "round-end", item: null, cause: null, round: 1 },
  ]);

  const recoveryOutcomes = await runPostRecoverySequence(original);
  const controlOutcomes = await runPostRecoverySequence(control);

  assert.equal(recoveryStore.truncateCalls.length, 1);
  assert.equal(controlStore.truncateCalls.length, 0);
  assert.deepEqual(
    recoveryOutcomes.map((entry) =>
      entry === null ? null : summarize([entry])[0],
    ),
    controlOutcomes.map((entry) =>
      entry === null ? null : summarize([entry])[0],
    ),
  );
  assert.deepEqual(summarize(original.list()), summarize(control.list()));
  assert.deepEqual(
    summarize(await secondHandle.refresh()),
    summarize(control.list()),
  );
  assertOnlyDocumentedFields(original.list());
});
