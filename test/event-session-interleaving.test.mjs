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
  const raw = await mkdtemp(join(tmpdir(), "event-session-interleaving-"));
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

function sessionPath(root, sessionId) {
  return join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
}

function summarize(event) {
  if (event.type === "round-end") {
    assert.deepEqual(Object.keys(event).sort(), ["round", "time", "type"]);
    return [event.type, event.round, event.time];
  }
  if (event.type === "load") {
    assert.deepEqual(Object.keys(event).sort(), [
      "cause",
      "item",
      "round",
      "time",
      "type",
    ]);
    assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
    return [
      event.type,
      event.item.kind,
      event.item.id,
      event.cause,
      event.round,
      event.time,
    ];
  }
  assert.ok(event.type === "use" || event.type === "unload");
  assert.deepEqual(Object.keys(event).sort(), [
    "item",
    "round",
    "time",
    "type",
  ]);
  assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
  return [event.type, event.item.kind, event.item.id, event.round, event.time];
}

test("open event logs keep independent interleaved round and first-use histories", async (t) => {
  const root = await createTempRoot(t);
  const files = createFiles();
  const now = createClock();
  const alphaId = "synthetic-session-alpha";
  const betaId = "synthetic-session-beta";
  const sharedSkill = { kind: "skill", name: "shared-reader" };
  const sharedTool = {
    kind: "tool",
    server: "shared-server",
    name: "shared-action",
  };

  const alpha = await openSessionEvents({
    root,
    sessionId: alphaId,
    files,
    now,
  });
  const beta = await openSessionEvents({ root, sessionId: betaId, files, now });
  const alphaRecorder = createCommandEventRecorder(alpha);
  const betaRecorder = createCommandEventRecorder(beta);

  await alphaRecorder.recordOutcome({
    command: "load",
    status: "loaded",
    name: "alpha-load",
    cause: "user",
    items: [sharedSkill, sharedTool],
  });
  await betaRecorder.recordOutcome({
    command: "load",
    status: "loaded",
    name: "beta-load",
    cause: "automatic",
    items: [sharedSkill, sharedTool],
  });

  const alphaSkillUse = await alphaRecorder.recordOutcome({
    command: "read_skill",
    status: "ok",
    name: sharedSkill.name,
  });
  const betaToolUse = await betaRecorder.recordOutcome({
    command: "run_tool",
    status: "ok",
    server: sharedTool.server,
    name: sharedTool.name,
  });
  assert.equal(alphaSkillUse.length, 1);
  assert.equal(betaToolUse.length, 1);
  assert.deepEqual(
    await alphaRecorder.recordOutcome({
      command: "read_skill",
      status: "ok",
      name: sharedSkill.name,
    }),
    [],
  );
  assert.deepEqual(
    await betaRecorder.recordOutcome({
      command: "run_tool",
      status: "ok",
      server: sharedTool.server,
      name: sharedTool.name,
    }),
    [],
  );

  await alpha.record({ type: "round-end" });
  await betaRecorder.recordOutcome({
    command: "read_skill",
    status: "ok",
    name: sharedSkill.name,
  });
  await alpha.record({ type: "round-end" });
  await alphaRecorder.recordOutcome({
    command: "unload",
    status: "unloaded",
    removed: [sharedTool],
  });
  await alphaRecorder.recordOutcome({
    command: "load",
    status: "loaded",
    name: "alpha-reload",
    cause: "automatic",
    items: [sharedTool],
  });
  const alphaReloadUse = await alphaRecorder.recordOutcome({
    command: "run_tool",
    status: "ok",
    server: sharedTool.server,
    name: sharedTool.name,
  });
  assert.equal(alphaReloadUse.length, 1);
  assert.equal(alphaReloadUse[0].round, 3);

  // Reopen in the opposite order from the original handles.
  const betaReopened = await openSessionEvents({
    root,
    sessionId: betaId,
    files,
    now,
  });
  const alphaReopened = await openSessionEvents({
    root,
    sessionId: alphaId,
    files,
    now,
  });
  const betaReopenedRecorder = createCommandEventRecorder(betaReopened);
  const alphaReopenedRecorder = createCommandEventRecorder(alphaReopened);
  assert.deepEqual(
    await alphaReopenedRecorder.recordOutcome({
      command: "read_skill",
      status: "ok",
      name: sharedSkill.name,
    }),
    [],
  );
  assert.deepEqual(
    await betaReopenedRecorder.recordOutcome({
      command: "run_tool",
      status: "ok",
      server: sharedTool.server,
      name: sharedTool.name,
    }),
    [],
  );

  const alphaStored = (await readFile(sessionPath(root, alphaId), "utf8"))
    .trim()
    .split(/\r?\n/u)
    .map((line) => JSON.parse(line));
  const betaStored = (await readFile(sessionPath(root, betaId), "utf8"))
    .trim()
    .split(/\r?\n/u)
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    alphaReopened.list().map(summarize),
    alphaStored.map(summarize),
  );
  assert.deepEqual(
    betaReopened.list().map(summarize),
    betaStored.map(summarize),
  );
  assert.deepEqual(alphaStored.map(summarize), [
    [
      "load",
      "skill",
      "skill:shared-reader",
      "user",
      1,
      "2026-01-01T00:00:00.000Z",
    ],
    [
      "load",
      "tool",
      "tool:shared-server/shared-action",
      "user",
      1,
      "2026-01-01T00:00:01.000Z",
    ],
    ["use", "skill", "skill:shared-reader", 1, "2026-01-01T00:00:04.000Z"],
    ["round-end", 1, "2026-01-01T00:00:06.000Z"],
    ["round-end", 2, "2026-01-01T00:00:08.000Z"],
    [
      "unload",
      "tool",
      "tool:shared-server/shared-action",
      3,
      "2026-01-01T00:00:09.000Z",
    ],
    [
      "load",
      "tool",
      "tool:shared-server/shared-action",
      "automatic",
      3,
      "2026-01-01T00:00:10.000Z",
    ],
    [
      "use",
      "tool",
      "tool:shared-server/shared-action",
      3,
      "2026-01-01T00:00:11.000Z",
    ],
  ]);
  assert.deepEqual(betaStored.map(summarize), [
    [
      "load",
      "skill",
      "skill:shared-reader",
      "automatic",
      1,
      "2026-01-01T00:00:02.000Z",
    ],
    [
      "load",
      "tool",
      "tool:shared-server/shared-action",
      "automatic",
      1,
      "2026-01-01T00:00:03.000Z",
    ],
    [
      "use",
      "tool",
      "tool:shared-server/shared-action",
      1,
      "2026-01-01T00:00:05.000Z",
    ],
    ["use", "skill", "skill:shared-reader", 1, "2026-01-01T00:00:07.000Z"],
  ]);
});
