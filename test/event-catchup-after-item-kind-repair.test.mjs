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
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { catchUpSessionEvents } from "../packages/core/src/event-consumer-catchup.ts";
import { summarizeUnusedLoadHistory } from "../packages/core/src/event-unused-load-history.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const TIME = "2027-01-01T00:00:00.000Z";
const SHARED_ID = "shared-item";

async function createEventStore(t, sessionId) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "event-kind-history-repair-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const locks = new Map();
  const files = {
    mkdir: (path) => mkdir(path, { recursive: true }),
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
  const options = {
    root,
    sessionId,
    files,
    now: () => new Date(TIME),
  };
  return { root, files, open: () => openSessionEvents(options) };
}

const skill = { kind: "skill", id: SHARED_ID };
const tool = { kind: "tool", id: SHARED_ID };
const swapKind = (event) => {
  if (event.type === "round-end") return { ...event };
  return {
    ...event,
    item: {
      ...event.item,
      kind: event.item.kind === "skill" ? "tool" : "skill",
    },
  };
};

function assertContractEvent(event) {
  const eventKeys =
    event.type === "round-end"
      ? ["round", "time", "type"]
      : event.type === "load"
        ? ["cause", "item", "round", "time", "type"]
        : ["item", "round", "time", "type"];
  assert.deepEqual(Object.keys(event).sort(), eventKeys);
  if (event.type !== "round-end") {
    assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
    assert.equal(event.item.id, SHARED_ID);
  }
}

test("both readers rebuild after a same-length skill/tool history repair", async (t) => {
  const sessionId = "synthetic-item-kind-repair";
  const { root, files, open } = await createEventStore(t, sessionId);
  const writer = await open();

  await writer.record({ type: "load", item: skill, cause: "user" });
  await writer.record({ type: "load", item: tool, cause: "automatic" });
  await writer.record({ type: "use", item: skill });
  await writer.record({ type: "use", item: tool });
  await writer.record({ type: "round-end" });
  await writer.record({ type: "unload", item: skill });
  await writer.record({ type: "load", item: skill, cause: "automatic" });
  await writer.record({ type: "unload", item: tool });
  await writer.record({ type: "load", item: tool, cause: "user" });
  await writer.record({ type: "round-end" });

  const readers = [await open(), await open()];
  let checkpoints = [];
  for (const reader of readers) {
    const caughtUp = await catchUpSessionEvents({ events: reader });
    assert.equal(caughtUp.rebuildRequired, false);
    assert.deepEqual(caughtUp.newEvents, caughtUp.checkpoint);
    checkpoints.push(caughtUp.checkpoint);
  }
  assert.deepEqual(checkpoints[0], checkpoints[1]);
  const original = checkpoints[0];
  const corrected = original.map(swapKind);
  assert.equal(corrected.length, original.length);
  assert.deepEqual(
    corrected.map(({ time, round }) => [time, round]),
    original.map(({ time, round }) => [time, round]),
  );
  assert.deepEqual(
    corrected.map((event) => event.type),
    original.map((event) => event.type),
  );
  assert.ok(corrected.every((event) => event.time === TIME));
  assert.equal(corrected[0].item.kind, "tool");
  assert.equal(corrected[1].item.kind, "skill");

  const logPath = join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
  await writeFile(
    logPath,
    `${corrected.map((event) => JSON.stringify(event)).join("\n")}\n`,
  );
  const serialized = (await readFile(logPath, "utf8")).trimEnd().split("\n");
  assert.equal(serialized.length, corrected.length);
  for (const line of serialized) assertContractEvent(JSON.parse(line));

  for (let index = 0; index < readers.length; index++) {
    const caughtUp = await catchUpSessionEvents({
      events: readers[index],
      checkpoint: checkpoints[index],
    });
    assert.equal(caughtUp.rebuildRequired, true);
    assert.deepEqual(caughtUp.newEvents, []);
    assert.deepEqual(caughtUp.checkpoint, corrected);
    checkpoints[index] = caughtUp.checkpoint;
    assert.deepEqual(
      summarizeUnusedLoadHistory(checkpoints[index]),
      summarizeUnusedLoadHistory(await readers[index].refresh()),
    );
  }

  // The corrected history still has one first use per kind, and its reload
  // causes and unloads are taken from the replacement before incremental work.
  const repairedSummary = summarizeUnusedLoadHistory(checkpoints[0]);
  assert.deepEqual(
    repairedSummary.lifetimes.map((lifetime) => ({
      kind: lifetime.item.kind,
      cause: lifetime.cause,
      loadedRound: lifetime.loadedRound,
      usedRound: lifetime.usedRound,
      unloadedRound: lifetime.unloadedRound,
      outcome: lifetime.outcome,
    })),
    [
      {
        kind: "tool",
        cause: "user",
        loadedRound: 1,
        usedRound: 1,
        unloadedRound: 2,
        outcome: "used",
      },
      {
        kind: "skill",
        cause: "automatic",
        loadedRound: 1,
        usedRound: 1,
        unloadedRound: 2,
        outcome: "used",
      },
      {
        kind: "tool",
        cause: "automatic",
        loadedRound: 2,
        usedRound: null,
        unloadedRound: null,
        outcome: "open-unused",
      },
      {
        kind: "skill",
        cause: "user",
        loadedRound: 2,
        usedRound: null,
        unloadedRound: null,
        outcome: "open-unused",
      },
    ],
  );

  await writer.record({ type: "round-end" });
  for (let index = 0; index < readers.length; index++) {
    const caughtUp = await catchUpSessionEvents({
      events: readers[index],
      checkpoint: checkpoints[index],
    });
    assert.equal(caughtUp.rebuildRequired, false);
    assert.deepEqual(caughtUp.newEvents, [
      { type: "round-end", time: TIME, round: 3 },
    ]);
    checkpoints[index] = caughtUp.checkpoint;
    assert.deepEqual(
      summarizeUnusedLoadHistory(checkpoints[index]),
      summarizeUnusedLoadHistory(await readers[index].refresh()),
    );
  }
  assert.deepEqual(checkpoints[0], checkpoints[1]);
  assert.equal(checkpoints[0].length, corrected.length + 1);
  for (const event of checkpoints[0]) assertContractEvent(event);
});
