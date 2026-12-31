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

const BELT_ITEM = { kind: "skill", id: "skill:shared" };
const ADDITION_A = { kind: "skill", id: "skill:independent-a" };
const ADDITION_B = { kind: "tool", id: "tool:independent-b" };
const ADDITION_C = { kind: "skill", id: "skill:independent-c" };
const refs = [BELT_ITEM, ADDITION_A, ADDITION_B, ADDITION_C];
const candidates = refs.map((ref) => ({
  ref,
  item:
    ref.kind === "skill"
      ? {
          kind: "skill",
          name: ref.id.slice("skill:".length),
          repo: "github.com/example/skills",
          path: `skills/${ref.id.slice("skill:".length)}`,
          commit: "a".repeat(40),
        }
      : {
          kind: "tool",
          server: "example-tools",
          package: "npm:@example/tools@1.0.0",
          tools: [
            { name: "independent-b", fingerprint: `sha256:${"b".repeat(64)}` },
          ],
        },
}));

function eventFilesForPlatform() {
  const files = nodeEventFiles();
  if (process.platform !== "win32") return files;
  return {
    ...files,
    async mkdir(dir) {
      await mkdir(dir, { recursive: true });
    },
  };
}

async function createRoot(t) {
  const root = await realpath(
    await mkdtemp(path.join(tmpdir(), "save-question-partial-unload-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function openCoordinator({
  root,
  sessionId,
  project,
  answer = { choice: "not-now" },
  presented,
}) {
  const events = await openSessionEvents({
    root: path.join(root, "events"),
    sessionId,
    files: eventFilesForPlatform(),
    now: () => new Date("2026-12-30T12:00:00.000Z"),
  });
  const memory = openSaveMemory(
    nodeCacheFile(path.join(root, "save-memory.json")),
  );
  const coordinator = createRoundSaveCoordinator({
    project,
    events,
    memory,
    beltItems: () => [BELT_ITEM],
    candidates: () => candidates,
    present(_question, eligibleItems) {
      presented.push(eligibleItems);
      return answer;
    },
  });
  return coordinator;
}

async function add(coordinator, item) {
  await coordinator.record({ type: "load", item, cause: "user" });
}

async function unload(coordinator, item) {
  await coordinator.record({ type: "unload", item });
}

test("unloading before round two leaves one addition; restoring the set claims it once", async (t) => {
  const root = await createRoot(t);
  const project = "project-before-round-two";
  const presented = [];
  const first = await openCoordinator({
    root,
    sessionId: "before-round-two",
    project,
    presented,
  });

  await add(first, BELT_ITEM);
  await add(first, ADDITION_A);
  await add(first, ADDITION_B);
  await first.record({ type: "round-end" });
  await unload(first, ADDITION_B);
  await first.record({ type: "round-end" });
  assert.deepEqual(presented, []);
  assert.deepEqual(await first.check(), {
    status: "skipped",
    reason: "too-few",
  });

  // Reintroduce the same individual set in the opposite order. The belt item
  // remains excluded, and the completed history now qualifies for one prompt.
  const restored = await openCoordinator({
    root,
    sessionId: "before-round-two-restored",
    project,
    presented,
  });
  await add(restored, ADDITION_B);
  await add(restored, BELT_ITEM);
  await add(restored, ADDITION_A);
  await restored.record({ type: "round-end" });
  await restored.record({ type: "round-end" });
  assert.deepEqual(presented, [[ADDITION_A, ADDITION_B]]);

  const reopened = await openCoordinator({
    root,
    sessionId: "before-round-two-reopened",
    project,
    presented,
  });
  await add(reopened, ADDITION_A);
  await add(reopened, ADDITION_B);
  await reopened.record({ type: "round-end" });
  await reopened.record({ type: "round-end" });
  assert.deepEqual(presented, [[ADDITION_A, ADDITION_B]]);
});

test("unloading after claim keeps a singleton silent and opt-out covers a different set", async (t) => {
  const root = await createRoot(t);
  const project = "project-after-claim";
  const presented = [];
  const first = await openCoordinator({
    root,
    sessionId: "after-claim",
    project,
    presented,
  });

  await add(first, BELT_ITEM);
  await add(first, ADDITION_A);
  await add(first, ADDITION_B);
  await first.record({ type: "round-end" });
  await first.record({ type: "round-end" });
  assert.deepEqual(presented, [[ADDITION_A, ADDITION_B]]);

  await unload(first, ADDITION_B);
  await first.record({ type: "round-end" });
  assert.deepEqual(presented, [[ADDITION_A, ADDITION_B]]);
  assert.deepEqual(await first.check(), {
    status: "skipped",
    reason: "too-few",
  });

  const reopened = await openCoordinator({
    root,
    sessionId: "after-claim-reopened",
    project,
    presented,
  });
  await add(reopened, ADDITION_B);
  await add(reopened, ADDITION_A);
  await reopened.record({ type: "round-end" });
  await reopened.record({ type: "round-end" });
  assert.deepEqual(presented, [[ADDITION_A, ADDITION_B]]);

  const optedOut = await openCoordinator({
    root,
    sessionId: "project-opt-out",
    project: "project-with-opt-out",
    answer: { choice: "never-in-project" },
    presented,
  });
  await add(optedOut, ADDITION_A);
  await add(optedOut, ADDITION_B);
  await optedOut.record({ type: "round-end" });
  await optedOut.record({ type: "round-end" });
  assert.deepEqual(presented.at(-1), [ADDITION_A, ADDITION_B]);

  const anotherSet = await openCoordinator({
    root,
    sessionId: "project-opt-out-different-set",
    project: "project-with-opt-out",
    presented,
  });
  await add(anotherSet, ADDITION_A);
  await add(anotherSet, ADDITION_C);
  await anotherSet.record({ type: "round-end" });
  await anotherSet.record({ type: "round-end" });
  assert.deepEqual(presented, [
    [ADDITION_A, ADDITION_B],
    [ADDITION_A, ADDITION_B],
  ]);
});
