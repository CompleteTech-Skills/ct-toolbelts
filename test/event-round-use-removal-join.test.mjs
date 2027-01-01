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
import { joinRoundUseAndRemoval } from "../packages/core/src/event-round-use-removal-join.ts";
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
    await mkdtemp(join(tmpdir(), "event-round-use-removal-join-")),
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

test("empty event sequence produces frozen empty join report", () => {
  const report = joinRoundUseAndRemoval([]);
  assert.deepEqual(report, {
    completedRounds: 0,
    currentRound: 1,
    rounds: [],
    unfinished: null,
    totals: {
      removedItems: 0,
      usedInInterval: 0,
      unusedInInterval: 0,
      priorLifetimeUseOnly: 0,
      neverUsedInSession: 0,
      userLoaded: 0,
      automaticLoaded: 0,
      removedBelts: 0,
    },
  });
  assert.equal(Object.isFrozen(report), true);
  assert.equal(Object.isFrozen(report.rounds), true);
  assert.equal(Object.isFrozen(report.totals), true);
});

test("repeated unload and reload of same ID within one round with identical timestamps", () => {
  const events = [
    {
      type: "load",
      item: { kind: "skill", id: "lint" },
      cause: "user",
      time: fixedTime,
      round: 1,
    },
    {
      type: "load",
      item: { kind: "skill", id: "lint" },
      cause: "user",
      time: fixedTime,
      round: 1,
    },
    {
      type: "use",
      item: { kind: "skill", id: "lint" },
      time: fixedTime,
      round: 1,
    },
    {
      type: "unload",
      item: { kind: "skill", id: "lint" },
      time: fixedTime,
      round: 1,
    },
    {
      type: "load",
      item: { kind: "skill", id: "lint" },
      cause: "automatic",
      time: fixedTime,
      round: 1,
    },
    {
      type: "unload",
      item: { kind: "skill", id: "lint" },
      time: fixedTime,
      round: 1,
    },
    {
      type: "load",
      item: { kind: "skill", id: "lint" },
      cause: "user",
      time: fixedTime,
      round: 1,
    },
    {
      type: "use",
      item: { kind: "skill", id: "lint" },
      time: fixedTime,
      round: 1,
    },
    {
      type: "use",
      item: { kind: "skill", id: "lint" },
      time: fixedTime,
      round: 1,
    },
    {
      type: "unload",
      item: { kind: "skill", id: "lint" },
      time: fixedTime,
      round: 1,
    },
    { type: "round-end", time: fixedTime, round: 1 },
  ];

  const report = joinRoundUseAndRemoval(events);
  assert.equal(report.completedRounds, 1);
  assert.equal(report.currentRound, 2);
  assert.equal(report.unfinished, null);
  assert.equal(report.rounds.length, 1);

  const [round1] = report.rounds;
  assert.equal(round1.round, 1);
  assert.equal(round1.completed, true);
  assert.equal(round1.removals.length, 3);

  const [first, second, third] = round1.removals;

  assert.deepEqual(first, {
    item: { kind: "skill", id: "lint" },
    qualifiedId: "skill:lint",
    lifetime: 1,
    cause: "user",
    loadedRound: 1,
    loadedTime: fixedTime,
    removedRound: 1,
    removedTime: fixedTime,
    loadedAndRemovedInSameRound: true,
    carriedFromPreviousRound: false,
    repeatedLoadCount: 1,
    usedInInterval: true,
    firstUseInIntervalRound: 1,
    firstUseInIntervalTime: fixedTime,
    useCountInInterval: 1,
    priorLifetimeUseRound: null,
    priorLifetimeUseOnly: false,
    usedInSession: true,
  });

  assert.deepEqual(second, {
    item: { kind: "skill", id: "lint" },
    qualifiedId: "skill:lint",
    lifetime: 2,
    cause: "automatic",
    loadedRound: 1,
    loadedTime: fixedTime,
    removedRound: 1,
    removedTime: fixedTime,
    loadedAndRemovedInSameRound: true,
    carriedFromPreviousRound: false,
    repeatedLoadCount: 0,
    usedInInterval: false,
    firstUseInIntervalRound: null,
    firstUseInIntervalTime: null,
    useCountInInterval: 0,
    priorLifetimeUseRound: 1,
    priorLifetimeUseOnly: true,
    usedInSession: true,
  });

  assert.deepEqual(third, {
    item: { kind: "skill", id: "lint" },
    qualifiedId: "skill:lint",
    lifetime: 3,
    cause: "user",
    loadedRound: 1,
    loadedTime: fixedTime,
    removedRound: 1,
    removedTime: fixedTime,
    loadedAndRemovedInSameRound: true,
    carriedFromPreviousRound: false,
    repeatedLoadCount: 0,
    usedInInterval: true,
    firstUseInIntervalRound: 1,
    firstUseInIntervalTime: fixedTime,
    useCountInInterval: 2,
    priorLifetimeUseRound: 1,
    priorLifetimeUseOnly: false,
    usedInSession: true,
  });

  assert.equal(round1.usedInInterval.length, 2);
  assert.equal(round1.unusedInInterval.length, 1);
  assert.equal(round1.priorLifetimeUseOnly.length, 1);
  assert.deepEqual(round1.counts, {
    removedItems: 3,
    usedInInterval: 2,
    unusedInInterval: 1,
    priorLifetimeUseOnly: 1,
    neverUsedInSession: 0,
    userLoaded: 2,
    automaticLoaded: 1,
    removedBelts: 0,
  });
  assert.deepEqual(report.totals, round1.counts);
});

test("skill and tool sharing an ID remain isolated across lifetimes and rounds", () => {
  const events = [
    {
      type: "load",
      item: { kind: "skill", id: "shared" },
      cause: "user",
      time: "2026-12-30T10:00:00.000Z",
      round: 1,
    },
    {
      type: "load",
      item: { kind: "tool", id: "shared" },
      cause: "automatic",
      time: "2026-12-30T10:00:01.000Z",
      round: 1,
    },
    {
      type: "use",
      item: { kind: "skill", id: "shared" },
      time: "2026-12-30T10:00:02.000Z",
      round: 1,
    },
    {
      type: "unload",
      item: { kind: "skill", id: "shared" },
      time: "2026-12-30T10:00:03.000Z",
      round: 1,
    },
    {
      type: "unload",
      item: { kind: "tool", id: "shared" },
      time: "2026-12-30T10:00:04.000Z",
      round: 1,
    },
    { type: "round-end", time: "2026-12-30T10:00:05.000Z", round: 1 },
  ];

  const report = joinRoundUseAndRemoval(events);
  const [round1] = report.rounds;
  assert.equal(round1.removals.length, 2);

  const [skill, tool] = round1.removals;
  assert.equal(skill.qualifiedId, "skill:shared");
  assert.equal(skill.lifetime, 1);
  assert.equal(skill.cause, "user");
  assert.equal(skill.usedInInterval, true);
  assert.equal(skill.priorLifetimeUseOnly, false);

  assert.equal(tool.qualifiedId, "tool:shared");
  assert.equal(tool.lifetime, 1);
  assert.equal(tool.cause, "automatic");
  assert.equal(tool.usedInInterval, false);
  assert.equal(tool.priorLifetimeUseRound, null);
  assert.equal(tool.priorLifetimeUseOnly, false);
  assert.equal(tool.usedInSession, false);

  assert.deepEqual(round1.counts, {
    removedItems: 2,
    usedInInterval: 1,
    unusedInInterval: 1,
    priorLifetimeUseOnly: 0,
    neverUsedInSession: 1,
    userLoaded: 1,
    automaticLoaded: 1,
    removedBelts: 0,
  });
});

test("automatic reload, belts, and unfinished final round are kept separate", () => {
  const events = [
    {
      type: "load",
      item: { kind: "belt", id: "core-belt" },
      cause: "user",
      time: "2026-12-30T09:00:00.000Z",
      round: 1,
    },
    {
      type: "load",
      item: { kind: "skill", id: "format" },
      cause: "user",
      time: "2026-12-30T09:00:01.000Z",
      round: 1,
    },
    {
      type: "use",
      item: { kind: "belt", id: "core-belt" },
      time: "2026-12-30T09:00:02.000Z",
      round: 1,
    },
    {
      type: "use",
      item: { kind: "skill", id: "format" },
      time: "2026-12-30T09:00:03.000Z",
      round: 1,
    },
    {
      type: "unload",
      item: { kind: "belt", id: "core-belt" },
      time: "2026-12-30T09:00:04.000Z",
      round: 1,
    },
    {
      type: "unload",
      item: { kind: "skill", id: "format" },
      time: "2026-12-30T09:00:05.000Z",
      round: 1,
    },
    { type: "round-end", time: "2026-12-30T09:00:06.000Z", round: 1 },
    // Round 2 (unfinished): automatic reload of "format" and a new unused tool
    {
      type: "load",
      item: { kind: "skill", id: "format" },
      cause: "automatic",
      time: "2026-12-30T09:01:00.000Z",
      round: 2,
    },
    {
      type: "load",
      item: { kind: "tool", id: "unused-tool" },
      cause: "user",
      time: "2026-12-30T09:01:01.000Z",
      round: 2,
    },
    {
      type: "load",
      item: { kind: "belt", id: "extra-belt" },
      cause: "automatic",
      time: "2026-12-30T09:01:02.000Z",
      round: 2,
    },
    {
      type: "unload",
      item: { kind: "skill", id: "format" },
      time: "2026-12-30T09:01:03.000Z",
      round: 2,
    },
    {
      type: "unload",
      item: { kind: "tool", id: "unused-tool" },
      time: "2026-12-30T09:01:04.000Z",
      round: 2,
    },
    {
      type: "unload",
      item: { kind: "belt", id: "extra-belt" },
      time: "2026-12-30T09:01:05.000Z",
      round: 2,
    },
  ];

  const report = joinRoundUseAndRemoval(events);
  assert.equal(report.completedRounds, 1);
  assert.equal(report.currentRound, 2);
  assert.equal(report.rounds.length, 1);
  assert.notEqual(report.unfinished, null);

  const [round1] = report.rounds;
  assert.equal(round1.completed, true);
  assert.equal(round1.removals.length, 1);
  assert.equal(round1.beltRemovals.length, 1);
  assert.deepEqual(round1.beltRemovals[0], {
    item: { kind: "belt", id: "core-belt" },
    lifetime: 1,
    cause: "user",
    loadedRound: 1,
    removedRound: 1,
    loadedAndRemovedInSameRound: true,
    carriedFromPreviousRound: false,
    repeatedLoadCount: 0,
    usedInSession: true,
  });
  assert.deepEqual(round1.counts, {
    removedItems: 1,
    usedInInterval: 1,
    unusedInInterval: 0,
    priorLifetimeUseOnly: 0,
    neverUsedInSession: 0,
    userLoaded: 1,
    automaticLoaded: 0,
    removedBelts: 1,
  });

  const unfinished = report.unfinished;
  assert.equal(unfinished.round, 2);
  assert.equal(unfinished.completed, false);
  assert.equal(unfinished.removals.length, 2);
  assert.equal(unfinished.beltRemovals.length, 1);

  const [autoReload, unusedTool] = unfinished.removals;
  assert.equal(autoReload.qualifiedId, "skill:format");
  assert.equal(autoReload.lifetime, 2);
  assert.equal(autoReload.cause, "automatic");
  assert.equal(autoReload.usedInInterval, false);
  assert.equal(autoReload.priorLifetimeUseRound, 1);
  assert.equal(autoReload.priorLifetimeUseOnly, true);
  assert.equal(autoReload.usedInSession, true);

  assert.equal(unusedTool.qualifiedId, "tool:unused-tool");
  assert.equal(unusedTool.lifetime, 1);
  assert.equal(unusedTool.cause, "user");
  assert.equal(unusedTool.usedInInterval, false);
  assert.equal(unusedTool.priorLifetimeUseRound, null);
  assert.equal(unusedTool.priorLifetimeUseOnly, false);
  assert.equal(unusedTool.usedInSession, false);

  assert.deepEqual(unfinished.counts, {
    removedItems: 2,
    usedInInterval: 0,
    unusedInInterval: 2,
    priorLifetimeUseOnly: 1,
    neverUsedInSession: 1,
    userLoaded: 1,
    automaticLoaded: 1,
    removedBelts: 1,
  });

  assert.deepEqual(report.totals, {
    removedItems: 3,
    usedInInterval: 1,
    unusedInInterval: 2,
    priorLifetimeUseOnly: 1,
    neverUsedInSession: 1,
    userLoaded: 2,
    automaticLoaded: 1,
    removedBelts: 2,
  });
});

test("join matches across serialized session history reopen without extra event fields", async (t) => {
  const root = await createTempRoot(t);
  const files = createTempEventFiles();
  const sessionId = "join-reopen-session";
  let tick = 0;
  const now = () => {
    const time = new Date(Date.parse(fixedTime) + tick * 1000);
    tick += 1;
    return time;
  };

  const store = await openSessionEvents({
    root,
    sessionId,
    files,
    now,
  });

  await store.record({
    type: "load",
    item: { kind: "skill", id: "alpha" },
    cause: "user",
  });
  await store.record({
    type: "load",
    item: { kind: "tool", id: "alpha" },
    cause: "user",
  });
  await store.record({
    type: "load",
    item: { kind: "belt", id: "main" },
    cause: "user",
  });
  await store.record({
    type: "use",
    item: { kind: "skill", id: "alpha" },
  });
  await store.record({
    type: "unload",
    item: { kind: "skill", id: "alpha" },
  });
  await store.record({
    type: "unload",
    item: { kind: "belt", id: "main" },
  });
  await store.record({ type: "round-end" });

  // Round 2: carried tool removed, skill auto-reloaded and removed without reuse
  await store.record({
    type: "load",
    item: { kind: "skill", id: "alpha" },
    cause: "automatic",
  });
  await store.record({
    type: "unload",
    item: { kind: "skill", id: "alpha" },
  });
  await store.record({
    type: "unload",
    item: { kind: "tool", id: "alpha" },
  });

  const beforeReopen = joinRoundUseAndRemoval(store.list());

  const reopened = await openSessionEvents({
    root,
    sessionId,
    files,
    now: fixedNow,
  });
  const afterReopen = joinRoundUseAndRemoval(reopened.list());

  assert.deepEqual(afterReopen, beforeReopen);
  assert.equal(afterReopen.completedRounds, 1);
  assert.equal(afterReopen.rounds[0].counts.removedBelts, 1);
  assert.equal(afterReopen.unfinished.removals[0].priorLifetimeUseOnly, true);
  assert.equal(
    afterReopen.unfinished.removals[1].carriedFromPreviousRound,
    true,
  );
  assert.equal(afterReopen.unfinished.removals[1].loadedRound, 1);
  assert.equal(afterReopen.unfinished.removals[1].removedRound, 2);

  // Confirm raw serialized JSONL only holds allowed event fields
  const raw = await readFile(sessionFilePath(root, sessionId), "utf8");
  const lines = raw.trim().split(/\r?\n/);
  for (const line of lines) {
    const parsed = JSON.parse(line);
    const keys = Object.keys(parsed).sort();
    if (parsed.type === "round-end") {
      assert.deepEqual(keys, ["round", "time", "type"]);
    } else if (parsed.type === "load") {
      assert.deepEqual(keys, ["cause", "item", "round", "time", "type"]);
    } else {
      assert.deepEqual(keys, ["item", "round", "time", "type"]);
    }
  }
});

test("session-use metadata includes uses in later rounds", () => {
  const events = [
    {
      type: "load",
      item: { kind: "skill", id: "later-use" },
      cause: "user",
      time: fixedTime,
      round: 1,
    },
    {
      type: "load",
      item: { kind: "belt", id: "later-use" },
      cause: "user",
      time: fixedTime,
      round: 1,
    },
    {
      type: "unload",
      item: { kind: "skill", id: "later-use" },
      time: fixedTime,
      round: 1,
    },
    {
      type: "unload",
      item: { kind: "belt", id: "later-use" },
      time: fixedTime,
      round: 1,
    },
    { type: "round-end", time: fixedTime, round: 1 },
    {
      type: "load",
      item: { kind: "skill", id: "later-use" },
      cause: "automatic",
      time: fixedTime,
      round: 2,
    },
    {
      type: "load",
      item: { kind: "belt", id: "later-use" },
      cause: "automatic",
      time: fixedTime,
      round: 2,
    },
    {
      type: "use",
      item: { kind: "skill", id: "later-use" },
      time: fixedTime,
      round: 2,
    },
    {
      type: "use",
      item: { kind: "belt", id: "later-use" },
      time: fixedTime,
      round: 2,
    },
    {
      type: "unload",
      item: { kind: "skill", id: "later-use" },
      time: fixedTime,
      round: 2,
    },
    {
      type: "unload",
      item: { kind: "belt", id: "later-use" },
      time: fixedTime,
      round: 2,
    },
  ];

  const report = joinRoundUseAndRemoval(events);
  assert.equal(report.rounds[0].removals[0].usedInSession, true);
  assert.equal(report.rounds[0].counts.neverUsedInSession, 0);
  assert.equal(report.rounds[0].beltRemovals[0].usedInSession, true);
  assert.equal(report.unfinished.removals[0].usedInSession, true);
  assert.equal(report.unfinished.counts.neverUsedInSession, 0);
  assert.equal(report.unfinished.beltRemovals[0].usedInSession, true);
  assert.equal(report.totals.neverUsedInSession, 0);
});

test("invalid inputs and extra conversation fields are rejected", () => {
  assert.throws(() => joinRoundUseAndRemoval(null), TypeError);
  assert.throws(
    () =>
      joinRoundUseAndRemoval([
        {
          type: "load",
          item: { kind: "skill", id: "a" },
          cause: "user",
          time: fixedTime,
          round: 1,
          text: "conversation content",
        },
      ]),
    TypeError,
  );
  assert.throws(
    () =>
      joinRoundUseAndRemoval([
        {
          type: "use",
          item: { kind: "skill", id: "missing" },
          time: fixedTime,
          round: 1,
        },
      ]),
    TypeError,
  );
  assert.throws(
    () =>
      joinRoundUseAndRemoval([
        {
          type: "load",
          item: { kind: "skill", id: "a" },
          cause: "user",
          time: fixedTime,
          round: 2,
        },
      ]),
    TypeError,
  );
});
