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
import { summarizeEventRoundCauseUseLag } from "../packages/core/src/event-round-cause-use-lag.ts";
import { summarizeReloadUseOrigin } from "../packages/core/src/event-reload-use-origin.ts";
import { summarizeRoundFirstUseLatency } from "../packages/core/src/round-first-use-latency.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

function createFixtureEventFiles() {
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

async function withFixtureSession(t, action) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "event-round-cause-use-lag-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const files = createFixtureEventFiles();
  let tick = 0;
  const now = () => new Date(Date.UTC(2026, 11, 30, 12, 0, tick++));
  const reopen = () =>
    openSessionEvents({ root, sessionId: "fixture-session", files, now });
  await action({ reopen });
}

function assertMatchesOriginAndReplay(liveEvents, replayedEvents) {
  const live = summarizeEventRoundCauseUseLag(liveEvents);
  const replayed = summarizeEventRoundCauseUseLag(replayedEvents);
  const origin = summarizeReloadUseOrigin(replayedEvents);
  const latency = summarizeRoundFirstUseLatency(replayedEvents);

  assert.deepEqual(replayed, live);
  assert.equal(live.originComparison.matches, true);
  assert.equal(live.originComparison.matrixMatches, true);
  assert.equal(live.occurrences.length, latency.length);
  assert.equal(live.occurrences.length, origin.totals.totalLifetimes);
  assert.equal(
    live.byCause.user.usedReloads,
    origin.firstUseByCurrentCause.user,
  );
  assert.equal(
    live.byCause.automatic.usedReloads,
    origin.firstUseByCurrentCause.automatic,
  );
  assert.equal(
    live.byCause.user.usedInitial + live.byCause.automatic.usedInitial,
    origin.totals.firstUseInInitial,
  );
  assert.equal(
    live.byCause.user.unloadedUnused + live.byCause.automatic.unloadedUnused,
    origin.totals.completedUnused,
  );
  assert.equal(
    live.byCause.user.pending + live.byCause.automatic.pending,
    origin.totals.openUnused,
  );

  return live;
}

test("empty event history produces zeroed, matched report", () => {
  const report = summarizeEventRoundCauseUseLag([]);
  assert.equal(Object.isFrozen(report), true);
  assert.equal(report.completedRounds, 0);
  assert.equal(report.currentRound, 1);
  assert.equal(report.unfinishedRound, false);
  assert.deepEqual(report.occurrences, []);
  assert.deepEqual(report.groups, []);
  assert.deepEqual(report.byCause, {
    user: {
      totalLoads: 0,
      initialLoads: 0,
      reloadLoads: 0,
      usedTotal: 0,
      usedInitial: 0,
      usedReloads: 0,
      unloadedUnused: 0,
      pending: 0,
      totalCompletedRoundsToFirstUse: 0,
    },
    automatic: {
      totalLoads: 0,
      initialLoads: 0,
      reloadLoads: 0,
      usedTotal: 0,
      usedInitial: 0,
      usedReloads: 0,
      unloadedUnused: 0,
      pending: 0,
      totalCompletedRoundsToFirstUse: 0,
    },
  });
  assert.equal(report.originComparison.matches, true);
  assert.equal(report.originComparison.matrixMatches, true);
});

test("agrees across completed rounds and mid-round reopen with unused reload, later user load, and delayed automatic use", async (t) => {
  await withFixtureSession(t, async ({ reopen }) => {
    const sharedSkill = { kind: "skill", id: "alpha" };
    const sameIdTool = { kind: "tool", id: "alpha" };
    const delayedAuto = { kind: "skill", id: "delayed" };

    const session = await reopen();

    // Round 1: initial user load of skill:alpha (used same round) and tool:alpha (left pending).
    await session.record({ type: "load", item: sharedSkill, cause: "user" });
    await session.record({ type: "use", item: sharedSkill });
    await session.record({ type: "unload", item: sharedSkill });
    await session.record({
      type: "load",
      item: sameIdTool,
      cause: "automatic",
    });
    await session.record({ type: "round-end" });

    const r1Reopened = await reopen();
    const r1 = assertMatchesOriginAndReplay(session.list(), r1Reopened.list());
    assert.equal(r1.completedRounds, 1);
    assert.equal(r1.unfinishedRound, false);
    assert.equal(r1.byCause.automatic.pending, 1);
    assert.equal(r1.byCause.automatic.totalCompletedRoundsToFirstUse, 0);

    // Round 2: automatic reload of skill:alpha removed unused, and load of delayed automatic skill.
    await session.record({
      type: "load",
      item: sharedSkill,
      cause: "automatic",
    });
    await session.record({ type: "unload", item: sharedSkill });
    await session.record({
      type: "load",
      item: delayedAuto,
      cause: "automatic",
    });

    // Mid-round reopen: delayedAuto is pending; removed automatic reload has no invented latency.
    const midR2Reopened = await reopen();
    const midR2 = assertMatchesOriginAndReplay(
      session.list(),
      midR2Reopened.list(),
    );
    assert.equal(midR2.completedRounds, 1);
    assert.equal(midR2.currentRound, 2);
    assert.equal(midR2.unfinishedRound, true);
    assert.equal(midR2.byCause.automatic.unloadedUnused, 1);
    assert.equal(midR2.byCause.automatic.pending, 2);
    assert.equal(midR2.byCause.automatic.totalCompletedRoundsToFirstUse, 0);

    await session.record({ type: "round-end" });
    const r2Reopened = await reopen();
    assertMatchesOriginAndReplay(session.list(), r2Reopened.list());

    // Round 3: later user load of skill:alpha; session store deduplicates use per session.
    await session.record({ type: "load", item: sharedSkill, cause: "user" });
    const duplicateUse = await session.record({
      type: "use",
      item: sharedSkill,
    });
    assert.equal(duplicateUse, null);
    await session.record({ type: "round-end" });

    const r3Reopened = await reopen();
    const r3 = assertMatchesOriginAndReplay(session.list(), r3Reopened.list());
    assert.equal(r3.completedRounds, 3);
    assert.equal(r3.byCause.user.reloadLoads, 1);
    assert.equal(r3.byCause.user.usedReloads, 0);
    assert.equal(r3.byCause.user.pending, 1);

    // Round 4: empty round before delayed use.
    await session.record({ type: "round-end" });
    const r4Reopened = await reopen();
    assertMatchesOriginAndReplay(session.list(), r4Reopened.list());

    // Round 5: delayedAuto is first used 3 rounds after load; tool:alpha remains pending.
    await session.record({ type: "use", item: delayedAuto });
    const midR5Reopened = await reopen();
    const midR5 = assertMatchesOriginAndReplay(
      session.list(),
      midR5Reopened.list(),
    );
    assert.equal(midR5.unfinishedRound, true);
    assert.equal(midR5.byCause.automatic.pending, 1);
    assert.equal(midR5.byCause.automatic.totalCompletedRoundsToFirstUse, 3);

    await session.record({ type: "round-end" });
    const r5Reopened = await reopen();
    const finalReport = assertMatchesOriginAndReplay(
      session.list(),
      r5Reopened.list(),
    );

    assert.equal(finalReport.groups.length, 3);
    assert.deepEqual(
      finalReport.groups.map((g) => g.item),
      [sharedSkill, sameIdTool, delayedAuto],
    );

    // skill:alpha has 3 occurrences: initial user (used), automatic reload (removed unused), user reload (pending).
    assert.deepEqual(finalReport.groups[0].occurrences, [
      {
        occurrence: 1,
        item: sharedSkill,
        cause: "user",
        isReload: false,
        loadedRound: 1,
        firstUseRound: 1,
        completedRoundsToFirstUse: 0,
        state: "used",
      },
      {
        occurrence: 2,
        item: sharedSkill,
        cause: "automatic",
        isReload: true,
        loadedRound: 2,
        firstUseRound: null,
        completedRoundsToFirstUse: null,
        state: "unloaded-unused",
      },
      {
        occurrence: 3,
        item: sharedSkill,
        cause: "user",
        isReload: true,
        loadedRound: 3,
        firstUseRound: null,
        completedRoundsToFirstUse: null,
        state: "awaiting-first-use",
      },
    ]);

    // tool:alpha stays pending with null latency despite sharing id "alpha".
    assert.deepEqual(finalReport.groups[1].occurrences, [
      {
        occurrence: 1,
        item: sameIdTool,
        cause: "automatic",
        isReload: false,
        loadedRound: 1,
        firstUseRound: null,
        completedRoundsToFirstUse: null,
        state: "awaiting-first-use",
      },
    ]);

    // delayedAuto was loaded in round 2 and first used in round 5.
    assert.deepEqual(finalReport.groups[2].occurrences, [
      {
        occurrence: 1,
        item: delayedAuto,
        cause: "automatic",
        isReload: false,
        loadedRound: 2,
        firstUseRound: 5,
        completedRoundsToFirstUse: 3,
        state: "used",
      },
    ]);

    assert.deepEqual(finalReport.byCause, {
      user: {
        totalLoads: 2,
        initialLoads: 1,
        reloadLoads: 1,
        usedTotal: 1,
        usedInitial: 1,
        usedReloads: 0,
        unloadedUnused: 0,
        pending: 1,
        totalCompletedRoundsToFirstUse: 0,
      },
      automatic: {
        totalLoads: 3,
        initialLoads: 2,
        reloadLoads: 1,
        usedTotal: 1,
        usedInitial: 1,
        usedReloads: 0,
        unloadedUnused: 1,
        pending: 1,
        totalCompletedRoundsToFirstUse: 3,
      },
    });
  });
});

test("repeated loads within an active lifetime stay grouped as one occurrence", async (t) => {
  await withFixtureSession(t, async ({ reopen }) => {
    const item = { kind: "tool", id: "lint" };
    const session = await reopen();

    await session.record({ type: "load", item, cause: "automatic" });
    await session.record({ type: "load", item, cause: "user" });
    await session.record({ type: "round-end" });
    await session.record({ type: "use", item });
    await session.record({ type: "unload", item });
    await session.record({ type: "load", item, cause: "automatic" });
    await session.record({ type: "use", item });
    await session.record({ type: "round-end" });

    const reopened = await reopen();
    const report = assertMatchesOriginAndReplay(
      session.list(),
      reopened.list(),
    );

    assert.equal(report.groups.length, 1);
    assert.deepEqual(report.groups[0].occurrences, [
      {
        occurrence: 1,
        item,
        cause: "automatic",
        isReload: false,
        loadedRound: 1,
        firstUseRound: 2,
        completedRoundsToFirstUse: 1,
        state: "used",
      },
      {
        occurrence: 2,
        item,
        cause: "automatic",
        isReload: true,
        loadedRound: 2,
        firstUseRound: null,
        completedRoundsToFirstUse: null,
        state: "awaiting-first-use",
      },
    ]);
    assert.equal(report.byCause.automatic.totalCompletedRoundsToFirstUse, 1);
    assert.equal(report.byCause.automatic.usedReloads, 0);
    assert.equal(report.byCause.automatic.pending, 1);
    assert.equal(report.byCause.user.totalLoads, 0);
  });
});

test("matches reload origin counts when a later reload records first use", async (t) => {
  await withFixtureSession(t, async ({ reopen }) => {
    const item = { kind: "skill", id: "reused" };
    const session = await reopen();

    // First lifetime removed unused, then reloaded automatically and used 2 rounds later.
    await session.record({ type: "load", item, cause: "user" });
    await session.record({ type: "unload", item });
    await session.record({ type: "round-end" });

    await session.record({ type: "load", item, cause: "automatic" });
    await session.record({ type: "round-end" });
    await session.record({ type: "round-end" });
    await session.record({ type: "use", item });
    await session.record({ type: "round-end" });

    const reopened = await reopen();
    const report = assertMatchesOriginAndReplay(
      session.list(),
      reopened.list(),
    );

    assert.equal(report.byCause.user.unloadedUnused, 1);
    assert.equal(report.byCause.user.totalCompletedRoundsToFirstUse, 0);
    assert.equal(report.byCause.automatic.usedReloads, 1);
    assert.equal(report.byCause.automatic.totalCompletedRoundsToFirstUse, 2);
  });
});

test("rejects malformed event histories with TypeError", () => {
  const time = "2026-12-30T12:00:00.000Z";
  assert.throws(() => summarizeEventRoundCauseUseLag("invalid"), TypeError);
  assert.throws(
    () =>
      summarizeEventRoundCauseUseLag([
        { type: "use", item: { kind: "skill", id: "missing" }, time, round: 1 },
      ]),
    TypeError,
  );
  assert.throws(
    () =>
      summarizeEventRoundCauseUseLag([{ type: "round-end", time, round: 2 }]),
    TypeError,
  );
  assert.throws(
    () =>
      summarizeEventRoundCauseUseLag([
        {
          type: "load",
          item: { kind: "skill", id: "alpha" },
          cause: "user",
          time,
          round: 1,
          extra: "text",
        },
      ]),
    TypeError,
  );
});
