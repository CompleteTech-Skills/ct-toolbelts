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
import { buildLoadUseRoundMatrix } from "../packages/core/src/event-load-use-round-matrix.ts";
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
    await mkdtemp(join(tmpdir(), "event-load-use-round-matrix-")),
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

test("empty event history produces an empty frozen matrix", () => {
  const matrix = buildLoadUseRoundMatrix([]);
  assert.deepEqual(matrix, {
    completedRounds: 0,
    currentRound: 1,
    unfinishedRound: false,
    roundStatus: { completed: [], unfinished: null },
    useRounds: [],
    rows: [],
    totals: {
      totalLoads: 0,
      usedTotal: 0,
      unloadedUsed: 0,
      openUsed: 0,
      unloadedUnused: 0,
      openUnused: 0,
      firstUseByRound: {},
    },
  });
  assert.equal(Object.isFrozen(matrix), true);
  assert.equal(Object.isFrozen(matrix.roundStatus), true);
  assert.equal(Object.isFrozen(matrix.roundStatus.completed), true);
  assert.equal(Object.isFrozen(matrix.useRounds), true);
  assert.equal(Object.isFrozen(matrix.rows), true);
  assert.equal(Object.isFrozen(matrix.totals), true);
  assert.equal(Object.isFrozen(matrix.totals.firstUseByRound), true);
});

test("uses event order with coinciding timestamps and separates identical skill and tool IDs", async (t) => {
  const root = await createTempRoot(t);
  const files = createTempEventFiles();
  const sessionId = "synthetic-coinciding-timestamps";
  const sharedId = "shared-item-id";
  const skill = { kind: "skill", id: sharedId };
  const tool = { kind: "tool", id: sharedId };

  const session = await openSessionEvents({
    root,
    sessionId,
    files,
    now: fixedNow,
  });

  await session.record({ type: "load", item: skill, cause: "user" });
  await session.record({ type: "load", item: tool, cause: "automatic" });
  await session.record({ type: "use", item: skill });
  await session.record({ type: "unload", item: skill });
  await session.record({ type: "unload", item: tool });
  await session.record({ type: "round-end" });

  const beforeReopen = buildLoadUseRoundMatrix(session.list());
  const reopened = await openSessionEvents({
    root,
    sessionId,
    files,
    now: fixedNow,
  });
  const afterReopen = buildLoadUseRoundMatrix(reopened.list());

  assert.deepEqual(afterReopen, beforeReopen);
  assert.deepEqual(beforeReopen, {
    completedRounds: 1,
    currentRound: 2,
    unfinishedRound: false,
    roundStatus: { completed: [1], unfinished: null },
    useRounds: [1],
    rows: [
      {
        loadRound: 1,
        cause: "user",
        totalLoads: 1,
        firstUseByRound: { 1: 1 },
        usedTotal: 1,
        unloadedUsed: 1,
        openUsed: 0,
        unloadedUnused: 0,
        openUnused: 0,
      },
      {
        loadRound: 1,
        cause: "automatic",
        totalLoads: 1,
        firstUseByRound: { 1: 0 },
        usedTotal: 0,
        unloadedUsed: 0,
        openUsed: 0,
        unloadedUnused: 1,
        openUnused: 0,
      },
    ],
    totals: {
      totalLoads: 2,
      usedTotal: 1,
      unloadedUsed: 1,
      openUsed: 0,
      unloadedUnused: 1,
      openUnused: 0,
      firstUseByRound: { 1: 1 },
    },
  });

  const serialized = JSON.stringify(beforeReopen);
  assert.equal(serialized.includes(sharedId), false);
  assert.equal(serialized.includes('"skill"'), false);
  assert.equal(serialized.includes('"tool"'), false);
  assert.equal(serialized.includes(fixedTime), false);
});

test("tracks unload and reload of one identity without fabricating duplicate use", async (t) => {
  const root = await createTempRoot(t);
  const files = createTempEventFiles();
  const sessionId = "synthetic-unload-reload";
  const tool = { kind: "tool", id: "reload-target" };
  const skill = { kind: "skill", id: "unused-then-reloaded" };

  const session = await openSessionEvents({
    root,
    sessionId,
    files,
    now: fixedNow,
  });

  // Load, use, unload in round 1; reload as automatic in round 2 where recorder suppresses duplicate use.
  await session.record({ type: "load", item: tool, cause: "user" });
  await session.record({ type: "use", item: tool });
  await session.record({ type: "unload", item: tool });
  // Load unused and unload in round 1; reload as automatic in round 2 and use in round 2.
  await session.record({ type: "load", item: skill, cause: "user" });
  await session.record({ type: "unload", item: skill });
  await session.record({ type: "round-end" });

  await session.record({ type: "load", item: tool, cause: "automatic" });
  assert.equal(await session.record({ type: "use", item: tool }), null);
  await session.record({ type: "load", item: skill, cause: "automatic" });
  await session.record({ type: "use", item: skill });
  assert.equal(await session.record({ type: "use", item: skill }), null);
  await session.record({ type: "round-end" });

  const beforeReopen = buildLoadUseRoundMatrix(session.list());
  const reopened = await openSessionEvents({
    root,
    sessionId,
    files,
    now: fixedNow,
  });
  const afterReopen = buildLoadUseRoundMatrix(reopened.list());

  assert.deepEqual(afterReopen, beforeReopen);
  assert.deepEqual(beforeReopen, {
    completedRounds: 2,
    currentRound: 3,
    unfinishedRound: false,
    roundStatus: { completed: [1, 2], unfinished: null },
    useRounds: [1, 2],
    rows: [
      {
        loadRound: 1,
        cause: "user",
        totalLoads: 2,
        firstUseByRound: { 1: 1, 2: 0 },
        usedTotal: 1,
        unloadedUsed: 1,
        openUsed: 0,
        unloadedUnused: 1,
        openUnused: 0,
      },
      {
        loadRound: 2,
        cause: "automatic",
        totalLoads: 2,
        firstUseByRound: { 1: 0, 2: 1 },
        usedTotal: 1,
        unloadedUsed: 0,
        openUsed: 1,
        unloadedUnused: 0,
        openUnused: 1,
      },
    ],
    totals: {
      totalLoads: 4,
      usedTotal: 2,
      unloadedUsed: 1,
      openUsed: 1,
      unloadedUnused: 1,
      openUnused: 1,
      firstUseByRound: { 1: 1, 2: 1 },
    },
  });
});

test("keeps an empty intervening round and distinguishes unfinished round from completed rounds", async (t) => {
  const root = await createTempRoot(t);
  const files = createTempEventFiles();
  const sessionId = "synthetic-empty-round-unfinished";
  const delayedUser = { kind: "skill", id: "delayed-user" };
  const delayedAuto = { kind: "tool", id: "delayed-auto" };
  const endedUnused = { kind: "skill", id: "ended-unused" };
  const openMidRound = { kind: "tool", id: "open-mid-round" };

  const session = await openSessionEvents({
    root,
    sessionId,
    files,
    now: fixedNow,
  });

  // Round 1: load delayedUser, delayedAuto, endedUnused; unload endedUnused.
  await session.record({ type: "load", item: delayedUser, cause: "user" });
  await session.record({ type: "load", item: delayedAuto, cause: "automatic" });
  await session.record({ type: "load", item: endedUnused, cause: "user" });
  await session.record({ type: "unload", item: endedUnused });
  await session.record({ type: "round-end" });

  // Round 2: empty intervening round.
  await session.record({ type: "round-end" });

  // Round 3: first use of delayedUser and delayedAuto; openMidRound loaded and left open.
  await session.record({ type: "use", item: delayedUser });
  await session.record({ type: "use", item: delayedAuto });
  await session.record({ type: "load", item: openMidRound, cause: "user" });

  const beforeReopen = buildLoadUseRoundMatrix(session.list());
  const reopened = await openSessionEvents({
    root,
    sessionId,
    files,
    now: fixedNow,
  });
  const afterReopen = buildLoadUseRoundMatrix(reopened.list());
  assert.deepEqual(afterReopen, beforeReopen);

  const persisted = (await readFile(sessionFilePath(root, sessionId), "utf8"))
    .split(/\r?\n/u)
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line));
  assert.deepEqual(buildLoadUseRoundMatrix(persisted), beforeReopen);

  assert.deepEqual(beforeReopen, {
    completedRounds: 2,
    currentRound: 3,
    unfinishedRound: true,
    roundStatus: { completed: [1, 2], unfinished: 3 },
    useRounds: [1, 2, 3],
    rows: [
      {
        loadRound: 1,
        cause: "user",
        totalLoads: 2,
        firstUseByRound: { 1: 0, 2: 0, 3: 1 },
        usedTotal: 1,
        unloadedUsed: 0,
        openUsed: 1,
        unloadedUnused: 1,
        openUnused: 0,
      },
      {
        loadRound: 1,
        cause: "automatic",
        totalLoads: 1,
        firstUseByRound: { 1: 0, 2: 0, 3: 1 },
        usedTotal: 1,
        unloadedUsed: 0,
        openUsed: 1,
        unloadedUnused: 0,
        openUnused: 0,
      },
      {
        loadRound: 3,
        cause: "user",
        totalLoads: 1,
        firstUseByRound: { 1: 0, 2: 0, 3: 0 },
        usedTotal: 0,
        unloadedUsed: 0,
        openUsed: 0,
        unloadedUnused: 0,
        openUnused: 1,
      },
    ],
    totals: {
      totalLoads: 4,
      usedTotal: 2,
      unloadedUsed: 0,
      openUsed: 2,
      unloadedUnused: 1,
      openUnused: 1,
      firstUseByRound: { 1: 0, 2: 0, 3: 2 },
    },
  });

  for (const row of beforeReopen.rows) {
    assert.equal(Object.isFrozen(row), true);
    assert.equal(Object.isFrozen(row.firstUseByRound), true);
    assert.equal(
      row.totalLoads,
      row.usedTotal + row.unloadedUnused + row.openUnused,
    );
    assert.equal(row.usedTotal, row.unloadedUsed + row.openUsed);
  }
});

test("counts repeated use only once at the first use round in validated logs", () => {
  const skill = { kind: "skill", id: "repeated-use-skill" };
  const events = [
    { type: "load", item: skill, cause: "user", time: fixedTime, round: 1 },
    { type: "round-end", time: fixedTime, round: 1 },
    { type: "use", item: skill, time: fixedTime, round: 2 },
    { type: "use", item: skill, time: fixedTime, round: 2 },
    { type: "round-end", time: fixedTime, round: 2 },
    { type: "use", item: skill, time: fixedTime, round: 3 },
    { type: "unload", item: skill, time: fixedTime, round: 3 },
    { type: "round-end", time: fixedTime, round: 3 },
  ];
  const snapshot = JSON.stringify(events);

  const matrix = buildLoadUseRoundMatrix(events);

  assert.equal(JSON.stringify(events), snapshot);
  assert.deepEqual(matrix.rows, [
    {
      loadRound: 1,
      cause: "user",
      totalLoads: 1,
      firstUseByRound: { 1: 0, 2: 1, 3: 0 },
      usedTotal: 1,
      unloadedUsed: 1,
      openUsed: 0,
      unloadedUnused: 0,
      openUnused: 0,
    },
  ]);
  assert.deepEqual(matrix.totals.firstUseByRound, { 1: 0, 2: 1, 3: 0 });
});

test("rejects invalid inputs and extra fields without echoing private text", () => {
  const marker = "synthetic-conversation-marker";
  const skill = { kind: "skill", id: "valid-item" };

  assert.throws(() => buildLoadUseRoundMatrix("not-an-array"), TypeError);
  assert.throws(
    () =>
      buildLoadUseRoundMatrix([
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
      buildLoadUseRoundMatrix([
        { type: "use", item: skill, time: fixedTime, round: 1 },
      ]),
    TypeError,
  );
  assert.throws(
    () =>
      buildLoadUseRoundMatrix([
        { type: "load", item: skill, cause: "user", time: fixedTime, round: 2 },
      ]),
    TypeError,
  );
  assert.throws(
    () =>
      buildLoadUseRoundMatrix([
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
