import assert from "node:assert/strict";
import test from "node:test";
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
import { replayRoundOpeningState } from "../packages/core/src/event-round-opening-state.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const time = "2026-12-30T12:00:00.000Z";
const now = () => new Date(time);

function temporaryFiles() {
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
    async truncate(path, size) {
      const handle = await open(path, "r+");
      try {
        await handle.truncate(size);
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
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "round-opening-state-")),
  );
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

function recorded(type, round, extra = {}) {
  return { type, time, round, ...extra };
}

test("empty completed round has empty opening, additions, and closing", () => {
  assert.deepEqual(replayRoundOpeningState([recorded("round-end", 1)], 1), {
    round: 1,
    completed: true,
    opening: [],
    added: [],
    closing: [],
  });
});

test("uses append positions with equal times, kind-aware identity, causes, and carryover reload", () => {
  const tool = { kind: "tool", id: "shared" };
  const skill = { kind: "skill", id: "shared" };
  const events = [
    recorded("load", 1, { item: tool, cause: "user" }),
    recorded("load", 1, { item: skill, cause: "automatic" }),
    recorded("round-end", 1),
    recorded("unload", 2, { item: tool }),
    recorded("load", 2, { item: tool, cause: "automatic" }),
    recorded("load", 2, { item: { kind: "belt", id: "added" }, cause: "user" }),
    recorded("round-end", 2),
  ];
  const state = replayRoundOpeningState(events, 2);
  assert.deepEqual(state, {
    round: 2,
    completed: true,
    opening: [
      { item: tool, eventPosition: 0, cause: "user" },
      { item: skill, eventPosition: 1, cause: "automatic" },
    ],
    added: [
      { item: { kind: "belt", id: "added" }, eventPosition: 5, cause: "user" },
    ],
    closing: [
      { item: skill, eventPosition: 1, cause: "automatic" },
      { item: tool, eventPosition: 4, cause: "automatic" },
      { item: { kind: "belt", id: "added" }, eventPosition: 5, cause: "user" },
    ],
  });
});

test("returns the opening and current closing state for an in-progress round", () => {
  const first = { kind: "skill", id: "first" };
  const second = { kind: "tool", id: "second" };
  const events = [
    recorded("load", 1, { item: first, cause: "user" }),
    recorded("round-end", 1),
    recorded("load", 2, { item: second, cause: "automatic" }),
  ];
  assert.deepEqual(replayRoundOpeningState(events, 2), {
    round: 2,
    completed: false,
    opening: [{ item: first, eventPosition: 0, cause: "user" }],
    added: [{ item: second, eventPosition: 2, cause: "automatic" }],
    closing: [
      { item: first, eventPosition: 0, cause: "user" },
      { item: second, eventPosition: 2, cause: "automatic" },
    ],
  });
});

test("adjacent closing and opening sets agree, including after store reopen", async (t) => {
  const root = await tempRoot(t);
  const files = temporaryFiles();
  const sessionId = "round-opening-reopen";
  const item = { kind: "tool", id: "persisted" };
  const session = await openSessionEvents({ root, sessionId, files, now });
  await session.record({ type: "load", item, cause: "automatic" });
  await session.record({ type: "round-end" });
  await session.record({
    type: "load",
    item: { kind: "skill", id: "later" },
    cause: "user",
  });
  const reopened = await openSessionEvents({ root, sessionId, files, now });
  const events = reopened.list();
  assert.deepEqual(
    replayRoundOpeningState(events, 1).closing,
    replayRoundOpeningState(events, 2).opening,
  );
  assert.deepEqual(replayRoundOpeningState(events, 2), {
    round: 2,
    completed: false,
    opening: [{ item, eventPosition: 0, cause: "automatic" }],
    added: [
      { item: { kind: "skill", id: "later" }, eventPosition: 2, cause: "user" },
    ],
    closing: [
      { item, eventPosition: 0, cause: "automatic" },
      { item: { kind: "skill", id: "later" }, eventPosition: 2, cause: "user" },
    ],
  });
});
