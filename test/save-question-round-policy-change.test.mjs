import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createRoundSaveCoordinator } from "../packages/core/src/round-save-coordinator.ts";
import { openSaveMemory } from "../packages/core/src/save-question-timing.ts";
import { nodeCacheFile } from "../packages/core/src/search-cache.ts";
import {
  nodeEventFiles,
  openSessionEvents,
} from "../packages/core/src/session-events.ts";

function eventFilesForPlatform() {
  const files = nodeEventFiles();
  if (process.platform !== "win32") return files;
  return {
    ...files,
    async mkdir(directory) {
      await mkdir(directory, { recursive: true });
    },
  };
}

async function withTempRoot(run) {
  const raw = await mkdtemp(path.join(tmpdir(), "save-round-policy-change-"));
  const root = await realpath(raw);
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const candidates = ["alpha", "beta", "gamma", "delta"].map((name) => ({
  ref: { kind: "skill", id: `skill:${name}` },
  item: {
    kind: "skill",
    name: `${name}-skill`,
    repo: "github.com/example/skills",
    path: `skills/${name}`,
    commit: "a".repeat(40),
  },
}));

async function openCoordinator({
  root,
  sessionId,
  project,
  afterRounds,
  presented,
}) {
  const events = await openSessionEvents({
    root: path.join(root, "events"),
    sessionId,
    files: eventFilesForPlatform(),
    now: () => new Date("2026-12-30T12:00:00.000Z"),
  });
  const coordinator = createRoundSaveCoordinator({
    project,
    events,
    memory: openSaveMemory(nodeCacheFile(path.join(root, "save-memory.json"))),
    afterRounds,
    beltItems: () => [],
    candidates: () => candidates,
    present(question, items) {
      presented.push({ question, items });
      return presented.length === 2
        ? { choice: "never-in-project" }
        : { choice: "not-now" };
    },
  });
  return { events, coordinator };
}

test("remembered save questions respect each coordinator's round threshold", async () => {
  await withTempRoot(async (root) => {
    const sessionId = "session-policy-change";
    const project = "project-policy-change";
    const presented = [];
    const first = await openCoordinator({
      root,
      sessionId,
      project,
      afterRounds: 4,
      presented,
    });

    for (const id of ["skill:alpha", "skill:beta"]) {
      await first.coordinator.record({
        type: "load",
        item: { kind: "skill", id },
        cause: "user",
      });
    }
    await first.coordinator.record({ type: "round-end" });
    assert.deepEqual(await first.coordinator.check(), {
      status: "skipped",
      reason: "too-early",
    });
    assert.equal(presented.length, 0);

    const reopenedAtDefault = await openCoordinator({
      root,
      sessionId,
      project,
      presented,
    });
    assert.deepEqual(await reopenedAtDefault.coordinator.check(), {
      status: "skipped",
      reason: "too-early",
    });
    await reopenedAtDefault.coordinator.record({ type: "round-end" });
    assert.equal(presented.length, 1);
    assert.deepEqual(presented[0].items, [
      { kind: "skill", id: "skill:alpha" },
      { kind: "skill", id: "skill:beta" },
    ]);

    const raised = await openCoordinator({
      root,
      sessionId,
      project,
      afterRounds: 3,
      presented,
    });
    assert.deepEqual(await raised.coordinator.check(), {
      status: "skipped",
      reason: "too-early",
    });

    const lowered = await openCoordinator({
      root,
      sessionId,
      project,
      afterRounds: 1,
      presented,
    });
    assert.deepEqual(await lowered.coordinator.check(), {
      status: "skipped",
      reason: "already-asked",
    });
    assert.equal(presented.length, 1);

    await raised.coordinator.record({
      type: "load",
      item: { kind: "skill", id: "skill:gamma" },
      cause: "user",
    });
    assert.deepEqual(await raised.coordinator.check(), {
      status: "skipped",
      reason: "too-early",
    });
    await raised.coordinator.record({ type: "round-end" });
    assert.equal(presented.length, 2);
    assert.deepEqual(presented[1].items, [
      { kind: "skill", id: "skill:alpha" },
      { kind: "skill", id: "skill:beta" },
      { kind: "skill", id: "skill:gamma" },
    ]);

    const afterOptOut = await openCoordinator({
      root,
      sessionId,
      project,
      afterRounds: 1,
      presented,
    });
    await afterOptOut.coordinator.record({
      type: "load",
      item: { kind: "skill", id: "skill:delta" },
      cause: "user",
    });
    assert.deepEqual(await afterOptOut.coordinator.check(), {
      status: "skipped",
      reason: "opted-out",
    });
    assert.equal(presented.length, 2);
  });
});
