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
import { summarizeRoundUseCarryover } from "../packages/core/src/event-round-use-carryover.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

function createFiles() {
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

async function withSession(t, action) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "round-use-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  let tick = 0;
  const files = createFiles();
  const now = () => new Date(Date.UTC(2026, 11, 30, 12, 0, tick++));
  const openStore = () =>
    openSessionEvents({ root, sessionId: "synthetic", files, now });
  await action({ openStore });
}

test("projects first uses in completed rounds with their active load origin", async () => {
  const skill = { kind: "skill", id: "shared" };
  const tool = { kind: "tool", id: "shared" };
  const events = [
    {
      type: "load",
      item: skill,
      cause: "user",
      time: "2026-12-30T12:00:00.000Z",
      round: 1,
    },
    { type: "use", item: skill, time: "2026-12-30T12:00:01.000Z", round: 1 },
    {
      type: "load",
      item: tool,
      cause: "automatic",
      time: "2026-12-30T12:00:02.000Z",
      round: 1,
    },
    { type: "round-end", time: "2026-12-30T12:00:03.000Z", round: 1 },
    { type: "round-end", time: "2026-12-30T12:00:04.000Z", round: 2 },
    { type: "round-end", time: "2026-12-30T12:00:05.000Z", round: 3 },
    { type: "use", item: tool, time: "2026-12-30T12:00:06.000Z", round: 4 },
    { type: "round-end", time: "2026-12-30T12:00:07.000Z", round: 4 },
  ];

  assert.deepEqual(summarizeRoundUseCarryover(events), [
    { item: tool, cause: "automatic", loadedRound: 1, usedRound: 4 },
  ]);
});

test("automatic reload starts a new origin after unload", async () => {
  const skill = { kind: "skill", id: "reload" };
  const events = [
    {
      type: "load",
      item: skill,
      cause: "user",
      time: "2026-12-30T12:00:00.000Z",
      round: 1,
    },
    { type: "round-end", time: "2026-12-30T12:00:01.000Z", round: 1 },
    { type: "unload", item: skill, time: "2026-12-30T12:00:02.000Z", round: 2 },
    {
      type: "load",
      item: skill,
      cause: "automatic",
      time: "2026-12-30T12:00:03.000Z",
      round: 2,
    },
    { type: "round-end", time: "2026-12-30T12:00:04.000Z", round: 2 },
    { type: "use", item: skill, time: "2026-12-30T12:00:05.000Z", round: 3 },
    { type: "round-end", time: "2026-12-30T12:00:06.000Z", round: 3 },
  ];

  assert.deepEqual(summarizeRoundUseCarryover(events), [
    { item: skill, cause: "automatic", loadedRound: 2, usedRound: 3 },
  ]);
});

test("does not report uses in an open round or fresh additions", async () => {
  const delayed = { kind: "tool", id: "delayed" };
  const fresh = { kind: "skill", id: "fresh" };
  const events = [
    {
      type: "load",
      item: delayed,
      cause: "user",
      time: "2026-12-30T12:00:00.000Z",
      round: 1,
    },
    { type: "round-end", time: "2026-12-30T12:00:01.000Z", round: 1 },
    { type: "use", item: delayed, time: "2026-12-30T12:00:02.000Z", round: 2 },
    {
      type: "load",
      item: fresh,
      cause: "automatic",
      time: "2026-12-30T12:00:03.000Z",
      round: 2,
    },
    { type: "use", item: fresh, time: "2026-12-30T12:00:04.000Z", round: 2 },
  ];

  assert.deepEqual(summarizeRoundUseCarryover(events), []);
});

test("replay after reopening produces the same carryover projection", async (t) => {
  await withSession(t, async ({ openStore }) => {
    let session = await openStore();
    const skill = { kind: "skill", id: "replay" };
    await session.record({ type: "load", item: skill, cause: "user" });
    await session.record({ type: "round-end" });
    await session.record({ type: "round-end" });
    await session.record({ type: "use", item: skill });
    await session.record({ type: "round-end" });
    const before = summarizeRoundUseCarryover(session.list());

    session = await openStore();
    assert.deepEqual(summarizeRoundUseCarryover(session.list()), before);
    assert.deepEqual(before, [
      { item: skill, cause: "user", loadedRound: 1, usedRound: 3 },
    ]);
  });
});
