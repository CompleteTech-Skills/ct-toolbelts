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
import { summarizeReloadUseOrigin } from "../packages/core/src/event-reload-use-origin.ts";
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
    await mkdtemp(join(tmpdir(), "event-reload-use-origin-")),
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

function assertReconciledWithMatrix(summary, events) {
  const matrix = buildLoadUseRoundMatrix(events);
  assert.equal(summary.matrixReconciliation.matches, true);
  assert.deepEqual(summary.matrixReconciliation, {
    totalLoads: matrix.totals.totalLoads,
    usedTotal: matrix.totals.usedTotal,
    unloadedUsed: matrix.totals.unloadedUsed,
    openUsed: matrix.totals.openUsed,
    unloadedUnused: matrix.totals.unloadedUnused,
    openUnused: matrix.totals.openUnused,
    matches: true,
  });
  assert.equal(summary.totals.totalLifetimes, matrix.totals.totalLoads);
  assert.equal(
    summary.totals.totalLifetimes,
    summary.totals.initialLifetimes + summary.totals.transitionCount,
  );
  assert.equal(summary.totals.usedTotal, matrix.totals.usedTotal);
  assert.equal(
    summary.totals.usedTotal,
    summary.totals.firstUseInInitial +
      summary.totals.firstUseAfterUser +
      summary.totals.firstUseAfterAutomatic,
  );
  assert.equal(
    summary.firstUseByPreviousCause.user,
    summary.totals.firstUseAfterUser,
  );
  assert.equal(
    summary.firstUseByPreviousCause.automatic,
    summary.totals.firstUseAfterAutomatic,
  );
  assert.equal(
    summary.firstUseByCurrentCause.user +
      summary.firstUseByCurrentCause.automatic,
    summary.totals.firstUseAfterUser + summary.totals.firstUseAfterAutomatic,
  );
  assert.equal(summary.totals.completedUsed, matrix.totals.unloadedUsed);
  assert.equal(summary.totals.openUsed, matrix.totals.openUsed);
  assert.equal(summary.totals.completedUnused, matrix.totals.unloadedUnused);
  assert.equal(summary.totals.openUnused, matrix.totals.openUnused);
  assert.equal(Object.isFrozen(summary), true);
  assert.equal(Object.isFrozen(summary.transitions), true);
  assert.equal(Object.isFrozen(summary.firstUseByPreviousCause), true);
  assert.equal(Object.isFrozen(summary.firstUseByCurrentCause), true);
  assert.equal(Object.isFrozen(summary.totals), true);
  assert.equal(Object.isFrozen(summary.matrixReconciliation), true);
  for (const bucket of summary.transitions) {
    assert.equal(Object.isFrozen(bucket), true);
    assert.equal(
      bucket.total,
      bucket.completedUsed +
        bucket.completedUnused +
        bucket.openUsed +
        bucket.openUnused,
    );
  }
}

test("empty event history produces an empty frozen summary reconciled with the round matrix", () => {
  const summary = summarizeReloadUseOrigin([]);
  assert.deepEqual(summary, {
    completedRounds: 0,
    currentRound: 1,
    unfinishedRound: false,
    transitions: [],
    firstUseByPreviousCause: { user: 0, automatic: 0 },
    firstUseByCurrentCause: { user: 0, automatic: 0 },
    totals: {
      totalLifetimes: 0,
      initialLifetimes: 0,
      transitionCount: 0,
      firstUseAfterUser: 0,
      firstUseAfterAutomatic: 0,
      firstUseInInitial: 0,
      completedUsed: 0,
      completedUnused: 0,
      openUsed: 0,
      openUnused: 0,
      usedTotal: 0,
    },
    matrixReconciliation: {
      totalLoads: 0,
      usedTotal: 0,
      unloadedUsed: 0,
      openUsed: 0,
      unloadedUnused: 0,
      openUnused: 0,
      matches: true,
    },
  });
  assertReconciledWithMatrix(summary, []);
});

test("repeated loads without an unload stay in one lifetime and keep the original cause", async (t) => {
  const root = await createTempRoot(t);
  const files = createTempEventFiles();
  const sessionId = "synthetic-repeated-loads-no-unload";
  const skill = { kind: "skill", id: "stay-loaded-skill" };

  const session = await openSessionEvents({
    root,
    sessionId,
    files,
    now: fixedNow,
  });

  await session.record({ type: "load", item: skill, cause: "user" });
  await session.record({ type: "load", item: skill, cause: "automatic" });
  await session.record({ type: "round-end" });
  await session.record({ type: "load", item: skill, cause: "automatic" });
  await session.record({ type: "use", item: skill });
  await session.record({ type: "unload", item: skill });
  await session.record({ type: "round-end" });

  // Reload after unload starts a second lifetime following the original "user" cause.
  await session.record({ type: "load", item: skill, cause: "automatic" });
  await session.record({ type: "load", item: skill, cause: "user" });
  await session.record({ type: "round-end" });

  const inMemory = summarizeReloadUseOrigin(session.list());
  const reopened = await openSessionEvents({
    root,
    sessionId,
    files,
    now: fixedNow,
  });
  const afterReopen = summarizeReloadUseOrigin(reopened.list());
  assert.deepEqual(afterReopen, inMemory);
  assertReconciledWithMatrix(inMemory, session.list());

  assert.deepEqual(inMemory.transitions, [
    {
      previousCause: "user",
      currentCause: "automatic",
      previousUsed: true,
      currentUsed: false,
      total: 1,
      completedUsed: 0,
      completedUnused: 0,
      openUsed: 0,
      openUnused: 1,
    },
  ]);
  assert.deepEqual(inMemory.totals, {
    totalLifetimes: 2,
    initialLifetimes: 1,
    transitionCount: 1,
    firstUseAfterUser: 0,
    firstUseAfterAutomatic: 0,
    firstUseInInitial: 1,
    completedUsed: 1,
    completedUnused: 0,
    openUsed: 0,
    openUnused: 1,
    usedTotal: 1,
  });
});

test("tracks changed causes across unloads and separates unfinished lifetimes from completed unused ones", async (t) => {
  const root = await createTempRoot(t);
  const files = createTempEventFiles();
  const sessionId = "synthetic-changed-causes";
  const userToAutoUsed = { kind: "skill", id: "user-to-auto-used" };
  const autoToUserUsed = { kind: "tool", id: "auto-to-user-used" };
  const userToAutoUnusedDone = { kind: "skill", id: "user-to-auto-unused" };
  const autoToUserOpenUnused = { kind: "tool", id: "auto-to-user-open" };

  const session = await openSessionEvents({
    root,
    sessionId,
    files,
    now: fixedNow,
  });

  // Round 1: initial unused lifetimes unloaded before reload.
  await session.record({ type: "load", item: userToAutoUsed, cause: "user" });
  await session.record({ type: "unload", item: userToAutoUsed });
  await session.record({
    type: "load",
    item: autoToUserUsed,
    cause: "automatic",
  });
  await session.record({ type: "unload", item: autoToUserUsed });
  await session.record({
    type: "load",
    item: userToAutoUnusedDone,
    cause: "user",
  });
  await session.record({ type: "unload", item: userToAutoUnusedDone });
  await session.record({
    type: "load",
    item: autoToUserOpenUnused,
    cause: "automatic",
  });
  await session.record({ type: "unload", item: autoToUserOpenUnused });
  await session.record({ type: "round-end" });

  // Round 2: reloaded with changed causes; one remains open and unused in unfinished round 2.
  await session.record({
    type: "load",
    item: userToAutoUsed,
    cause: "automatic",
  });
  await session.record({ type: "use", item: userToAutoUsed });
  await session.record({ type: "unload", item: userToAutoUsed });

  await session.record({ type: "load", item: autoToUserUsed, cause: "user" });
  await session.record({ type: "use", item: autoToUserUsed });
  // Leave autoToUserUsed open-used.

  await session.record({
    type: "load",
    item: userToAutoUnusedDone,
    cause: "automatic",
  });
  await session.record({ type: "unload", item: userToAutoUnusedDone });

  await session.record({
    type: "load",
    item: autoToUserOpenUnused,
    cause: "user",
  });
  // Leave autoToUserOpenUnused open-unused in unfinished round 2.

  const inMemory = summarizeReloadUseOrigin(session.list());
  const reopened = await openSessionEvents({
    root,
    sessionId,
    files,
    now: fixedNow,
  });
  assert.deepEqual(summarizeReloadUseOrigin(reopened.list()), inMemory);

  const persisted = (await readFile(sessionFilePath(root, sessionId), "utf8"))
    .split(/\r?\n/u)
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line));
  assert.deepEqual(summarizeReloadUseOrigin(persisted), inMemory);
  assertReconciledWithMatrix(inMemory, session.list());

  assert.equal(inMemory.completedRounds, 1);
  assert.equal(inMemory.currentRound, 2);
  assert.equal(inMemory.unfinishedRound, true);
  assert.deepEqual(inMemory.firstUseByPreviousCause, {
    user: 1,
    automatic: 1,
  });
  assert.deepEqual(inMemory.firstUseByCurrentCause, {
    user: 1,
    automatic: 1,
  });
  assert.deepEqual(inMemory.transitions, [
    {
      previousCause: "user",
      currentCause: "automatic",
      previousUsed: false,
      currentUsed: true,
      total: 1,
      completedUsed: 1,
      completedUnused: 0,
      openUsed: 0,
      openUnused: 0,
    },
    {
      previousCause: "user",
      currentCause: "automatic",
      previousUsed: false,
      currentUsed: false,
      total: 1,
      completedUsed: 0,
      completedUnused: 1,
      openUsed: 0,
      openUnused: 0,
    },
    {
      previousCause: "automatic",
      currentCause: "user",
      previousUsed: false,
      currentUsed: true,
      total: 1,
      completedUsed: 0,
      completedUnused: 0,
      openUsed: 1,
      openUnused: 0,
    },
    {
      previousCause: "automatic",
      currentCause: "user",
      previousUsed: false,
      currentUsed: false,
      total: 1,
      completedUsed: 0,
      completedUnused: 0,
      openUsed: 0,
      openUnused: 1,
    },
  ]);
  assert.deepEqual(inMemory.totals, {
    totalLifetimes: 8,
    initialLifetimes: 4,
    transitionCount: 4,
    firstUseAfterUser: 1,
    firstUseAfterAutomatic: 1,
    firstUseInInitial: 0,
    completedUsed: 1,
    completedUnused: 5,
    openUsed: 1,
    openUnused: 1,
    usedTotal: 2,
  });
});

test("joins adjacent lifetimes across a skipped unused lifetime and uses append order on equal timestamps", () => {
  const skill = { kind: "skill", id: "skipped-middle-skill" };
  // All events share the exact same timestamp; append order defines adjacency.
  // L1 (user, used) -> L2 (automatic, unused) -> L3 (user, used)
  const events = [
    { type: "load", item: skill, cause: "user", time: fixedTime, round: 1 },
    { type: "use", item: skill, time: fixedTime, round: 1 },
    { type: "unload", item: skill, time: fixedTime, round: 1 },
    {
      type: "load",
      item: skill,
      cause: "automatic",
      time: fixedTime,
      round: 1,
    },
    { type: "unload", item: skill, time: fixedTime, round: 1 },
    { type: "load", item: skill, cause: "user", time: fixedTime, round: 1 },
    { type: "use", item: skill, time: fixedTime, round: 1 },
    { type: "unload", item: skill, time: fixedTime, round: 1 },
    { type: "round-end", time: fixedTime, round: 1 },
  ];

  const snapshot = JSON.stringify(events);
  const summary = summarizeReloadUseOrigin(events);
  assert.equal(JSON.stringify(events), snapshot);
  assertReconciledWithMatrix(summary, events);

  // L3's first use follows the adjacent L2 (automatic, unused), NOT L1 (user, used).
  assert.deepEqual(summary.firstUseByPreviousCause, {
    user: 0,
    automatic: 1,
  });
  assert.deepEqual(summary.firstUseByCurrentCause, {
    user: 1,
    automatic: 0,
  });
  assert.deepEqual(summary.transitions, [
    {
      previousCause: "user",
      currentCause: "automatic",
      previousUsed: true,
      currentUsed: false,
      total: 1,
      completedUsed: 0,
      completedUnused: 1,
      openUsed: 0,
      openUnused: 0,
    },
    {
      previousCause: "automatic",
      currentCause: "user",
      previousUsed: false,
      currentUsed: true,
      total: 1,
      completedUsed: 1,
      completedUnused: 0,
      openUsed: 0,
      openUnused: 0,
    },
  ]);
  assert.deepEqual(summary.totals, {
    totalLifetimes: 3,
    initialLifetimes: 1,
    transitionCount: 2,
    firstUseAfterUser: 0,
    firstUseAfterAutomatic: 1,
    firstUseInInitial: 1,
    completedUsed: 2,
    completedUnused: 1,
    openUsed: 0,
    openUnused: 0,
    usedTotal: 2,
  });
});

test("keeps matching identifiers separate across kinds and emits aggregate counts only", async (t) => {
  const root = await createTempRoot(t);
  const files = createTempEventFiles();
  const sessionId = "synthetic-same-id-across-kinds";
  const sharedId = "shared-identifier";
  const skill = { kind: "skill", id: sharedId };
  const tool = { kind: "tool", id: sharedId };
  const belt = { kind: "belt", id: sharedId };

  const session = await openSessionEvents({
    root,
    sessionId,
    files,
    now: fixedNow,
  });

  // Each kind has only one lifetime, so matching IDs across kinds must produce zero transitions.
  await session.record({ type: "load", item: skill, cause: "user" });
  await session.record({ type: "unload", item: skill });
  await session.record({ type: "load", item: tool, cause: "automatic" });
  await session.record({ type: "use", item: tool });
  await session.record({ type: "unload", item: tool });
  await session.record({ type: "load", item: belt, cause: "user" });
  await session.record({ type: "use", item: belt });
  await session.record({ type: "round-end" });

  const summary = summarizeReloadUseOrigin(session.list());
  assertReconciledWithMatrix(summary, session.list());

  assert.deepEqual(summary.transitions, []);
  assert.deepEqual(summary.totals, {
    totalLifetimes: 3,
    initialLifetimes: 3,
    transitionCount: 0,
    firstUseAfterUser: 0,
    firstUseAfterAutomatic: 0,
    firstUseInInitial: 2,
    completedUsed: 1,
    completedUnused: 1,
    openUsed: 1,
    openUnused: 0,
    usedTotal: 2,
  });

  const serialized = JSON.stringify(summary);
  assert.equal(serialized.includes(sharedId), false);
  assert.equal(serialized.includes('"skill"'), false);
  assert.equal(serialized.includes('"tool"'), false);
  assert.equal(serialized.includes('"belt"'), false);
  assert.equal(serialized.includes(fixedTime), false);
});

test("rejects invalid inputs and extra fields without echoing private text", () => {
  const marker = "synthetic-conversation-marker";
  const skill = { kind: "skill", id: "valid-item" };

  assert.throws(() => summarizeReloadUseOrigin("not-an-array"), TypeError);
  assert.throws(
    () =>
      summarizeReloadUseOrigin([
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
      summarizeReloadUseOrigin([
        { type: "use", item: skill, time: fixedTime, round: 1 },
      ]),
    TypeError,
  );
  assert.throws(
    () =>
      summarizeReloadUseOrigin([
        { type: "load", item: skill, cause: "user", time: fixedTime, round: 2 },
      ]),
    TypeError,
  );
  assert.throws(
    () =>
      summarizeReloadUseOrigin([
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
