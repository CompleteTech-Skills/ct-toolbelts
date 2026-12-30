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

const SHARED_ID = "shared-analyzer";
const skillItem = Object.freeze({ kind: "skill", id: SHARED_ID });
const toolItem = Object.freeze({ kind: "tool", id: SHARED_ID });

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

async function removeTempRoot(root) {
  for (let attempt = 0; ; attempt++) {
    try {
      await rm(root, { recursive: true, force: true });
      return;
    } catch (error) {
      if (error?.code !== "ENOTEMPTY" || attempt === 4) throw error;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
}

async function createTempRoot(t) {
  const raw = await mkdtemp(join(tmpdir(), "session-first-use-"));
  const root = await realpath(raw);
  t.after(async () => {
    await removeTempRoot(root);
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
  const lines = raw.split(/\r?\n/).filter((line) => line.length > 0);
  return {
    raw,
    events: lines.map((line) => JSON.parse(line)),
  };
}

function assertSyntheticEventShape(event) {
  const keys = Object.keys(event).sort();
  if (event.type === "round-end") {
    assert.deepEqual(keys, ["round", "time", "type"]);
    return;
  }
  if (event.type === "load") {
    assert.deepEqual(keys, ["cause", "item", "round", "time", "type"]);
    assert.ok(event.cause === "user" || event.cause === "automatic");
  } else if (event.type === "unload" || event.type === "use") {
    assert.deepEqual(keys, ["item", "round", "time", "type"]);
  } else {
    assert.fail(`Unexpected event type: ${event.type}`);
  }
  assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
  assert.ok(event.item.kind === "skill" || event.item.kind === "tool");
  assert.equal(event.item.id, SHARED_ID);
  assert.equal(typeof event.round, "number");
  assert.equal(Number.isSafeInteger(event.round) && event.round >= 1, true);
  assert.equal(typeof event.time, "string");
  assert.equal(new Date(event.time).toISOString(), event.time);
}

test("traces first use across repeated manual/automatic loads, round ends, unloads, reloads, and reopens", async (t) => {
  const root = await createTempRoot(t);
  const files = createTempEventFiles();
  const now = createClock();
  const sessionId = "synthetic-session-one";
  const path = sessionFilePath(root, sessionId);
  const expected = [];

  async function recordAndExpect(handle, input, expectedReturn) {
    const returned = await handle.record(input);
    if (expectedReturn === null) {
      assert.equal(returned, null);
    } else {
      assert.ok(returned !== null);
      assert.equal(returned.type, expectedReturn.type);
      assert.equal(returned.round, expectedReturn.round);
      if ("cause" in expectedReturn) {
        assert.equal(returned.cause, expectedReturn.cause);
      }
      if ("item" in expectedReturn) {
        assert.deepEqual(returned.item, expectedReturn.item);
      }
      assertSyntheticEventShape(returned);
      expected.push(returned);
    }
    assert.deepEqual(handle.list(), expected);
    const persisted = await readPersistedEvents(path);
    assert.deepEqual(persisted.events, expected);
    return returned;
  }

  let handle = await openSessionEvents({ root, sessionId, files, now });

  // Round 1: manual load of skill, first use succeeds, duplicate use suppressed.
  await recordAndExpect(
    handle,
    { type: "load", item: skillItem, cause: "user" },
    { type: "load", item: skillItem, cause: "user", round: 1 },
  );
  await recordAndExpect(
    handle,
    { type: "use", item: skillItem },
    { type: "use", item: skillItem, round: 1 },
  );
  await recordAndExpect(handle, { type: "use", item: skillItem }, null);

  // Tool with the same id is still unloaded, so using it is refused without side effects.
  await assert.rejects(
    handle.record({ type: "use", item: toolItem }),
    /not loaded/i,
  );
  assert.deepEqual(handle.list(), expected);
  assert.deepEqual((await readPersistedEvents(path)).events, expected);

  // Round 1 ends.
  await recordAndExpect(
    handle,
    { type: "round-end" },
    { type: "round-end", round: 1 },
  );

  // Reopen before round 2: skill duplicate use stays suppressed across round-end and reopen.
  handle = await openSessionEvents({ root, sessionId, files, now });
  assert.deepEqual(handle.list(), expected);
  await recordAndExpect(handle, { type: "use", item: skillItem }, null);

  // Round 2: automatic load of tool sharing the same id; first use is recorded independently.
  await recordAndExpect(
    handle,
    { type: "load", item: toolItem, cause: "automatic" },
    { type: "load", item: toolItem, cause: "automatic", round: 2 },
  );
  await recordAndExpect(
    handle,
    { type: "use", item: toolItem },
    { type: "use", item: toolItem, round: 2 },
  );
  await recordAndExpect(handle, { type: "use", item: toolItem }, null);

  // Unload skill; tool remains loaded, and using skill while unloaded throws without side effects.
  await recordAndExpect(
    handle,
    { type: "unload", item: skillItem },
    { type: "unload", item: skillItem, round: 2 },
  );
  await assert.rejects(
    handle.record({ type: "use", item: skillItem }),
    /not loaded/i,
  );
  assert.deepEqual(handle.list(), expected);
  assert.deepEqual((await readPersistedEvents(path)).events, expected);

  // Reopen before automatic reload of skill; skill duplicate use stays suppressed after reload.
  handle = await openSessionEvents({ root, sessionId, files, now });
  assert.deepEqual(handle.list(), expected);
  await recordAndExpect(
    handle,
    { type: "load", item: skillItem, cause: "automatic" },
    { type: "load", item: skillItem, cause: "automatic", round: 2 },
  );
  await recordAndExpect(handle, { type: "use", item: skillItem }, null);

  // Round 2 ends, then unload and manual reload of both items in round 3.
  await recordAndExpect(
    handle,
    { type: "round-end" },
    { type: "round-end", round: 2 },
  );
  await recordAndExpect(
    handle,
    { type: "unload", item: toolItem },
    { type: "unload", item: toolItem, round: 3 },
  );
  await recordAndExpect(
    handle,
    { type: "unload", item: skillItem },
    { type: "unload", item: skillItem, round: 3 },
  );

  // Reopen before round 3 manual reloads.
  handle = await openSessionEvents({ root, sessionId, files, now });
  assert.deepEqual(handle.list(), expected);
  await recordAndExpect(
    handle,
    { type: "load", item: skillItem, cause: "user" },
    { type: "load", item: skillItem, cause: "user", round: 3 },
  );
  await recordAndExpect(
    handle,
    { type: "load", item: toolItem, cause: "user" },
    { type: "load", item: toolItem, cause: "user", round: 3 },
  );

  // Both duplicate uses remain suppressed for the entire session lifetime.
  await recordAndExpect(handle, { type: "use", item: skillItem }, null);
  await recordAndExpect(handle, { type: "use", item: toolItem }, null);

  // End round 3 and confirm repeated automatic reload in round 4 still suppresses use.
  await recordAndExpect(
    handle,
    { type: "round-end" },
    { type: "round-end", round: 3 },
  );
  await recordAndExpect(
    handle,
    { type: "load", item: skillItem, cause: "automatic" },
    { type: "load", item: skillItem, cause: "automatic", round: 4 },
  );
  await recordAndExpect(handle, { type: "use", item: skillItem }, null);

  // Final persisted history matches expected sequence and counts.
  const finalReopened = await openSessionEvents({
    root,
    sessionId,
    files,
    now,
  });
  assert.deepEqual(finalReopened.list(), expected);
  const { raw, events: persisted } = await readPersistedEvents(path);
  assert.deepEqual(persisted, expected);
  for (const event of persisted) assertSyntheticEventShape(event);

  assert.equal(
    persisted.filter((e) => e.type === "use").length,
    2,
    "exactly one first use per item kind across the whole session",
  );
  assert.deepEqual(
    persisted
      .filter((e) => e.type === "use")
      .map((e) => ({ kind: e.item.kind, id: e.item.id, round: e.round })),
    [
      { kind: "skill", id: SHARED_ID, round: 1 },
      { kind: "tool", id: SHARED_ID, round: 2 },
    ],
  );
  assert.deepEqual(
    persisted
      .filter((e) => e.type === "load")
      .map((e) => ({
        kind: e.item.kind,
        cause: e.cause,
        round: e.round,
      })),
    [
      { kind: "skill", cause: "user", round: 1 },
      { kind: "tool", cause: "automatic", round: 2 },
      { kind: "skill", cause: "automatic", round: 2 },
      { kind: "skill", cause: "user", round: 3 },
      { kind: "tool", cause: "user", round: 3 },
      { kind: "skill", cause: "automatic", round: 4 },
    ],
  );
  assert.equal(raw.includes(sessionId), false);
});

test("second session with the same items records independent first uses and keeps no conversation or item text", async (t) => {
  const root = await createTempRoot(t);
  const files = createTempEventFiles();
  const now = createClock();
  const firstSessionId = "synthetic-session-alpha";
  const secondSessionId = "synthetic-session-beta";

  const first = await openSessionEvents({
    root,
    sessionId: firstSessionId,
    files,
    now,
  });
  await first.record({ type: "load", item: skillItem, cause: "user" });
  await first.record({ type: "use", item: skillItem });
  await first.record({ type: "load", item: toolItem, cause: "automatic" });
  await first.record({ type: "use", item: toolItem });
  await first.record({ type: "round-end" });

  // Second session starts at round 1 and records its own first use for both item kinds.
  const second = await openSessionEvents({
    root,
    sessionId: secondSessionId,
    files,
    now,
  });
  const secondSkillLoad = await second.record({
    type: "load",
    item: skillItem,
    cause: "automatic",
  });
  const secondSkillUse = await second.record({ type: "use", item: skillItem });
  const secondSkillDup = await second.record({ type: "use", item: skillItem });
  const secondToolLoad = await second.record({
    type: "load",
    item: toolItem,
    cause: "user",
  });
  const secondToolUse = await second.record({ type: "use", item: toolItem });
  const secondToolDup = await second.record({ type: "use", item: toolItem });

  assert.equal(secondSkillLoad?.round, 1);
  assert.equal(secondSkillLoad?.cause, "automatic");
  assert.equal(secondSkillUse?.round, 1);
  assert.equal(secondSkillDup, null);
  assert.equal(secondToolLoad?.round, 1);
  assert.equal(secondToolLoad?.cause, "user");
  assert.equal(secondToolUse?.round, 1);
  assert.equal(secondToolDup, null);

  // Conversation or item text fields are refused without echoing or persisting them.
  const secretText = "synthetic-conversation-text-marker";
  const itemText = "synthetic-item-body-marker";
  for (const rejected of [
    { type: "use", item: skillItem, text: secretText },
    { type: "load", item: skillItem, cause: "user", prompt: secretText },
    {
      type: "load",
      item: { kind: "skill", id: SHARED_ID, body: itemText },
      cause: "user",
    },
    { type: "round-end", message: secretText },
  ]) {
    await assert.rejects(second.record(rejected), (error) => {
      assert.equal(String(error).includes(secretText), false);
      assert.equal(String(error).includes(itemText), false);
      return true;
    });
  }

  const storedFiles = await readdir(root);
  assert.equal(storedFiles.length, 2);
  for (const [sessionId, handle] of [
    [firstSessionId, first],
    [secondSessionId, second],
  ]) {
    const path = sessionFilePath(root, sessionId);
    const { raw, events } = await readPersistedEvents(path);
    assert.deepEqual(events, handle.list());
    for (const event of events) assertSyntheticEventShape(event);
    assert.equal(raw.includes(secretText), false);
    assert.equal(raw.includes(itemText), false);
    assert.equal(raw.includes(sessionId), false);
  }
});
