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
import { summarizeRoundItemTurnover } from "../packages/core/src/event-round-item-turnover.ts";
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
    await mkdtemp(join(tmpdir(), "event-round-item-turnover-")),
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

test("empty history has no rounds and no unfinished suffix", () => {
  const summary = summarizeRoundItemTurnover([]);
  assert.deepEqual(summary, {
    completedRounds: 0,
    currentRound: 1,
    rounds: [],
    unfinished: null,
  });
  assert.equal(Object.isFrozen(summary), true);
  assert.equal(Object.isFrozen(summary.rounds), true);
});

test("distinguishes same-round load-and-remove from carried item and replays identically from disk", async (t) => {
  const root = await createTempRoot(t);
  const files = createTempEventFiles();
  const sessionId = "turnover-same-round-vs-carried";
  const ephemeral = { kind: "skill", id: "ephemeral-skill" };
  const carried = { kind: "tool", id: "carried-tool" };

  const session = await openSessionEvents({
    root,
    sessionId,
    files,
    now: fixedNow,
  });

  await session.record({ type: "load", item: ephemeral, cause: "user" });
  await session.record({ type: "load", item: carried, cause: "user" });
  await session.record({ type: "use", item: ephemeral });
  await session.record({ type: "unload", item: ephemeral });
  await session.record({ type: "round-end" });

  await session.record({ type: "use", item: carried });
  await session.record({ type: "round-end" });

  const inMemory = summarizeRoundItemTurnover(session.list());
  const reopened = await openSessionEvents({
    root,
    sessionId,
    files,
    now: fixedNow,
  });
  const afterReopen = summarizeRoundItemTurnover(reopened.list());
  assert.deepEqual(afterReopen, inMemory);

  const rawText = await readFile(sessionFilePath(root, sessionId), "utf8");
  const crlfParsed = rawText
    .replaceAll("\n", "\r\n")
    .split(/\r?\n/u)
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line));
  assert.deepEqual(summarizeRoundItemTurnover(crlfParsed), inMemory);

  assert.equal(inMemory.completedRounds, 2);
  assert.equal(inMemory.currentRound, 3);
  assert.equal(inMemory.unfinished, null);
  assert.equal(inMemory.rounds.length, 2);

  const round1 = inMemory.rounds[0];
  assert.equal(round1.completed, true);
  assert.deepEqual(round1.counts, {
    arrived: 2,
    departed: 1,
    loadedAndRemoved: 1,
    carriedOut: 1,
    userLoads: 2,
    automaticLoads: 0,
    repeatedLoads: 0,
    firstUses: 1,
  });
  assert.deepEqual(round1.loadedAndRemoved, [
    {
      item: ephemeral,
      lifetime: 1,
      cause: "user",
      loadedRound: 1,
      unloadedRound: 1,
      firstUseRound: 1,
      repeatedLoadCount: 0,
      loadedAndRemovedInSameRound: true,
      carriedFromPreviousRound: false,
      carriedToNextRound: false,
      usedInLifetime: true,
    },
  ]);
  assert.deepEqual(round1.carriedOut, [
    {
      item: carried,
      lifetime: 1,
      cause: "user",
      loadedRound: 1,
      unloadedRound: null,
      firstUseRound: null,
      repeatedLoadCount: 0,
      loadedAndRemovedInSameRound: false,
      carriedFromPreviousRound: false,
      carriedToNextRound: true,
      usedInLifetime: false,
    },
  ]);

  const round2 = inMemory.rounds[1];
  assert.deepEqual(round2.counts, {
    arrived: 0,
    departed: 0,
    loadedAndRemoved: 0,
    carriedOut: 1,
    userLoads: 0,
    automaticLoads: 0,
    repeatedLoads: 0,
    firstUses: 1,
  });
  assert.deepEqual(round2.arrived, []);
  assert.deepEqual(round2.departed, []);
  assert.deepEqual(round2.loadedAndRemoved, []);
  assert.deepEqual(round2.carriedOut, [
    {
      item: carried,
      lifetime: 1,
      cause: "user",
      loadedRound: 1,
      unloadedRound: null,
      firstUseRound: 2,
      repeatedLoadCount: 0,
      loadedAndRemovedInSameRound: false,
      carriedFromPreviousRound: true,
      carriedToNextRound: true,
      usedInLifetime: true,
    },
  ]);
});

test("separates unload followed by automatic reload of same identity in the same round", async (t) => {
  const root = await createTempRoot(t);
  const files = createTempEventFiles();
  const sessionId = "turnover-same-round-auto-reload";
  const tool = { kind: "tool", id: "reloaded-tool" };

  const session = await openSessionEvents({
    root,
    sessionId,
    files,
    now: fixedNow,
  });

  await session.record({ type: "load", item: tool, cause: "user" });
  await session.record({ type: "use", item: tool });
  await session.record({ type: "round-end" });

  await session.record({ type: "unload", item: tool });
  await session.record({ type: "load", item: tool, cause: "automatic" });
  // Recorder suppresses duplicate use across lifetimes for the same item.
  assert.equal(await session.record({ type: "use", item: tool }), null);
  await session.record({ type: "round-end" });

  const inMemory = summarizeRoundItemTurnover(session.list());
  const reopened = await openSessionEvents({
    root,
    sessionId,
    files,
    now: fixedNow,
  });
  assert.deepEqual(summarizeRoundItemTurnover(reopened.list()), inMemory);

  const round2 = inMemory.rounds[1];
  assert.deepEqual(round2.counts, {
    arrived: 1,
    departed: 1,
    loadedAndRemoved: 0,
    carriedOut: 1,
    userLoads: 0,
    automaticLoads: 1,
    repeatedLoads: 0,
    firstUses: 0,
  });
  assert.deepEqual(round2.departed, [
    {
      item: tool,
      lifetime: 1,
      cause: "user",
      loadedRound: 1,
      unloadedRound: 2,
      firstUseRound: 1,
      repeatedLoadCount: 0,
      loadedAndRemovedInSameRound: false,
      carriedFromPreviousRound: true,
      carriedToNextRound: false,
      usedInLifetime: true,
    },
  ]);
  assert.deepEqual(round2.arrived, [
    {
      item: tool,
      lifetime: 2,
      cause: "automatic",
      loadedRound: 2,
      unloadedRound: null,
      firstUseRound: null,
      repeatedLoadCount: 0,
      loadedAndRemovedInSameRound: false,
      carriedFromPreviousRound: false,
      carriedToNextRound: true,
      usedInLifetime: false,
    },
  ]);
  assert.deepEqual(round2.loadedAndRemoved, []);
  assert.deepEqual(round2.carriedOut, round2.arrived);
});

test("tracks repeated loads in active lifetime and keeps equal IDs of different kinds separate", async (t) => {
  const root = await createTempRoot(t);
  const files = createTempEventFiles();
  const sessionId = "turnover-equal-ids-and-repeats";
  const sharedId = "shared-id";
  const skill = { kind: "skill", id: sharedId };
  const tool = { kind: "tool", id: sharedId };
  const belt = { kind: "belt", id: sharedId };

  const session = await openSessionEvents({
    root,
    sessionId,
    files,
    now: fixedNow,
  });

  await session.record({ type: "load", item: skill, cause: "user" });
  await session.record({ type: "load", item: skill, cause: "automatic" });
  await session.record({ type: "load", item: tool, cause: "automatic" });
  await session.record({ type: "load", item: belt, cause: "user" });
  await session.record({ type: "use", item: skill });
  await session.record({ type: "unload", item: tool });
  await session.record({ type: "round-end" });

  const summary = summarizeRoundItemTurnover(session.list());
  const round1 = summary.rounds[0];

  assert.deepEqual(round1.counts, {
    arrived: 3,
    departed: 1,
    loadedAndRemoved: 1,
    carriedOut: 2,
    userLoads: 2,
    automaticLoads: 2,
    repeatedLoads: 1,
    firstUses: 1,
  });
  assert.deepEqual(
    round1.arrived.map((entry) => ({
      kind: entry.item.kind,
      id: entry.item.id,
      cause: entry.cause,
      repeatedLoadCount: entry.repeatedLoadCount,
      loadedAndRemovedInSameRound: entry.loadedAndRemovedInSameRound,
      usedInLifetime: entry.usedInLifetime,
    })),
    [
      {
        kind: "skill",
        id: sharedId,
        cause: "user",
        repeatedLoadCount: 1,
        loadedAndRemovedInSameRound: false,
        usedInLifetime: true,
      },
      {
        kind: "tool",
        id: sharedId,
        cause: "automatic",
        repeatedLoadCount: 0,
        loadedAndRemovedInSameRound: true,
        usedInLifetime: false,
      },
      {
        kind: "belt",
        id: sharedId,
        cause: "user",
        repeatedLoadCount: 0,
        loadedAndRemovedInSameRound: false,
        usedInLifetime: false,
      },
    ],
  );
  assert.deepEqual(
    round1.departed.map((entry) => entry.item),
    [tool],
  );
  assert.deepEqual(
    round1.carriedOut.map((entry) => entry.item),
    [skill, belt],
  );
});

test("handles consecutive empty rounds and separates an unfinished suffix", async (t) => {
  const root = await createTempRoot(t);
  const files = createTempEventFiles();
  const sessionId = "turnover-empty-rounds-and-suffix";
  const carried = { kind: "skill", id: "carried-skill" };
  const pending = { kind: "tool", id: "pending-tool" };
  const transient = { kind: "belt", id: "transient-belt" };

  const session = await openSessionEvents({
    root,
    sessionId,
    files,
    now: fixedNow,
  });

  await session.record({ type: "load", item: carried, cause: "user" });
  await session.record({ type: "round-end" });
  await session.record({ type: "round-end" });
  await session.record({ type: "round-end" });
  await session.record({ type: "load", item: pending, cause: "user" });
  await session.record({ type: "load", item: transient, cause: "automatic" });
  await session.record({ type: "unload", item: transient });

  const inMemory = summarizeRoundItemTurnover(session.list());
  const reopened = await openSessionEvents({
    root,
    sessionId,
    files,
    now: fixedNow,
  });
  assert.deepEqual(summarizeRoundItemTurnover(reopened.list()), inMemory);

  assert.equal(inMemory.completedRounds, 3);
  assert.equal(inMemory.currentRound, 4);
  assert.equal(inMemory.rounds.length, 3);

  for (const emptyRound of [inMemory.rounds[1], inMemory.rounds[2]]) {
    assert.deepEqual(emptyRound.arrived, []);
    assert.deepEqual(emptyRound.departed, []);
    assert.deepEqual(emptyRound.loadedAndRemoved, []);
    assert.equal(emptyRound.carriedOut.length, 1);
    assert.equal(emptyRound.carriedOut[0].item.id, carried.id);
    assert.equal(emptyRound.carriedOut[0].carriedFromPreviousRound, true);
    assert.equal(emptyRound.carriedOut[0].carriedToNextRound, true);
    assert.deepEqual(emptyRound.counts, {
      arrived: 0,
      departed: 0,
      loadedAndRemoved: 0,
      carriedOut: 1,
      userLoads: 0,
      automaticLoads: 0,
      repeatedLoads: 0,
      firstUses: 0,
    });
  }

  assert.ok(inMemory.unfinished !== null);
  assert.equal(inMemory.unfinished.round, 4);
  assert.equal(inMemory.unfinished.completed, false);
  assert.deepEqual(inMemory.unfinished.counts, {
    arrived: 2,
    departed: 1,
    loadedAndRemoved: 1,
    carriedOut: 2,
    userLoads: 1,
    automaticLoads: 1,
    repeatedLoads: 0,
    firstUses: 0,
  });
  assert.deepEqual(
    inMemory.unfinished.loadedAndRemoved.map((entry) => entry.item),
    [transient],
  );
  assert.deepEqual(
    inMemory.unfinished.carriedOut.map((entry) => ({
      item: entry.item,
      carriedFromPreviousRound: entry.carriedFromPreviousRound,
      carriedToNextRound: entry.carriedToNextRound,
    })),
    [
      {
        item: carried,
        carriedFromPreviousRound: true,
        carriedToNextRound: false,
      },
      {
        item: pending,
        carriedFromPreviousRound: false,
        carriedToNextRound: false,
      },
    ],
  );
});

test("keeps first use scoped to the active lifetime when a validated log has multiple uses across reloads", () => {
  const skill = { kind: "skill", id: "reused-skill" };
  const t1 = "2026-12-30T12:00:00.000Z";
  const t2 = "2026-12-30T12:00:01.000Z";
  const t3 = "2026-12-30T12:00:02.000Z";
  const t4 = "2026-12-30T12:00:03.000Z";
  const events = [
    { type: "load", item: skill, cause: "user", time: t1, round: 1 },
    { type: "use", item: skill, time: t2, round: 1 },
    { type: "use", item: skill, time: t3, round: 1 },
    { type: "unload", item: skill, time: t3, round: 1 },
    { type: "load", item: skill, cause: "automatic", time: t4, round: 1 },
    { type: "round-end", time: t4, round: 1 },
    { type: "use", item: skill, time: t4, round: 2 },
    { type: "round-end", time: t4, round: 2 },
  ];
  const snapshotBefore = structuredClone(events);
  const summary = summarizeRoundItemTurnover(events);
  assert.deepEqual(events, snapshotBefore);

  assert.equal(summary.rounds[0].counts.firstUses, 1);
  assert.equal(summary.rounds[0].departed[0].lifetime, 1);
  assert.equal(summary.rounds[0].departed[0].firstUseRound, 1);
  assert.equal(summary.rounds[0].arrived[1].lifetime, 2);
  assert.equal(summary.rounds[0].arrived[1].firstUseRound, null);
  assert.equal(summary.rounds[1].counts.firstUses, 1);
  assert.equal(summary.rounds[1].carriedOut[0].lifetime, 2);
  assert.equal(summary.rounds[1].carriedOut[0].firstUseRound, 2);
  assert.equal(summary.rounds[1].carriedOut[0].usedInLifetime, true);
});

test("exposes only identifiers and counts and rejects invalid records without echoing content", () => {
  const marker = "synthetic-private-text-marker";
  const skill = { kind: "skill", id: "valid-skill" };
  const summary = summarizeRoundItemTurnover([
    { type: "load", item: skill, cause: "user", time: fixedTime, round: 1 },
    { type: "round-end", time: fixedTime, round: 1 },
  ]);
  const serialized = JSON.stringify(summary);
  assert.equal(serialized.includes(fixedTime), false);
  assert.deepEqual(Object.keys(summary.rounds[0].arrived[0]).sort(), [
    "carriedFromPreviousRound",
    "carriedToNextRound",
    "cause",
    "firstUseRound",
    "item",
    "lifetime",
    "loadedAndRemovedInSameRound",
    "loadedRound",
    "repeatedLoadCount",
    "unloadedRound",
    "usedInLifetime",
  ]);

  assert.throws(() => summarizeRoundItemTurnover("not-an-array"), TypeError);
  assert.throws(
    () =>
      summarizeRoundItemTurnover([
        {
          type: "load",
          item: skill,
          cause: "user",
          time: fixedTime,
          round: 1,
          text: marker,
        },
      ]),
    (error) => error instanceof TypeError && !String(error).includes(marker),
  );
  assert.throws(
    () =>
      summarizeRoundItemTurnover([
        { type: "use", item: skill, time: fixedTime, round: 1 },
      ]),
    TypeError,
  );
  assert.throws(
    () =>
      summarizeRoundItemTurnover([
        { type: "load", item: skill, cause: "user", time: fixedTime, round: 2 },
      ]),
    TypeError,
  );
  assert.throws(
    () =>
      summarizeRoundItemTurnover([
        {
          type: "load",
          item: skill,
          cause: "user",
          time: "2026-12-30T12:00:00Z",
          round: 1,
        },
      ]),
    TypeError,
  );
});
