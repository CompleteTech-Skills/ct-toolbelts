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
import { summarizeUseBeforeRemoval } from "../packages/core/src/event-use-before-removal.ts";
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
    await mkdtemp(join(tmpdir(), "event-use-before-removal-")),
  );
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

test("empty event sequence produces frozen empty report", () => {
  const report = summarizeUseBeforeRemoval([]);
  assert.deepEqual(report, {
    completedRounds: 0,
    currentRound: 1,
    intervals: [],
    removedBeforeFirstUse: [],
    usedBeforeRemoval: [],
    stillLoadedUnused: [],
    stillLoadedUsed: [],
    totals: {
      intervals: 0,
      removedBeforeFirstUse: 0,
      usedBeforeRemoval: 0,
      stillLoadedUnused: 0,
      stillLoadedUsed: 0,
      excludedBeltIntervals: 0,
      byCause: {
        user: {
          removedBeforeFirstUse: 0,
          usedBeforeRemoval: 0,
          stillLoadedUnused: 0,
          stillLoadedUsed: 0,
        },
        automatic: {
          removedBeforeFirstUse: 0,
          usedBeforeRemoval: 0,
          stillLoadedUnused: 0,
          stillLoadedUsed: 0,
        },
      },
    },
  });
  assert.equal(Object.isFrozen(report), true);
  assert.equal(Object.isFrozen(report.intervals), true);
  assert.equal(Object.isFrozen(report.totals), true);
  assert.equal(Object.isFrozen(report.totals.byCause), true);
});

test("unload and reload of the same item within one round creates separate intervals", async (t) => {
  const root = await createTempRoot(t);
  const files = createTempEventFiles();
  const sessionId = "same-round-reload";
  const skill = { kind: "skill", id: "alpha" };

  let tick = 0;
  const clock = () => new Date(Date.UTC(2026, 11, 30, 12, 0, tick++));

  const session = await openSessionEvents({
    root,
    sessionId,
    files,
    now: clock,
  });

  await session.record({ type: "load", item: skill, cause: "user" });
  await session.record({ type: "unload", item: skill });
  await session.record({ type: "load", item: skill, cause: "automatic" });
  await session.record({ type: "use", item: skill });
  await session.record({ type: "round-end" });

  const original = summarizeUseBeforeRemoval(session.list());
  const reopened = await openSessionEvents({
    root,
    sessionId,
    files,
    now: clock,
  });
  assert.deepEqual(summarizeUseBeforeRemoval(reopened.list()), original);

  assert.equal(original.completedRounds, 1);
  assert.equal(original.currentRound, 2);
  assert.equal(original.intervals.length, 2);

  assert.equal(original.intervals[0].qualifiedId, "skill:alpha");
  assert.equal(original.intervals[0].cause, "user");
  assert.equal(original.intervals[0].firstUsedRound, null);
  assert.equal(original.intervals[0].removedRound, 1);
  assert.equal(original.intervals[0].outcome, "removed-before-first-use");

  assert.equal(original.intervals[1].qualifiedId, "skill:alpha");
  assert.equal(original.intervals[1].cause, "automatic");
  assert.equal(original.intervals[1].firstUsedRound, 1);
  assert.equal(original.intervals[1].useCount, 1);
  assert.equal(original.intervals[1].removedRound, null);
  assert.equal(original.intervals[1].outcome, "still-loaded-used");

  assert.deepEqual(original.removedBeforeFirstUse, [original.intervals[0]]);
  assert.deepEqual(original.stillLoadedUsed, [original.intervals[1]]);
  assert.deepEqual(original.stillLoadedUnused, []);
  assert.deepEqual(original.usedBeforeRemoval, []);
  assert.deepEqual(original.totals, {
    intervals: 2,
    removedBeforeFirstUse: 1,
    usedBeforeRemoval: 0,
    stillLoadedUnused: 0,
    stillLoadedUsed: 1,
    excludedBeltIntervals: 0,
    byCause: {
      user: {
        removedBeforeFirstUse: 1,
        usedBeforeRemoval: 0,
        stillLoadedUnused: 0,
        stillLoadedUsed: 0,
      },
      automatic: {
        removedBeforeFirstUse: 0,
        usedBeforeRemoval: 0,
        stillLoadedUnused: 0,
        stillLoadedUsed: 1,
      },
    },
  });
});

test("first use several rounds later attaches to active load and stays distinct from still-loaded unused", async (t) => {
  const root = await createTempRoot(t);
  const files = createTempEventFiles();
  const sessionId = "multi-round-first-use";
  const delayed = { kind: "skill", id: "delayed" };
  const removed = { kind: "tool", id: "removed-early" };
  const openUnused = { kind: "tool", id: "still-open" };

  let tick = 0;
  const clock = () => new Date(Date.UTC(2026, 11, 30, 12, 0, tick++));

  const session = await openSessionEvents({
    root,
    sessionId,
    files,
    now: clock,
  });

  await session.record({ type: "load", item: delayed, cause: "user" });
  await session.record({ type: "load", item: removed, cause: "automatic" });
  await session.record({ type: "unload", item: removed });
  await session.record({ type: "round-end" });
  await session.record({ type: "round-end" });
  await session.record({ type: "load", item: openUnused, cause: "user" });
  await session.record({ type: "round-end" });
  await session.record({ type: "use", item: delayed });
  await session.record({ type: "unload", item: delayed });
  await session.record({ type: "round-end" });

  const original = summarizeUseBeforeRemoval(session.list());
  const reopened = await openSessionEvents({
    root,
    sessionId,
    files,
    now: clock,
  });
  assert.deepEqual(summarizeUseBeforeRemoval(reopened.list()), original);

  assert.equal(original.completedRounds, 4);
  assert.equal(original.currentRound, 5);
  assert.equal(original.removedBeforeFirstUse.length, 1);
  assert.equal(
    original.removedBeforeFirstUse[0].qualifiedId,
    "tool:removed-early",
  );
  assert.equal(original.removedBeforeFirstUse[0].cause, "automatic");
  assert.equal(original.removedBeforeFirstUse[0].loadedRound, 1);
  assert.equal(original.removedBeforeFirstUse[0].removedRound, 1);

  assert.equal(original.usedBeforeRemoval.length, 1);
  assert.equal(original.usedBeforeRemoval[0].qualifiedId, "skill:delayed");
  assert.equal(original.usedBeforeRemoval[0].loadedRound, 1);
  assert.equal(original.usedBeforeRemoval[0].firstUsedRound, 4);
  assert.equal(original.usedBeforeRemoval[0].removedRound, 4);

  assert.equal(original.stillLoadedUnused.length, 1);
  assert.equal(original.stillLoadedUnused[0].qualifiedId, "tool:still-open");
  assert.equal(original.stillLoadedUnused[0].cause, "user");
  assert.equal(original.stillLoadedUnused[0].loadedRound, 3);
  assert.equal(original.stillLoadedUnused[0].removedRound, null);
});

test("repeated use records keep first use timestamp and round while counting uses", () => {
  const skill = { kind: "skill", id: "repeat-use" };
  const t1 = "2026-12-30T12:00:00.000Z";
  const t2 = "2026-12-30T12:00:01.000Z";
  const t3 = "2026-12-30T12:00:02.000Z";
  const t4 = "2026-12-30T12:00:03.000Z";
  const t5 = "2026-12-30T12:00:04.000Z";

  const report = summarizeUseBeforeRemoval([
    { type: "load", item: skill, cause: "user", time: t1, round: 1 },
    { type: "use", item: skill, time: t2, round: 1 },
    { type: "round-end", time: t3, round: 1 },
    { type: "use", item: skill, time: t4, round: 2 },
    { type: "unload", item: skill, time: t5, round: 2 },
  ]);

  assert.equal(report.intervals.length, 1);
  assert.equal(report.intervals[0].firstUsedRound, 1);
  assert.equal(report.intervals[0].firstUsedTime, t2);
  assert.equal(report.intervals[0].useCount, 2);
  assert.equal(report.intervals[0].removedRound, 2);
  assert.equal(report.intervals[0].outcome, "used-before-removal");
  assert.equal(report.totals.removedBeforeFirstUse, 0);
  assert.equal(report.totals.usedBeforeRemoval, 1);
});

test("reloaded intervals retain prior session use without fabricating interval uses", () => {
  const skill = { kind: "skill", id: "used-before-reload" };
  const t1 = "2026-12-30T12:00:00.000Z";
  const t2 = "2026-12-30T12:00:01.000Z";
  const t3 = "2026-12-30T12:00:02.000Z";
  const t4 = "2026-12-30T12:00:03.000Z";
  const t5 = "2026-12-30T12:00:04.000Z";
  const t6 = "2026-12-30T12:00:05.000Z";
  const t7 = "2026-12-30T12:00:06.000Z";
  const t8 = "2026-12-30T12:00:07.000Z";
  const t9 = "2026-12-30T12:00:08.000Z";

  const report = summarizeUseBeforeRemoval([
    { type: "load", item: skill, cause: "user", time: t1, round: 1 },
    { type: "use", item: skill, time: t2, round: 1 },
    { type: "unload", item: skill, time: t3, round: 1 },
    { type: "round-end", time: t4, round: 1 },
    { type: "load", item: skill, cause: "automatic", time: t5, round: 2 },
    { type: "unload", item: skill, time: t6, round: 2 },
    { type: "round-end", time: t7, round: 2 },
    { type: "load", item: skill, cause: "user", time: t8, round: 3 },
    { type: "unload", item: skill, time: t9, round: 3 },
  ]);

  assert.equal(report.intervals.length, 3);
  assert.equal(report.intervals[0].priorUseRound, null);
  assert.equal(report.intervals[1].firstUsedRound, null);
  assert.equal(report.intervals[1].firstUsedTime, null);
  assert.equal(report.intervals[1].priorUseRound, 1);
  assert.equal(report.intervals[1].useCount, 0);
  assert.equal(report.intervals[1].outcome, "used-before-removal");
  assert.equal(report.intervals[2].firstUsedRound, null);
  assert.equal(report.intervals[2].firstUsedTime, null);
  assert.equal(report.intervals[2].priorUseRound, 1);
  assert.equal(report.intervals[2].useCount, 0);
  assert.equal(report.intervals[2].outcome, "used-before-removal");
  assert.equal(report.removedBeforeFirstUse.length, 0);
  assert.equal(report.stillLoadedUnused.length, 0);
  assert.equal(report.usedBeforeRemoval.length, 3);
  assert.equal(report.totals.intervals, 3);
  assert.equal(report.totals.usedBeforeRemoval, 3);
  assert.equal(report.totals.removedBeforeFirstUse, 0);
  assert.equal(report.totals.byCause.automatic.usedBeforeRemoval, 1);
  assert.equal(report.totals.byCause.automatic.removedBeforeFirstUse, 0);
  assert.equal(report.totals.byCause.user.usedBeforeRemoval, 2);
  assert.equal(report.totals.byCause.user.removedBeforeFirstUse, 0);
});

test("a real session reload after first use is not reported as removed before first use", async (t) => {
  const root = await createTempRoot(t);
  const files = createTempEventFiles();
  const sessionId = "reload-after-recorded-use";
  const skill = { kind: "skill", id: "alpha" };

  let tick = 0;
  const clock = () => new Date(Date.UTC(2026, 11, 30, 12, 0, tick++));
  const session = await openSessionEvents({
    root,
    sessionId,
    files,
    now: clock,
  });

  await session.record({ type: "load", item: skill, cause: "user" });
  await session.record({ type: "use", item: skill });
  await session.record({ type: "unload", item: skill });
  await session.record({ type: "round-end" });
  await session.record({ type: "load", item: skill, cause: "automatic" });
  assert.equal(await session.record({ type: "use", item: skill }), null);
  await session.record({ type: "unload", item: skill });
  await session.record({ type: "round-end" });

  const report = summarizeUseBeforeRemoval(session.list());
  assert.equal(
    session.list().filter((event) => event.type === "use").length,
    1,
  );
  assert.equal(report.intervals.length, 2);
  assert.equal(report.intervals[0].firstUsedRound, 1);
  assert.equal(report.intervals[0].useCount, 1);
  assert.equal(report.intervals[0].outcome, "used-before-removal");
  assert.equal(report.intervals[1].firstUsedRound, null);
  assert.equal(report.intervals[1].priorUseRound, 1);
  assert.equal(report.intervals[1].useCount, 0);
  assert.equal(report.intervals[1].outcome, "used-before-removal");
  assert.deepEqual(report.removedBeforeFirstUse, []);
  assert.equal(report.totals.usedBeforeRemoval, 2);
  assert.equal(report.totals.removedBeforeFirstUse, 0);

  const reopened = await openSessionEvents({
    root,
    sessionId,
    files,
    now: clock,
  });
  assert.deepEqual(summarizeUseBeforeRemoval(reopened.list()), report);
});

test("repeated load while active stays in the same interval and preserves original cause", () => {
  const tool = { kind: "tool", id: "dup-load" };
  const t1 = "2026-12-30T12:00:00.000Z";
  const t2 = "2026-12-30T12:00:01.000Z";
  const t3 = "2026-12-30T12:00:02.000Z";

  const report = summarizeUseBeforeRemoval([
    { type: "load", item: tool, cause: "user", time: t1, round: 1 },
    { type: "load", item: tool, cause: "automatic", time: t2, round: 1 },
    { type: "unload", item: tool, time: t3, round: 1 },
  ]);

  assert.equal(report.intervals.length, 1);
  assert.equal(report.intervals[0].cause, "user");
  assert.equal(report.intervals[0].repeatedLoads, 1);
  assert.equal(report.intervals[0].outcome, "removed-before-first-use");
  assert.equal(report.totals.byCause.user.removedBeforeFirstUse, 1);
  assert.equal(report.totals.byCause.automatic.removedBeforeFirstUse, 0);
});

test("identical IDs across skill, tool, and belt are qualified by kind and belts are excluded from totals", async (t) => {
  const root = await createTempRoot(t);
  const files = createTempEventFiles();
  const sessionId = "same-id-across-kinds";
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

  await session.record({ type: "load", item: belt, cause: "user" });
  await session.record({ type: "load", item: skill, cause: "user" });
  await session.record({ type: "load", item: tool, cause: "automatic" });
  await session.record({ type: "use", item: skill });
  await session.record({ type: "use", item: belt });
  await session.record({ type: "unload", item: belt });
  await session.record({ type: "unload", item: tool });
  await session.record({ type: "load", item: belt, cause: "automatic" });
  await session.record({ type: "unload", item: belt });
  await session.record({ type: "round-end" });

  const original = summarizeUseBeforeRemoval(session.list());
  const reopened = await openSessionEvents({
    root,
    sessionId,
    files,
    now: fixedNow,
  });
  assert.deepEqual(summarizeUseBeforeRemoval(reopened.list()), original);

  assert.equal(original.intervals.length, 2);
  assert.deepEqual(
    original.intervals.map((i) => i.qualifiedId),
    ["skill:shared-id", "tool:shared-id"],
  );
  assert.equal(original.stillLoadedUsed.length, 1);
  assert.equal(original.stillLoadedUsed[0].qualifiedId, "skill:shared-id");
  assert.equal(original.removedBeforeFirstUse.length, 1);
  assert.equal(original.removedBeforeFirstUse[0].qualifiedId, "tool:shared-id");
  assert.equal(original.removedBeforeFirstUse[0].cause, "automatic");
  assert.equal(original.totals.intervals, 2);
  assert.equal(original.totals.removedBeforeFirstUse, 1);
  assert.equal(original.totals.stillLoadedUsed, 1);
  assert.equal(original.totals.excludedBeltIntervals, 2);
});

test("rejects malformed events, extra text fields, and invalid order without echoing content", () => {
  const marker = "synthetic-private-text-marker";
  const skill = { kind: "skill", id: "valid" };
  const belt = { kind: "belt", id: "valid-belt" };

  assert.throws(
    () => summarizeUseBeforeRemoval("not-an-array"),
    (error) => error instanceof TypeError && !String(error).includes(marker),
  );
  assert.throws(
    () =>
      summarizeUseBeforeRemoval([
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
      summarizeUseBeforeRemoval([
        { type: "use", item: skill, time: fixedTime, round: 1 },
      ]),
    TypeError,
  );
  assert.throws(
    () =>
      summarizeUseBeforeRemoval([
        { type: "use", item: belt, time: fixedTime, round: 1 },
      ]),
    TypeError,
  );
  assert.throws(
    () =>
      summarizeUseBeforeRemoval([
        { type: "load", item: skill, cause: "user", time: fixedTime, round: 2 },
      ]),
    TypeError,
  );
  assert.throws(
    () =>
      summarizeUseBeforeRemoval([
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
