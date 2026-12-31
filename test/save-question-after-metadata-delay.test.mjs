import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createRoundSaveCoordinator } from "../packages/core/src/round-save-coordinator.ts";
import { nodeCacheFile } from "../packages/core/src/search-cache.ts";
import { openSaveMemory } from "../packages/core/src/save-question-timing.ts";
import {
  nodeEventFiles,
  openSessionEvents,
} from "../packages/core/src/session-events.ts";

const alpha = { kind: "skill", id: "skill:alpha" };
const beta = { kind: "tool", id: "tool:beta" };
const gamma = { kind: "skill", id: "skill:gamma" };

function candidate(ref, suffix) {
  return {
    ref,
    item:
      ref.kind === "skill"
        ? {
            kind: "skill",
            name: `skill-${suffix}`,
            repo: "github.com/example/skills",
            path: `skills/${suffix}`,
            commit: suffix === "alpha" ? "a".repeat(40) : "c".repeat(40),
          }
        : {
            kind: "tool",
            server: "example-tools",
            package: "npm:@example/tools@1.0.0",
            tools: [
              {
                name: `tool-${suffix}`,
                fingerprint: `sha256:${"b".repeat(64)}`,
              },
            ],
          },
  };
}

function eventFiles() {
  const files = nodeEventFiles();
  if (process.platform !== "win32") return files;
  return {
    ...files,
    mkdir: (directory) => mkdir(directory, { recursive: true }),
  };
}

async function fixture(t) {
  const root = await realpath(
    await mkdtemp(path.join(tmpdir(), "save-question-metadata-delay-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  let second = 0;
  const openEvents = (sessionId) =>
    openSessionEvents({
      root: path.join(root, "events"),
      sessionId,
      files: eventFiles(),
      now: () => new Date(Date.UTC(2026, 11, 30, 10, 0, second++)),
    });
  const memory = () =>
    openSaveMemory(nodeCacheFile(path.join(root, "save-memory.json")));
  return { openEvents, memory };
}

async function setupScenario(
  fx,
  { sessionId, project, changed = false, answer },
) {
  const events = await fx.openEvents(sessionId);
  const memory = fx.memory();
  const presented = [];
  const snapshots = changed
    ? [
        [candidate(alpha, "alpha")],
        [candidate(alpha, "alpha"), candidate(gamma, "gamma")],
      ]
    : [
        [candidate(alpha, "alpha")],
        [candidate(alpha, "alpha"), candidate(beta, "beta")],
      ];
  let snapshotIndex = 0;
  const coordinator = createRoundSaveCoordinator({
    project,
    events,
    memory,
    beltItems: () => [],
    candidates: () =>
      snapshots[Math.min(snapshotIndex++, snapshots.length - 1)],
    present(question, items) {
      presented.push({ question, items });
      return answer ?? { choice: "not-now" };
    },
  });

  await coordinator.record({ type: "load", item: alpha, cause: "user" });
  await coordinator.record({ type: "load", item: beta, cause: "user" });
  await coordinator.record({ type: "use", item: alpha });
  await coordinator.record({ type: "use", item: beta });
  await coordinator.record({ type: "round-end" });
  await coordinator.record({ type: "round-end" });
  assert.deepEqual(presented, []);
  assert.equal(
    (await memory.shouldAsk({ project, events: events.list(), beltItems: [] }))
      .ask,
    true,
    "a partial metadata snapshot must not claim the eligible set as asked",
  );

  if (changed) {
    await coordinator.record({ type: "unload", item: beta });
    await coordinator.record({ type: "load", item: gamma, cause: "user" });
    await coordinator.record({ type: "use", item: gamma });
  }
  await coordinator.record({ type: "round-end" });
  return { coordinator, events, memory, presented };
}

test("delayed candidate metadata waits, then asks with the current set and use history", async (t) => {
  const fx = await fixture(t);

  const unchanged = await setupScenario(fx, {
    sessionId: "unchanged-set",
    project: "/projects/unchanged",
  });
  assert.equal(unchanged.presented.length, 1);
  assert.deepEqual(unchanged.presented[0].items, [alpha, beta]);
  assert.deepEqual(
    unchanged.presented[0].question.items.map(({ ref, checked }) => ({
      ref,
      checked,
    })),
    [
      { ref: alpha, checked: true },
      { ref: beta, checked: true },
    ],
  );
  await unchanged.coordinator.check();
  await unchanged.coordinator.check();
  assert.equal(unchanged.presented.length, 1);

  const changed = await setupScenario(fx, {
    sessionId: "changed-set",
    project: "/projects/changed",
    changed: true,
  });
  assert.equal(changed.presented.length, 1);
  assert.deepEqual(changed.presented[0].items, [alpha, gamma]);
  assert.deepEqual(
    changed.presented[0].question.items.map(({ ref, checked }) => ({
      ref,
      checked,
    })),
    [
      { ref: alpha, checked: true },
      { ref: gamma, checked: true },
    ],
  );
  await changed.coordinator.check();
  assert.equal(changed.presented.length, 1);

  const optedOut = await setupScenario(fx, {
    sessionId: "opt-out-project",
    project: "/projects/opt-out",
    answer: { choice: "never-in-project" },
  });
  assert.equal(optedOut.presented.length, 1);
  assert.deepEqual(await optedOut.coordinator.check(), {
    status: "skipped",
    reason: "opted-out",
  });

  const otherProject = await setupScenario(fx, {
    sessionId: "same-items-other-project",
    project: "/projects/other",
  });
  assert.equal(otherProject.presented.length, 1);
  assert.deepEqual(otherProject.presented[0].items, [alpha, beta]);
});
