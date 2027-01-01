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
import { createCommandEventRecorder } from "../packages/server/src/command-event-records.ts";

function createIsolatedFiles() {
  const locks = new Map();
  return {
    async mkdir(path) {
      await mkdir(path, { recursive: true });
    },
    async read(path) {
      try {
        return await readFile(path, "utf8");
      } catch (error) {
        if (error && error.code === "ENOENT") return null;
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

async function createTempRoot(t) {
  const raw = await mkdtemp(join(tmpdir(), "event-log-live-replay-"));
  const root = await realpath(raw);
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

function createClock() {
  let tick = 0;
  return () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++));
}

function sessionFilePath(root, sessionId) {
  return join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
}

async function countPersistedLines(logPath) {
  try {
    const raw = await readFile(logPath, "utf8");
    return raw.split(/\r?\n/).filter((line) => line.length > 0).length;
  } catch (error) {
    if (error && error.code === "ENOENT") return 0;
    throw error;
  }
}

async function openFreshReader(root, sessionId, files, now) {
  const reader = await openSessionEvents({ root, sessionId, files, now });
  return reader.list();
}

test("live recorder batches match fresh disk replay across multi-round session lifecycle", async (t) => {
  const root = await createTempRoot(t);
  const files = createIsolatedFiles();
  const now = createClock();
  const sessionId = "live-replay-equivalence-session";
  const logPath = sessionFilePath(root, sessionId);

  const liveEvents = await openSessionEvents({ root, sessionId, files, now });
  const recorder = createCommandEventRecorder(liveEvents);
  const liveBatches = [];

  async function runCommand(outcome, { expectEmpty = false } = {}) {
    const beforeLines = await countPersistedLines(logPath);
    const batch = await recorder.recordOutcome(outcome);
    const afterLines = await countPersistedLines(logPath);

    if (expectEmpty) {
      assert.deepEqual(batch, []);
      assert.equal(afterLines, beforeLines);
    } else {
      assert.ok(batch.length > 0);
      assert.equal(afterLines, beforeLines + batch.length);
      liveBatches.push(batch);
    }

    return batch;
  }

  async function finishRound(expectedRound) {
    const ended = await liveEvents.record({ type: "round-end" });
    assert.ok(ended !== null);
    assert.equal(ended.type, "round-end");
    assert.equal(ended.round, expectedRound);
    liveBatches.push([ended]);

    const flattenedLive = liveBatches.flat();
    const replayed = await openFreshReader(root, sessionId, files, now);

    assert.deepEqual(flattenedLive, replayed);
    assert.deepEqual(liveEvents.list(), replayed);
    assert.equal(
      replayed.filter((event) => event.type === "round-end").length,
      expectedRound,
    );
    return replayed;
  }

  // Round 1: refused load followed by a successful load.
  await runCommand(
    {
      command: "load",
      status: "refused",
      name: "alpha",
      cause: "user",
      isBelt: true,
    },
    { expectEmpty: true },
  );
  await runCommand({
    command: "load",
    status: "loaded",
    name: "alpha",
    cause: "user",
    isBelt: true,
    items: [
      { kind: "skill", name: "shared-notes" },
      { kind: "tool", server: "docs", name: "search" },
    ],
  });
  const afterRound1 = await finishRound(1);
  assert.deepEqual(
    afterRound1.map((event) => event.round),
    [1, 1, 1, 1],
  );

  // Round 2: failed read, first successful read, and repeated read.
  await runCommand(
    {
      command: "read_skill",
      status: "error",
    },
    { expectEmpty: true },
  );
  await runCommand({
    command: "read_skill",
    status: "ok",
    name: "shared-notes",
  });
  await runCommand(
    {
      command: "read_skill",
      status: "ok",
      name: "shared-notes",
    },
    { expectEmpty: true },
  );
  const afterRound2 = await finishRound(2);
  assert.deepEqual(
    afterRound2.map((event) => event.round),
    [1, 1, 1, 1, 2, 2],
  );

  // Round 3: automatic load of a belt sharing shared-notes, then unload alpha
  // keeping shared-notes loaded.
  await runCommand({
    command: "load",
    status: "loaded",
    name: "beta",
    cause: "automatic",
    isBelt: true,
    items: [
      { kind: "skill", name: "shared-notes" },
      { kind: "tool", server: "web", name: "fetch" },
    ],
  });
  await runCommand({
    command: "unload",
    status: "unloaded",
    belts: ["alpha"],
    removed: [{ kind: "tool", server: "docs", name: "search" }],
  });
  // First use of beta's tool after alpha was unloaded.
  await runCommand({
    command: "run_tool",
    status: "ok",
    server: "web",
    name: "fetch",
  });
  const afterRound3 = await finishRound(3);
  assert.deepEqual(
    afterRound3.filter((event) => event.round === 3).map((event) => event.type),
    ["load", "load", "load", "unload", "unload", "use", "round-end"],
  );

  // Round 4: empty round with no commands.
  const afterRound4 = await finishRound(4);
  const finalLineCount = await countPersistedLines(logPath);
  assert.equal(afterRound4.length, finalLineCount);

  // Reopen for writing after round 4 and verify the next round boundary is 5.
  const reopenedWriter = await openSessionEvents({
    root,
    sessionId,
    files,
    now,
  });
  const reopenedRecorder = createCommandEventRecorder(reopenedWriter);
  const emptyAfterReopen = await reopenedRecorder.recordOutcome({
    command: "load",
    status: "waiting",
    name: "gamma",
    cause: "automatic",
  });
  assert.deepEqual(emptyAfterReopen, []);
  assert.equal(await countPersistedLines(logPath), finalLineCount);

  const round5End = await reopenedWriter.record({ type: "round-end" });
  assert.ok(round5End !== null);
  assert.equal(round5End.round, 5);
  liveBatches.push([round5End]);

  const finalReplay = await openFreshReader(root, sessionId, files, now);
  assert.deepEqual(liveBatches.flat(), finalReplay);
  assert.deepEqual(
    finalReplay
      .filter((event) => event.type === "round-end")
      .map((event) => event.round),
    [1, 2, 3, 4, 5],
  );
});

test("replaying recorded meaningful events preserves load causes and excludes shared unloaded members", async (t) => {
  const root = await createTempRoot(t);
  const files = createIsolatedFiles();
  const now = createClock();
  const sessionId = "live-replay-causes-and-unload";
  const logPath = sessionFilePath(root, sessionId);

  const liveEvents = await openSessionEvents({ root, sessionId, files, now });
  const recorder = createCommandEventRecorder(liveEvents);
  const liveBatches = [];

  const collect = async (outcome) => {
    const batch = await recorder.recordOutcome(outcome);
    if (batch.length > 0) liveBatches.push(batch);
    return batch;
  };

  await collect({
    command: "load",
    status: "loaded",
    name: "user-belt",
    cause: "user",
    isBelt: true,
    items: [
      { kind: "skill", name: "common" },
      { kind: "skill", name: "only-user" },
    ],
  });
  await collect({
    command: "load",
    status: "loaded",
    name: "auto-belt",
    cause: "automatic",
    isBelt: true,
    items: [{ kind: "skill", name: "common" }],
  });
  await collect({
    command: "unload",
    status: "unloaded",
    belts: ["user-belt"],
    removed: [{ kind: "skill", name: "only-user" }],
  });
  // Verify the shared member remained loaded so first use succeeds.
  const sharedUse = await collect({
    command: "read_skill",
    status: "ok",
    name: "common",
  });
  assert.equal(sharedUse.length, 1);

  const roundEnd = await liveEvents.record({ type: "round-end" });
  assert.ok(roundEnd !== null);
  liveBatches.push([roundEnd]);

  const replayed = await openFreshReader(root, sessionId, files, now);
  assert.deepEqual(liveBatches.flat(), replayed);
  assert.equal(replayed.length, await countPersistedLines(logPath));

  assert.deepEqual(
    replayed.map(({ type, item, cause, round }) => ({
      type,
      ...(item ? { item } : {}),
      ...(cause ? { cause } : {}),
      round,
    })),
    [
      {
        type: "load",
        item: { kind: "belt", id: "belt:user-belt" },
        cause: "user",
        round: 1,
      },
      {
        type: "load",
        item: { kind: "skill", id: "skill:common" },
        cause: "user",
        round: 1,
      },
      {
        type: "load",
        item: { kind: "skill", id: "skill:only-user" },
        cause: "user",
        round: 1,
      },
      {
        type: "load",
        item: { kind: "belt", id: "belt:auto-belt" },
        cause: "automatic",
        round: 1,
      },
      {
        type: "load",
        item: { kind: "skill", id: "skill:common" },
        cause: "automatic",
        round: 1,
      },
      {
        type: "unload",
        item: { kind: "belt", id: "belt:user-belt" },
        round: 1,
      },
      {
        type: "unload",
        item: { kind: "skill", id: "skill:only-user" },
        round: 1,
      },
      {
        type: "use",
        item: { kind: "skill", id: "skill:common" },
        round: 1,
      },
      {
        type: "round-end",
        round: 1,
      },
    ],
  );
});
