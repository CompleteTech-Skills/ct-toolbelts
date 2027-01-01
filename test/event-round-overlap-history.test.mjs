import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  appendFile,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projectRoundOverlapHistory } from "../packages/core/src/event-round-overlap-history.ts";
import { projectRoundActivity } from "../packages/core/src/round-activity.ts";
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
    await mkdtemp(join(tmpdir(), "event-round-overlap-history-")),
  );
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

function itemIds(span) {
  return span.active.map((entry) => `${entry.item.kind}:${entry.item.id}`);
}

test("empty history has no completed rounds and no open round", () => {
  const history = projectRoundOverlapHistory([]);
  assert.deepEqual(history, {
    completedRounds: 0,
    currentRound: 1,
    rounds: [],
    openRound: null,
  });
  assert.equal(Object.isFrozen(history), true);
  assert.equal(Object.isFrozen(history.rounds), true);
});

test("distinguishes two histories with identical projectRoundActivity summaries but different overlap", async (t) => {
  const root = await createTempRoot(t);
  const files = createTempEventFiles();
  const alpha = { kind: "skill", id: "alpha" };
  const beta = { kind: "tool", id: "beta" };

  const sequential = await openSessionEvents({
    root,
    sessionId: "overlap-sequential",
    files,
    now: fixedNow,
  });
  await sequential.record({ type: "load", item: alpha, cause: "user" });
  await sequential.record({ type: "unload", item: alpha });
  await sequential.record({ type: "load", item: beta, cause: "user" });
  await sequential.record({ type: "unload", item: beta });
  await sequential.record({ type: "round-end" });

  const overlapping = await openSessionEvents({
    root,
    sessionId: "overlap-concurrent",
    files,
    now: fixedNow,
  });
  await overlapping.record({ type: "load", item: alpha, cause: "user" });
  await overlapping.record({ type: "load", item: beta, cause: "user" });
  await overlapping.record({ type: "unload", item: alpha });
  await overlapping.record({ type: "unload", item: beta });
  await overlapping.record({ type: "round-end" });

  assert.deepEqual(
    projectRoundActivity(sequential.list()),
    projectRoundActivity(overlapping.list()),
  );

  const seqHistory = projectRoundOverlapHistory(sequential.list());
  const ovlHistory = projectRoundOverlapHistory(overlapping.list());

  assert.equal(seqHistory.rounds.length, 1);
  assert.deepEqual(
    seqHistory.rounds[0].spans.map((span) => ({
      start: span.startPosition,
      end: span.endPosition,
      items: itemIds(span),
    })),
    [
      { start: 0, end: 1, items: ["skill:alpha"] },
      { start: 2, end: 3, items: ["tool:beta"] },
    ],
  );
  assert.equal(
    seqHistory.rounds[0].spans.some((span) => span.active.length > 1),
    false,
  );

  assert.equal(ovlHistory.rounds.length, 1);
  assert.deepEqual(
    ovlHistory.rounds[0].spans.map((span) => ({
      start: span.startPosition,
      end: span.endPosition,
      items: itemIds(span),
    })),
    [
      { start: 0, end: 1, items: ["skill:alpha"] },
      { start: 1, end: 2, items: ["skill:alpha", "tool:beta"] },
      { start: 2, end: 3, items: ["tool:beta"] },
    ],
  );
  assert.equal(Object.isFrozen(ovlHistory.rounds[0]), true);
  assert.equal(Object.isFrozen(ovlHistory.rounds[0].spans), true);
  assert.equal(Object.isFrozen(ovlHistory.rounds[0].spans[1]), true);
  assert.equal(Object.isFrozen(ovlHistory.rounds[0].spans[1].active), true);
  assert.equal(Object.isFrozen(ovlHistory.rounds[0].spans[1].active[0]), true);
  assert.equal(
    Object.isFrozen(ovlHistory.rounds[0].spans[1].active[0].item),
    true,
  );
});

test("tracks automatic reloads after unload while keeping original cause on redundant reload", async (t) => {
  const root = await createTempRoot(t);
  const files = createTempEventFiles();
  const alpha = { kind: "skill", id: "alpha" };
  const beta = { kind: "tool", id: "beta" };

  const session = await openSessionEvents({
    root,
    sessionId: "overlap-automatic-reload",
    files,
    now: fixedNow,
  });
  await session.record({ type: "load", item: alpha, cause: "user" });
  await session.record({ type: "load", item: alpha, cause: "automatic" });
  await session.record({ type: "load", item: beta, cause: "user" });
  await session.record({ type: "unload", item: alpha });
  await session.record({ type: "load", item: alpha, cause: "automatic" });
  await session.record({ type: "round-end" });

  const history = projectRoundOverlapHistory(session.list());
  assert.equal(history.rounds.length, 1);
  assert.deepEqual(
    history.rounds[0].spans.map((span) => ({
      start: span.startPosition,
      end: span.endPosition,
      active: span.active.map((entry) => ({
        id: `${entry.item.kind}:${entry.item.id}`,
        cause: entry.cause,
        loadedAt: entry.loadedAt,
        loadedRound: entry.loadedRound,
        carried: entry.carriedFromPreviousRound,
      })),
    })),
    [
      {
        start: 0,
        end: 2,
        active: [
          {
            id: "skill:alpha",
            cause: "user",
            loadedAt: 0,
            loadedRound: 1,
            carried: false,
          },
        ],
      },
      {
        start: 2,
        end: 3,
        active: [
          {
            id: "skill:alpha",
            cause: "user",
            loadedAt: 0,
            loadedRound: 1,
            carried: false,
          },
          {
            id: "tool:beta",
            cause: "user",
            loadedAt: 2,
            loadedRound: 1,
            carried: false,
          },
        ],
      },
      {
        start: 3,
        end: 4,
        active: [
          {
            id: "tool:beta",
            cause: "user",
            loadedAt: 2,
            loadedRound: 1,
            carried: false,
          },
        ],
      },
      {
        start: 4,
        end: 5,
        active: [
          {
            id: "tool:beta",
            cause: "user",
            loadedAt: 2,
            loadedRound: 1,
            carried: false,
          },
          {
            id: "skill:alpha",
            cause: "automatic",
            loadedAt: 4,
            loadedRound: 1,
            carried: false,
          },
        ],
      },
    ],
  );
});

test("ignores redundant removals without creating or splitting spans", async (t) => {
  const root = await createTempRoot(t);
  const files = createTempEventFiles();
  const alpha = { kind: "skill", id: "alpha" };
  const ghost = { kind: "tool", id: "ghost" };

  const session = await openSessionEvents({
    root,
    sessionId: "overlap-redundant-removal",
    files,
    now: fixedNow,
  });
  await session.record({ type: "unload", item: ghost });
  await session.record({ type: "load", item: alpha, cause: "user" });
  await session.record({ type: "unload", item: ghost });
  await session.record({ type: "unload", item: alpha });
  await session.record({ type: "unload", item: alpha });
  await session.record({ type: "round-end" });

  const history = projectRoundOverlapHistory(session.list());
  assert.deepEqual(
    history.rounds[0].spans.map((span) => ({
      start: span.startPosition,
      end: span.endPosition,
      items: itemIds(span),
    })),
    [{ start: 1, end: 3, items: ["skill:alpha"] }],
  );
});

test("separates identical ids across skill, tool, and belt kinds", async (t) => {
  const root = await createTempRoot(t);
  const files = createTempEventFiles();
  const skill = { kind: "skill", id: "shared" };
  const tool = { kind: "tool", id: "shared" };
  const belt = { kind: "belt", id: "shared" };

  const session = await openSessionEvents({
    root,
    sessionId: "overlap-kind-collisions",
    files,
    now: fixedNow,
  });
  await session.record({ type: "load", item: skill, cause: "user" });
  await session.record({ type: "load", item: tool, cause: "automatic" });
  await session.record({ type: "load", item: belt, cause: "user" });
  await session.record({ type: "unload", item: tool });
  await session.record({ type: "round-end" });

  const history = projectRoundOverlapHistory(session.list());
  assert.deepEqual(
    history.rounds[0].spans.map((span) => ({
      start: span.startPosition,
      end: span.endPosition,
      active: span.active.map((entry) => `${entry.item.kind}:${entry.cause}`),
    })),
    [
      { start: 0, end: 1, active: ["skill:user"] },
      { start: 1, end: 2, active: ["skill:user", "tool:automatic"] },
      {
        start: 2,
        end: 3,
        active: ["skill:user", "tool:automatic", "belt:user"],
      },
      { start: 3, end: 4, active: ["skill:user", "belt:user"] },
    ],
  );
});

test("carries state across completed rounds, distinguishes open round, and does not infer use from presence", async (t) => {
  const root = await createTempRoot(t);
  const files = createTempEventFiles();
  const carried = { kind: "skill", id: "carried" };
  const later = { kind: "belt", id: "later" };

  const session = await openSessionEvents({
    root,
    sessionId: "overlap-carry-and-open",
    files,
    now: fixedNow,
  });
  await session.record({ type: "load", item: carried, cause: "user" });
  await session.record({ type: "round-end" });
  // Round 2 has no load or unload; carried item remains present.
  await session.record({ type: "round-end" });
  // Round 3 is open: use does not split presence; load adds a coactive item.
  await session.record({ type: "use", item: carried });
  await session.record({ type: "load", item: later, cause: "automatic" });

  const history = projectRoundOverlapHistory(session.list());
  assert.equal(history.completedRounds, 2);
  assert.equal(history.currentRound, 3);
  assert.equal(history.rounds.length, 2);

  assert.deepEqual(history.rounds[0], {
    round: 1,
    completed: true,
    spans: [
      {
        startPosition: 0,
        endPosition: 1,
        active: [
          {
            item: carried,
            cause: "user",
            loadedAt: 0,
            loadedRound: 1,
            carriedFromPreviousRound: false,
          },
        ],
      },
    ],
  });

  assert.deepEqual(history.rounds[1], {
    round: 2,
    completed: true,
    spans: [
      {
        startPosition: 2,
        endPosition: 2,
        active: [
          {
            item: carried,
            cause: "user",
            loadedAt: 0,
            loadedRound: 1,
            carriedFromPreviousRound: true,
          },
        ],
      },
    ],
  });

  assert.ok(history.openRound !== null);
  assert.equal(history.openRound.completed, false);
  assert.equal(history.openRound.round, 3);
  assert.deepEqual(history.openRound.spans, [
    {
      startPosition: 3,
      endPosition: 4,
      active: [
        {
          item: carried,
          cause: "user",
          loadedAt: 0,
          loadedRound: 1,
          carriedFromPreviousRound: true,
        },
      ],
    },
    {
      startPosition: 4,
      endPosition: 5,
      active: [
        {
          item: carried,
          cause: "user",
          loadedAt: 0,
          loadedRound: 1,
          carriedFromPreviousRound: true,
        },
        {
          item: later,
          cause: "automatic",
          loadedAt: 4,
          loadedRound: 3,
          carriedFromPreviousRound: false,
        },
      ],
    },
  ]);

  // No use property is inferred on presence entries.
  for (const span of history.openRound.spans) {
    for (const entry of span.active) {
      assert.deepEqual(Object.keys(entry).sort(), [
        "carriedFromPreviousRound",
        "cause",
        "item",
        "loadedAt",
        "loadedRound",
      ]);
    }
  }
});

test("projects identically after reopening a persisted log without writing extra files", async (t) => {
  const root = await createTempRoot(t);
  const files = createTempEventFiles();
  const sessionId = "overlap-reopened-log";
  const a = { kind: "skill", id: "item-a" };
  const b = { kind: "tool", id: "item-b" };

  const session = await openSessionEvents({
    root,
    sessionId,
    files,
    now: fixedNow,
  });
  await session.record({ type: "load", item: a, cause: "user" });
  await session.record({ type: "load", item: b, cause: "automatic" });
  await session.record({ type: "use", item: b });
  await session.record({ type: "round-end" });
  await session.record({ type: "unload", item: a });

  const inMemory = projectRoundOverlapHistory(session.list());
  const reopened = await openSessionEvents({
    root,
    sessionId,
    files,
    now: fixedNow,
  });
  const fromDisk = projectRoundOverlapHistory(reopened.list());

  assert.deepEqual(fromDisk, inMemory);
  const expectedFile = `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`;
  assert.deepEqual(await readdir(root), [expectedFile]);
});

test("rejects malformed records, conversation text fields, round gaps, and use without active load", () => {
  assert.throws(() => projectRoundOverlapHistory(null), {
    name: "TypeError",
    message: "Invalid session event",
  });
  assert.throws(
    () =>
      projectRoundOverlapHistory([
        {
          type: "load",
          item: { kind: "skill", id: "a" },
          cause: "user",
          time: fixedTime,
          round: 1,
          text: "conversation text not allowed",
        },
      ]),
    { name: "TypeError", message: "Invalid session event" },
  );
  assert.throws(
    () =>
      projectRoundOverlapHistory([
        {
          type: "round-end",
          time: fixedTime,
          round: 2,
        },
      ]),
    { name: "TypeError", message: "Invalid session event" },
  );
  assert.throws(
    () =>
      projectRoundOverlapHistory([
        {
          type: "use",
          item: { kind: "skill", id: "a" },
          time: fixedTime,
          round: 1,
        },
      ]),
    { name: "TypeError", message: "Invalid session event" },
  );
  assert.throws(
    () =>
      projectRoundOverlapHistory([
        {
          type: "load",
          item: { kind: "skill", id: "a" },
          cause: "system",
          time: fixedTime,
          round: 1,
        },
      ]),
    { name: "TypeError", message: "Invalid session event" },
  );
});
