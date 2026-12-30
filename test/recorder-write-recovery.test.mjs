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
import { openSessionEvents } from "../packages/core/src/session-events.ts";
import { createCommandEventRecorder } from "../packages/server/src/command-event-records.ts";

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createIsolatedFiles() {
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
  const raw = await mkdtemp(join(tmpdir(), "recorder-write-recovery-"));
  const root = await realpath(raw);
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

function createClock() {
  let tick = 0;
  return () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++));
}

function sessionFilePath(root, sessionId) {
  return join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
}

function summarize(events) {
  return events.map(({ type, item, cause, round }) => ({
    type,
    item,
    ...(cause !== undefined ? { cause } : {}),
    round,
  }));
}

async function reopenAndRead(root, sessionId, files, now) {
  const reopened = await openSessionEvents({ root, sessionId, files, now });
  return reopened.list();
}

test("failed single-item append does not poison the recorder queue or commit a phantom load", async (t) => {
  const root = await createTempRoot(t);
  const baseFiles = createIsolatedFiles();
  const now = createClock();
  const sessionId = "session-append-fault";
  const targetId = "skill:alpha";

  const paused = createDeferred();
  const release = createDeferred();
  const fault = new Error("deterministic append fault before commit");
  let faultTriggered = false;
  let appendAttempts = 0;

  const faultFiles = {
    ...baseFiles,
    async append(path, text) {
      appendAttempts += 1;
      if (!faultTriggered && text.includes(targetId)) {
        faultTriggered = true;
        paused.resolve();
        await release.promise;
        throw fault;
      }
      await baseFiles.append(path, text);
    },
  };

  const events = await openSessionEvents({
    root,
    sessionId,
    files: faultFiles,
    now,
  });
  const recorder = createCommandEventRecorder(events);

  const firstLoad = recorder.recordOutcome({
    command: "load",
    status: "loaded",
    name: "alpha",
    cause: "user",
    items: [{ kind: "skill", name: "alpha" }],
  });

  await paused.promise;

  // Queue an unrelated single-item load and its first use while the first write is paused.
  const secondLoad = recorder.recordOutcome({
    command: "load",
    status: "loaded",
    name: "docs/lookup",
    cause: "automatic",
    items: [{ kind: "tool", server: "docs", name: "lookup" }],
  });
  const secondUse = recorder.recordOutcome({
    command: "run_tool",
    status: "ok",
    server: "docs",
    name: "lookup",
  });

  // Release the fault before the first record is committed.
  release.resolve();

  const [firstResult, secondLoadResult, secondUseResult] =
    await Promise.allSettled([firstLoad, secondLoad, secondUse]);

  assert.equal(faultTriggered, true);
  assert.equal(firstResult.status, "rejected");
  assert.equal(firstResult.reason, fault);

  assert.equal(secondLoadResult.status, "fulfilled");
  assert.deepEqual(summarize(secondLoadResult.value), [
    {
      type: "load",
      item: { kind: "tool", id: "tool:docs/lookup" },
      cause: "automatic",
      round: 1,
    },
  ]);

  assert.equal(secondUseResult.status, "fulfilled");
  assert.deepEqual(summarize(secondUseResult.value), [
    {
      type: "use",
      item: { kind: "tool", id: "tool:docs/lookup" },
      round: 1,
    },
  ]);

  // No phantom successful load for alpha in memory yet.
  assert.deepEqual(summarize(events.list()), [
    {
      type: "load",
      item: { kind: "tool", id: "tool:docs/lookup" },
      cause: "automatic",
      round: 1,
    },
    {
      type: "use",
      item: { kind: "tool", id: "tool:docs/lookup" },
      round: 1,
    },
  ]);

  // Retrying the original item now succeeds and preserves exact cause and ordering.
  const retriedLoad = await recorder.recordOutcome({
    command: "load",
    status: "loaded",
    name: "alpha",
    cause: "user",
    items: [{ kind: "skill", name: "alpha" }],
  });
  assert.deepEqual(summarize(retriedLoad), [
    {
      type: "load",
      item: { kind: "skill", id: "skill:alpha" },
      cause: "user",
      round: 1,
    },
  ]);

  const alphaFirstUse = await recorder.recordOutcome({
    command: "read_skill",
    status: "ok",
    name: "alpha",
  });
  const alphaSecondUse = await recorder.recordOutcome({
    command: "read_skill",
    status: "ok",
    name: "alpha",
  });
  const lookupSecondUse = await recorder.recordOutcome({
    command: "run_tool",
    status: "ok",
    server: "docs",
    name: "lookup",
  });

  assert.deepEqual(summarize(alphaFirstUse), [
    {
      type: "use",
      item: { kind: "skill", id: "skill:alpha" },
      round: 1,
    },
  ]);
  assert.deepEqual(alphaSecondUse, []);
  assert.deepEqual(lookupSecondUse, []);

  assert.equal(appendAttempts, 5);

  const rawText = await readFile(sessionFilePath(root, sessionId), "utf8");
  const lines = rawText.split(/\r?\n/).filter((line) => line.length > 0);
  assert.equal(lines.length, 4);

  const persisted = await reopenAndRead(root, sessionId, baseFiles, now);
  assert.deepEqual(summarize(persisted), [
    {
      type: "load",
      item: { kind: "tool", id: "tool:docs/lookup" },
      cause: "automatic",
      round: 1,
    },
    {
      type: "use",
      item: { kind: "tool", id: "tool:docs/lookup" },
      round: 1,
    },
    {
      type: "load",
      item: { kind: "skill", id: "skill:alpha" },
      cause: "user",
      round: 1,
    },
    {
      type: "use",
      item: { kind: "skill", id: "skill:alpha" },
      round: 1,
    },
  ]);
});

test("wrapped store fault before record commit keeps queued load, first use, and retry ordered", async (t) => {
  const root = await createTempRoot(t);
  const files = createIsolatedFiles();
  const now = createClock();
  const sessionId = "session-store-wrapper-fault";
  const events = await openSessionEvents({ root, sessionId, files, now });

  const paused = createDeferred();
  const release = createDeferred();
  const fault = new Error("deterministic store fault before commit");
  let faultTriggered = false;

  const wrappedStore = {
    async record(event) {
      if (
        !faultTriggered &&
        event.type === "load" &&
        event.item.kind === "tool" &&
        event.item.id === "tool:srv/first"
      ) {
        faultTriggered = true;
        paused.resolve();
        await release.promise;
        throw fault;
      }
      return events.record(event);
    },
  };

  const recorder = createCommandEventRecorder(wrappedStore);

  const firstLoad = recorder.recordOutcome({
    command: "load",
    status: "loaded",
    name: "srv/first",
    cause: "automatic",
    items: [{ kind: "tool", server: "srv", name: "first" }],
  });

  await paused.promise;

  // Queue an unrelated single-item load and its first use while the wrapped write is paused.
  const secondLoad = recorder.recordOutcome({
    command: "load",
    status: "loaded",
    name: "notes",
    cause: "user",
    items: [{ kind: "skill", name: "notes" }],
  });
  const secondUse = recorder.recordOutcome({
    command: "read_skill",
    status: "ok",
    name: "notes",
  });
  const secondDuplicateUse = recorder.recordOutcome({
    command: "read_skill",
    status: "ok",
    name: "notes",
  });

  release.resolve();

  const [firstResult, secondLoadResult, secondUseResult, secondDupResult] =
    await Promise.allSettled([
      firstLoad,
      secondLoad,
      secondUse,
      secondDuplicateUse,
    ]);

  assert.equal(faultTriggered, true);
  assert.equal(firstResult.status, "rejected");
  assert.equal(firstResult.reason, fault);

  assert.equal(secondLoadResult.status, "fulfilled");
  assert.deepEqual(summarize(secondLoadResult.value), [
    {
      type: "load",
      item: { kind: "skill", id: "skill:notes" },
      cause: "user",
      round: 1,
    },
  ]);

  assert.equal(secondUseResult.status, "fulfilled");
  assert.deepEqual(summarize(secondUseResult.value), [
    {
      type: "use",
      item: { kind: "skill", id: "skill:notes" },
      round: 1,
    },
  ]);

  assert.equal(secondDupResult.status, "fulfilled");
  assert.deepEqual(secondDupResult.value, []);

  // Attempting to use the failed item must fail with no phantom load committed.
  await assert.rejects(
    () =>
      recorder.recordOutcome({
        command: "run_tool",
        status: "ok",
        server: "srv",
        name: "first",
      }),
    /Cannot use an item that is not loaded/,
  );

  // Retry the original item and record its first use; queue remains healthy.
  const retriedLoad = await recorder.recordOutcome({
    command: "load",
    status: "loaded",
    name: "srv/first",
    cause: "automatic",
    items: [{ kind: "tool", server: "srv", name: "first" }],
  });
  const firstUse = await recorder.recordOutcome({
    command: "run_tool",
    status: "ok",
    server: "srv",
    name: "first",
  });
  const firstDuplicateUse = await recorder.recordOutcome({
    command: "run_tool",
    status: "ok",
    server: "srv",
    name: "first",
  });

  assert.deepEqual(summarize(retriedLoad), [
    {
      type: "load",
      item: { kind: "tool", id: "tool:srv/first" },
      cause: "automatic",
      round: 1,
    },
  ]);
  assert.deepEqual(summarize(firstUse), [
    {
      type: "use",
      item: { kind: "tool", id: "tool:srv/first" },
      round: 1,
    },
  ]);
  assert.deepEqual(firstDuplicateUse, []);

  const persisted = await reopenAndRead(root, sessionId, files, now);
  assert.deepEqual(summarize(persisted), [
    {
      type: "load",
      item: { kind: "skill", id: "skill:notes" },
      cause: "user",
      round: 1,
    },
    {
      type: "use",
      item: { kind: "skill", id: "skill:notes" },
      round: 1,
    },
    {
      type: "load",
      item: { kind: "tool", id: "tool:srv/first" },
      cause: "automatic",
      round: 1,
    },
    {
      type: "use",
      item: { kind: "tool", id: "tool:srv/first" },
      round: 1,
    },
  ]);
});
