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
import { summarizeRoundFirstUseLatency } from "../packages/core/src/round-first-use-latency.ts";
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
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "round-first-use-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const files = createFiles();
  let tick = 0;
  const now = () => new Date(Date.UTC(2026, 11, 30, 12, 0, tick++));
  const open = () =>
    openSessionEvents({ root, sessionId: "synthetic", files, now });
  await action({ open });
}

test("reports completed rounds to first use and explicit unused states in recorded order", async (t) => {
  await withSession(t, async ({ open }) => {
    const session = await open();
    const skill = { kind: "skill", id: "shared" };
    const tool = { kind: "tool", id: "shared" };
    const removed = { kind: "skill", id: "removed" };

    await session.record({ type: "load", item: skill, cause: "user" });
    await session.record({ type: "use", item: skill });
    await session.record({ type: "load", item: tool, cause: "automatic" });
    await session.record({ type: "load", item: removed, cause: "user" });
    await session.record({ type: "unload", item: removed });
    await session.record({ type: "round-end" });
    await session.record({ type: "round-end" });
    await session.record({ type: "use", item: tool });

    const history = summarizeRoundFirstUseLatency(session.list());
    assert.deepEqual(history, [
      {
        item: skill,
        cause: "user",
        loadedRound: 1,
        loadedTime: "2026-12-30T12:00:00.000Z",
        firstUseRound: 1,
        firstUseTime: "2026-12-30T12:00:01.000Z",
        completedRoundsToFirstUse: 0,
        state: "used",
      },
      {
        item: tool,
        cause: "automatic",
        loadedRound: 1,
        loadedTime: "2026-12-30T12:00:02.000Z",
        firstUseRound: 3,
        firstUseTime: "2026-12-30T12:00:07.000Z",
        completedRoundsToFirstUse: 2,
        state: "used",
      },
      {
        item: removed,
        cause: "user",
        loadedRound: 1,
        loadedTime: "2026-12-30T12:00:03.000Z",
        firstUseRound: null,
        firstUseTime: null,
        completedRoundsToFirstUse: null,
        state: "unloaded-unused",
      },
    ]);
  });
});

test("reopened history keeps a pending first use pending, then records automatic reload separately", async (t) => {
  await withSession(t, async ({ open }) => {
    const skill = { kind: "skill", id: "resume" };
    let session = await open();
    await session.record({ type: "load", item: skill, cause: "user" });
    await session.record({ type: "round-end" });

    session = await open();
    assert.deepEqual(summarizeRoundFirstUseLatency(session.list()), [
      {
        item: skill,
        cause: "user",
        loadedRound: 1,
        loadedTime: "2026-12-30T12:00:00.000Z",
        firstUseRound: null,
        firstUseTime: null,
        completedRoundsToFirstUse: null,
        state: "awaiting-first-use",
      },
    ]);

    await session.record({ type: "unload", item: skill });
    await session.record({ type: "load", item: skill, cause: "automatic" });
    await session.record({ type: "use", item: skill });
    assert.deepEqual(
      summarizeRoundFirstUseLatency(session.list()).map((entry) => ({
        cause: entry.cause,
        state: entry.state,
        completedRoundsToFirstUse: entry.completedRoundsToFirstUse,
      })),
      [
        {
          cause: "user",
          state: "unloaded-unused",
          completedRoundsToFirstUse: null,
        },
        { cause: "automatic", state: "used", completedRoundsToFirstUse: 0 },
      ],
    );
  });
});

test("empty history returns no load results", () => {
  assert.deepEqual(summarizeRoundFirstUseLatency([]), []);
});
