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
import { subscribeRoundEvents } from "../packages/adapters/src/round-event-subscription.ts";
import { createCommandEventRecorder } from "../packages/server/src/command-event-records.ts";

function createDeferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function createRoundSource() {
  const listeners = new Set();
  const captured = [];
  let unsubscribes = 0;
  return {
    adapter: {
      rounds: {
        supported: true,
        use(onEnd) {
          captured.push(onEnd);
          listeners.add(onEnd);
          return () => {
            unsubscribes += 1;
            listeners.delete(onEnd);
          };
        },
      },
    },
    emit(event) {
      for (const listener of [...listeners]) {
        listener(event);
      }
    },
    emitToCaptured(index, event) {
      const listener = captured[index];
      assert.equal(typeof listener, "function");
      listener(event);
    },
    listenerCount() {
      return listeners.size;
    },
    unsubscribeCount() {
      return unsubscribes;
    },
  };
}

function createTempEventFiles({ onAppend } = {}) {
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
      if (onAppend) await onAppend(path, text);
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
  const raw = await mkdtemp(join(tmpdir(), "event-round-reconnect-"));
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

async function readJsonLines(path) {
  const text = await readFile(path, "utf8");
  return text
    .split(/\r?\n/)
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line));
}

function assertDocumentedFieldsOnly(event) {
  assert.ok(event && typeof event === "object" && !Array.isArray(event));
  assert.equal(typeof event.time, "string");
  assert.equal(new Date(event.time).toISOString(), event.time);
  assert.equal(Number.isSafeInteger(event.round), true);
  assert.equal(event.round >= 1, true);

  if (event.type === "round-end") {
    assert.deepEqual(Object.keys(event).sort(), ["round", "time", "type"]);
    return;
  }
  if (event.type === "load") {
    assert.deepEqual(Object.keys(event).sort(), [
      "cause",
      "item",
      "round",
      "time",
      "type",
    ]);
    assert.ok(event.cause === "user" || event.cause === "automatic");
  } else {
    assert.ok(event.type === "use" || event.type === "unload");
    assert.deepEqual(Object.keys(event).sort(), [
      "item",
      "round",
      "time",
      "type",
    ]);
  }
  assert.ok(
    event.item && typeof event.item === "object" && !Array.isArray(event.item),
  );
  assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
  assert.ok(
    event.item.kind === "skill" ||
      event.item.kind === "tool" ||
      event.item.kind === "belt",
  );
  assert.equal(typeof event.item.id, "string");
  assert.equal(event.item.id.length > 0, true);
}

function summarize(events) {
  return events.map((event) => {
    if (event.type === "round-end") {
      return { type: event.type, round: event.round };
    }
    if (event.type === "load") {
      return {
        type: event.type,
        round: event.round,
        cause: event.cause,
        item: event.item,
      };
    }
    return { type: event.type, round: event.round, item: event.item };
  });
}

test("detaches and reattaches round subscriptions across reopen without losing first-use history", async (t) => {
  const root = await createTempRoot(t);
  const sessionId = "session-round-reconnect";
  const logPath = sessionFilePath(root, sessionId);
  const now = createClock();
  const source = createRoundSource();

  const roundWrites = new Map([
    [1, createDeferred()],
    [2, createDeferred()],
    [3, createDeferred()],
  ]);
  const files = createTempEventFiles({
    onAppend(path, text) {
      if (path !== logPath) return;
      const entry = JSON.parse(text.trim());
      if (entry.type === "round-end") {
        roundWrites.get(entry.round)?.resolve();
      }
    },
  });

  const sentinels = [
    "SECRET_PROMPT_RECONNECT",
    "SECRET_REPLY_RECONNECT",
    "SECRET_TOOL_OUTPUT_RECONNECT",
    "SECRET_TOOL_ARGS_RECONNECT",
    "SECRET_SKILL_TEXT_RECONNECT",
    sessionId,
  ];
  const localErrors = [];

  // Phase 1: attached during round 1 -> round 2.
  const events1 = await openSessionEvents({ root, sessionId, files, now });
  const recorder1 = createCommandEventRecorder(events1);
  const sub1 = subscribeRoundEvents({
    adapter: source.adapter,
    sessionId,
    events: events1,
    onError(error) {
      localErrors.push(error);
    },
  });
  assert.equal(sub1.subscribed, true);
  assert.equal(source.listenerCount(), 1);

  const loadNotes = await recorder1.recordOutcome({
    command: "load",
    status: "loaded",
    name: "notes",
    cause: "user",
    items: [{ kind: "skill", name: "notes" }],
    conversation: "SECRET_PROMPT_RECONNECT",
    instructions: "SECRET_SKILL_TEXT_RECONNECT",
  });
  const loadSnapshot = await recorder1.recordOutcome({
    command: "load",
    status: "loaded",
    name: "browser/snapshot",
    cause: "automatic",
    items: [{ kind: "tool", server: "browser", name: "snapshot" }],
    args: "SECRET_TOOL_ARGS_RECONNECT",
  });
  assert.equal(loadNotes.length, 1);
  assert.equal(loadNotes[0].round, 1);
  assert.equal(loadNotes[0].cause, "user");
  assert.equal(loadSnapshot.length, 1);
  assert.equal(loadSnapshot[0].round, 1);
  assert.equal(loadSnapshot[0].cause, "automatic");

  const firstNotesUse = await recorder1.recordOutcome({
    command: "read_skill",
    status: "ok",
    name: "notes",
    instructions: "SECRET_SKILL_TEXT_RECONNECT",
  });
  assert.equal(firstNotesUse.length, 1);
  assert.equal(firstNotesUse[0].round, 1);

  source.emit({
    sessionId,
    prompt: "SECRET_PROMPT_RECONNECT",
    response: "SECRET_REPLY_RECONNECT",
  });
  await roundWrites.get(1).promise;

  const firstSnapshotUse = await recorder1.recordOutcome({
    command: "run_tool",
    status: "ok",
    server: "browser",
    name: "snapshot",
    output: "SECRET_TOOL_OUTPUT_RECONNECT",
  });
  assert.equal(firstSnapshotUse.length, 1);
  assert.equal(firstSnapshotUse[0].round, 2);

  // Unrelated session round-end must be ignored while attached.
  source.emit({ sessionId: "other-session" });
  await new Promise((resolve) => setImmediate(resolve));

  // Phase 2: detach while command recorder keeps recording in round 2.
  const dispose1 = sub1.dispose();
  assert.strictEqual(sub1.dispose(), dispose1);
  await dispose1;
  assert.equal(source.listenerCount(), 0);
  assert.equal(source.unsubscribeCount(), 1);

  // No synthetic round for disconnected period, even if a stale listener is called.
  source.emit({ sessionId, response: "SECRET_REPLY_RECONNECT" });
  source.emitToCaptured(0, { sessionId, response: "SECRET_REPLY_RECONNECT" });
  await new Promise((resolve) => setImmediate(resolve));

  const dupNotesUseWhileDetached = await recorder1.recordOutcome({
    command: "read_skill",
    status: "ok",
    name: "notes",
  });
  assert.deepEqual(dupNotesUseWhileDetached, []);

  const loadChecklist = await recorder1.recordOutcome({
    command: "load",
    status: "loaded",
    name: "checklist",
    cause: "user",
    items: [{ kind: "skill", name: "checklist" }],
  });
  const firstChecklistUse = await recorder1.recordOutcome({
    command: "read_skill",
    status: "ok",
    name: "checklist",
  });
  const unloadChecklist = await recorder1.recordOutcome({
    command: "unload",
    status: "unloaded",
    removed: [{ kind: "skill", name: "checklist" }],
  });
  assert.equal(loadChecklist[0].round, 2);
  assert.equal(loadChecklist[0].cause, "user");
  assert.equal(firstChecklistUse[0].round, 2);
  assert.equal(unloadChecklist[0].round, 2);

  // Phase 3: reopen log before resubscribing, then automatic reload + user load.
  const events2 = await openSessionEvents({ root, sessionId, files, now });
  const recorder2 = createCommandEventRecorder(events2);
  const sub2 = subscribeRoundEvents({
    adapter: source.adapter,
    sessionId,
    events: events2,
    onError(error) {
      localErrors.push(error);
    },
  });
  assert.equal(sub2.subscribed, true);
  assert.equal(source.listenerCount(), 1);

  const autoReloadSnapshot = await recorder2.recordOutcome({
    command: "load",
    status: "loaded",
    name: "browser/snapshot",
    cause: "automatic",
    items: [{ kind: "tool", server: "browser", name: "snapshot" }],
    args: "SECRET_TOOL_ARGS_RECONNECT",
  });
  const userLoadSummary = await recorder2.recordOutcome({
    command: "load",
    status: "loaded",
    name: "summary",
    cause: "user",
    items: [{ kind: "skill", name: "summary" }],
    conversation: "SECRET_PROMPT_RECONNECT",
  });
  assert.equal(autoReloadSnapshot.length, 1);
  assert.equal(autoReloadSnapshot[0].round, 2);
  assert.equal(autoReloadSnapshot[0].cause, "automatic");
  assert.equal(userLoadSummary.length, 1);
  assert.equal(userLoadSummary[0].round, 2);
  assert.equal(userLoadSummary[0].cause, "user");

  // Still-loaded items must not emit duplicate first-use events after reopen and reload.
  assert.deepEqual(
    await recorder2.recordOutcome({
      command: "read_skill",
      status: "ok",
      name: "notes",
    }),
    [],
  );
  assert.deepEqual(
    await recorder2.recordOutcome({
      command: "run_tool",
      status: "ok",
      server: "browser",
      name: "snapshot",
    }),
    [],
  );

  source.emit({ sessionId, output: "SECRET_TOOL_OUTPUT_RECONNECT" });
  await roundWrites.get(2).promise;

  // Phase 4: attached during round 3.
  const firstSummaryUse = await recorder2.recordOutcome({
    command: "read_skill",
    status: "ok",
    name: "summary",
  });
  assert.equal(firstSummaryUse.length, 1);
  assert.equal(firstSummaryUse[0].round, 3);

  const unloadRemaining = await recorder2.recordOutcome({
    command: "unload",
    status: "unloaded",
    removed: [
      { kind: "skill", name: "notes" },
      { kind: "tool", server: "browser", name: "snapshot" },
    ],
  });
  assert.equal(unloadRemaining.length, 2);
  assert.equal(unloadRemaining[0].round, 3);
  assert.equal(unloadRemaining[1].round, 3);

  const reloadNotesUser = await recorder2.recordOutcome({
    command: "load",
    status: "loaded",
    name: "notes",
    cause: "user",
    items: [{ kind: "skill", name: "notes" }],
  });
  assert.equal(reloadNotesUser.length, 1);
  assert.equal(reloadNotesUser[0].round, 3);
  assert.equal(reloadNotesUser[0].cause, "user");

  // First-use history survives unload and reload across reconnects.
  assert.deepEqual(
    await recorder2.recordOutcome({
      command: "read_skill",
      status: "ok",
      name: "notes",
    }),
    [],
  );

  source.emit({ sessionId });
  await roundWrites.get(3).promise;

  // Final detach and late emission check.
  const dispose2 = sub2.dispose();
  assert.strictEqual(sub2.dispose(), dispose2);
  await dispose2;
  assert.equal(source.listenerCount(), 0);
  assert.equal(source.unsubscribeCount(), 2);

  source.emit({ sessionId });
  source.emitToCaptured(1, { sessionId });
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(localErrors, []);

  const rawText = await readFile(logPath, "utf8");
  for (const sentinel of sentinels) {
    assert.equal(rawText.includes(sentinel), false);
  }

  const persisted = await readJsonLines(logPath);
  for (const event of persisted) {
    assertDocumentedFieldsOnly(event);
  }

  const roundEnds = persisted.filter((event) => event.type === "round-end");
  assert.deepEqual(
    roundEnds.map((event) => event.round),
    [1, 2, 3],
  );

  const useKeys = persisted
    .filter((event) => event.type === "use")
    .map((event) => `${event.item.kind}\0${event.item.id}`);
  assert.equal(new Set(useKeys).size, useKeys.length);

  assert.deepEqual(summarize(persisted), [
    {
      type: "load",
      round: 1,
      cause: "user",
      item: { kind: "skill", id: "skill:notes" },
    },
    {
      type: "load",
      round: 1,
      cause: "automatic",
      item: { kind: "tool", id: "tool:browser/snapshot" },
    },
    {
      type: "use",
      round: 1,
      item: { kind: "skill", id: "skill:notes" },
    },
    { type: "round-end", round: 1 },
    {
      type: "use",
      round: 2,
      item: { kind: "tool", id: "tool:browser/snapshot" },
    },
    {
      type: "load",
      round: 2,
      cause: "user",
      item: { kind: "skill", id: "skill:checklist" },
    },
    {
      type: "use",
      round: 2,
      item: { kind: "skill", id: "skill:checklist" },
    },
    {
      type: "unload",
      round: 2,
      item: { kind: "skill", id: "skill:checklist" },
    },
    {
      type: "load",
      round: 2,
      cause: "automatic",
      item: { kind: "tool", id: "tool:browser/snapshot" },
    },
    {
      type: "load",
      round: 2,
      cause: "user",
      item: { kind: "skill", id: "skill:summary" },
    },
    { type: "round-end", round: 2 },
    {
      type: "use",
      round: 3,
      item: { kind: "skill", id: "skill:summary" },
    },
    {
      type: "unload",
      round: 3,
      item: { kind: "skill", id: "skill:notes" },
    },
    {
      type: "unload",
      round: 3,
      item: { kind: "tool", id: "tool:browser/snapshot" },
    },
    {
      type: "load",
      round: 3,
      cause: "user",
      item: { kind: "skill", id: "skill:notes" },
    },
    { type: "round-end", round: 3 },
  ]);
  assert.deepEqual(summarize(events2.list()), summarize(persisted));
});

test("alternates multiple detached and attached periods without creating synthetic rounds", async (t) => {
  const root = await createTempRoot(t);
  const sessionId = "session-multi-reconnect";
  const logPath = sessionFilePath(root, sessionId);
  const now = createClock();
  const source = createRoundSource();

  const roundWrites = new Map([
    [1, createDeferred()],
    [2, createDeferred()],
  ]);
  const files = createTempEventFiles({
    onAppend(path, text) {
      if (path !== logPath) return;
      const entry = JSON.parse(text.trim());
      if (entry.type === "round-end") {
        roundWrites.get(entry.round)?.resolve();
      }
    },
  });

  // Start detached with no active subscription while recording an initial load and use.
  const events1 = await openSessionEvents({ root, sessionId, files, now });
  const recorder1 = createCommandEventRecorder(events1);
  source.emit({ sessionId });
  await recorder1.recordOutcome({
    command: "load",
    status: "loaded",
    name: "alpha",
    cause: "user",
    items: [{ kind: "skill", name: "alpha" }],
  });
  await recorder1.recordOutcome({
    command: "read_skill",
    status: "ok",
    name: "alpha",
  });

  // First attach: close round 1, then detach.
  const sub1 = subscribeRoundEvents({
    adapter: source.adapter,
    sessionId,
    events: events1,
  });
  assert.equal(sub1.subscribed, true);
  assert.equal(source.listenerCount(), 1);
  source.emit({ sessionId });
  await roundWrites.get(1).promise;
  await sub1.dispose();
  assert.equal(source.listenerCount(), 0);

  // Detached period between active rounds: emit rounds that must not be recorded.
  source.emit({ sessionId });
  source.emit({ sessionId });
  await new Promise((resolve) => setImmediate(resolve));

  // Reopen before resubscribing, deliver one automatic reload followed by a user load.
  const events2 = await openSessionEvents({ root, sessionId, files, now });
  const recorder2 = createCommandEventRecorder(events2);
  const sub2 = subscribeRoundEvents({
    adapter: source.adapter,
    sessionId,
    events: events2,
  });
  assert.equal(sub2.subscribed, true);
  assert.equal(source.listenerCount(), 1);

  await recorder2.recordOutcome({
    command: "load",
    status: "loaded",
    name: "alpha",
    cause: "automatic",
    items: [{ kind: "skill", name: "alpha" }],
  });
  await recorder2.recordOutcome({
    command: "load",
    status: "loaded",
    name: "beta",
    cause: "user",
    items: [{ kind: "skill", name: "beta" }],
  });
  // First use for already-used alpha is suppressed.
  assert.deepEqual(
    await recorder2.recordOutcome({
      command: "read_skill",
      status: "ok",
      name: "alpha",
    }),
    [],
  );

  source.emit({ sessionId });
  await roundWrites.get(2).promise;
  await sub2.dispose();
  assert.equal(source.listenerCount(), 0);
  assert.equal(source.unsubscribeCount(), 2);

  const persisted = await readJsonLines(logPath);
  for (const event of persisted) {
    assertDocumentedFieldsOnly(event);
  }
  assert.deepEqual(
    persisted
      .filter((event) => event.type === "round-end")
      .map((event) => event.round),
    [1, 2],
  );
  assert.deepEqual(summarize(persisted), [
    {
      type: "load",
      round: 1,
      cause: "user",
      item: { kind: "skill", id: "skill:alpha" },
    },
    {
      type: "use",
      round: 1,
      item: { kind: "skill", id: "skill:alpha" },
    },
    { type: "round-end", round: 1 },
    {
      type: "load",
      round: 2,
      cause: "automatic",
      item: { kind: "skill", id: "skill:alpha" },
    },
    {
      type: "load",
      round: 2,
      cause: "user",
      item: { kind: "skill", id: "skill:beta" },
    },
    { type: "round-end", round: 2 },
  ]);
});
