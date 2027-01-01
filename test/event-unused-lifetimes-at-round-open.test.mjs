import assert from "node:assert/strict";
import test from "node:test";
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
import { replayRoundOpeningState } from "../packages/core/src/event-round-opening-state.ts";
import { summarizeUnusedLoadHistory } from "../packages/core/src/event-unused-load-history.ts";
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
    await mkdtemp(join(tmpdir(), "unused-lifetimes-at-round-open-")),
  );
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

function lifetimeIdentity(lifetime) {
  return {
    item: lifetime.item,
    cause: lifetime.cause,
    loadedRound: lifetime.loadedRound,
    loadedTime: lifetime.loadedTime,
  };
}

function openingIdentity(entry, events) {
  return {
    item: entry.item,
    cause: entry.cause,
    loadedRound: events[entry.eventPosition].round,
    loadedTime: events[entry.eventPosition].time,
  };
}

test("open unused load lifetimes match the next round opening across reopened cuts", async (t) => {
  const root = await tempRoot(t);
  const files = temporaryFiles();
  const sessionId = "synthetic-unused-lifetime-round-open";
  const skill = { kind: "skill", id: "shared-id" };
  const tool = { kind: "tool", id: "shared-id" };
  const delayed = { kind: "skill", id: "used-later" };
  const open = () => openSessionEvents({ root, sessionId, files, now });
  const cuts = [];

  let session = await open();
  await session.record({ type: "load", item: skill, cause: "user" });
  await session.record({ type: "load", item: skill, cause: "automatic" });
  await session.record({ type: "load", item: tool, cause: "automatic" });
  await session.record({ type: "load", item: delayed, cause: "user" });
  await session.record({ type: "round-end" });
  session = await open();
  cuts.push({ round: 1, events: session.list() });

  // Unload and automatically reload the same kind and ID: this is a new lifetime.
  await session.record({ type: "unload", item: skill });
  await session.record({ type: "load", item: skill, cause: "automatic" });
  await session.record({ type: "round-end" });
  session = await open();
  cuts.push({ round: 2, events: session.list() });

  // An empty round must preserve all open lifetimes at the next boundary.
  await session.record({ type: "round-end" });
  session = await open();
  cuts.push({ round: 3, events: session.list() });

  await session.record({ type: "use", item: delayed });
  await session.record({ type: "use", item: skill });
  await session.record({ type: "round-end" });
  session = await open();
  cuts.push({ round: 4, events: session.list() });

  // Reopen after the final write and use that complete persisted log as the oracle.
  session = await open();
  const completeEvents = session.list();
  const rawEvents = (
    await readFile(
      join(
        root,
        `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
      ),
      "utf8",
    )
  )
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line));

  const storedFields = {
    load: ["cause", "item", "round", "time", "type"],
    unload: ["item", "round", "time", "type"],
    use: ["item", "round", "time", "type"],
    "round-end": ["round", "time", "type"],
  };
  for (const event of rawEvents) {
    assert.deepEqual(Object.keys(event).sort(), storedFields[event.type]);
    if (event.item)
      assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
    assert.equal(event.time, time);
  }

  for (const { round: completedRound, events: prefixEvents } of cuts) {
    const summary = summarizeUnusedLoadHistory(prefixEvents);
    const followingOpening = replayRoundOpeningState(
      completeEvents,
      completedRound + 1,
    ).opening;
    assert.deepEqual(
      summary.open.map(lifetimeIdentity),
      followingOpening.map((entry) => openingIdentity(entry, completeEvents)),
      `round ${completedRound} open lifetimes should equal round ${completedRound + 1} opening`,
    );
  }

  const history = summarizeUnusedLoadHistory(completeEvents);
  assert.equal(history.lifetimes.length, 4);
  assert.equal(history.lifetimes[0].repeatedLoads, 1);
  assert.equal(history.lifetimes[0].loadedRound, 1);
  assert.equal(history.lifetimes[0].unloadedRound, 2);
  assert.equal(history.lifetimes[1].item.kind, "tool");
  assert.equal(history.lifetimes[1].loadedRound, 1);
  assert.deepEqual(history.lifetimes[2].item, delayed);
  assert.equal(history.lifetimes[2].usedRound, 4);
  assert.deepEqual(history.lifetimes[3].item, skill);
  assert.equal(history.lifetimes[3].loadedRound, 2);
  assert.equal(history.lifetimes[3].cause, "automatic");
  assert.equal(history.lifetimes[3].usedRound, 4);
  assert.deepEqual(history.unusedUnloaded.map(lifetimeIdentity), [
    lifetimeIdentity(history.lifetimes[0]),
  ]);
  assert.equal(history.completedRounds, 4);
});
