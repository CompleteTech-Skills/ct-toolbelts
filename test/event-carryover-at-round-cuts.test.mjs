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
import { summarizeRoundItemTurnover } from "../packages/core/src/event-round-item-turnover.ts";
import { summarizeRoundUseCarryover } from "../packages/core/src/event-round-use-carryover.ts";
import { summarizeUnusedLoadHistory } from "../packages/core/src/event-unused-load-history.ts";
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

function firstUseLedger(events) {
  const active = new Map();
  const entries = [];
  const key = (item) => `${item.kind}\0${item.id}`;
  let completedRounds = 0;
  for (const event of events) {
    if (event.type === "load") {
      const id = key(event.item);
      if (!active.has(id)) {
        const entry = {
          item: event.item,
          cause: event.cause,
          loadedRound: event.round,
          usedRound: null,
        };
        active.set(id, entry);
        entries.push(entry);
      }
    } else if (event.type === "use") {
      const entry = active.get(key(event.item));
      if (entry && entry.usedRound === null) entry.usedRound = event.round;
    } else if (event.type === "unload") {
      const entry = active.get(key(event.item));
      if (entry) {
        active.delete(key(event.item));
      }
    } else {
      completedRounds = event.round;
    }
  }
  return entries.filter(
    (entry) =>
      entry.usedRound !== null &&
      entry.loadedRound < entry.usedRound &&
      entry.usedRound <= completedRounds,
  );
}

test("carryover agrees with lifetime and turnover reports at reopened round cuts", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "carryover-cuts-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const files = createFiles();
  let tick = 0;
  const openStore = () =>
    openSessionEvents({
      root,
      sessionId: "synthetic-round-cuts",
      files,
      now: () => new Date(Date.UTC(2026, 11, 30, 12, 0, tick++)),
    });
  const shared = { kind: "skill", id: "shared-lifetime" };
  const unused = { kind: "tool", id: "removed-unused" };
  let session = await openStore();
  const assertCompletedCut = async (round) => {
    session = await openStore();
    const events = structuredClone(session.list());
    const expected = firstUseLedger(events);
    assert.deepEqual(summarizeRoundUseCarryover(events), expected);
    assert.equal(
      events.every((event) => !Object.hasOwn(event, "text")),
      true,
    );
    const history = summarizeUnusedLoadHistory(events);
    assert.equal(history.completedRounds, round);
    assert.deepEqual(
      history.lifetimes
        .filter(
          (entry) =>
            entry.usedRound !== null &&
            entry.loadedRound < entry.usedRound &&
            entry.usedRound <= round,
        )
        .map(({ item, cause, loadedRound, usedRound }) => ({
          item,
          cause,
          loadedRound,
          usedRound,
        })),
      expected,
    );
    const turnover = summarizeRoundItemTurnover(events);
    assert.equal(turnover.completedRounds, round);
    assert.deepEqual(
      turnover.rounds.map((entry) => entry.counts.firstUses),
      expectedFirstUsesByRound(events, round),
    );
  };

  await session.record({ type: "load", item: shared, cause: "user" });
  await session.record({ type: "load", item: shared, cause: "automatic" });
  await session.record({ type: "load", item: unused, cause: "user" });
  await session.record({ type: "round-end" });
  await assertCompletedCut(1);

  await session.record({ type: "unload", item: unused });
  await session.record({ type: "unload", item: shared });
  await session.record({ type: "load", item: shared, cause: "automatic" });
  await session.record({ type: "load", item: shared, cause: "user" });
  await session.record({ type: "round-end" });
  await assertCompletedCut(2);

  await session.record({ type: "use", item: shared });
  await session.record({ type: "unload", item: shared });
  await session.record({ type: "load", item: shared, cause: "user" });
  await session.record({ type: "use", item: shared });
  await session.record({ type: "unload", item: shared });
  const unfinished = structuredClone(session.list());
  session = await openStore();
  assert.deepEqual(session.list(), unfinished);
  assert.deepEqual(summarizeRoundUseCarryover(unfinished), []);
  assert.equal(summarizeUnusedLoadHistory(unfinished).completedRounds, 2);
  assert.equal(summarizeUnusedLoadHistory(unfinished).unfinishedRound, true);
  assert.equal(
    summarizeRoundItemTurnover(unfinished).unfinished?.completed,
    false,
  );

  await session.record({ type: "round-end" });
  await assertCompletedCut(3);
  session = await openStore();
  const completedLaterRound = structuredClone(session.list());
  assert.deepEqual(summarizeRoundUseCarryover(session.list()), [
    { item: shared, cause: "automatic", loadedRound: 2, usedRound: 3 },
  ]);
  assert.deepEqual(
    summarizeRoundUseCarryover(session.list()),
    firstUseLedger(completedLaterRound),
  );
});

function expectedFirstUsesByRound(events, completedRounds) {
  const active = new Map();
  const seen = new Set();
  const counts = Array(completedRounds).fill(0);
  const key = (item) => `${item.kind}\0${item.id}`;
  for (const event of events) {
    const id = event.item ? key(event.item) : null;
    if (event.type === "load") active.set(id, true);
    else if (event.type === "unload") active.delete(id);
    else if (event.type === "use" && active.has(id) && !seen.has(id)) {
      seen.add(id);
      counts[event.round - 1] += 1;
    }
  }
  return counts;
}
