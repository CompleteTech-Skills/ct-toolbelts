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
import test from "node:test";
import { createEventSeekReloadOrigin } from "../packages/core/src/event-seek-reload-origin.ts";
import { replayRoundOpeningState } from "../packages/core/src/event-round-opening-state.ts";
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

async function createFixture(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "round-seek-unused-reloads-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const files = createFiles();
  let tick = 0;
  const openLog = () =>
    openSessionEvents({
      root,
      sessionId: "synthetic-unused-reloads",
      files,
      now: () => new Date(Date.UTC(2026, 11, 30, 12, 0, tick++)),
    });
  return { openLog };
}

function entry(item, eventPosition, cause) {
  return { item, eventPosition, cause };
}

test("round seek preserves origins across two unused reloads before first use", async (t) => {
  const { openLog } = await createFixture(t);
  const skill = { kind: "skill", id: "shared-name" };
  const tool = { kind: "tool", id: "shared-name" };
  const log = await openLog();
  const seek = createEventSeekReloadOrigin([]);

  async function record(event) {
    const stored = await log.record(event);
    assert.ok(stored);
    seek.append(stored);
    return stored;
  }

  // Round 1: both kinds load under the same ID; neither has been used.
  await record({ type: "load", item: skill, cause: "user" });
  await record({ type: "load", item: tool, cause: "automatic" });
  await record({ type: "round-end" });
  // Round 2 is empty.
  await record({ type: "round-end" });
  // Round 3: only the tool is used; the skill's first lifetime is unloaded unused.
  await record({ type: "unload", item: skill });
  await record({ type: "use", item: tool });
  await record({ type: "round-end" });
  // Round 4 returns under the opposite cause and remains unused.
  await record({ type: "load", item: skill, cause: "automatic" });
  await record({ type: "round-end" });
  // Round 5 is empty, then round 6 unloads and returns under user cause.
  await record({ type: "round-end" });
  await record({ type: "unload", item: skill });
  await record({ type: "load", item: skill, cause: "user" });
  await record({ type: "round-end" });
  // Round 7 has the skill's first use, but its end has not yet been appended.
  await record({ type: "use", item: skill });

  const history = log.list();
  assert.equal(history.length, 14);
  assert.deepEqual(
    history.map(({ type, round, cause, item }) => ({
      type,
      round,
      ...(cause ? { cause } : {}),
      ...(item ? { item } : {}),
    })),
    [
      { type: "load", round: 1, cause: "user", item: skill },
      { type: "load", round: 1, cause: "automatic", item: tool },
      { type: "round-end", round: 1 },
      { type: "round-end", round: 2 },
      { type: "unload", round: 3, item: skill },
      { type: "use", round: 3, item: tool },
      { type: "round-end", round: 3 },
      { type: "load", round: 4, cause: "automatic", item: skill },
      { type: "round-end", round: 4 },
      { type: "round-end", round: 5 },
      { type: "unload", round: 6, item: skill },
      { type: "load", round: 6, cause: "user", item: skill },
      { type: "round-end", round: 6 },
      { type: "use", round: 7, item: skill },
    ],
  );

  const round4 = entry(skill, 7, "automatic");
  const round6 = entry(skill, 11, "user");
  const toolOrigin = entry(tool, 1, "automatic");
  const beforeTailEnd = [1, 2, 3, 4, 5, 6].map((round) =>
    replayRoundOpeningState(history, round),
  );
  const expectedOpening = [
    {
      round: 1,
      opening: [],
      added: [entry(skill, 0, "user"), toolOrigin],
      closing: [entry(skill, 0, "user"), toolOrigin],
    },
    {
      round: 2,
      opening: [entry(skill, 0, "user"), toolOrigin],
      added: [],
      closing: [entry(skill, 0, "user"), toolOrigin],
    },
    {
      round: 3,
      opening: [entry(skill, 0, "user"), toolOrigin],
      added: [],
      closing: [toolOrigin],
    },
    {
      round: 4,
      opening: [toolOrigin],
      added: [round4],
      closing: [toolOrigin, round4],
    },
    {
      round: 5,
      opening: [toolOrigin, round4],
      added: [],
      closing: [toolOrigin, round4],
    },
    {
      round: 6,
      opening: [toolOrigin, round4],
      added: [],
      closing: [toolOrigin, round6],
    },
  ];
  for (const expected of expectedOpening) {
    const actual = replayRoundOpeningState(history, expected.round);
    assert.deepEqual(actual.opening, expected.opening);
    assert.deepEqual(actual.added, expected.added);
    assert.deepEqual(actual.closing, expected.closing);
    assert.equal(actual.completed, true);
  }

  const expectedLoads = {
    1: [
      { item: skill, cause: "user", precedingLoad: null },
      { item: tool, cause: "automatic", precedingLoad: null },
    ],
    4: [
      {
        item: skill,
        cause: "automatic",
        precedingLoad: { cause: "user", round: 1 },
      },
    ],
    6: [
      {
        item: skill,
        cause: "user",
        precedingLoad: { cause: "automatic", round: 4 },
      },
    ],
  };
  // Seek completed rounds out of order, including empty rounds, then revisit them.
  for (const round of [6, 2, 4, 1, 5, 3, 6, 1]) {
    const result = seek.getRound(round);
    assert.equal(result.status, "completed");
    assert.deepEqual(result.loads, expectedLoads[round] ?? []);
  }
  assert.deepEqual(
    seek.getRound(2).events.map((event) => event.type),
    ["round-end"],
  );
  assert.deepEqual(
    seek.getRound(5).events.map((event) => event.type),
    ["round-end"],
  );
  assert.deepEqual(seek.getRound(3).uses, [
    { item: tool, cause: "automatic", loadedRound: 1, precedingLoad: null },
  ]);
  const unfinished = seek.getRound(7);
  assert.equal(unfinished.status, "unfinished");
  assert.deepEqual(unfinished.uses, [
    {
      item: skill,
      cause: "user",
      loadedRound: 6,
      precedingLoad: { cause: "automatic", round: 4 },
    },
  ]);

  const carryoverBeforeEnd = summarizeRoundUseCarryover(history);
  assert.deepEqual(carryoverBeforeEnd, [
    { item: tool, cause: "automatic", loadedRound: 1, usedRound: 3 },
  ]);
  const snapshot = structuredClone(unfinished);
  const round6Snapshot = structuredClone(seek.getRound(6));

  await record({ type: "round-end" });
  const completedHistory = log.list();
  assert.equal(seek.getRound(7).status, "completed");
  assert.deepEqual(unfinished, snapshot);
  assert.deepEqual(seek.getRound(6), round6Snapshot);
  assert.deepEqual(
    [1, 2, 3, 4, 5, 6].map((round) =>
      replayRoundOpeningState(completedHistory, round),
    ),
    beforeTailEnd,
  );
  assert.deepEqual(seek.getRound(7).uses, unfinished.uses);
  assert.deepEqual(summarizeRoundUseCarryover(completedHistory), [
    { item: tool, cause: "automatic", loadedRound: 1, usedRound: 3 },
    { item: skill, cause: "user", loadedRound: 6, usedRound: 7 },
  ]);

  const lifetimes = summarizeUnusedLoadHistory(completedHistory).lifetimes;
  assert.deepEqual(
    lifetimes.map(
      ({
        item,
        cause,
        loadedRound,
        usedRound,
        unloadedRound,
        priorUseRound,
        outcome,
      }) => ({
        item,
        cause,
        loadedRound,
        usedRound,
        unloadedRound,
        priorUseRound,
        outcome,
      }),
    ),
    [
      {
        item: skill,
        cause: "user",
        loadedRound: 1,
        usedRound: null,
        unloadedRound: 3,
        priorUseRound: null,
        outcome: "unloaded-unused",
      },
      {
        item: tool,
        cause: "automatic",
        loadedRound: 1,
        usedRound: 3,
        unloadedRound: null,
        priorUseRound: null,
        outcome: "open-used",
      },
      {
        item: skill,
        cause: "automatic",
        loadedRound: 4,
        usedRound: null,
        unloadedRound: 6,
        priorUseRound: null,
        outcome: "unloaded-unused",
      },
      {
        item: skill,
        cause: "user",
        loadedRound: 6,
        usedRound: 7,
        unloadedRound: null,
        priorUseRound: null,
        outcome: "open-used",
      },
    ],
  );
});
