import assert from "node:assert/strict";
import {
  appendFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createRoundSaveCoordinator } from "../packages/core/src/round-save-coordinator.ts";
import { openSaveMemory } from "../packages/core/src/save-question-timing.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

function diskEventFiles() {
  const locks = new Map();
  return {
    async mkdir(dir) {
      await mkdir(dir, { recursive: true });
    },
    async read(file) {
      try {
        return await readFile(file, "utf8");
      } catch (error) {
        if (error?.code === "ENOENT") return null;
        throw error;
      }
    },
    async append(file, text) {
      await appendFile(file, text, "utf8");
    },
    async truncate(file, byteLength) {
      const current = await readFile(file);
      await writeFile(file, current.subarray(0, byteLength));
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

function diskCacheFile(file) {
  let lock = Promise.resolve();
  return {
    async read() {
      try {
        return await readFile(file, "utf8");
      } catch (error) {
        if (error?.code === "ENOENT") return undefined;
        throw error;
      }
    },
    async replace(text) {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, text, "utf8");
    },
    async withLock(action) {
      const previous = lock;
      let release;
      lock = new Promise((resolve) => {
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

function candidate(ref) {
  if (ref.kind === "skill") {
    const name = ref.id.slice("skill:".length);
    return {
      ref,
      item: {
        kind: "skill",
        name,
        repo: "github.com/example/skills",
        path: `skills/${name}`,
        commit: "a".repeat(40),
      },
    };
  }
  const name = ref.id.slice("tool:example-tools/".length);
  return {
    ref,
    item: {
      kind: "tool",
      server: "example-tools",
      package: "npm:@example/tools@1.0.0",
      tools: [{ name, fingerprint: `sha256:${"b".repeat(64)}` }],
    },
  };
}

test("save eligibility survives automatic to individual origin turnover and reopen", async (t) => {
  const root = await realpath(
    await mkdtemp(path.join(tmpdir(), "save-eligibility-origin-turnover-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const eventFiles = diskEventFiles();
  const memoryPath = path.join(root, "save-memory.json");
  const project = "synthetic-origin-turnover-project";
  const alpha = { kind: "skill", id: "skill:alpha" };
  const beta = { kind: "tool", id: "tool:example-tools/beta" };
  const gamma = { kind: "skill", id: "skill:gamma" };
  let beltItems = [beta];
  const prompts = [];

  function openEvents(sessionId) {
    return openSessionEvents({
      root: path.join(root, "events"),
      sessionId,
      files: eventFiles,
      now: () => new Date("2026-12-30T10:00:00.000Z"),
    });
  }

  function coordinator(events, memory, promptAnswer = { choice: "not-now" }) {
    return createRoundSaveCoordinator({
      project,
      events,
      memory,
      beltItems: () => beltItems,
      candidates: () => [alpha, beta, gamma].map(candidate),
      present(_question, items) {
        prompts.push(items);
        return promptAnswer;
      },
    });
  }

  let events = await openEvents("first-session");
  let saveMemory = openSaveMemory(diskCacheFile(memoryPath));
  let save = coordinator(events, saveMemory);

  await save.record({ type: "load", item: alpha, cause: "user" });
  await save.record({ type: "load", item: beta, cause: "automatic" });
  await save.record({ type: "round-end" });
  await save.record({ type: "round-end" });
  assert.deepEqual(prompts, []);
  assert.deepEqual(
    (await saveMemory.shouldAsk({ project, events: events.list(), beltItems }))
      .items,
    [alpha],
  );

  await save.record({ type: "unload", item: beta });
  beltItems = [];
  await save.record({ type: "load", item: beta, cause: "user" });
  await save.record({ type: "use", item: beta });
  await save.record({ type: "round-end" });
  await save.record({ type: "round-end" });
  assert.deepEqual(prompts, [[alpha, beta]]);

  // Reopen both projections, with reversed load order and later first use.
  events = await openEvents("replayed-session");
  saveMemory = openSaveMemory(diskCacheFile(memoryPath));
  save = coordinator(events, saveMemory);
  await save.record({ type: "load", item: beta, cause: "user" });
  await save.record({ type: "load", item: alpha, cause: "user" });
  await save.record({ type: "round-end" });
  await save.record({ type: "use", item: alpha });
  await save.record({ type: "use", item: beta });
  await save.record({ type: "round-end" });
  assert.deepEqual(prompts, [[alpha, beta]]);
  assert.equal(
    (
      await saveMemory.shouldAsk({
        project,
        events: events.list(),
        beltItems: [],
      })
    ).reason,
    "already-asked",
  );

  await save.record({ type: "load", item: gamma, cause: "user" });
  await save.record({ type: "round-end" });
  assert.deepEqual(prompts, [
    [alpha, beta],
    [alpha, gamma, beta],
  ]);

  const optedOutProject = "synthetic-origin-turnover-opt-out-project";
  const optOutEvents = await openEvents("opt-out-session");
  const optOutSave = createRoundSaveCoordinator({
    project: optedOutProject,
    events: optOutEvents,
    memory: openSaveMemory(diskCacheFile(memoryPath)),
    beltItems: () => [],
    candidates: () => [alpha, beta, gamma].map(candidate),
    present(_question, items) {
      prompts.push(items);
      return { choice: "never-in-project" };
    },
  });
  await optOutSave.record({ type: "load", item: alpha, cause: "user" });
  await optOutSave.record({ type: "load", item: beta, cause: "user" });
  await optOutSave.record({ type: "round-end" });
  await optOutSave.record({ type: "round-end" });
  await optOutSave.record({ type: "load", item: gamma, cause: "user" });
  await optOutSave.record({ type: "round-end" });
  assert.deepEqual(prompts, [
    [alpha, beta],
    [alpha, gamma, beta],
    [alpha, beta],
  ]);

  const afterOptOutEvents = await openEvents("opt-out-reopened-session");
  const afterOptOut = createRoundSaveCoordinator({
    project: optedOutProject,
    events: afterOptOutEvents,
    memory: openSaveMemory(diskCacheFile(memoryPath)),
    beltItems: () => [],
    candidates: () => [alpha, beta, gamma].map(candidate),
    present(_question, items) {
      prompts.push(items);
      return { choice: "not-now" };
    },
  });
  await afterOptOut.record({ type: "load", item: gamma, cause: "user" });
  await afterOptOut.record({ type: "load", item: alpha, cause: "user" });
  await afterOptOut.record({ type: "load", item: beta, cause: "user" });
  await afterOptOut.record({ type: "round-end" });
  await afterOptOut.record({ type: "round-end" });
  assert.deepEqual(prompts, [
    [alpha, beta],
    [alpha, gamma, beta],
    [alpha, beta],
  ]);
});
