import assert from "node:assert/strict";
import test from "node:test";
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
import { buildLoadUseRoundMatrix } from "../packages/core/src/event-load-use-round-matrix.ts";
import { replayRoundOpeningState } from "../packages/core/src/event-round-opening-state.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const time = "2026-12-31T12:00:00.000Z";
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
    await mkdtemp(join(tmpdir(), "round-open-use-matrix-agreement-")),
  );
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

function activeIds(state) {
  return state.closing.map(({ item }) => `${item.kind}:${item.id}`).sort();
}

function matrixCounts(matrix) {
  return matrix.rows.map((row) => ({
    loadRound: row.loadRound,
    cause: row.cause,
    loads: row.totalLoads,
    firstUseByRound: row.firstUseByRound,
    used: row.usedTotal,
    unused: row.unloadedUnused + row.openUnused,
  }));
}

test("round opening replay and load/use matrix agree at every persisted boundary", async (t) => {
  const root = await temporaryRoot(t);
  const files = temporaryFiles();
  const sessionId = "synthetic-round-boundary-agreement";
  const open = () => openSessionEvents({ root, sessionId, files, now });
  const skill = { kind: "skill", id: "shared-identity" };
  const tool = { kind: "tool", id: "shared-identity" };
  const belt = { kind: "belt", id: "unfinished-item" };
  let writer = await open();
  const snapshots = [];

  const checkpoints = [
    {
      round: 1,
      completed: true,
      active: ["skill:shared-identity"],
      matrix: [
        {
          loadRound: 1,
          cause: "user",
          loads: 1,
          firstUseByRound: { 1: 0 },
          used: 0,
          unused: 1,
        },
        {
          loadRound: 1,
          cause: "automatic",
          loads: 1,
          firstUseByRound: { 1: 0 },
          used: 0,
          unused: 1,
        },
      ],
    },
    {
      round: 2,
      completed: true,
      active: ["skill:shared-identity"],
      matrix: [
        {
          loadRound: 1,
          cause: "user",
          loads: 1,
          firstUseByRound: { 1: 0, 2: 0 },
          used: 0,
          unused: 1,
        },
        {
          loadRound: 1,
          cause: "automatic",
          loads: 1,
          firstUseByRound: { 1: 0, 2: 0 },
          used: 0,
          unused: 1,
        },
      ],
    },
    {
      round: 3,
      completed: true,
      active: ["skill:shared-identity", "tool:shared-identity"],
      matrix: [
        {
          loadRound: 1,
          cause: "user",
          loads: 1,
          firstUseByRound: { 1: 0, 2: 0, 3: 0 },
          used: 0,
          unused: 1,
        },
        {
          loadRound: 1,
          cause: "automatic",
          loads: 1,
          firstUseByRound: { 1: 0, 2: 0, 3: 0 },
          used: 0,
          unused: 1,
        },
        {
          loadRound: 3,
          cause: "automatic",
          loads: 1,
          firstUseByRound: { 1: 0, 2: 0, 3: 0 },
          used: 0,
          unused: 1,
        },
      ],
    },
    {
      round: 4,
      completed: true,
      active: ["skill:shared-identity", "tool:shared-identity"],
      matrix: [
        {
          loadRound: 1,
          cause: "user",
          loads: 1,
          firstUseByRound: { 1: 0, 2: 0, 3: 0, 4: 1 },
          used: 1,
          unused: 0,
        },
        {
          loadRound: 1,
          cause: "automatic",
          loads: 1,
          firstUseByRound: { 1: 0, 2: 0, 3: 0, 4: 0 },
          used: 0,
          unused: 1,
        },
        {
          loadRound: 3,
          cause: "automatic",
          loads: 1,
          firstUseByRound: { 1: 0, 2: 0, 3: 0, 4: 1 },
          used: 1,
          unused: 0,
        },
      ],
    },
    {
      round: 5,
      completed: false,
      active: ["belt:unfinished-item", "tool:shared-identity"],
      matrix: [
        {
          loadRound: 1,
          cause: "user",
          loads: 1,
          firstUseByRound: { 1: 0, 2: 0, 3: 0, 4: 1, 5: 0 },
          used: 1,
          unused: 0,
        },
        {
          loadRound: 1,
          cause: "automatic",
          loads: 1,
          firstUseByRound: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
          used: 0,
          unused: 1,
        },
        {
          loadRound: 3,
          cause: "automatic",
          loads: 1,
          firstUseByRound: { 1: 0, 2: 0, 3: 0, 4: 1, 5: 0 },
          used: 1,
          unused: 0,
        },
        {
          loadRound: 5,
          cause: "user",
          loads: 1,
          firstUseByRound: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 1 },
          used: 1,
          unused: 0,
        },
      ],
    },
  ];

  async function checkpoint(expected) {
    const reopened = await open();
    const events = reopened.list();
    const opening = replayRoundOpeningState(events, expected.round);
    const matrix = buildLoadUseRoundMatrix(events);
    assert.equal(opening.completed, expected.completed);
    assert.deepEqual(activeIds(opening), expected.active);
    assert.deepEqual(matrixCounts(matrix), expected.matrix);
    snapshots.push(events);
  }

  await writer.record({ type: "load", item: skill, cause: "user" });
  await writer.record({ type: "load", item: tool, cause: "automatic" });
  await writer.record({ type: "unload", item: tool });
  await writer.record({ type: "round-end" });
  await checkpoint(checkpoints[0]);

  await writer.record({ type: "round-end" });
  await checkpoint(checkpoints[1]);

  await writer.record({ type: "load", item: tool, cause: "automatic" });
  await writer.record({ type: "round-end" });
  await checkpoint(checkpoints[2]);

  await writer.record({ type: "use", item: skill });
  await writer.record({ type: "use", item: tool });
  await writer.record({ type: "round-end" });
  await checkpoint(checkpoints[3]);

  await writer.record({ type: "unload", item: skill });
  await writer.record({ type: "load", item: belt, cause: "user" });
  await writer.record({ type: "use", item: belt });
  await checkpoint(checkpoints[4]);

  const final = await open();
  const finalEvents = final.list();
  assert.deepEqual(finalEvents.slice(0, snapshots[0].length), snapshots[0]);
  assert.deepEqual(finalEvents.slice(0, snapshots[1].length), snapshots[1]);
  assert.deepEqual(finalEvents.slice(0, snapshots[2].length), snapshots[2]);
  assert.deepEqual(finalEvents.slice(0, snapshots[3].length), snapshots[3]);
  assert.deepEqual(finalEvents.slice(0, snapshots[4].length), snapshots[4]);

  const persisted = (
    await readFile(
      join(
        root,
        `${(await import("node:crypto")).createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
      ),
      "utf8",
    )
  )
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line));
  for (const event of persisted) {
    const keys = Object.keys(event).sort();
    assert.deepEqual(
      keys,
      (event.type === "round-end"
        ? ["round", "time", "type"]
        : event.type === "load"
          ? ["cause", "item", "round", "time", "type"]
          : ["item", "round", "time", "type"]
      ).sort(),
    );
    assert.equal("text" in event, false);
    assert.equal("conversation" in event, false);
  }
  assert.equal(persisted.length, 13);
});
