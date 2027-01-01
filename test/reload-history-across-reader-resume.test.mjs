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
import { catchUpSessionEvents } from "../packages/core/src/event-consumer-catchup.ts";
import { summarizeReloadUseOrigin } from "../packages/core/src/event-reload-use-origin.ts";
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

test("reload origin stays correct when a reader resumes in a later item lifetime", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "reload-reader-resume-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const files = createFiles();
  let tick = 0;
  const now = () => new Date(Date.UTC(2026, 11, 31, 0, 0, tick++));
  const sessionId = "synthetic-reader-resume";
  const openStore = () => openSessionEvents({ root, sessionId, files, now });
  const skill = { kind: "skill", id: "same-name" };
  const tool = { kind: "tool", id: "same-name" };
  const conversationMarker = "synthetic conversation text must never persist";
  const writer = await openStore();
  const reader = await openStore();
  let checkpoint = [];

  async function catchUpAndCompare(label, expectedEvents) {
    const result = await catchUpSessionEvents({ events: reader, checkpoint });
    assert.equal(
      result.rebuildRequired,
      false,
      `${label}: checkpoint remains a prefix`,
    );
    assert.deepEqual(
      result.newEvents,
      expectedEvents,
      `${label}: appended events`,
    );
    checkpoint = result.checkpoint;

    const freshReader = await openStore();
    assert.deepEqual(
      checkpoint,
      freshReader.list(),
      `${label}: reconstructed full stream`,
    );
    assert.deepEqual(
      summarizeReloadUseOrigin(checkpoint),
      summarizeReloadUseOrigin(freshReader.list()),
      `${label}: reload origin matches a fresh full read`,
    );
    return summarizeReloadUseOrigin(checkpoint);
  }

  await writer.record({ type: "load", item: skill, cause: "user" });
  const beforeUnload = await catchUpAndCompare("before unload", [
    writer.list()[0],
  ]);
  assert.deepEqual(beforeUnload.totals, {
    totalLifetimes: 1,
    initialLifetimes: 1,
    transitionCount: 0,
    firstUseAfterUser: 0,
    firstUseAfterAutomatic: 0,
    firstUseInInitial: 0,
    completedUsed: 0,
    completedUnused: 0,
    openUsed: 0,
    openUnused: 1,
    usedTotal: 0,
  });

  await writer.record({ type: "unload", item: skill });
  await writer.record({ type: "round-end" });
  await writer.record({ type: "load", item: skill, cause: "automatic" });
  const afterAutomaticReload = await catchUpAndCompare(
    "after automatic reload",
    writer.list().slice(checkpoint.length),
  );
  assert.equal(afterAutomaticReload.firstUseByPreviousCause.user, 0);
  assert.equal(afterAutomaticReload.totals.completedUnused, 1);
  assert.equal(afterAutomaticReload.totals.openUnused, 1);

  const countBeforeRefresh = writer.list().length;
  const repeatedRefresh = await catchUpSessionEvents({
    events: reader,
    checkpoint,
  });
  assert.equal(repeatedRefresh.rebuildRequired, false);
  assert.deepEqual(repeatedRefresh.newEvents, []);
  assert.deepEqual(repeatedRefresh.checkpoint, checkpoint);
  assert.equal(
    writer.list().length,
    countBeforeRefresh,
    "refresh does not write events",
  );

  await writer.record({ type: "use", item: skill });
  const afterFirstUse = await catchUpAndCompare("after first use", [
    writer.list().at(-1),
  ]);
  assert.equal(afterFirstUse.firstUseByPreviousCause.user, 1);
  assert.equal(afterFirstUse.firstUseByPreviousCause.automatic, 0);
  assert.equal(afterFirstUse.totals.openUsed, 1);
  assert.equal(afterFirstUse.totals.completedUnused, 1);

  await writer.record({ type: "round-end" });
  await writer.record({ type: "unload", item: skill });
  await writer.record({ type: "load", item: skill, cause: "user" });
  await writer.record({ type: "load", item: tool, cause: "user" });
  await writer.record({ type: "use", item: tool });
  const finalSummary = await catchUpAndCompare(
    "after switch back to user load and same-name tool",
    writer.list().slice(checkpoint.length),
  );

  assert.equal(finalSummary.completedRounds, 2);
  assert.equal(finalSummary.currentRound, 3);
  assert.equal(finalSummary.totals.totalLifetimes, 4);
  assert.equal(finalSummary.totals.initialLifetimes, 2);
  assert.equal(finalSummary.totals.transitionCount, 2);
  assert.equal(finalSummary.totals.firstUseAfterUser, 1);
  assert.equal(finalSummary.totals.firstUseAfterAutomatic, 0);
  assert.equal(finalSummary.totals.completedUsed, 1);
  assert.equal(finalSummary.totals.completedUnused, 1);
  assert.equal(finalSummary.totals.openUsed, 1);
  assert.equal(finalSummary.totals.openUnused, 1);
  assert.equal(finalSummary.matrixReconciliation.matches, true);

  const persistedPath = join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
  const persistedBeforeRejectedInput = await readFile(persistedPath, "utf8");
  const eventsBeforeRejectedInput = writer.list();
  await assert.rejects(
    writer.record({
      type: "use",
      item: skill,
      conversation: conversationMarker,
    }),
    TypeError,
  );
  assert.deepEqual(writer.list(), eventsBeforeRejectedInput);
  assert.equal(
    await readFile(persistedPath, "utf8"),
    persistedBeforeRejectedInput,
  );

  const persisted = await readFile(persistedPath, "utf8");
  assert.equal(persisted.includes(conversationMarker), false);
  const records = persisted
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  assert.deepEqual(records, writer.list());
  for (const event of records) {
    assert.ok(!Object.hasOwn(event, "conversation"));
    assert.ok(!Object.hasOwn(event, "text"));
  }
});
