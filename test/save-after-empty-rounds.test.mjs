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
import { dirname, join } from "node:path";
import test from "node:test";
import { createRoundSaveCoordinator } from "../packages/core/src/round-save-coordinator.ts";
import { openSaveMemory } from "../packages/core/src/save-question-timing.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const skill = {
  kind: "skill",
  name: "site-check",
  repo: "github.com/example/skills",
  path: "skills/site-check",
  commit: "a".repeat(40),
};

const tool = {
  kind: "tool",
  server: "site-tools",
  package: "npm:@example/site-tools@1.2.3",
  tools: [{ name: "check_links", fingerprint: `sha256:${"1".repeat(64)}` }],
};

const candidates = [
  {
    ref: { kind: "skill", id: "skill:site-check" },
    item: skill,
  },
  {
    ref: { kind: "tool", id: "tool:check_links" },
    item: tool,
  },
];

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
    async truncate(path, byteLength) {
      const content = await readFile(path);
      await writeFile(path, content.subarray(0, byteLength));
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

function createMemoryFile(filePath) {
  let lock = Promise.resolve();
  return {
    async read() {
      try {
        return await readFile(filePath, "utf8");
      } catch (error) {
        if (error?.code === "ENOENT") return undefined;
        throw error;
      }
    },
    async replace(text) {
      await mkdir(dirname(filePath), { recursive: true });
      await writeFile(filePath, text, "utf8");
    },
    async withLock(operation) {
      const previous = lock;
      let release;
      lock = new Promise((resolve) => {
        release = resolve;
      });
      await previous;
      try {
        return await operation();
      } finally {
        release();
      }
    },
  };
}

async function withTempDir(run) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "save-after-empty-rounds-")),
  );
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function openRun(root, project, presented) {
  const events = await openSessionEvents({
    root: join(root, "events"),
    sessionId: "same-session-history",
    files: createEventFiles(),
    now: () => new Date("2026-12-30T12:00:00.000Z"),
  });
  const coordinator = createRoundSaveCoordinator({
    project,
    events,
    memory: openSaveMemory(createMemoryFile(join(root, "save-memory.json"))),
    beltItems: () => [],
    candidates: () => candidates,
    present(question, items) {
      presented.push({ question, items });
      return presented.answer;
    },
  });
  return { events, coordinator };
}

async function finishEmptyRound(coordinator) {
  await coordinator.record({ type: "round-end" });
}

async function buildEligibleHistory(coordinator) {
  await finishEmptyRound(coordinator);
  await finishEmptyRound(coordinator);
  await coordinator.record({
    type: "load",
    item: { kind: "skill", id: "skill:site-check" },
    cause: "user",
  });
  await coordinator.record({
    type: "use",
    item: { kind: "skill", id: "skill:site-check" },
  });
  await finishEmptyRound(coordinator);
  await coordinator.record({
    type: "load",
    item: { kind: "tool", id: "tool:check_links" },
    cause: "user",
  });
  await finishEmptyRound(coordinator);
}

test("short and empty rounds do not consume the save question claim", async () => {
  await withTempDir(async (root) => {
    const presented = [];
    presented.answer = { choice: "not-now" };
    const first = await openRun(root, "/projects/eligible", presented);

    await buildEligibleHistory(first.coordinator);

    assert.equal(presented.length, 1);
    assert.deepEqual(presented[0].items, [
      { kind: "skill", id: "skill:site-check" },
      { kind: "tool", id: "tool:check_links" },
    ]);
    assert.deepEqual(
      presented[0].question.items.map(({ ref, checked }) => ({ ref, checked })),
      [
        { ref: { kind: "skill", id: "skill:site-check" }, checked: true },
        { ref: { kind: "tool", id: "tool:check_links" }, checked: false },
      ],
    );

    const reopened = await openRun(root, "/projects/eligible", presented);
    await finishEmptyRound(reopened.coordinator);
    await finishEmptyRound(reopened.coordinator);
    assert.equal(presented.length, 1);

    const optedOutPresented = [];
    optedOutPresented.answer = { choice: "never-in-project" };
    const optedOutRoot = join(root, "opted-out");
    const optedOut = await openRun(
      optedOutRoot,
      "/projects/opted-out",
      optedOutPresented,
    );
    await buildEligibleHistory(optedOut.coordinator);
    assert.equal(optedOutPresented.length, 1);
    assert.equal(optedOutPresented[0].items.length, 2);

    const optedOutReopened = await openRun(
      optedOutRoot,
      "/projects/opted-out",
      optedOutPresented,
    );
    await finishEmptyRound(optedOutReopened.coordinator);
    await finishEmptyRound(optedOutReopened.coordinator);
    assert.equal(optedOutPresented.length, 1);
    assert.deepEqual(await optedOutReopened.coordinator.check(), {
      status: "skipped",
      reason: "opted-out",
    });
  });
});
