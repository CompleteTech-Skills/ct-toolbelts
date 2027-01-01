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
import { createEventLogRoundSeek } from "../packages/core/src/event-log-round-seek.ts";
import { replayRoundOpeningState } from "../packages/core/src/event-round-opening-state.ts";
import { createEventRoundSeekLifetime } from "../packages/core/src/event-round-seek-lifetime.ts";
import { createEventSeekReloadOrigin } from "../packages/core/src/event-seek-reload-origin.ts";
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

async function temporaryRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "round-seek-reloads-")),
  );
  t.after(async () => rm(root, { recursive: true, force: true }));
  return root;
}

const event = (round, type, item, cause) =>
  Object.freeze({
    type,
    ...(item ? { item } : {}),
    ...(cause ? { cause } : {}),
    time,
    round,
  });

function openingIdentity(entry) {
  return {
    item: entry.item,
    cause: entry.cause,
    eventPosition: entry.eventPosition,
  };
}

function lifetimeIdentity(entry) {
  return {
    item: entry.item,
    cause: entry.cause,
    loadedRound: entry.loadedRound,
    usedRound: entry.usedRound,
    unloadedRound: entry.unloadedRound,
    repeatedLoads: entry.repeatedLoads,
    priorUseRound: entry.priorUseRound,
    outcome: entry.outcome,
  };
}

function assertLedger(session, ledger, expected) {
  const history = session.list();
  assert.deepEqual(
    history,
    ledger,
    "persisted event order matches the hand ledger",
  );

  const seek = createEventLogRoundSeek(history);
  for (const [round, events, status] of expected.rounds) {
    assert.deepEqual(seek.getRound(round), { status, events });
  }

  assert.deepEqual(
    summarizeUnusedLoadHistory(history).lifetimes.map(lifetimeIdentity),
    expected.lifetimes,
  );
  assert.deepEqual(
    replayRoundOpeningState(history, expected.openingRound).opening.map(
      openingIdentity,
    ),
    expected.opening,
  );
  assert.deepEqual(
    createEventRoundSeekLifetime(history)
      .getActiveLoads(expected.openingRound, expected.references)
      .loads.map(({ item, load }) => ({ item, load })),
    expected.activeLoads,
  );
  if (expected.useOrigins) {
    assert.deepEqual(
      createEventSeekReloadOrigin(history).getRound(1).uses,
      expected.useOrigins,
    );
  }
}

test("reopened round seeks keep unused reload lifetimes and tied-time use origins distinct", async (t) => {
  const root = await temporaryRoot(t);
  const files = temporaryFiles();
  const sessionId = "synthetic-unused-reload-round-seek";
  const item = Object.freeze({ kind: "skill", id: "synthetic-main" });
  const between = Object.freeze({ kind: "tool", id: "synthetic-between" });
  const open = () => openSessionEvents({ root, sessionId, files, now });
  let session = await open();
  const ledger = [];
  const record = async (input, recorded) => {
    await session.record(input);
    ledger.push(recorded);
  };
  const reopen = async (expected) => {
    session = await open();
    assertLedger(session, ledger, expected);
  };

  await record(
    { type: "load", item, cause: "user" },
    event(1, "load", item, "user"),
  );
  await record({ type: "unload", item }, event(1, "unload", item));
  await reopen({
    rounds: [[1, ledger, "unfinished"]],
    lifetimes: [
      {
        item,
        cause: "user",
        loadedRound: 1,
        usedRound: null,
        unloadedRound: 1,
        repeatedLoads: 0,
        priorUseRound: null,
        outcome: "unloaded-unused",
      },
    ],
    openingRound: 1,
    opening: [],
    references: [item, between],
    activeLoads: [
      { item, load: null },
      { item: between, load: null },
    ],
  });

  // This item's first use falls between the first and second main-item lifetimes.
  await record(
    { type: "load", item: between, cause: "user" },
    event(1, "load", between, "user"),
  );
  await record({ type: "use", item: between }, event(1, "use", between));
  await record({ type: "unload", item: between }, event(1, "unload", between));
  await record(
    { type: "load", item, cause: "automatic" },
    event(1, "load", item, "automatic"),
  );
  await record({ type: "use", item }, event(1, "use", item));
  await record({ type: "unload", item }, event(1, "unload", item));
  await reopen({
    rounds: [[1, ledger, "unfinished"]],
    lifetimes: [
      {
        item,
        cause: "user",
        loadedRound: 1,
        usedRound: null,
        unloadedRound: 1,
        repeatedLoads: 0,
        priorUseRound: null,
        outcome: "unloaded-unused",
      },
      {
        item: between,
        cause: "user",
        loadedRound: 1,
        usedRound: 1,
        unloadedRound: 1,
        repeatedLoads: 0,
        priorUseRound: null,
        outcome: "used",
      },
      {
        item,
        cause: "automatic",
        loadedRound: 1,
        usedRound: 1,
        unloadedRound: 1,
        repeatedLoads: 0,
        priorUseRound: null,
        outcome: "used",
      },
    ],
    openingRound: 1,
    opening: [],
    references: [item, between],
    activeLoads: [
      { item, load: null },
      { item: between, load: null },
    ],
    useOrigins: [
      { item: between, cause: "user", loadedRound: 1, precedingLoad: null },
      {
        item,
        cause: "automatic",
        loadedRound: 1,
        precedingLoad: { cause: "user", round: 1 },
      },
    ],
  });

  // Third lifetime is a user load left open across the round boundary.
  await record(
    { type: "load", item, cause: "user" },
    event(1, "load", item, "user"),
  );
  await record({ type: "round-end" }, event(1, "round-end"));
  await reopen({
    rounds: [
      [1, ledger, "completed"],
      [2, [], "unfinished"],
    ],
    lifetimes: [
      {
        item,
        cause: "user",
        loadedRound: 1,
        usedRound: null,
        unloadedRound: 1,
        repeatedLoads: 0,
        priorUseRound: null,
        outcome: "unloaded-unused",
      },
      {
        item: between,
        cause: "user",
        loadedRound: 1,
        usedRound: 1,
        unloadedRound: 1,
        repeatedLoads: 0,
        priorUseRound: null,
        outcome: "used",
      },
      {
        item,
        cause: "automatic",
        loadedRound: 1,
        usedRound: 1,
        unloadedRound: 1,
        repeatedLoads: 0,
        priorUseRound: null,
        outcome: "used",
      },
      {
        item,
        cause: "user",
        loadedRound: 1,
        usedRound: null,
        unloadedRound: null,
        repeatedLoads: 0,
        priorUseRound: 1,
        outcome: "open-unused",
      },
    ],
    openingRound: 2,
    opening: [{ item, cause: "user", eventPosition: 8 }],
    references: [item, between],
    activeLoads: [
      { item, load: { item, cause: "user", loadedRound: 1 } },
      { item: between, load: null },
    ],
  });

  await record({ type: "round-end" }, event(2, "round-end"));
  session = await open();
  assertLedger(session, ledger, {
    rounds: [
      [1, ledger.slice(0, 10), "completed"],
      [2, ledger.slice(10), "completed"],
      [3, [], "unfinished"],
    ],
    lifetimes: [
      {
        item,
        cause: "user",
        loadedRound: 1,
        usedRound: null,
        unloadedRound: 1,
        repeatedLoads: 0,
        priorUseRound: null,
        outcome: "unloaded-unused",
      },
      {
        item: between,
        cause: "user",
        loadedRound: 1,
        usedRound: 1,
        unloadedRound: 1,
        repeatedLoads: 0,
        priorUseRound: null,
        outcome: "used",
      },
      {
        item,
        cause: "automatic",
        loadedRound: 1,
        usedRound: 1,
        unloadedRound: 1,
        repeatedLoads: 0,
        priorUseRound: null,
        outcome: "used",
      },
      {
        item,
        cause: "user",
        loadedRound: 1,
        usedRound: null,
        unloadedRound: null,
        repeatedLoads: 0,
        priorUseRound: 1,
        outcome: "open-unused",
      },
    ],
    openingRound: 3,
    opening: [{ item, cause: "user", eventPosition: 8 }],
    references: [item, between],
    activeLoads: [
      { item, load: { item, cause: "user", loadedRound: 1 } },
      { item: between, load: null },
    ],
  });

  const seek = createEventLogRoundSeek(ledger);
  assert.deepEqual(seek.getRound(1).events[6], event(1, "use", item));
  assert.deepEqual(
    seek.getRound(1).events[6].time,
    seek.getRound(1).events[5].time,
  );
  assert.deepEqual(
    replayRoundOpeningState(ledger, 2).opening.map(openingIdentity),
    [{ item, cause: "user", eventPosition: 8 }],
  );
  const raw = await readFile(
    join(root, `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`),
    "utf8",
  );
  assert.equal(raw.trimEnd().split("\n").length, ledger.length);
});
