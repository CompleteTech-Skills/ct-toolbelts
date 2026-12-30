import test from "node:test";
import assert from "node:assert/strict";
import {
  appendFile,
  mkdir,
  mkdtemp,
  open,
  realpath,
  readFile,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSessionEvents } from "../packages/core/src/session-events.ts";
import { summarizeSessionEventLifetimes } from "../packages/core/src/event-lifetime-summary.ts";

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
    append: (path, text) => appendFile(path, text, "utf8"),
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

async function tempRoot(t) {
  const raw = await mkdtemp(join(tmpdir(), "event-lifetime-summary-"));
  const root = await realpath(raw);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("summarizes recorded lifetimes in sequence across rounds and reopen", async (t) => {
  const root = await tempRoot(t);
  const files = createFiles();
  const now = () => new Date("2026-12-30T12:00:00.000Z");
  const sessionId = "synthetic-lifetime-summary";
  const skill = { kind: "skill", id: "shared" };
  const tool = { kind: "tool", id: "shared" };
  const belt = { kind: "belt", id: "shared" };
  async function reopen() {
    return openSessionEvents({ root, sessionId, files, now });
  }

  let handle = await reopen();
  await handle.record({ type: "load", item: skill, cause: "user" });
  await handle.record({ type: "load", item: tool, cause: "automatic" });
  await handle.record({ type: "use", item: skill });
  await handle.record({ type: "use", item: skill });
  await handle.record({ type: "round-end" });
  await handle.record({ type: "unload", item: skill });
  await handle.record({ type: "load", item: skill, cause: "automatic" });
  await handle.record({ type: "load", item: belt, cause: "user" });
  await handle.record({ type: "use", item: tool });
  await handle.record({ type: "round-end" });
  await handle.record({ type: "unload", item: tool });
  await handle.record({ type: "round-end" });

  const beforeReopen = summarizeSessionEventLifetimes(handle.list());
  handle = await reopen();
  const afterReopen = summarizeSessionEventLifetimes(handle.list());
  assert.deepEqual(afterReopen, beforeReopen);
  assert.deepEqual(afterReopen, [
    {
      item: skill,
      loadRound: 1,
      cause: "user",
      firstUseRound: 1,
      unloadRound: 2,
    },
    {
      item: tool,
      loadRound: 1,
      cause: "automatic",
      firstUseRound: 2,
      unloadRound: 3,
    },
    {
      item: skill,
      loadRound: 2,
      cause: "automatic",
      firstUseRound: null,
      unloadRound: null,
    },
    {
      item: belt,
      loadRound: 2,
      cause: "user",
      firstUseRound: null,
      unloadRound: null,
    },
  ]);
  assert.equal(
    JSON.stringify(afterReopen).includes("2026-12-30T12:00:00.000Z"),
    false,
  );
});

test("returns an empty summary for no recorded events", () => {
  assert.deepEqual(summarizeSessionEventLifetimes([]), []);
});

test("keeps overlapping loads until an unload and assigns use to the latest", () => {
  const item = { kind: "skill", id: "reloaded" };
  assert.deepEqual(
    summarizeSessionEventLifetimes([
      { type: "load", item, cause: "user", round: 1 },
      { type: "load", item, cause: "automatic", round: 2 },
      { type: "use", item, round: 2 },
      { type: "load", item, cause: "automatic", round: 3 },
      { type: "unload", item, round: 4 },
    ]),
    [
      {
        item,
        loadRound: 1,
        cause: "user",
        firstUseRound: null,
        unloadRound: 4,
      },
      {
        item,
        loadRound: 2,
        cause: "automatic",
        firstUseRound: 2,
        unloadRound: 4,
      },
      {
        item,
        loadRound: 3,
        cause: "automatic",
        firstUseRound: null,
        unloadRound: 4,
      },
    ],
  );
});
