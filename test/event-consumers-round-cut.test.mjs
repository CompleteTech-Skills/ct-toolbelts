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
import { catchUpSessionEvents } from "../packages/core/src/event-consumer-catchup.ts";
import { summarizeUnusedLoadHistory } from "../packages/core/src/event-unused-load-history.ts";
import { buildLoadUseRoundMatrix } from "../packages/core/src/event-load-use-round-matrix.ts";
import { projectRoundActivity } from "../packages/core/src/round-activity.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

function createEventFiles() {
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

test("readers catch up across a round cut without shifting load or use attribution", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "event-consumers-round-cut-")),
  );
  t.after(async () => rm(root, { recursive: true, force: true }));

  const files = createEventFiles();
  let tick = 0;
  const now = () => new Date(Date.UTC(2026, 11, 31, 0, 0, tick++));
  const sessionId = "synthetic-round-cut-session";
  const openStore = () => openSessionEvents({ root, sessionId, files, now });
  let writer = await openStore();
  const reloaded = { kind: "skill", id: "synthetic-automatic-reload" };
  const removed = { kind: "tool", id: "synthetic-manual-removed" };

  await writer.record({ type: "load", item: reloaded, cause: "user" });
  await writer.record({ type: "unload", item: reloaded });

  let readerBefore = await openStore();
  let readerAfter = await openStore();
  let checkpointBefore = [];
  let checkpointAfter = [];
  let caught = await catchUpSessionEvents({
    events: readerBefore,
    checkpoint: checkpointBefore,
  });
  assert.equal(caught.rebuildRequired, false);
  checkpointBefore = caught.checkpoint;
  assert.deepEqual(caught.newEvents, readerBefore.list());

  await writer.record({ type: "round-end" });
  caught = await catchUpSessionEvents({
    events: readerAfter,
    checkpoint: checkpointAfter,
  });
  assert.equal(caught.rebuildRequired, false);
  checkpointAfter = caught.checkpoint;
  assert.equal(checkpointAfter.at(-1).type, "round-end");
  assert.equal(checkpointAfter.at(-1).round, 1);

  await writer.record({ type: "load", item: reloaded, cause: "automatic" });
  await writer.record({ type: "load", item: removed, cause: "user" });
  await writer.record({ type: "round-end" });
  await writer.record({ type: "use", item: reloaded });
  await writer.record({ type: "unload", item: removed });
  await writer.record({ type: "round-end" });

  // Each reader resumes from its own cut, even though both now see the full log.
  for (const reader of [readerBefore, readerAfter]) {
    const checkpoint =
      reader === readerBefore ? checkpointBefore : checkpointAfter;
    const result = await catchUpSessionEvents({ events: reader, checkpoint });
    assert.equal(result.rebuildRequired, false);
    assert.deepEqual(result.checkpoint, writer.list());
    assert.deepEqual(result.newEvents, writer.list().slice(checkpoint.length));
  }

  writer = await openStore();
  readerBefore = await openStore();
  readerAfter = await openStore();
  assert.deepEqual(readerBefore.list(), writer.list());
  assert.deepEqual(readerAfter.list(), writer.list());

  const expectedActivity = [
    [1, true, [reloaded], [], [reloaded], []],
    [2, true, [removed], [reloaded], [], []],
    [3, true, [], [], [removed], [reloaded]],
    [4, false, [], [], [], []],
  ];
  const expectedMatrixByCompletedRound = [
    {
      completed: 1,
      firstUseByRound: { 1: 0 },
      unloadedUsed: 0,
      unloadedUnused: 1,
      openUsed: 0,
      openUnused: 0,
    },
    {
      completed: 2,
      firstUseByRound: { 1: 0, 2: 0 },
      unloadedUsed: 0,
      unloadedUnused: 1,
      openUsed: 0,
      openUnused: 2,
    },
    {
      completed: 3,
      firstUseByRound: { 1: 0, 2: 0, 3: 1 },
      unloadedUsed: 0,
      unloadedUnused: 2,
      openUsed: 1,
      openUnused: 0,
    },
  ];

  for (const log of [writer.list(), readerBefore.list(), readerAfter.list()]) {
    for (const expected of expectedMatrixByCompletedRound) {
      const boundary = log.findIndex(
        (event) =>
          event.type === "round-end" && event.round === expected.completed,
      );
      assert.notEqual(boundary, -1);
      const snapshot = log.slice(0, boundary + 1);
      const activity = projectRoundActivity(snapshot);
      assert.deepEqual(
        activity.map((round) => [
          round.round,
          round.completed,
          round.userLoads,
          round.automaticLoads,
          round.unloads,
          round.firstUses,
        ]),
        [
          ...expectedActivity.slice(0, expected.completed),
          [expected.completed + 1, false, [], [], [], []],
        ],
      );

      const matrix = buildLoadUseRoundMatrix(snapshot);
      const history = summarizeUnusedLoadHistory(snapshot);
      assert.equal(matrix.completedRounds, expected.completed);
      const firstUseByRound = Object.fromEntries(
        Object.entries(matrix.totals.firstUseByRound).filter(
          ([round]) => Number(round) <= expected.completed,
        ),
      );
      const lifetimesThroughRound = history.lifetimes.filter(
        (lifetime) => lifetime.loadedRound <= expected.completed,
      );
      assert.deepEqual(firstUseByRound, expected.firstUseByRound);
      assert.equal(
        lifetimesThroughRound.filter(
          (lifetime) => lifetime.outcome === "unloaded-unused",
        ).length,
        expected.unloadedUnused,
      );
      assert.equal(
        lifetimesThroughRound.filter((lifetime) => lifetime.outcome === "used")
          .length,
        expected.unloadedUsed,
      );
      assert.equal(
        lifetimesThroughRound.filter(
          (lifetime) => lifetime.outcome === "open-used",
        ).length,
        expected.openUsed,
      );
      assert.equal(
        lifetimesThroughRound.filter(
          (lifetime) => lifetime.outcome === "open-unused",
        ).length,
        expected.openUnused,
      );
      if (expected.completed === 3) {
        assert.deepEqual(
          matrix.rows.map(({ loadRound, cause, firstUseByRound }) => ({
            loadRound,
            cause,
            firstUseByRound,
          })),
          [
            {
              loadRound: 1,
              cause: "user",
              firstUseByRound: { 1: 0, 2: 0, 3: 0 },
            },
            {
              loadRound: 2,
              cause: "user",
              firstUseByRound: { 1: 0, 2: 0, 3: 0 },
            },
            {
              loadRound: 2,
              cause: "automatic",
              firstUseByRound: { 1: 0, 2: 0, 3: 1 },
            },
          ],
        );
      }
    }
  }
});
