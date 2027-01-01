import test from "node:test";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import {
  appendFile,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { queryFirstUseActivePeers } from "../packages/core/src/event-first-use-active-peers.ts";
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
    await mkdtemp(join(tmpdir(), "event-first-use-active-peers-")),
  );
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

function eventWalk(events) {
  const active = new Map();
  const used = new Set();
  const firstUses = [];
  const key = (item) => `${item.kind}\0${item.id}`;
  for (let position = 0; position < events.length; position += 1) {
    const event = events[position];
    if (event.type === "load") {
      if (!active.has(key(event.item))) {
        active.set(key(event.item), {
          item: event.item,
          cause: event.cause,
          loadedAt: position,
          loadedRound: event.round,
        });
      }
    } else if (event.type === "unload") {
      active.delete(key(event.item));
      used.delete(key(event.item));
    } else if (event.type === "use") {
      const usedBefore = used.has(key(event.item));
      if (!usedBefore) {
        const peers = [...active.entries()]
          .filter(([peerKey]) => peerKey !== key(event.item))
          .map(([peerKey, entry]) => ({
            ...entry,
            carriedFromPreviousRound: entry.loadedRound < event.round,
            used: used.has(peerKey),
          }));
        firstUses.push({
          eventPosition: position,
          item: event.item,
          cause: active.get(key(event.item)).cause,
          loadedAt: active.get(key(event.item)).loadedAt,
          loadedRound: active.get(key(event.item)).loadedRound,
          round: event.round,
          peersUsed: peers
            .filter((peer) => peer.used)
            .map(({ used, ...p }) => p),
          peersUnused: peers
            .filter((peer) => !peer.used)
            .map(({ used, ...p }) => p),
        });
      }
      used.add(key(event.item));
    } else {
    }
  }
  return firstUses;
}

test("joins first use positions to active peers across timestamp ties, removals, reloads, kinds, rounds and an open round", () => {
  const events = [
    {
      type: "load",
      item: { kind: "skill", id: "same" },
      cause: "user",
      time: fixedTime,
      round: 1,
    },
    {
      type: "load",
      item: { kind: "tool", id: "same" },
      cause: "automatic",
      time: fixedTime,
      round: 1,
    },
    {
      type: "load",
      item: { kind: "belt", id: "peer" },
      cause: "user",
      time: fixedTime,
      round: 1,
    },
    {
      type: "use",
      item: { kind: "tool", id: "same" },
      time: fixedTime,
      round: 1,
    },
    {
      type: "unload",
      item: { kind: "belt", id: "peer" },
      time: fixedTime,
      round: 1,
    },
    {
      type: "load",
      item: { kind: "belt", id: "peer" },
      cause: "automatic",
      time: fixedTime,
      round: 1,
    },
    {
      type: "use",
      item: { kind: "belt", id: "peer" },
      time: fixedTime,
      round: 1,
    },
    { type: "round-end", time: fixedTime, round: 1 },
    {
      type: "use",
      item: { kind: "skill", id: "same" },
      time: fixedTime,
      round: 2,
    },
    {
      type: "unload",
      item: { kind: "tool", id: "same" },
      time: fixedTime,
      round: 2,
    },
    {
      type: "load",
      item: { kind: "tool", id: "same" },
      cause: "automatic",
      time: fixedTime,
      round: 2,
    },
    {
      type: "use",
      item: { kind: "tool", id: "same" },
      time: fixedTime,
      round: 2,
    },
  ];
  const result = queryFirstUseActivePeers(events);
  assert.deepEqual(result, eventWalk(events));
  assert.deepEqual(
    result.map((row) => row.eventPosition),
    [3, 6, 8, 11],
  );
  assert.deepEqual(
    result[0].peersUnused.map((peer) => `${peer.item.kind}:${peer.item.id}`),
    ["skill:same", "belt:peer"],
  );
  assert.equal(result[1].peersUsed[0].item.kind, "tool");
  assert.equal(
    result[2].peersUsed.find((peer) => peer.item.kind === "belt")
      .carriedFromPreviousRound,
    true,
  );
  assert.equal(
    result[2].peersUsed.find((peer) => peer.item.kind === "belt").cause,
    "automatic",
  );
  assert.equal(result[3].peersUsed.length, 2);
  assert.equal(result[3].cause, "automatic");
  assert.equal(result[3].loadedAt, 10);
});

test("matches the original query after reopening a synthetic event log", async (t) => {
  const root = await createTempRoot(t);
  const files = createTempEventFiles();
  const sessionId = "first-use-active-peers-reopen";
  const a = { kind: "skill", id: "a" };
  const b = { kind: "tool", id: "b" };
  const session = await openSessionEvents({
    root,
    sessionId,
    files,
    now: fixedNow,
  });
  await session.record({ type: "load", item: a, cause: "user" });
  await session.record({ type: "load", item: b, cause: "automatic" });
  await session.record({ type: "use", item: a });
  await session.record({ type: "use", item: b });
  await session.record({ type: "round-end" });
  await session.record({ type: "use", item: a });

  const originalEvents = session.list();
  const original = queryFirstUseActivePeers(originalEvents);
  const reopened = await openSessionEvents({
    root,
    sessionId,
    files,
    now: fixedNow,
  });
  const reopenedEvents = reopened.list();
  assert.deepEqual(queryFirstUseActivePeers(reopenedEvents), original);
  const expectedFile = `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`;
  assert.deepEqual(await readdir(root), [expectedFile]);
});
