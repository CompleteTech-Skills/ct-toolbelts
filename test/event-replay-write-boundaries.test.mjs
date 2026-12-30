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

const BASE_TIME_MS = Date.UTC(2026, 0, 1, 0, 0, 0);
const SESSION_ID = "synthetic-write-boundary-session";

function createTempEventFiles() {
  const locks = new Map();
  return {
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
      await appendFile(file, text, "utf8");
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

async function createTempRoot(t) {
  const raw = await mkdtemp(join(tmpdir(), "event-replay-write-boundaries-"));
  const root = await realpath(raw);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function sessionFilePath(root) {
  return join(
    root,
    `${createHash("sha256").update(SESSION_ID).digest("hex")}.jsonl`,
  );
}

function createClock() {
  let tick = 0;
  return () => new Date(BASE_TIME_MS + tick++ * 1000);
}

function history() {
  const skill = { kind: "skill", id: "skill:synthetic-guide" };
  const tool = { kind: "tool", id: "tool:synthetic-server/run" };
  return [
    { type: "load", item: skill, cause: "user" },
    { type: "load", item: tool, cause: "automatic" },
    { type: "use", item: skill },
    { type: "use", item: skill },
    { type: "use", item: tool },
    { type: "unload", item: skill },
    { type: "round-end" },
    { type: "load", item: skill, cause: "automatic" },
    { type: "use", item: skill },
    { type: "unload", item: tool },
    { type: "round-end" },
    { type: "load", item: skill, cause: "user" },
    { type: "round-end" },
  ];
}

async function runHistory({ root, files, inputs, cut }) {
  const now = createClock();
  let store = await openSessionEvents({
    root,
    sessionId: SESSION_ID,
    files,
    now,
  });
  const outcomes = [];

  for (let index = 0; index < inputs.length; index++) {
    if (index === cut) {
      store = await openSessionEvents({
        root,
        sessionId: SESSION_ID,
        files,
        now,
      });
    }
    const event = inputs[index];
    const recorded = await store.record(event);
    outcomes.push(
      recorded
        ? { status: "accepted", event: recorded }
        : { status: "suppressed" },
    );
  }

  if (cut === inputs.length) {
    store = await openSessionEvents({
      root,
      sessionId: SESSION_ID,
      files,
      now,
    });
  }
  const replay = await openSessionEvents({
    root,
    sessionId: SESSION_ID,
    files,
    now,
  });
  return { outcomes, listed: store.list(), replayed: replay.list() };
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
    assert.equal(typeof event.time, "string");
    assert.equal(Number.isSafeInteger(event.round), true);
  }
}

test("reopening at every completed event boundary preserves the remaining history", async (t) => {
  const inputs = history();
  const referenceRoot = await createTempRoot(t);
  const referenceFiles = createTempEventFiles();
  const reference = await runHistory({
    root: referenceRoot,
    files: referenceFiles,
    inputs,
    cut: -1,
  });
  assert.equal(reference.outcomes[3].status, "suppressed");
  assert.deepEqual(
    reference.outcomes.map(({ status }) => status),
    [
      "accepted",
      "accepted",
      "accepted",
      "suppressed",
      "accepted",
      "accepted",
      "accepted",
      "accepted",
      "suppressed",
      "accepted",
      "accepted",
      "accepted",
      "accepted",
    ],
  );
  assertDocumentedFields(reference.replayed);

  for (let cut = 0; cut <= inputs.length; cut++) {
    const root = await createTempRoot(t);
    const result = await runHistory({
      root,
      files: createTempEventFiles(),
      inputs,
      cut,
    });
    assert.deepEqual(
      result.outcomes,
      reference.outcomes,
      `outcomes at cut ${cut}`,
    );
    assert.deepEqual(
      result.listed,
      reference.listed,
      `listed events at cut ${cut}`,
    );
    assert.deepEqual(
      result.replayed,
      reference.replayed,
      `replay at cut ${cut}`,
    );

    const persisted = await readFile(sessionFilePath(root), "utf8");
    const diskEvents = persisted
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    assert.deepEqual(
      diskEvents,
      reference.replayed,
      `disk events at cut ${cut}`,
    );
    assertDocumentedFields(diskEvents);
  }
});
