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
import { summarizeAbsenceBetweenLoads } from "../packages/core/src/event-absence-between-loads.ts";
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
    await mkdtemp(join(tmpdir(), "event-absence-between-loads-")),
  );
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

test("empty event sequence produces frozen empty report", () => {
  const report = summarizeAbsenceBetweenLoads([]);
  assert.deepEqual(report, {
    completedRounds: 0,
    currentRound: 1,
    gaps: [],
    returned: [],
    stillAbsent: [],
    totals: {
      gaps: 0,
      returned: 0,
      stillAbsent: 0,
      usedBeforeRemoval: 0,
      unusedBeforeRemoval: 0,
      removedInUnfinishedRound: 0,
      excludedBeltIntervals: 0,
      completedAbsentRounds: 0,
      byReturn: {
        total: 0,
        user: 0,
        automatic: 0,
        sameRound: 0,
        withAbsentRounds: 0,
      },
      byPriorUse: {
        used: {
          returnedUser: 0,
          returnedAutomatic: 0,
          stillAbsent: 0,
        },
        unused: {
          returnedUser: 0,
          returnedAutomatic: 0,
          stillAbsent: 0,
        },
      },
    },
  });
  assert.equal(Object.isFrozen(report), true);
  assert.equal(Object.isFrozen(report.gaps), true);
  assert.equal(Object.isFrozen(report.returned), true);
  assert.equal(Object.isFrozen(report.stillAbsent), true);
  assert.equal(Object.isFrozen(report.totals), true);
  assert.equal(Object.isFrozen(report.totals.byReturn), true);
  assert.equal(Object.isFrozen(report.totals.byPriorUse), true);
  assert.equal(Object.isFrozen(report.totals.byPriorUse.used), true);
  assert.equal(Object.isFrozen(report.totals.byPriorUse.unused), true);
});

test("reconstructs multi-round absence gaps, return causes, and open still-absent items", async (t) => {
  const root = await createTempRoot(t);
  const files = createTempEventFiles();
  const sessionId = "multi-round-gaps";
  const usedThenAuto = { kind: "skill", id: "alpha" };
  const unusedThenUser = { kind: "tool", id: "beta" };
  const stillAbsentItem = { kind: "skill", id: "gamma" };

  let tick = 0;
  const clock = () => new Date(Date.UTC(2026, 11, 30, 12, 0, tick++));

  const session = await openSessionEvents({
    root,
    sessionId,
    files,
    now: clock,
  });

  // Round 1: load all three, use alpha, unload all three
  await session.record({ type: "load", item: usedThenAuto, cause: "user" });
  await session.record({ type: "use", item: usedThenAuto });
  await session.record({ type: "unload", item: usedThenAuto });
  await session.record({ type: "load", item: unusedThenUser, cause: "user" });
  await session.record({ type: "unload", item: unusedThenUser });
  await session.record({ type: "load", item: stillAbsentItem, cause: "user" });
  await session.record({ type: "unload", item: stillAbsentItem });
  await session.record({ type: "round-end" });

  // Round 2: all absent
  await session.record({ type: "round-end" });

  // Round 3: beta returns by user
  await session.record({ type: "load", item: unusedThenUser, cause: "user" });
  await session.record({ type: "round-end" });

  // Round 4: alpha returns automatically
  await session.record({
    type: "load",
    item: usedThenAuto,
    cause: "automatic",
  });
  await session.record({ type: "round-end" });

  const original = summarizeAbsenceBetweenLoads(session.list());
  const reopened = await openSessionEvents({
    root,
    sessionId,
    files,
    now: clock,
  });
  assert.deepEqual(summarizeAbsenceBetweenLoads(reopened.list()), original);

  assert.equal(original.completedRounds, 4);
  assert.equal(original.currentRound, 5);
  assert.equal(original.gaps.length, 3);
  assert.equal(Object.isFrozen(original.gaps[0]), true);
  assert.equal(Object.isFrozen(original.gaps[0].absentRounds), true);

  const alphaGap = original.gaps.find(
    (gap) => gap.qualifiedId === "skill:alpha",
  );
  assert.ok(alphaGap);
  assert.equal(alphaGap.usedBeforeRemoval, true);
  assert.equal(alphaGap.priorFirstUsedRound, 1);
  assert.equal(alphaGap.priorUseRound, null);
  assert.equal(alphaGap.status, "returned");
  assert.equal(alphaGap.returnCause, "automatic");
  assert.equal(alphaGap.returnedRound, 4);
  assert.equal(alphaGap.sameRoundReturn, false);
  assert.deepEqual(alphaGap.absentRounds, [2, 3]);
  assert.equal(alphaGap.absentRoundCount, 2);
  assert.equal(alphaGap.firstAbsentRound, 2);
  assert.equal(alphaGap.lastAbsentRound, 3);

  const betaGap = original.gaps.find((gap) => gap.qualifiedId === "tool:beta");
  assert.ok(betaGap);
  assert.equal(betaGap.usedBeforeRemoval, false);
  assert.equal(betaGap.status, "returned");
  assert.equal(betaGap.returnCause, "user");
  assert.equal(betaGap.returnedRound, 3);
  assert.deepEqual(betaGap.absentRounds, [2]);
  assert.equal(betaGap.absentRoundCount, 1);
  assert.equal(betaGap.firstAbsentRound, 2);
  assert.equal(betaGap.lastAbsentRound, 2);

  const gammaGap = original.gaps.find(
    (gap) => gap.qualifiedId === "skill:gamma",
  );
  assert.ok(gammaGap);
  assert.equal(gammaGap.usedBeforeRemoval, false);
  assert.equal(gammaGap.status, "still-absent");
  assert.equal(gammaGap.returnCause, null);
  assert.equal(gammaGap.returnedRound, null);
  assert.equal(gammaGap.returnedTime, null);
  assert.deepEqual(gammaGap.absentRounds, [2, 3, 4]);
  assert.equal(gammaGap.absentRoundCount, 3);
  assert.equal(gammaGap.firstAbsentRound, 2);
  assert.equal(gammaGap.lastAbsentRound, 4);

  assert.deepEqual(original.totals, {
    gaps: 3,
    returned: 2,
    stillAbsent: 1,
    usedBeforeRemoval: 1,
    unusedBeforeRemoval: 2,
    removedInUnfinishedRound: 0,
    excludedBeltIntervals: 0,
    completedAbsentRounds: 6,
    byReturn: {
      total: 2,
      user: 1,
      automatic: 1,
      sameRound: 0,
      withAbsentRounds: 2,
    },
    byPriorUse: {
      used: {
        returnedUser: 0,
        returnedAutomatic: 1,
        stillAbsent: 0,
      },
      unused: {
        returnedUser: 1,
        returnedAutomatic: 0,
        stillAbsent: 1,
      },
    },
  });
});

test("same-round returns record zero completed absent rounds and preserve equal timestamps", async (t) => {
  const root = await createTempRoot(t);
  const files = createTempEventFiles();
  const sessionId = "same-round-equal-time";
  const skill = { kind: "skill", id: "flash" };

  const session = await openSessionEvents({
    root,
    sessionId,
    files,
    now: fixedNow,
  });

  await session.record({ type: "load", item: skill, cause: "user" });
  await session.record({ type: "unload", item: skill });
  await session.record({ type: "load", item: skill, cause: "automatic" });
  await session.record({ type: "round-end" });

  const original = summarizeAbsenceBetweenLoads(session.list());
  const reopened = await openSessionEvents({
    root,
    sessionId,
    files,
    now: fixedNow,
  });
  assert.deepEqual(summarizeAbsenceBetweenLoads(reopened.list()), original);

  assert.equal(original.gaps.length, 1);
  assert.equal(original.gaps[0].removedRound, 1);
  assert.equal(original.gaps[0].returnedRound, 1);
  assert.equal(original.gaps[0].removedTime, fixedTime);
  assert.equal(original.gaps[0].returnedTime, fixedTime);
  assert.equal(original.gaps[0].sameRoundReturn, true);
  assert.equal(original.gaps[0].returnCause, "automatic");
  assert.equal(original.gaps[0].removedInUnfinishedRound, false);
  assert.deepEqual(original.gaps[0].absentRounds, []);
  assert.equal(original.gaps[0].absentRoundCount, 0);
  assert.equal(original.gaps[0].firstAbsentRound, null);
  assert.equal(original.gaps[0].lastAbsentRound, null);
  assert.equal(original.totals.byReturn.sameRound, 1);
  assert.equal(original.totals.byReturn.withAbsentRounds, 0);
});

test("removal in an unfinished round stays open without counting the unfinished round as absent", async (t) => {
  const root = await createTempRoot(t);
  const files = createTempEventFiles();
  const sessionId = "unfinished-round-removal";
  const removedOpen = { kind: "tool", id: "late-removal" };
  const returnedUnfinished = { kind: "skill", id: "cross-unfinished" };

  let tick = 0;
  const clock = () => new Date(Date.UTC(2026, 11, 30, 12, 0, tick++));

  const session = await openSessionEvents({
    root,
    sessionId,
    files,
    now: clock,
  });

  // Round 1: load both, remove cross-unfinished
  await session.record({ type: "load", item: removedOpen, cause: "user" });
  await session.record({
    type: "load",
    item: returnedUnfinished,
    cause: "user",
  });
  await session.record({ type: "unload", item: returnedUnfinished });
  await session.record({ type: "round-end" });

  // Round 2: complete round while cross-unfinished is absent
  await session.record({ type: "round-end" });

  // Round 3 (unfinished): cross-unfinished returns, late-removal is unloaded
  await session.record({
    type: "load",
    item: returnedUnfinished,
    cause: "automatic",
  });
  await session.record({ type: "unload", item: removedOpen });

  const original = summarizeAbsenceBetweenLoads(session.list());
  const reopened = await openSessionEvents({
    root,
    sessionId,
    files,
    now: clock,
  });
  assert.deepEqual(summarizeAbsenceBetweenLoads(reopened.list()), original);

  assert.equal(original.completedRounds, 2);
  assert.equal(original.currentRound, 3);
  assert.equal(original.gaps.length, 2);

  const cross = original.gaps.find(
    (gap) => gap.qualifiedId === "skill:cross-unfinished",
  );
  assert.ok(cross);
  assert.equal(cross.status, "returned");
  assert.equal(cross.returnedRound, 3);
  assert.equal(cross.returnCause, "automatic");
  assert.equal(cross.removedInUnfinishedRound, false);
  assert.deepEqual(cross.absentRounds, [2]);

  const late = original.gaps.find(
    (gap) => gap.qualifiedId === "tool:late-removal",
  );
  assert.ok(late);
  assert.equal(late.status, "still-absent");
  assert.equal(late.removedRound, 3);
  assert.equal(late.removedInUnfinishedRound, true);
  assert.deepEqual(late.absentRounds, []);
  assert.equal(late.absentRoundCount, 0);
  assert.equal(late.firstAbsentRound, null);
  assert.equal(late.lastAbsentRound, null);

  assert.equal(original.totals.removedInUnfinishedRound, 1);
  assert.equal(original.totals.stillAbsent, 1);
  assert.equal(original.totals.returned, 1);
  assert.equal(original.totals.completedAbsentRounds, 1);
});

test("repeated loads within an active lifetime are not treated as returns", () => {
  const tool = { kind: "tool", id: "steady" };
  const t1 = "2026-12-30T12:00:00.000Z";
  const t2 = "2026-12-30T12:00:01.000Z";
  const t3 = "2026-12-30T12:00:02.000Z";
  const t4 = "2026-12-30T12:00:03.000Z";
  const t5 = "2026-12-30T12:00:04.000Z";
  const t6 = "2026-12-30T12:00:05.000Z";
  const t7 = "2026-12-30T12:00:06.000Z";

  const report = summarizeAbsenceBetweenLoads([
    { type: "load", item: tool, cause: "user", time: t1, round: 1 },
    { type: "load", item: tool, cause: "automatic", time: t2, round: 1 },
    { type: "round-end", time: t3, round: 1 },
    { type: "load", item: tool, cause: "automatic", time: t4, round: 2 },
    { type: "unload", item: tool, time: t5, round: 2 },
    { type: "round-end", time: t6, round: 2 },
    { type: "round-end", time: t7, round: 3 },
  ]);

  assert.equal(report.gaps.length, 1);
  assert.equal(report.gaps[0].removedRound, 2);
  assert.equal(report.gaps[0].priorCause, "user");
  assert.equal(report.gaps[0].priorRepeatedLoads, 2);
  assert.equal(report.gaps[0].status, "still-absent");
  assert.deepEqual(report.gaps[0].absentRounds, [3]);
  assert.equal(report.totals.returned, 0);
  assert.equal(report.totals.stillAbsent, 1);
});

test("reloaded item retains prior session use across multiple absence gaps", () => {
  const skill = { kind: "skill", id: "remembered" };
  const t1 = "2026-12-30T12:00:00.000Z";
  const t2 = "2026-12-30T12:00:01.000Z";
  const t3 = "2026-12-30T12:00:02.000Z";
  const t4 = "2026-12-30T12:00:03.000Z";
  const t5 = "2026-12-30T12:00:04.000Z";
  const t6 = "2026-12-30T12:00:05.000Z";
  const t7 = "2026-12-30T12:00:06.000Z";
  const t8 = "2026-12-30T12:00:07.000Z";
  const t9 = "2026-12-30T12:00:08.000Z";

  const report = summarizeAbsenceBetweenLoads([
    { type: "load", item: skill, cause: "user", time: t1, round: 1 },
    { type: "use", item: skill, time: t2, round: 1 },
    { type: "unload", item: skill, time: t3, round: 1 },
    { type: "round-end", time: t4, round: 1 },
    { type: "load", item: skill, cause: "automatic", time: t5, round: 2 },
    { type: "unload", item: skill, time: t6, round: 2 },
    { type: "round-end", time: t7, round: 2 },
    { type: "round-end", time: t8, round: 3 },
    { type: "load", item: skill, cause: "user", time: t9, round: 4 },
  ]);

  assert.equal(report.gaps.length, 2);
  assert.equal(report.gaps[0].removedRound, 1);
  assert.equal(report.gaps[0].usedBeforeRemoval, true);
  assert.equal(report.gaps[0].priorFirstUsedRound, 1);
  assert.equal(report.gaps[0].priorUseRound, null);
  assert.equal(report.gaps[0].returnCause, "automatic");
  assert.deepEqual(report.gaps[0].absentRounds, []);

  assert.equal(report.gaps[1].removedRound, 2);
  assert.equal(report.gaps[1].usedBeforeRemoval, true);
  assert.equal(report.gaps[1].priorFirstUsedRound, null);
  assert.equal(report.gaps[1].priorUseRound, 1);
  assert.equal(report.gaps[1].returnCause, "user");
  assert.deepEqual(report.gaps[1].absentRounds, [3]);

  assert.equal(report.totals.usedBeforeRemoval, 2);
  assert.equal(report.totals.unusedBeforeRemoval, 0);
  assert.deepEqual(report.totals.byPriorUse.used, {
    returnedUser: 1,
    returnedAutomatic: 1,
    stillAbsent: 0,
  });
});

test("tool and skill IDs with the same spelling stay independent and belts are excluded", async (t) => {
  const root = await createTempRoot(t);
  const files = createTempEventFiles();
  const sessionId = "same-spelling-ids";
  const shared = "shared";
  const skill = { kind: "skill", id: shared };
  const tool = { kind: "tool", id: shared };
  const belt = { kind: "belt", id: shared };

  const session = await openSessionEvents({
    root,
    sessionId,
    files,
    now: fixedNow,
  });

  await session.record({ type: "load", item: belt, cause: "user" });
  await session.record({ type: "load", item: skill, cause: "user" });
  await session.record({ type: "load", item: tool, cause: "user" });
  await session.record({ type: "use", item: skill });
  await session.record({ type: "unload", item: belt });
  await session.record({ type: "unload", item: skill });
  await session.record({ type: "unload", item: tool });
  await session.record({ type: "round-end" });
  await session.record({ type: "load", item: skill, cause: "automatic" });
  await session.record({ type: "load", item: belt, cause: "automatic" });
  await session.record({ type: "round-end" });

  const original = summarizeAbsenceBetweenLoads(session.list());
  const reopened = await openSessionEvents({
    root,
    sessionId,
    files,
    now: fixedNow,
  });
  assert.deepEqual(summarizeAbsenceBetweenLoads(reopened.list()), original);

  assert.equal(original.gaps.length, 2);
  assert.equal(original.totals.excludedBeltIntervals, 2);

  const skillGap = original.gaps.find(
    (gap) => gap.qualifiedId === "skill:shared",
  );
  const toolGap = original.gaps.find(
    (gap) => gap.qualifiedId === "tool:shared",
  );
  assert.ok(skillGap);
  assert.ok(toolGap);

  assert.equal(skillGap.usedBeforeRemoval, true);
  assert.equal(skillGap.status, "returned");
  assert.equal(skillGap.returnCause, "automatic");
  assert.equal(skillGap.returnedRound, 2);
  assert.deepEqual(skillGap.absentRounds, []);

  assert.equal(toolGap.usedBeforeRemoval, false);
  assert.equal(toolGap.status, "still-absent");
  assert.equal(toolGap.returnCause, null);
  assert.equal(toolGap.returnedRound, null);
  assert.deepEqual(toolGap.absentRounds, [2]);
});

test("rejects malformed events and extra text fields without echoing content", () => {
  const marker = "synthetic-private-text-marker";
  const skill = { kind: "skill", id: "valid" };

  assert.throws(
    () => summarizeAbsenceBetweenLoads("not-an-array"),
    (error) => error instanceof TypeError && !String(error).includes(marker),
  );
  assert.throws(
    () =>
      summarizeAbsenceBetweenLoads([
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
      summarizeAbsenceBetweenLoads([
        { type: "use", item: skill, time: fixedTime, round: 1 },
      ]),
    TypeError,
  );
});
