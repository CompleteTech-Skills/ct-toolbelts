import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const memoryRoot = resolve(tmpdir(), "round-log-recovery-across-kind-reuse");
const sessionPath = (sessionId) =>
  join(
    memoryRoot,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );

const sharedId = "shared-item";
const skillItem = { kind: "skill", id: sharedId };
const toolItem = { kind: "tool", id: sharedId };
const beltItem = { kind: "belt", id: sharedId };

function createEventFiles() {
  const files = new Map();
  const locks = new Map();
  const ops = [];
  let tornAppend = null;

  return {
    files,
    ops,
    armTornAppend(fragment, message = "interrupted append") {
      tornAppend = { fragment, message };
    },
    api: {
      async mkdir() {},
      async read(path) {
        ops.push({ type: "read", path });
        return files.get(path) ?? null;
      },
      async append(path, text) {
        if (tornAppend !== null) {
          const { fragment, message } = tornAppend;
          tornAppend = null;
          ops.push({ type: "torn-append", path, fragment });
          files.set(path, (files.get(path) ?? "") + fragment);
          const error = new Error(message);
          error.code = "EIO";
          throw error;
        }
        ops.push({ type: "append", path, text });
        files.set(path, (files.get(path) ?? "") + text);
      },
      async truncate(path, byteLength) {
        ops.push({ type: "truncate", path, byteLength });
        const current = files.get(path) ?? "";
        files.set(
          path,
          Buffer.from(current, "utf8").subarray(0, byteLength).toString("utf8"),
        );
      },
      async withLock(path, action) {
        const previous = locks.get(path) ?? Promise.resolve();
        let release;
        const current = new Promise((res) => {
          release = res;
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
  };
}

function createClock(startSeconds = 0) {
  let tick = startSeconds;
  return () => new Date(Date.UTC(2026, 11, 31, 12, 0, tick++));
}

function stripTime(events) {
  return events.map(({ time: _time, ...rest }) => rest);
}

function assertMonotonicTimestamps(events) {
  let previous = -Infinity;
  for (const event of events) {
    assert.equal(typeof event.time, "string");
    const parsed = Date.parse(event.time);
    assert.ok(Number.isFinite(parsed));
    assert.equal(new Date(parsed).toISOString(), event.time);
    assert.ok(parsed > previous, "event timestamps should strictly increase");
    previous = parsed;
  }
}

function parseRows(text) {
  assert.ok(typeof text === "string" && text.endsWith("\n"));
  return text
    .split(/\r?\n/u)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

async function runScenario({ sessionId, tornFragment }) {
  const store = createEventFiles();
  const now = createClock();
  const filePath = sessionPath(sessionId);

  const olderReader = await openSessionEvents({
    root: memoryRoot,
    sessionId,
    files: store.api,
    now,
  });
  const activeWriter = await openSessionEvents({
    root: memoryRoot,
    sessionId,
    files: store.api,
    now,
  });

  // Round 1: user load and first use of skill, then automatic load of tool sharing the same id.
  const r1SkillLoad = await activeWriter.record({
    type: "load",
    item: skillItem,
    cause: "user",
  });
  const r1SkillUse = await activeWriter.record({
    type: "use",
    item: skillItem,
  });
  const r1SkillDupUse = await activeWriter.record({
    type: "use",
    item: skillItem,
  });
  const r1ToolAutoLoad = await activeWriter.record({
    type: "load",
    item: toolItem,
    cause: "automatic",
  });
  const r1End = await activeWriter.record({ type: "round-end" });

  assert.equal(r1SkillDupUse, null);

  const olderRound1 = await olderReader.refresh();
  assert.ok(Object.isFrozen(olderRound1));
  assert.deepEqual(olderRound1, [
    r1SkillLoad,
    r1SkillUse,
    r1ToolAutoLoad,
    r1End,
  ]);
  const completedPrefix = store.files.get(filePath);
  assert.ok(completedPrefix?.endsWith("\n"));
  const expectedTruncateBytes = Buffer.byteLength(completedPrefix, "utf8");

  let appendError = null;
  let reopenedReader = activeWriter;
  if (tornFragment !== null) {
    store.armTornAppend(tornFragment, "interrupted append");
    await assert.rejects(
      () => activeWriter.record({ type: "round-end" }),
      (error) => {
        appendError = error;
        return /interrupted append/u.test(error.message);
      },
    );
    assert.ok(appendError instanceof Error);
    assert.equal(appendError.code, "EIO");
    assert.equal(store.files.get(filePath), completedPrefix + tornFragment);
    // Older reader keeps its committed round-1 snapshot synchronously.
    assert.deepEqual(olderReader.list(), olderRound1);
    assert.deepEqual(activeWriter.list(), olderRound1);

    // Reopen one reader to recover and truncate only the torn tail.
    reopenedReader = await openSessionEvents({
      root: memoryRoot,
      sessionId,
      files: store.api,
      now,
    });
    assert.deepEqual(reopenedReader.list(), olderRound1);
    assert.equal(store.files.get(filePath), completedPrefix);
  }

  const truncatesAfterReopen = store.ops.filter((op) => op.type === "truncate");
  const appendsBeforeRound2 = store.ops.filter(
    (op) => op.type === "append",
  ).length;

  // Round 2: use tool (same id, different kind), test suppression across unload/reload, then end round.
  const r2ToolUse = await reopenedReader.record({
    type: "use",
    item: toolItem,
  });
  const r2ToolDupUse = await reopenedReader.record({
    type: "use",
    item: toolItem,
  });
  const r2SkillDupUse = await reopenedReader.record({
    type: "use",
    item: skillItem,
  });
  const r2SkillUnload = await reopenedReader.record({
    type: "unload",
    item: skillItem,
  });
  const r2SkillReload = await reopenedReader.record({
    type: "load",
    item: skillItem,
    cause: "automatic",
  });
  const r2SkillUseAfterReload = await reopenedReader.record({
    type: "use",
    item: skillItem,
  });
  const r2ToolUnload = await reopenedReader.record({
    type: "unload",
    item: toolItem,
  });
  const r2ToolReload = await reopenedReader.record({
    type: "load",
    item: toolItem,
    cause: "user",
  });
  const r2ToolUseAfterReload = await reopenedReader.record({
    type: "use",
    item: toolItem,
  });
  const r2BeltLoad = await reopenedReader.record({
    type: "load",
    item: beltItem,
    cause: "automatic",
  });
  const r2BeltUse = await reopenedReader.record({
    type: "use",
    item: beltItem,
  });
  const r2BeltUnload = await reopenedReader.record({
    type: "unload",
    item: beltItem,
  });
  const r2BeltReload = await reopenedReader.record({
    type: "load",
    item: beltItem,
    cause: "user",
  });
  const r2BeltUseAfterReload = await reopenedReader.record({
    type: "use",
    item: beltItem,
  });
  const r2End = await reopenedReader.record({ type: "round-end" });

  // Older reader still holds its round-1 snapshot until refreshed.
  assert.deepEqual(olderReader.list(), olderRound1);

  const appendsBeforeRefresh = store.ops.filter(
    (op) => op.type === "append",
  ).length;
  const olderRefreshed = await olderReader.refresh();
  assert.ok(Object.isFrozen(olderRefreshed));
  assert.deepEqual(olderReader.list(), olderRefreshed);
  assert.deepEqual(olderRound1, [
    r1SkillLoad,
    r1SkillUse,
    r1ToolAutoLoad,
    r1End,
  ]);

  const truncatesAfterRefresh = store.ops.filter(
    (op) => op.type === "truncate",
  );
  const appendsAfterRefresh = store.ops.filter(
    (op) => op.type === "append",
  ).length;

  const freshReader = await openSessionEvents({
    root: memoryRoot,
    sessionId,
    files: store.api,
    now,
  });

  return {
    filePath,
    rawRows: parseRows(store.files.get(filePath)),
    olderRound1,
    reopenedList: reopenedReader.list(),
    olderRefreshed,
    freshList: freshReader.list(),
    expectedTruncateBytes,
    truncatesAfterReopen,
    truncatesAfterRefresh,
    appendsBeforeRound2,
    appendsBeforeRefresh,
    appendsAfterRefresh,
    suppressions: {
      r1SkillDupUse,
      r2ToolUse: r2ToolUse !== null,
      r2ToolDupUse,
      r2SkillDupUse,
      r2SkillUseAfterReload,
      r2ToolUseAfterReload,
      r2BeltUse: r2BeltUse !== null,
      r2BeltUseAfterReload,
    },
    eventsByName: {
      r1SkillLoad,
      r1SkillUse,
      r1ToolAutoLoad,
      r1End,
      r2ToolUse,
      r2SkillUnload,
      r2SkillReload,
      r2ToolUnload,
      r2ToolReload,
      r2BeltLoad,
      r2BeltUse,
      r2BeltUnload,
      r2BeltReload,
      r2End,
    },
  };
}

test("torn round-end append after completed round recovers without extra completion or cross-kind suppression", async () => {
  const control = await runScenario({
    sessionId: "control-torn-round-end",
    tornFragment: null,
  });
  const recovered = await runScenario({
    sessionId: "recovered-torn-round-end",
    tornFragment: '{"type":"round-end","time":"2026-12-31T12:00:04.000Z","rou',
  });

  assert.equal(control.truncatesAfterReopen.length, 0);
  assert.deepEqual(recovered.truncatesAfterReopen, [
    {
      type: "truncate",
      path: recovered.filePath,
      byteLength: recovered.expectedTruncateBytes,
    },
  ]);
  assert.equal(recovered.truncatesAfterRefresh.length, 1);
  assert.equal(recovered.appendsBeforeRound2, 4);
  assert.equal(recovered.appendsAfterRefresh, recovered.appendsBeforeRefresh);

  assert.deepEqual(
    stripTime(recovered.reopenedList),
    stripTime(control.reopenedList),
  );
  assert.deepEqual(recovered.olderRefreshed, recovered.reopenedList);
  assert.deepEqual(recovered.freshList, recovered.reopenedList);
  assert.deepEqual(recovered.rawRows, recovered.reopenedList);
  assert.deepEqual(
    stripTime(recovered.olderRound1),
    stripTime(control.olderRound1),
  );

  assertMonotonicTimestamps(control.reopenedList);
  assertMonotonicTimestamps(recovered.reopenedList);

  assert.deepEqual(recovered.suppressions, control.suppressions);
  assert.deepEqual(recovered.suppressions, {
    r1SkillDupUse: null,
    r2ToolUse: true,
    r2ToolDupUse: null,
    r2SkillDupUse: null,
    r2SkillUseAfterReload: null,
    r2ToolUseAfterReload: null,
    r2BeltUse: true,
    r2BeltUseAfterReload: null,
  });

  const roundEnds = recovered.reopenedList.filter(
    (event) => event.type === "round-end",
  );
  assert.deepEqual(
    roundEnds.map((event) => event.round),
    [1, 2],
  );
  assert.deepEqual(stripTime(recovered.olderRound1), [
    { type: "load", item: skillItem, cause: "user", round: 1 },
    { type: "use", item: skillItem, round: 1 },
    { type: "load", item: toolItem, cause: "automatic", round: 1 },
    { type: "round-end", round: 1 },
  ]);
});

test("torn use append for same-id other kind preserves first-use eligibility and earlier metadata", async () => {
  const control = await runScenario({
    sessionId: "control-torn-use",
    tornFragment: null,
  });
  const recovered = await runScenario({
    sessionId: "recovered-torn-use",
    tornFragment:
      '{"type":"use","item":{"kind":"tool","id":"shared-item"},"time":"2026-12-31T12:00:04.000Z"',
  });

  assert.deepEqual(recovered.truncatesAfterReopen, [
    {
      type: "truncate",
      path: recovered.filePath,
      byteLength: recovered.expectedTruncateBytes,
    },
  ]);
  assert.equal(recovered.truncatesAfterRefresh.length, 1);

  assert.deepEqual(
    stripTime(recovered.reopenedList),
    stripTime(control.reopenedList),
  );
  assert.deepEqual(recovered.olderRefreshed, recovered.reopenedList);
  assert.deepEqual(recovered.freshList, recovered.reopenedList);
  assert.deepEqual(recovered.rawRows, recovered.reopenedList);
  assert.deepEqual(recovered.suppressions, control.suppressions);

  // Confirm round numbers, causes, and item kinds are preserved for every recorded lifecycle event.
  assert.deepEqual(
    stripTime([
      recovered.eventsByName.r1SkillLoad,
      recovered.eventsByName.r1SkillUse,
      recovered.eventsByName.r1ToolAutoLoad,
      recovered.eventsByName.r1End,
      recovered.eventsByName.r2ToolUse,
      recovered.eventsByName.r2SkillUnload,
      recovered.eventsByName.r2SkillReload,
      recovered.eventsByName.r2ToolUnload,
      recovered.eventsByName.r2ToolReload,
      recovered.eventsByName.r2BeltLoad,
      recovered.eventsByName.r2BeltUse,
      recovered.eventsByName.r2BeltUnload,
      recovered.eventsByName.r2BeltReload,
      recovered.eventsByName.r2End,
    ]),
    [
      { type: "load", item: skillItem, cause: "user", round: 1 },
      { type: "use", item: skillItem, round: 1 },
      { type: "load", item: toolItem, cause: "automatic", round: 1 },
      { type: "round-end", round: 1 },
      { type: "use", item: toolItem, round: 2 },
      { type: "unload", item: skillItem, round: 2 },
      { type: "load", item: skillItem, cause: "automatic", round: 2 },
      { type: "unload", item: toolItem, round: 2 },
      { type: "load", item: toolItem, cause: "user", round: 2 },
      { type: "load", item: beltItem, cause: "automatic", round: 2 },
      { type: "use", item: beltItem, round: 2 },
      { type: "unload", item: beltItem, round: 2 },
      { type: "load", item: beltItem, cause: "user", round: 2 },
      { type: "round-end", round: 2 },
    ],
  );
  assertMonotonicTimestamps(recovered.reopenedList);
});
