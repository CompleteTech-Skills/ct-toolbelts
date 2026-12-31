import test from "node:test";
import assert from "node:assert/strict";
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
import { buildLoadUseRoundMatrix } from "../packages/core/src/event-load-use-round-matrix.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

function createEventFiles() {
  const locks = new Map();
  return {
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

test("first-use matrix survives reopen across unfinished and completed rounds", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "first-use-round-reopen-")),
  );
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const files = createEventFiles();
  const sessionId = "opaque-session-fixture";
  const early = { kind: "skill", id: "opaque-early" };
  const delayed = { kind: "tool", id: "opaque-delayed" };
  const switched = { kind: "skill", id: "opaque-switched" };
  const emptyLoad = { kind: "tool", id: "opaque-empty-load" };
  const now = () => new Date("2026-12-30T12:00:00.000Z");
  const reopen = () => openSessionEvents({ root, sessionId, files, now });

  let store = await reopen();
  await store.record({ type: "load", item: early, cause: "user" });
  await store.record({ type: "load", item: early, cause: "automatic" });
  await store.record({ type: "load", item: delayed, cause: "automatic" });
  await store.record({ type: "load", item: switched, cause: "automatic" });
  await store.record({ type: "load", item: emptyLoad, cause: "user" });
  await store.record({ type: "use", item: early });
  await store.record({ type: "unload", item: emptyLoad });

  store = await reopen();
  const unfinished = buildLoadUseRoundMatrix(store.list());
  assert.deepEqual(unfinished, {
    completedRounds: 0,
    currentRound: 1,
    unfinishedRound: true,
    roundStatus: { completed: [], unfinished: 1 },
    useRounds: [1],
    rows: [
      {
        loadRound: 1,
        cause: "user",
        totalLoads: 2,
        firstUseByRound: { 1: 1 },
        usedTotal: 1,
        unloadedUsed: 0,
        openUsed: 1,
        unloadedUnused: 1,
        openUnused: 0,
      },
      {
        loadRound: 1,
        cause: "automatic",
        totalLoads: 2,
        firstUseByRound: { 1: 0 },
        usedTotal: 0,
        unloadedUsed: 0,
        openUsed: 0,
        unloadedUnused: 0,
        openUnused: 2,
      },
    ],
    totals: {
      totalLoads: 4,
      usedTotal: 1,
      unloadedUsed: 0,
      openUsed: 1,
      unloadedUnused: 1,
      openUnused: 2,
      firstUseByRound: { 1: 1 },
    },
  });

  await store.record({ type: "round-end" });
  store = await reopen();
  const afterFirstRound = buildLoadUseRoundMatrix(store.list());
  assert.deepEqual(afterFirstRound, {
    completedRounds: 1,
    currentRound: 2,
    unfinishedRound: false,
    roundStatus: { completed: [1], unfinished: null },
    useRounds: [1],
    rows: unfinished.rows,
    totals: unfinished.totals,
  });

  await store.record({ type: "round-end" });
  await store.record({ type: "use", item: delayed });
  await store.record({ type: "unload", item: switched });
  await store.record({ type: "load", item: switched, cause: "user" });
  store = await reopen();
  const finalMatrix = buildLoadUseRoundMatrix(store.list());
  assert.deepEqual(finalMatrix, {
    completedRounds: 2,
    currentRound: 3,
    unfinishedRound: true,
    roundStatus: { completed: [1, 2], unfinished: 3 },
    useRounds: [1, 2, 3],
    rows: [
      {
        loadRound: 1,
        cause: "user",
        totalLoads: 2,
        firstUseByRound: { 1: 1, 2: 0, 3: 0 },
        usedTotal: 1,
        unloadedUsed: 0,
        openUsed: 1,
        unloadedUnused: 1,
        openUnused: 0,
      },
      {
        loadRound: 1,
        cause: "automatic",
        totalLoads: 2,
        firstUseByRound: { 1: 0, 2: 0, 3: 1 },
        usedTotal: 1,
        unloadedUsed: 0,
        openUsed: 1,
        unloadedUnused: 1,
        openUnused: 0,
      },
      {
        loadRound: 3,
        cause: "user",
        totalLoads: 1,
        firstUseByRound: { 1: 0, 2: 0, 3: 0 },
        usedTotal: 0,
        unloadedUsed: 0,
        openUsed: 0,
        unloadedUnused: 0,
        openUnused: 1,
      },
    ],
    totals: {
      totalLoads: 5,
      usedTotal: 2,
      unloadedUsed: 0,
      openUsed: 2,
      unloadedUnused: 2,
      openUnused: 1,
      firstUseByRound: { 1: 1, 2: 0, 3: 1 },
    },
  });

  assert.equal(finalMatrix.rows[0].firstUseByRound["1"], 1);
  assert.equal(finalMatrix.rows[1].firstUseByRound["3"], 1);
  assert.equal(finalMatrix.rows[2].firstUseByRound["3"], 0);
  assert.equal(JSON.stringify(finalMatrix).includes("opaque-"), false);
});
