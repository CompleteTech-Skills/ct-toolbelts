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
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const syntheticSkill = Object.freeze({
  kind: "skill",
  id: "synthetic-skill-a",
});
const syntheticTool = Object.freeze({
  kind: "tool",
  id: "synthetic-tool-b",
});
const syntheticIds = new Set([syntheticSkill.id, syntheticTool.id]);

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
  const raw = await mkdtemp(join(tmpdir(), "event-replay-abandoned-"));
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

async function readPersistedEvents(path) {
  const raw = await readFile(path, "utf8");
  assert.equal(raw.endsWith("\n"), true);
  const lines = raw.split(/\r?\n/).filter((line) => line.length > 0);
  return {
    raw,
    events: lines.map((line) => JSON.parse(line)),
  };
}

function assertEventFactsOnly(event) {
  const keys = Object.keys(event).sort();
  if (event.type === "round-end") {
    assert.deepEqual(keys, ["round", "time", "type"]);
  } else if (event.type === "load") {
    assert.deepEqual(keys, ["cause", "item", "round", "time", "type"]);
    assert.ok(event.cause === "user" || event.cause === "automatic");
  } else if (event.type === "unload" || event.type === "use") {
    assert.deepEqual(keys, ["item", "round", "time", "type"]);
  } else {
    assert.fail(`Unexpected event type: ${event.type}`);
  }

  if (event.type !== "round-end") {
    assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
    assert.ok(event.item.kind === "skill" || event.item.kind === "tool");
    assert.ok(syntheticIds.has(event.item.id));
  }

  assert.equal(typeof event.round, "number");
  assert.equal(Number.isSafeInteger(event.round) && event.round >= 1, true);
  assert.equal(typeof event.time, "string");
  assert.equal(new Date(event.time).toISOString(), event.time);
}

function summarize(events) {
  return events.map((event) => [
    event.type,
    event.item?.kind ?? null,
    event.item?.id ?? null,
    event.cause ?? null,
    event.round,
  ]);
}

test("reopening between load and first completed round never manufactures round-end, loses load, or repeats first use", async (t) => {
  const root = await createTempRoot(t);
  const files = createTempEventFiles();
  const now = createClock();
  const sessionId = "synthetic-abandoned-session";
  const path = sessionFilePath(root, sessionId);

  const reopen = () => openSessionEvents({ root, sessionId, files, now });

  // Open session and record a user load, then end before first use.
  const initial = await reopen();
  const loadEvent = await initial.record({
    type: "load",
    item: syntheticSkill,
    cause: "user",
  });
  assert.equal(loadEvent?.round, 1);
  assert.equal(loadEvent?.cause, "user");

  // Reopen before first use: load is preserved and no round-end exists.
  const beforeFirstUse = await reopen();
  assert.deepEqual(summarize(beforeFirstUse.list()), [
    ["load", "skill", "synthetic-skill-a", "user", 1],
  ]);
  const persistedBeforeUse = await readPersistedEvents(path);
  assert.deepEqual(persistedBeforeUse.events, beforeFirstUse.list());
  for (const event of persistedBeforeUse.events) assertEventFactsOnly(event);
  assert.equal(
    persistedBeforeUse.events.some((event) => event.type === "round-end"),
    false,
  );

  // Record first use in round 1.
  const useEvent = await beforeFirstUse.record({
    type: "use",
    item: syntheticSkill,
  });
  assert.equal(useEvent?.type, "use");
  assert.equal(useEvent?.round, 1);

  // Reopen after first use: no round-end manufactured, load preserved, duplicate use suppressed.
  const afterFirstUse = await reopen();
  assert.deepEqual(summarize(afterFirstUse.list()), [
    ["load", "skill", "synthetic-skill-a", "user", 1],
    ["use", "skill", "synthetic-skill-a", null, 1],
  ]);
  const persistedAfterUse = await readPersistedEvents(path);
  assert.equal(
    await afterFirstUse.record({ type: "use", item: syntheticSkill }),
    null,
  );
  assert.equal((await readPersistedEvents(path)).raw, persistedAfterUse.raw);
  assert.equal(
    persistedAfterUse.events.some((event) => event.type === "round-end"),
    false,
  );

  // Reopen immediately before recording a real round-end: still round 1, no duplicate use.
  const beforeRoundEnd = await reopen();
  assert.deepEqual(summarize(beforeRoundEnd.list()), [
    ["load", "skill", "synthetic-skill-a", "user", 1],
    ["use", "skill", "synthetic-skill-a", null, 1],
  ]);
  assert.equal(
    await beforeRoundEnd.record({ type: "use", item: syntheticSkill }),
    null,
  );
  assert.equal((await readPersistedEvents(path)).raw, persistedAfterUse.raw);

  // Now record the real round-end and reopen to confirm persistence and lifetime suppression.
  const roundEndEvent = await beforeRoundEnd.record({ type: "round-end" });
  assert.deepEqual(
    [roundEndEvent?.type, roundEndEvent?.round],
    ["round-end", 1],
  );

  const afterRoundEnd = await reopen();
  assert.deepEqual(summarize(afterRoundEnd.list()), [
    ["load", "skill", "synthetic-skill-a", "user", 1],
    ["use", "skill", "synthetic-skill-a", null, 1],
    ["round-end", null, null, null, 1],
  ]);
  assert.equal(
    await afterRoundEnd.record({ type: "use", item: syntheticSkill }),
    null,
  );

  const finalPersisted = await readPersistedEvents(path);
  assert.deepEqual(finalPersisted.events, afterRoundEnd.list());
  assert.equal(
    finalPersisted.events.filter((event) => event.type === "round-end").length,
    1,
  );
  assert.equal(
    finalPersisted.events.filter((event) => event.type === "use").length,
    1,
  );
  for (const event of finalPersisted.events) assertEventFactsOnly(event);
  assert.equal(finalPersisted.raw.includes(sessionId), false);
});

test("second session completes a round and an automatic reload independently with event facts only", async (t) => {
  const root = await createTempRoot(t);
  const files = createTempEventFiles();
  const now = createClock();
  const firstSessionId = "synthetic-first-abandoned";
  const secondSessionId = "synthetic-second-completed";
  const firstPath = sessionFilePath(root, firstSessionId);
  const secondPath = sessionFilePath(root, secondSessionId);

  // First session stays abandoned after load without any round-end.
  const first = await openSessionEvents({
    root,
    sessionId: firstSessionId,
    files,
    now,
  });
  await first.record({ type: "load", item: syntheticSkill, cause: "user" });

  // Second session loads, uses, finishes round 1, then unloads and performs an automatic reload.
  const secondInitial = await openSessionEvents({
    root,
    sessionId: secondSessionId,
    files,
    now,
  });
  await secondInitial.record({
    type: "load",
    item: syntheticTool,
    cause: "user",
  });
  await secondInitial.record({ type: "use", item: syntheticTool });
  await secondInitial.record({ type: "round-end" });

  const secondReopened = await openSessionEvents({
    root,
    sessionId: secondSessionId,
    files,
    now,
  });
  await secondReopened.record({ type: "unload", item: syntheticTool });
  const autoReload = await secondReopened.record({
    type: "load",
    item: syntheticTool,
    cause: "automatic",
  });
  assert.equal(autoReload?.round, 2);
  assert.equal(autoReload?.cause, "automatic");
  assert.equal(
    await secondReopened.record({ type: "use", item: syntheticTool }),
    null,
  );
  await secondReopened.record({ type: "round-end" });

  // Conversation-like extra fields are refused without persisting or echoing them.
  const marker = "synthetic-omitted-field";
  await assert.rejects(
    secondReopened.record({ type: "round-end", content: marker }),
    (error) => {
      assert.equal(String(error).includes(marker), false);
      return true;
    },
  );

  // Reopen both sessions to verify isolation and persisted event facts.
  const firstReopened = await openSessionEvents({
    root,
    sessionId: firstSessionId,
    files,
    now,
  });
  const secondFinal = await openSessionEvents({
    root,
    sessionId: secondSessionId,
    files,
    now,
  });

  assert.deepEqual(
    await readdir(root).then((names) => names.sort()),
    [
      `${createHash("sha256").update(firstSessionId).digest("hex")}.jsonl`,
      `${createHash("sha256").update(secondSessionId).digest("hex")}.jsonl`,
    ].sort(),
  );

  assert.deepEqual(summarize(firstReopened.list()), [
    ["load", "skill", "synthetic-skill-a", "user", 1],
  ]);
  assert.deepEqual(summarize(secondFinal.list()), [
    ["load", "tool", "synthetic-tool-b", "user", 1],
    ["use", "tool", "synthetic-tool-b", null, 1],
    ["round-end", null, null, null, 1],
    ["unload", "tool", "synthetic-tool-b", null, 2],
    ["load", "tool", "synthetic-tool-b", "automatic", 2],
    ["round-end", null, null, null, 2],
  ]);

  for (const [sessionId, path, handle] of [
    [firstSessionId, firstPath, firstReopened],
    [secondSessionId, secondPath, secondFinal],
  ]) {
    const persisted = await readPersistedEvents(path);
    assert.deepEqual(persisted.events, handle.list());
    for (const event of persisted.events) assertEventFactsOnly(event);
    assert.equal(persisted.raw.includes(sessionId), false);
    assert.equal(persisted.raw.includes(marker), false);
  }
});
