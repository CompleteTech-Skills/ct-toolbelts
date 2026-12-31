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
import { addedItems } from "../packages/core/src/save-question-timing.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const BELT_ITEM = Object.freeze({ kind: "belt", id: "starter-belt" });
const BELT_SKILL = Object.freeze({ kind: "skill", id: "belt-skill" });
const MANUAL_SKILL = Object.freeze({ kind: "skill", id: "manual-skill" });
const MANUAL_TOOL = Object.freeze({ kind: "tool", id: "manual-tool" });

const BELT_ITEMS = Object.freeze([BELT_SKILL]);
const SESSION_ID = "synthetic-round-restart-cuts";

const TRACE = Object.freeze([
  Object.freeze({ type: "load", item: BELT_ITEM, cause: "automatic" }),
  Object.freeze({ type: "load", item: BELT_SKILL, cause: "automatic" }),
  Object.freeze({ type: "load", item: MANUAL_SKILL, cause: "user" }),
  Object.freeze({ type: "use", item: MANUAL_SKILL }),
  Object.freeze({ type: "use", item: MANUAL_SKILL }),
  Object.freeze({ type: "round-end" }),
  Object.freeze({ type: "round-end" }),
  Object.freeze({ type: "load", item: MANUAL_TOOL, cause: "user" }),
  Object.freeze({ type: "use", item: MANUAL_TOOL }),
  Object.freeze({ type: "unload", item: MANUAL_SKILL }),
  Object.freeze({ type: "round-end" }),
  Object.freeze({ type: "load", item: MANUAL_SKILL, cause: "automatic" }),
  Object.freeze({ type: "use", item: MANUAL_SKILL }),
  Object.freeze({ type: "unload", item: MANUAL_SKILL }),
  Object.freeze({ type: "load", item: MANUAL_SKILL, cause: "user" }),
  Object.freeze({ type: "use", item: MANUAL_SKILL }),
  Object.freeze({ type: "round-end" }),
]);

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

function createClock() {
  let tick = 0;
  return () => new Date(Date.UTC(2026, 11, 30, 12, 0, tick++));
}

function sessionFilePath(root, sessionId) {
  return join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
}

async function readPersisted(path) {
  const raw = await readFile(path, "utf8");
  const normalized = raw.replace(/\r\n/g, "\n");
  const events = normalized
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line));
  return { raw, normalized, events };
}

function assertEventShape(event) {
  const keys = Object.keys(event).sort();
  if (event.type === "round-end") {
    assert.deepEqual(keys, ["round", "time", "type"]);
  } else if (event.type === "load") {
    assert.deepEqual(keys, ["cause", "item", "round", "time", "type"]);
    assert.ok(event.cause === "user" || event.cause === "automatic");
    assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
  } else if (event.type === "unload" || event.type === "use") {
    assert.deepEqual(keys, ["item", "round", "time", "type"]);
    assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
  } else {
    assert.fail(`Unexpected event type: ${String(event.type)}`);
  }
  assert.equal(Number.isSafeInteger(event.round) && event.round >= 1, true);
  assert.equal(new Date(event.time).toISOString(), event.time);
}

function eventSummary(events) {
  return events.map((event) => ({
    type: event.type,
    item: event.item ?? null,
    cause: event.cause ?? null,
    round: event.round,
    time: event.time,
  }));
}

async function removeTempDir(dir) {
  for (let attempt = 0; ; attempt++) {
    try {
      await rm(dir, { recursive: true, force: true });
      return;
    } catch (error) {
      if (error?.code !== "ENOTEMPTY" || attempt === 4) throw error;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
}

async function runTrace({ root, cut }) {
  const files = createTempEventFiles();
  const now = createClock();
  const returns = [];
  let handle = await openSessionEvents({
    root,
    sessionId: SESSION_ID,
    files,
    now,
  });

  for (let index = 0; index < TRACE.length; index++) {
    if (cut === index) {
      handle = await openSessionEvents({
        root,
        sessionId: SESSION_ID,
        files,
        now,
      });
    }
    returns.push(await handle.record(TRACE[index]));
  }

  if (cut === TRACE.length) {
    handle = await openSessionEvents({
      root,
      sessionId: SESSION_ID,
      files,
      now,
    });
  }

  const persisted = await readPersisted(sessionFilePath(root, SESSION_ID));
  const reopened = await openSessionEvents({
    root,
    sessionId: SESSION_ID,
    files,
    now,
  });

  return {
    returns,
    listed: handle.list(),
    reopenedListed: reopened.list(),
    persisted,
    candidates: addedItems(persisted.events, BELT_ITEMS),
    allUserCandidates: addedItems(persisted.events, []),
  };
}

test("reopening the event file at any single cut matches a continuous session", async (t) => {
  const tempBase = await realpath(
    await mkdtemp(join(tmpdir(), "session-round-cuts-")),
  );
  t.after(async () => {
    await removeTempDir(tempBase);
  });

  const baseline = await runTrace({
    root: join(tempBase, "continuous"),
    cut: null,
  });

  // Verify the continuous baseline captures every required scenario.
  const suppressedIndices = baseline.returns
    .map((result, index) => (result === null ? index : -1))
    .filter((index) => index >= 0);
  assert.deepEqual(suppressedIndices, [4, 12, 15]);

  assert.deepEqual(
    baseline.persisted.events
      .filter((event) => event.type === "round-end")
      .map((event) => event.round),
    [1, 2, 3, 4],
  );
  assert.deepEqual(
    baseline.persisted.events
      .filter((event) => event.type === "load")
      .map((event) => [
        event.item.kind,
        event.item.id,
        event.cause,
        event.round,
      ]),
    [
      ["belt", "starter-belt", "automatic", 1],
      ["skill", "belt-skill", "automatic", 1],
      ["skill", "manual-skill", "user", 1],
      ["tool", "manual-tool", "user", 3],
      ["skill", "manual-skill", "automatic", 4],
      ["skill", "manual-skill", "user", 4],
    ],
  );
  assert.deepEqual(
    baseline.persisted.events
      .filter((event) => event.type === "use")
      .map((event) => [event.item.kind, event.item.id, event.round]),
    [
      ["skill", "manual-skill", 1],
      ["tool", "manual-tool", 3],
    ],
  );
  assert.deepEqual(baseline.candidates, [MANUAL_SKILL, MANUAL_TOOL]);
  assert.deepEqual(baseline.allUserCandidates, [MANUAL_SKILL, MANUAL_TOOL]);
  assert.deepEqual(baseline.listed, baseline.persisted.events);
  assert.deepEqual(baseline.reopenedListed, baseline.persisted.events);
  assert.equal(baseline.persisted.raw.includes(SESSION_ID), false);
  for (const event of baseline.persisted.events) assertEventShape(event);

  // Confirm round-end boundaries are covered by single cuts before and after.
  const roundEndIndices = TRACE.map((step, index) =>
    step.type === "round-end" ? index : -1,
  ).filter((index) => index >= 0);
  assert.deepEqual(roundEndIndices, [5, 6, 10, 16]);

  for (let cut = 0; cut <= TRACE.length; cut++) {
    await t.test(`single cut at index ${cut}`, async () => {
      const cutRun = await runTrace({
        root: join(tempBase, `cut-${cut}`),
        cut,
      });

      assert.deepEqual(cutRun.returns, baseline.returns);
      assert.deepEqual(cutRun.listed, baseline.listed);
      assert.deepEqual(cutRun.reopenedListed, baseline.reopenedListed);
      assert.deepEqual(
        eventSummary(cutRun.persisted.events),
        eventSummary(baseline.persisted.events),
      );
      assert.equal(cutRun.persisted.normalized, baseline.persisted.normalized);
      assert.deepEqual(cutRun.candidates, baseline.candidates);
      assert.deepEqual(cutRun.allUserCandidates, baseline.allUserCandidates);
      assert.equal(cutRun.persisted.raw.includes(SESSION_ID), false);
      for (const event of cutRun.persisted.events) assertEventShape(event);
    });
  }
});

test("refuses conversation content before persistence with no side effects", async (t) => {
  const tempBase = await realpath(
    await mkdtemp(join(tmpdir(), "session-round-cuts-privacy-")),
  );
  t.after(async () => {
    await removeTempDir(tempBase);
  });

  const root = join(tempBase, "events");
  const files = createTempEventFiles();
  const now = createClock();
  const handle = await openSessionEvents({
    root,
    sessionId: SESSION_ID,
    files,
    now,
  });

  await handle.record({ type: "load", item: MANUAL_SKILL, cause: "user" });
  const before = await readPersisted(sessionFilePath(root, SESSION_ID));
  const marker = "SYNTHETIC_CONVERSATION_MARKER";

  for (const rejected of [
    { type: "load", item: MANUAL_TOOL, cause: "user", message: marker },
    { type: "use", item: MANUAL_SKILL, text: marker },
    { type: "unload", item: MANUAL_SKILL, prompt: marker },
    { type: "round-end", conversation: marker },
  ]) {
    await assert.rejects(handle.record(rejected), (error) => {
      assert.equal(String(error).includes(marker), false);
      return true;
    });
  }

  const after = await readPersisted(sessionFilePath(root, SESSION_ID));
  assert.equal(after.normalized, before.normalized);
  assert.equal(after.raw.includes(marker), false);
  assert.deepEqual(handle.list(), before.events);
  assert.deepEqual(addedItems(after.events, BELT_ITEMS), [MANUAL_SKILL]);
});
