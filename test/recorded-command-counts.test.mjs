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
import { openStarCommandState } from "../packages/core/src/star-command-state.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";
import {
  newStarState,
  readStarState,
  writeStarState,
} from "../packages/core/src/star-message.ts";
import { createCommandEventRecorder } from "../packages/server/src/command-event-records.ts";

function createFixtureFiles() {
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

async function createRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "recorded-counts-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function createStarFile(path) {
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

test("counts only successful user loads across recorded command batches and reopen", async (t) => {
  const root = await createRoot(t);
  const sessionId = "reminder-boundaries";
  const files = createFixtureFiles();
  let tick = 0;
  const now = () => new Date(Date.UTC(2026, 11, 30, 12, 0, tick++));
  let events = await openSessionEvents({ root, sessionId, files, now });
  let recorder = createCommandEventRecorder(events);
  const starFile = createStarFile(join(root, "star-state.json"));
  let state = openStarCommandState(starFile);
  const reminders = [];

  async function complete(outcome) {
    const recordedEvents = await recorder.recordOutcome(outcome);
    const result = await state.completeCommand(recordedEvents);
    if (result.message !== null)
      reminders.push([result.state.uses, result.message]);
    return result;
  }

  const successfulLoad = (number) => ({
    command: "load",
    status: "loaded",
    name: `belt-${number}`,
    cause: "user",
    isBelt: number === 2,
    items:
      number === 2
        ? [
            { kind: "skill", name: "shared-skill" },
            { kind: "tool", server: "fixture", name: "check" },
            { kind: "skill", name: "shared-skill" },
          ]
        : [{ kind: "skill", name: `skill-${number}` }],
  });

  for (let number = 1; number <= 4; number++) {
    const result = await complete(successfulLoad(number));
    assert.equal(result.counted, true);
    assert.equal(result.state.uses, number);
    assert.equal(result.message, null);
    if (number === 2) assert.equal(events.list().length, 4);
  }

  const automatic = await complete({
    command: "load",
    status: "loaded",
    name: "belt-2",
    cause: "automatic",
    isBelt: true,
    items: [{ kind: "skill", name: "shared-skill" }],
  });
  assert.equal(automatic.counted, false);
  assert.equal(automatic.state.uses, 4);
  assert.equal(automatic.message, null);

  const waiting = await complete({
    command: "load",
    status: "waiting",
    name: "waiting-belt",
    cause: "user",
    isBelt: true,
  });
  assert.equal(waiting.counted, false);
  assert.equal(waiting.state.uses, 4);

  const repeatedUse = await complete({
    command: "read_skill",
    status: "ok",
    name: "shared-skill",
  });
  assert.equal(repeatedUse.counted, false);
  assert.equal(repeatedUse.state.uses, 4);
  const unload = await complete({
    command: "unload",
    status: "unloaded",
    belts: ["belt-2"],
    removed: [{ kind: "skill", name: "shared-skill" }],
  });
  assert.equal(unload.counted, false);
  assert.equal(unload.state.uses, 4);

  const fifth = await complete(successfulLoad(5));
  assert.equal(fifth.counted, true);
  assert.equal(fifth.state.uses, 5);
  assert.equal(fifth.message, "ask-tool-belts");
  assert.deepEqual(readStarState(await starFile.read()).uses, 5);

  events = await openSessionEvents({ root, sessionId, files, now });
  recorder = createCommandEventRecorder(events);
  state = openStarCommandState(starFile);
  assert.equal((await state.read()).uses, 5);

  for (let number = 6; number <= 9; number++) {
    const result = await complete(successfulLoad(number));
    assert.equal(result.counted, true);
    assert.equal(result.state.uses, number);
    assert.equal(result.message, null);
  }
  const secondAutomatic = await complete({
    command: "load",
    status: "loaded",
    name: "belt-2",
    cause: "automatic",
    isBelt: true,
    items: [{ kind: "tool", server: "fixture", name: "check" }],
  });
  assert.equal(secondAutomatic.counted, false);
  assert.equal(secondAutomatic.state.uses, 9);
  const secondWaiting = await complete({
    command: "load",
    status: "waiting",
    name: "another-waiting-belt",
  });
  assert.equal(secondWaiting.counted, false);
  assert.equal(secondWaiting.state.uses, 9);
  const secondUse = await complete({
    command: "run_tool",
    status: "ok",
    server: "fixture",
    name: "check",
  });
  assert.equal(secondUse.counted, false);
  const secondUnload = await complete({
    command: "unload",
    status: "unloaded",
    removed: [{ kind: "tool", server: "fixture", name: "check" }],
  });
  assert.equal(secondUnload.counted, false);

  const tenth = await complete(successfulLoad(10));
  assert.equal(tenth.counted, true);
  assert.equal(tenth.state.uses, 10);
  assert.equal(tenth.message, "ask-author");
  assert.deepEqual(reminders, [
    [5, "ask-tool-belts"],
    [10, "ask-author"],
  ]);
  assert.equal(readStarState(await starFile.read()).uses, 10);
  assert.equal((await state.read()).uses, 10);
  assert.equal(newStarState.uses, 0);
});
