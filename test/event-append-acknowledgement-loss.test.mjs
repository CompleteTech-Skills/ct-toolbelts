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
import test from "node:test";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const BASE_TIME_MS = Date.UTC(2026, 0, 1, 0, 0, 0);

function sessionFilePath(root, sessionId) {
  return join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
}

function createClock(startTick = 0) {
  let tick = startTick;
  return () => new Date(BASE_TIME_MS + tick++ * 1000);
}

async function createTempRoot(t) {
  const raw = await mkdtemp(join(tmpdir(), "event-ack-loss-"));
  const root = await realpath(raw);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function createControllableEventFiles() {
  const locks = new Map();
  const faults = new Map();
  const attempts = [];

  return {
    attempts,
    armFault(path, mode) {
      if (mode !== "before-write" && mode !== "after-write") {
        throw new Error(`Unknown fault mode: ${mode}`);
      }
      faults.set(path, mode);
    },
    async mkdir(dir) {
      await mkdir(dir, { recursive: true });
    },
    async read(file) {
      try {
        return await readFile(file, "utf8");
      } catch (error) {
        if (error && error.code === "ENOENT") return null;
        throw error;
      }
    },
    async append(file, text) {
      const mode = faults.get(file) ?? null;
      if (mode !== null) faults.delete(file);
      if (mode === "before-write") {
        attempts.push({ file, mode, bytesWritten: 0 });
        throw new Error("simulated append failure before write");
      }
      await appendFile(file, text, "utf8");
      attempts.push({
        file,
        mode: mode ?? "ok",
        bytesWritten: Buffer.byteLength(text, "utf8"),
      });
      if (mode === "after-write") {
        throw new Error("simulated acknowledgement loss after write");
      }
    },
    async truncate(file, byteLength) {
      const handle = await open(file, "r+");
      try {
        await handle.truncate(byteLength);
      } finally {
        await handle.close();
      }
    },
    async withLock(file, action) {
      const previous = locks.get(file) ?? Promise.resolve();
      let release;
      const current = new Promise((resolve) => {
        release = resolve;
      });
      locks.set(file, current);
      await previous;
      try {
        return await action();
      } finally {
        if (locks.get(file) === current) locks.delete(file);
        release();
      }
    },
  };
}

async function readDiskText(file) {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if (error && error.code === "ENOENT") return "";
    throw error;
  }
}

async function readDiskEvents(file) {
  const text = await readDiskText(file);
  if (text.length === 0) return [];
  assert.equal(text.endsWith("\n"), true, "expected complete trailing newline");
  return text
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function assertDocumentedFields(events) {
  for (const event of events) {
    const keys = Object.keys(event).sort();
    const expected =
      event.type === "load"
        ? ["cause", "item", "round", "time", "type"]
        : event.type === "round-end"
          ? ["round", "time", "type"]
          : ["item", "round", "time", "type"];
    assert.deepEqual(keys, expected);
    if ("item" in event) {
      assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
    }
    if (event.type === "load") {
      assert.ok(event.cause === "user" || event.cause === "automatic");
    }
    assert.equal(typeof event.time, "string");
    assert.equal(Number.isSafeInteger(event.round), true);
  }
}

test("after-write acknowledgement loss and before-write failure diverge cleanly across two independent sessions", async (t) => {
  const root = await createTempRoot(t);
  const files = createControllableEventFiles();

  const sessionA = "session-ack-loss-alpha";
  const sessionB = "session-pre-write-beta";
  const pathA = sessionFilePath(root, sessionA);
  const pathB = sessionFilePath(root, sessionB);

  const skillA = { kind: "skill", id: "skill:synthetic-alpha" };
  const toolA = { kind: "tool", id: "tool:synthetic-server/alpha" };
  const skillB = { kind: "skill", id: "skill:synthetic-beta" };
  const toolB = { kind: "tool", id: "tool:synthetic-server/beta" };

  const storeA = await openSessionEvents({
    root,
    sessionId: sessionA,
    files,
    now: createClock(0),
  });
  const storeB = await openSessionEvents({
    root,
    sessionId: sessionB,
    files,
    now: createClock(100),
  });

  // Commit round 1 for both sessions with inverted load causes.
  await storeA.record({ type: "load", item: skillA, cause: "user" });
  await storeA.record({ type: "load", item: toolA, cause: "automatic" });
  await storeA.record({ type: "round-end" });

  await storeB.record({ type: "load", item: skillB, cause: "automatic" });
  await storeB.record({ type: "load", item: toolB, cause: "user" });
  await storeB.record({ type: "round-end" });

  const listedABefore = storeA.list();
  const listedBBefore = storeB.list();
  const rawABefore = await readDiskText(pathA);
  const rawBBefore = await readDiskText(pathB);

  // Session A: append reaches storage, then writer reports failure.
  files.armFault(pathA, "after-write");
  await assert.rejects(
    storeA.record({ type: "round-end" }),
    /acknowledgement loss after write/,
  );
  assert.deepEqual(storeA.list(), listedABefore);
  assert.equal(await readDiskText(pathB), rawBBefore);

  const diskAAfterFault = await readDiskEvents(pathA);
  assert.equal(diskAAfterFault.length, 4);
  assert.deepEqual(
    diskAAfterFault.map((event) => [event.type, event.round]),
    [
      ["load", 1],
      ["load", 1],
      ["round-end", 1],
      ["round-end", 2],
    ],
  );
  assertDocumentedFields(diskAAfterFault);

  // Session B: writer fails before any bytes are written.
  files.armFault(pathB, "before-write");
  await assert.rejects(
    storeB.record({ type: "round-end" }),
    /failure before write/,
  );
  assert.deepEqual(storeB.list(), listedBBefore);
  assert.equal(await readDiskText(pathB), rawBBefore);

  const diskBAfterFault = await readDiskEvents(pathB);
  assert.equal(diskBAfterFault.length, 3);
  assert.deepEqual(
    diskBAfterFault.map((event) => [event.type, event.round]),
    [
      ["load", 1],
      ["load", 1],
      ["round-end", 1],
    ],
  );
  assertDocumentedFields(diskBAfterFault);
  assert.ok((await readDiskText(pathA)).length > rawABefore.length);

  // Reopen both logs before continuing.
  const reopenedA = await openSessionEvents({
    root,
    sessionId: sessionA,
    files,
    now: createClock(200),
  });
  const reopenedB = await openSessionEvents({
    root,
    sessionId: sessionB,
    files,
    now: createClock(300),
  });

  assert.deepEqual(reopenedA.list(), diskAAfterFault);
  assert.deepEqual(reopenedB.list(), diskBAfterFault);

  // Continue both sessions with a first use, an unload, and another finished round.
  const useA = await reopenedA.record({ type: "use", item: skillA });
  const duplicateUseA = await reopenedA.record({ type: "use", item: skillA });
  const unloadA = await reopenedA.record({ type: "unload", item: toolA });
  const endA = await reopenedA.record({ type: "round-end" });

  assert.equal(useA.round, 3);
  assert.equal(duplicateUseA, null);
  assert.equal(unloadA.round, 3);
  assert.equal(endA.round, 3);

  const useB = await reopenedB.record({ type: "use", item: skillB });
  const duplicateUseB = await reopenedB.record({ type: "use", item: skillB });
  const unloadB = await reopenedB.record({ type: "unload", item: toolB });
  const endB = await reopenedB.record({ type: "round-end" });

  assert.equal(useB.round, 2);
  assert.equal(duplicateUseB, null);
  assert.equal(unloadB.round, 2);
  assert.equal(endB.round, 2);

  // Final reopen must match disk exactly and preserve load causes and round numbers.
  const finalA = await openSessionEvents({
    root,
    sessionId: sessionA,
    files,
    now: createClock(400),
  });
  const finalB = await openSessionEvents({
    root,
    sessionId: sessionB,
    files,
    now: createClock(500),
  });

  const finalDiskA = await readDiskEvents(pathA);
  const finalDiskB = await readDiskEvents(pathB);
  assert.deepEqual(finalA.list(), finalDiskA);
  assert.deepEqual(finalB.list(), finalDiskB);
  assertDocumentedFields(finalDiskA);
  assertDocumentedFields(finalDiskB);

  assert.deepEqual(
    finalDiskA.map(({ type, round, cause }) => ({
      type,
      round,
      ...(cause ? { cause } : {}),
    })),
    [
      { type: "load", round: 1, cause: "user" },
      { type: "load", round: 1, cause: "automatic" },
      { type: "round-end", round: 1 },
      { type: "round-end", round: 2 },
      { type: "use", round: 3 },
      { type: "unload", round: 3 },
      { type: "round-end", round: 3 },
    ],
  );
  assert.deepEqual(
    finalDiskB.map(({ type, round, cause }) => ({
      type,
      round,
      ...(cause ? { cause } : {}),
    })),
    [
      { type: "load", round: 1, cause: "automatic" },
      { type: "load", round: 1, cause: "user" },
      { type: "round-end", round: 1 },
      { type: "use", round: 2 },
      { type: "unload", round: 2 },
      { type: "round-end", round: 2 },
    ],
  );

  // Next event after final reopen continues from committed round numbers.
  assert.equal((await finalA.record({ type: "round-end" })).round, 4);
  assert.equal((await finalB.record({ type: "round-end" })).round, 3);
});

test("blind retry of a load after acknowledgement loss records a second load rather than deduplicating", async (t) => {
  const root = await createTempRoot(t);
  const files = createControllableEventFiles();

  const sessionAfter = "session-retry-after-write";
  const sessionBefore = "session-retry-before-write";
  const pathAfter = sessionFilePath(root, sessionAfter);
  const pathBefore = sessionFilePath(root, sessionBefore);

  const skill = { kind: "skill", id: "skill:synthetic-retry" };

  const afterStore = await openSessionEvents({
    root,
    sessionId: sessionAfter,
    files,
    now: createClock(0),
  });
  const beforeStore = await openSessionEvents({
    root,
    sessionId: sessionBefore,
    files,
    now: createClock(50),
  });

  // Session with after-write loss: retrying appends a second load entry.
  files.armFault(pathAfter, "after-write");
  await assert.rejects(
    afterStore.record({ type: "load", item: skill, cause: "user" }),
    /acknowledgement loss after write/,
  );
  assert.equal((await readDiskEvents(pathAfter)).length, 1);

  const retriedAfter = await afterStore.record({
    type: "load",
    item: skill,
    cause: "automatic",
  });
  assert.equal(retriedAfter.cause, "automatic");
  assert.equal(retriedAfter.round, 1);

  // Session with before-write failure: retrying writes only a single load entry.
  files.armFault(pathBefore, "before-write");
  await assert.rejects(
    beforeStore.record({ type: "load", item: skill, cause: "user" }),
    /failure before write/,
  );
  assert.equal((await readDiskEvents(pathBefore)).length, 0);

  const retriedBefore = await beforeStore.record({
    type: "load",
    item: skill,
    cause: "user",
  });
  assert.equal(retriedBefore.cause, "user");
  assert.equal(retriedBefore.round, 1);

  // Reopen both logs before continuing with first use, unload, and round-end.
  const reopenedAfter = await openSessionEvents({
    root,
    sessionId: sessionAfter,
    files,
    now: createClock(100),
  });
  const reopenedBefore = await openSessionEvents({
    root,
    sessionId: sessionBefore,
    files,
    now: createClock(150),
  });

  const afterDiskBeforeContinue = await readDiskEvents(pathAfter);
  const beforeDiskBeforeContinue = await readDiskEvents(pathBefore);
  assert.deepEqual(reopenedAfter.list(), afterDiskBeforeContinue);
  assert.deepEqual(reopenedBefore.list(), beforeDiskBeforeContinue);

  assert.deepEqual(
    afterDiskBeforeContinue.map(({ type, cause, round }) => ({
      type,
      cause,
      round,
    })),
    [
      { type: "load", cause: "user", round: 1 },
      { type: "load", cause: "automatic", round: 1 },
    ],
  );
  assert.deepEqual(
    beforeDiskBeforeContinue.map(({ type, cause, round }) => ({
      type,
      cause,
      round,
    })),
    [{ type: "load", cause: "user", round: 1 }],
  );

  // Continue with first use, unload, and round-end.
  assert.equal(
    (await reopenedAfter.record({ type: "use", item: skill })).round,
    1,
  );
  assert.equal(
    (await reopenedAfter.record({ type: "unload", item: skill })).round,
    1,
  );
  assert.equal((await reopenedAfter.record({ type: "round-end" })).round, 1);

  assert.equal(
    (await reopenedBefore.record({ type: "use", item: skill })).round,
    1,
  );
  assert.equal(
    (await reopenedBefore.record({ type: "unload", item: skill })).round,
    1,
  );
  assert.equal((await reopenedBefore.record({ type: "round-end" })).round, 1);

  // Subsequent round numbers are computed from committed history.
  const finalAfter = await openSessionEvents({
    root,
    sessionId: sessionAfter,
    files,
    now: createClock(200),
  });
  const finalBefore = await openSessionEvents({
    root,
    sessionId: sessionBefore,
    files,
    now: createClock(250),
  });

  assert.deepEqual(finalAfter.list(), await readDiskEvents(pathAfter));
  assert.deepEqual(finalBefore.list(), await readDiskEvents(pathBefore));
  assertDocumentedFields(finalAfter.list());
  assertDocumentedFields(finalBefore.list());
  assert.equal((await finalAfter.record({ type: "round-end" })).round, 2);
  assert.equal((await finalBefore.record({ type: "round-end" })).round, 2);
});

test("after-write acknowledgement loss on first use suppresses a subsequent use after reopen", async (t) => {
  const root = await createTempRoot(t);
  const files = createControllableEventFiles();
  const sessionId = "session-ack-loss-first-use";
  const path = sessionFilePath(root, sessionId);
  const tool = { kind: "tool", id: "tool:synthetic-server/check" };

  const store = await openSessionEvents({
    root,
    sessionId,
    files,
    now: createClock(0),
  });
  await store.record({ type: "load", item: tool, cause: "automatic" });

  files.armFault(path, "after-write");
  await assert.rejects(
    store.record({ type: "use", item: tool }),
    /acknowledgement loss after write/,
  );

  const committed = await readDiskEvents(path);
  assert.deepEqual(
    committed.map(({ type, cause, round }) => ({
      type,
      round,
      ...(cause ? { cause } : {}),
    })),
    [
      { type: "load", round: 1, cause: "automatic" },
      { type: "use", round: 1 },
    ],
  );

  const reopened = await openSessionEvents({
    root,
    sessionId,
    files,
    now: createClock(10),
  });
  assert.deepEqual(reopened.list(), committed);
  assert.equal(await reopened.record({ type: "use", item: tool }), null);

  await reopened.record({ type: "unload", item: tool });
  await reopened.record({ type: "round-end" });

  const final = await openSessionEvents({
    root,
    sessionId,
    files,
    now: createClock(20),
  });
  const finalDisk = await readDiskEvents(path);
  assert.deepEqual(final.list(), finalDisk);
  assertDocumentedFields(finalDisk);
  assert.deepEqual(
    finalDisk.map(({ type, cause, round }) => ({
      type,
      round,
      ...(cause ? { cause } : {}),
    })),
    [
      { type: "load", round: 1, cause: "automatic" },
      { type: "use", round: 1 },
      { type: "unload", round: 1 },
      { type: "round-end", round: 1 },
    ],
  );
  assert.equal((await final.record({ type: "round-end" })).round, 2);
});
