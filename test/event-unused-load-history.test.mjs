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
import { summarizeUnusedLoadHistory } from "../packages/core/src/event-unused-load-history.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const fixedTime = "2026-12-30T12:00:00.000Z";
const fixedNow = () => new Date(fixedTime);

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
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "event-unused-load-history-")),
  );
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

function sessionFilePath(root, sessionId) {
  return join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
}

test("empty history has no lifetimes and no unfinished round", () => {
  const summary = summarizeUnusedLoadHistory([]);
  assert.deepEqual(summary, {
    completedRounds: 0,
    currentRound: 1,
    unfinishedRound: false,
    lifetimes: [],
    unusedUnloaded: [],
    open: [],
    openUnused: [],
  });
  assert.equal(Object.isFrozen(summary), true);
  assert.equal(Object.isFrozen(summary.lifetimes), true);
});

test("pairs equal-timestamp events in append order and separates same-id skill and tool", async (t) => {
  const root = await createTempRoot(t);
  const files = createTempEventFiles();
  const sessionId = "synthetic-equal-time-kinds";
  const sharedId = "shared-name";
  const skill = { kind: "skill", id: sharedId };
  const tool = { kind: "tool", id: sharedId };

  const session = await openSessionEvents({
    root,
    sessionId,
    files,
    now: fixedNow,
  });

  await session.record({ type: "load", item: skill, cause: "user" });
  await session.record({ type: "load", item: tool, cause: "automatic" });
  await session.record({ type: "use", item: skill });
  await session.record({ type: "unload", item: skill });
  await session.record({ type: "unload", item: tool });
  await session.record({ type: "round-end" });

  const inMemory = summarizeUnusedLoadHistory(session.list());
  const reopened = await openSessionEvents({
    root,
    sessionId,
    files,
    now: fixedNow,
  });
  const afterReopen = summarizeUnusedLoadHistory(reopened.list());

  assert.deepEqual(afterReopen, inMemory);
  assert.equal(inMemory.completedRounds, 1);
  assert.equal(inMemory.currentRound, 2);
  assert.equal(inMemory.unfinishedRound, false);
  assert.deepEqual(inMemory.open, []);
  assert.deepEqual(inMemory.openUnused, []);
  assert.equal(inMemory.lifetimes.length, 2);

  assert.deepEqual(inMemory.lifetimes[0], {
    item: skill,
    cause: "user",
    loadedRound: 1,
    loadedTime: fixedTime,
    usedRound: 1,
    usedTime: fixedTime,
    unloadedRound: 1,
    unloadedTime: fixedTime,
    repeatedLoads: 0,
    priorUseRound: null,
    outcome: "used",
  });
  assert.deepEqual(inMemory.lifetimes[1], {
    item: tool,
    cause: "automatic",
    loadedRound: 1,
    loadedTime: fixedTime,
    usedRound: null,
    usedTime: null,
    unloadedRound: 1,
    unloadedTime: fixedTime,
    repeatedLoads: 0,
    priorUseRound: null,
    outcome: "unloaded-unused",
  });
  assert.deepEqual(inMemory.unusedUnloaded, [inMemory.lifetimes[1]]);
});

test("repeated load while active stays in the original lifetime and keeps its cause", async (t) => {
  const root = await createTempRoot(t);
  const files = createTempEventFiles();
  const sessionId = "synthetic-repeated-load";
  const skill = { kind: "skill", id: "repeat-skill" };

  const session = await openSessionEvents({
    root,
    sessionId,
    files,
    now: fixedNow,
  });

  await session.record({ type: "load", item: skill, cause: "user" });
  await session.record({ type: "load", item: skill, cause: "automatic" });
  await session.record({ type: "round-end" });
  await session.record({ type: "load", item: skill, cause: "automatic" });
  await session.record({ type: "unload", item: skill });
  await session.record({ type: "round-end" });

  const inMemory = summarizeUnusedLoadHistory(session.list());
  const reopened = await openSessionEvents({
    root,
    sessionId,
    files,
    now: fixedNow,
  });
  assert.deepEqual(summarizeUnusedLoadHistory(reopened.list()), inMemory);

  assert.equal(inMemory.lifetimes.length, 1);
  assert.deepEqual(inMemory.lifetimes[0], {
    item: skill,
    cause: "user",
    loadedRound: 1,
    loadedTime: fixedTime,
    usedRound: null,
    usedTime: null,
    unloadedRound: 2,
    unloadedTime: fixedTime,
    repeatedLoads: 2,
    priorUseRound: null,
    outcome: "unloaded-unused",
  });
  assert.deepEqual(inMemory.unusedUnloaded, inMemory.lifetimes);
  assert.deepEqual(inMemory.open, []);
});

test("tracks automatic reload after removal and preserves prior use round without fabricating use", async (t) => {
  const root = await createTempRoot(t);
  const files = createTempEventFiles();
  const sessionId = "synthetic-auto-reload";
  const tool = { kind: "tool", id: "reloaded-tool" };

  const session = await openSessionEvents({
    root,
    sessionId,
    files,
    now: fixedNow,
  });

  await session.record({ type: "load", item: tool, cause: "user" });
  await session.record({ type: "use", item: tool });
  await session.record({ type: "unload", item: tool });
  await session.record({ type: "round-end" });
  await session.record({ type: "load", item: tool, cause: "automatic" });
  // Recorder suppresses duplicate use across lifetimes.
  assert.equal(await session.record({ type: "use", item: tool }), null);
  await session.record({ type: "round-end" });

  const inMemory = summarizeUnusedLoadHistory(session.list());
  const reopened = await openSessionEvents({
    root,
    sessionId,
    files,
    now: fixedNow,
  });
  assert.deepEqual(summarizeUnusedLoadHistory(reopened.list()), inMemory);

  assert.equal(inMemory.completedRounds, 2);
  assert.equal(inMemory.currentRound, 3);
  assert.equal(inMemory.unfinishedRound, false);
  assert.equal(inMemory.lifetimes.length, 2);

  assert.deepEqual(inMemory.lifetimes[0], {
    item: tool,
    cause: "user",
    loadedRound: 1,
    loadedTime: fixedTime,
    usedRound: 1,
    usedTime: fixedTime,
    unloadedRound: 1,
    unloadedTime: fixedTime,
    repeatedLoads: 0,
    priorUseRound: null,
    outcome: "used",
  });
  assert.deepEqual(inMemory.lifetimes[1], {
    item: tool,
    cause: "automatic",
    loadedRound: 2,
    loadedTime: fixedTime,
    usedRound: null,
    usedTime: null,
    unloadedRound: null,
    unloadedTime: null,
    repeatedLoads: 0,
    priorUseRound: 1,
    outcome: "open-unused",
  });
  assert.deepEqual(inMemory.unusedUnloaded, []);
  assert.deepEqual(inMemory.open, [inMemory.lifetimes[1]]);
  assert.deepEqual(inMemory.openUnused, [inMemory.lifetimes[1]]);
});

test("pairs first use several rounds after load and keeps still-open unused mid-round separate", async (t) => {
  const root = await createTempRoot(t);
  const files = createTempEventFiles();
  const sessionId = "synthetic-multi-round-mid-round";
  const delayed = { kind: "skill", id: "delayed-skill" };
  const midRoundTool = { kind: "tool", id: "mid-round-tool" };
  const removedUnused = { kind: "skill", id: "removed-unused-skill" };

  let tick = 0;
  const clock = () => new Date(Date.UTC(2026, 11, 30, 12, 0, tick++));

  const session = await openSessionEvents({
    root,
    sessionId,
    files,
    now: clock,
  });

  await session.record({ type: "load", item: delayed, cause: "user" });
  await session.record({ type: "load", item: removedUnused, cause: "user" });
  await session.record({ type: "unload", item: removedUnused });
  await session.record({ type: "round-end" });
  await session.record({ type: "round-end" });
  await session.record({ type: "round-end" });
  await session.record({ type: "use", item: delayed });
  await session.record({ type: "load", item: midRoundTool, cause: "user" });

  const inMemory = summarizeUnusedLoadHistory(session.list());
  const reopened = await openSessionEvents({
    root,
    sessionId,
    files,
    now: clock,
  });
  const afterReopen = summarizeUnusedLoadHistory(reopened.list());
  assert.deepEqual(afterReopen, inMemory);

  const persistedLines = (
    await readFile(sessionFilePath(root, sessionId), "utf8")
  )
    .split(/\r?\n/u)
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line));
  assert.deepEqual(summarizeUnusedLoadHistory(persistedLines), inMemory);

  assert.equal(inMemory.completedRounds, 3);
  assert.equal(inMemory.currentRound, 4);
  assert.equal(inMemory.unfinishedRound, true);
  assert.equal(inMemory.lifetimes.length, 3);

  assert.equal(inMemory.lifetimes[0].item.id, delayed.id);
  assert.equal(inMemory.lifetimes[0].loadedRound, 1);
  assert.equal(inMemory.lifetimes[0].usedRound, 4);
  assert.equal(inMemory.lifetimes[0].unloadedRound, null);
  assert.equal(inMemory.lifetimes[0].outcome, "open-used");

  assert.equal(inMemory.lifetimes[1].item.id, removedUnused.id);
  assert.equal(inMemory.lifetimes[1].loadedRound, 1);
  assert.equal(inMemory.lifetimes[1].usedRound, null);
  assert.equal(inMemory.lifetimes[1].unloadedRound, 1);
  assert.equal(inMemory.lifetimes[1].outcome, "unloaded-unused");

  assert.equal(inMemory.lifetimes[2].item.id, midRoundTool.id);
  assert.equal(inMemory.lifetimes[2].loadedRound, 4);
  assert.equal(inMemory.lifetimes[2].usedRound, null);
  assert.equal(inMemory.lifetimes[2].unloadedRound, null);
  assert.equal(inMemory.lifetimes[2].outcome, "open-unused");

  assert.deepEqual(inMemory.unusedUnloaded, [inMemory.lifetimes[1]]);
  assert.deepEqual(inMemory.open, [
    inMemory.lifetimes[0],
    inMemory.lifetimes[2],
  ]);
  assert.deepEqual(inMemory.openUnused, [inMemory.lifetimes[2]]);
});

test("keeps only the first recorded use if a validated log repeats use", () => {
  const skill = { kind: "skill", id: "dup-use-skill" };
  const t1 = "2026-12-30T12:00:00.000Z";
  const t2 = "2026-12-30T12:00:01.000Z";
  const t3 = "2026-12-30T12:00:02.000Z";
  const summary = summarizeUnusedLoadHistory([
    { type: "load", item: skill, cause: "user", time: t1, round: 1 },
    { type: "use", item: skill, time: t2, round: 1 },
    { type: "use", item: skill, time: t3, round: 1 },
    { type: "unload", item: skill, time: t3, round: 1 },
  ]);
  assert.equal(summary.lifetimes[0].usedRound, 1);
  assert.equal(summary.lifetimes[0].usedTime, t2);
  assert.equal(summary.lifetimes[0].outcome, "used");
});

test("rejects extra conversation fields, invalid order, and use before load without echoing content", () => {
  const marker = "synthetic-private-text-marker";
  const skill = { kind: "skill", id: "valid-skill" };

  assert.throws(
    () => summarizeUnusedLoadHistory("not-an-array"),
    (error) => error instanceof TypeError && !String(error).includes(marker),
  );
  assert.throws(
    () =>
      summarizeUnusedLoadHistory([
        {
          type: "load",
          item: skill,
          cause: "user",
          time: fixedTime,
          round: 1,
          text: marker,
        },
      ]),
    (error) => error instanceof TypeError && !String(error).includes(marker),
  );
  assert.throws(
    () =>
      summarizeUnusedLoadHistory([
        { type: "use", item: skill, time: fixedTime, round: 1 },
      ]),
    TypeError,
  );
  assert.throws(
    () =>
      summarizeUnusedLoadHistory([
        { type: "load", item: skill, cause: "user", time: fixedTime, round: 2 },
      ]),
    TypeError,
  );
  assert.throws(
    () =>
      summarizeUnusedLoadHistory([
        {
          type: "load",
          item: skill,
          cause: "user",
          time: "2026-12-30T12:00:00Z",
          round: 1,
        },
      ]),
    TypeError,
  );
});
