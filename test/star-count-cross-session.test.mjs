import test from "node:test";
import assert from "node:assert/strict";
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
import { openCommandReminderCount } from "../packages/core/src/command-reminder-count.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";
import { readStarState } from "../packages/core/src/star-message.ts";
import { createCommandEventRecorder } from "../packages/server/src/command-event-records.ts";

function createEventFiles() {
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
    async append(path, text) {
      await appendFile(path, text, "utf8");
    },
    async truncate(path, length) {
      const handle = await open(path, "r+");
      try {
        await handle.truncate(length);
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

function createReminderFile(path) {
  let locked = Promise.resolve();
  return {
    async read() {
      try {
        return await readFile(path, "utf8");
      } catch (error) {
        if (error?.code === "ENOENT") return null;
        throw error;
      }
    },
    async replace(text) {
      await writeFile(path, text, "utf8");
    },
    async withLock(action) {
      const previous = locked;
      let release;
      locked = new Promise((resolve) => {
        release = resolve;
      });
      await previous;
      try {
        return await action();
      } finally {
        release();
      }
    },
  };
}

async function createSession(t, root, sessionId) {
  const files = createEventFiles();
  let tick = 0;
  const events = await openSessionEvents({
    root,
    sessionId,
    files,
    now: () => new Date(Date.UTC(2026, 11, 30, 12, 0, tick++)),
  });
  return { events, recorder: createCommandEventRecorder(events) };
}

async function createRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "star-cross-session-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function loadedBelt(number) {
  return {
    command: "load",
    status: "loaded",
    name: `synthetic-belt-${number}`,
    cause: "user",
    isBelt: true,
    items: [
      { kind: "skill", name: `synthetic-skill-${number}` },
      { kind: "tool", server: "synthetic-server", name: `tool-${number}` },
      { kind: "skill", name: `extra-synthetic-skill-${number}` },
    ],
  };
}

test("shared reminder state counts alternating recorded sessions through the next Tool Belts reminder", async (t) => {
  const root = await createRoot(t);
  const statePath = join(root, "local-reminder-state.json");
  const stateFile = createReminderFile(statePath);
  const sessions = await Promise.all([
    createSession(t, root, "synthetic-session-a"),
    createSession(t, root, "synthetic-session-b"),
  ]);

  const crossSessionMessages = [];
  for (let use = 1; use <= 15; use++) {
    const sessionIndex = (use - 1) % sessions.length;
    const { recorder, events } = sessions[sessionIndex];
    const counter = openCommandReminderCount(stateFile);

    const loaded = await recorder.recordOutcome(loadedBelt(use));
    assert.equal(
      loaded.length,
      4,
      "one belt load records each unique item and the belt",
    );
    const result = await counter.recordCommandBatch(loaded);
    assert.equal(result.counted, true);
    assert.equal(result.state.uses, use);
    if (result.message !== null)
      crossSessionMessages.push([use, result.message]);

    const automatic = await recorder.recordOutcome({
      ...loadedBelt(use),
      cause: "automatic",
    });
    const ignoredReload =
      await openCommandReminderCount(stateFile).recordCommandBatch(automatic);
    assert.equal(ignoredReload.counted, false);
    assert.equal(ignoredReload.state.uses, use);
    const search = await openCommandReminderCount(stateFile).recordCommandBatch(
      [
        {
          type: "search",
          time: `2026-12-30T12:00:${String(use).padStart(2, "0")}.000Z`,
          round: 1,
        },
      ],
    );
    assert.equal(search.counted, false);
    assert.equal(search.state.uses, use);
    assert.equal(events.list().length > 0, true);
  }

  assert.deepEqual(crossSessionMessages, [
    [5, "ask-tool-belts"],
    [10, "ask-author"],
    [15, "ask-tool-belts"],
  ]);
  assert.equal(
    sessions[0].events
      .list()
      .filter(
        (event) =>
          event.type === "load" &&
          event.cause === "user" &&
          event.item.kind === "belt",
      ).length,
    8,
  );
  assert.equal(
    sessions[1].events
      .list()
      .filter(
        (event) =>
          event.type === "load" &&
          event.cause === "user" &&
          event.item.kind === "belt",
      ).length,
    7,
  );

  const chronologicalRoot = await createRoot(t);
  const chronological = await createSession(
    t,
    chronologicalRoot,
    "synthetic-chronological-session",
  );
  const chronologicalCounter = openCommandReminderCount(
    createReminderFile(join(chronologicalRoot, "local-reminder-state.json")),
  );
  const chronologicalMessages = [];
  for (let use = 1; use <= 15; use++) {
    const batch = await chronological.recorder.recordOutcome(loadedBelt(use));
    const result = await chronologicalCounter.recordCommandBatch(batch);
    if (result.message !== null)
      chronologicalMessages.push([use, result.message]);
  }

  assert.deepEqual(crossSessionMessages, chronologicalMessages);
  assert.deepEqual(readStarState(await stateFile.read()).uses, 15);
});
