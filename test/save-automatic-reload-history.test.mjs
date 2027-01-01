import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createRoundSaveCoordinator } from "../packages/core/src/round-save-coordinator.ts";
import {
  addedItems,
  openSaveMemory,
} from "../packages/core/src/save-question-timing.ts";
import { nodeCacheFile } from "../packages/core/src/search-cache.ts";
import {
  nodeEventFiles,
  openSessionEvents,
} from "../packages/core/src/session-events.ts";

const BELT_ITEM = { kind: "skill", id: "skill:belt-only" };
const ITEM_A = { kind: "skill", id: "skill:alpha" };
const ITEM_B = { kind: "skill", id: "skill:beta" };
const ITEM_C = { kind: "tool", id: "tool:gamma" };

const SHARED_ID = "shared-id";
const SHARED_SKILL = { kind: "skill", id: SHARED_ID };
const SHARED_TOOL = { kind: "tool", id: SHARED_ID };
const SHARED_HELPER = { kind: "skill", id: "skill:helper" };

function makeSkillCandidate(ref, name) {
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

function makeToolCandidate(ref, server, toolName, fingerprintChar = "b") {
  return {
    ref,
    item: {
      kind: "tool",
      server,
      package: `npm:@example/${server}@1.0.0`,
      tools: [
        {
          name: toolName,
          fingerprint: `sha256:${fingerprintChar.repeat(64)}`,
        },
      ],
    },
  };
}

const STANDARD_CANDIDATES = [
  makeSkillCandidate(BELT_ITEM, "belt-only"),
  makeSkillCandidate(ITEM_A, "alpha"),
  makeSkillCandidate(ITEM_B, "beta"),
  makeToolCandidate(ITEM_C, "gamma-tools", "gamma", "b"),
];

const SHARED_CANDIDATES = [
  makeSkillCandidate(BELT_ITEM, "belt-only"),
  makeSkillCandidate(SHARED_SKILL, "shared-skill"),
  makeToolCandidate(SHARED_TOOL, "shared-tools", "shared-tool", "c"),
  makeSkillCandidate(SHARED_HELPER, "helper"),
];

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

function fixedClock() {
  let step = 0;
  const start = Date.parse("2026-12-30T12:00:00.000Z");
  return () => new Date(start + step++ * 1000);
}

async function createRoot(t, prefix) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), prefix)));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function openHarness({
  root,
  memoryName = "save-memory.json",
  sessionId,
  project,
  beltItems = [BELT_ITEM],
  candidates,
  recorded = [],
  answers = [],
}) {
  const memoryPath = path.join(root, memoryName);
  const eventsRoot = path.join(root, "events");
  const events = await openSessionEvents({
    root: eventsRoot,
    sessionId,
    files: eventFilesForPlatform(),
    now: fixedClock(),
  });
  const memory = openSaveMemory(nodeCacheFile(memoryPath));
  const coordinator = createRoundSaveCoordinator({
    project,
    events,
    memory,
    beltItems: () => beltItems,
    candidates: () => candidates,
    present(question, eligibleItems) {
      recorded.push({
        items: eligibleItems.map((ref) => ({ kind: ref.kind, id: ref.id })),
        questionRefs: question.items.map((entry) => ({
          kind: entry.ref.kind,
          id: entry.ref.id,
        })),
      });
      return { choice: "not-now" };
    },
    onAnswer(question, answer) {
      answers.push({
        refs: question.items.map((entry) => ({
          kind: entry.ref.kind,
          id: entry.ref.id,
        })),
        answer,
      });
    },
  });
  return {
    coordinator,
    events,
    memory,
    memoryPath,
    eventsRoot,
    recorded,
    answers,
  };
}

test("automatic reload after unload does not contribute until explicitly re-added", async (t) => {
  const root = await createRoot(t, "save-auto-reload-");
  const project = "project-auto-reload";
  const recorded = [];
  const answers = [];

  const harness = await openHarness({
    root,
    sessionId: "auto-reload-three-items",
    project,
    candidates: STANDARD_CANDIDATES,
    recorded,
    answers,
  });

  await harness.coordinator.record({
    type: "load",
    item: BELT_ITEM,
    cause: "user",
  });
  await harness.coordinator.record({
    type: "load",
    item: ITEM_A,
    cause: "user",
  });
  await harness.coordinator.record({
    type: "load",
    item: ITEM_B,
    cause: "user",
  });
  await harness.coordinator.record({
    type: "load",
    item: ITEM_C,
    cause: "user",
  });
  await harness.coordinator.record({ type: "round-end" });

  assert.equal(recorded.length, 0);

  // Unload one manual item and restore it automatically before round two ends.
  await harness.coordinator.record({ type: "unload", item: ITEM_C });
  await harness.coordinator.record({
    type: "load",
    item: ITEM_C,
    cause: "automatic",
  });
  assert.deepEqual(addedItems(harness.events.list(), [BELT_ITEM]), [
    ITEM_A,
    ITEM_B,
  ]);

  await harness.coordinator.record({ type: "round-end" });
  assert.deepEqual(recorded, [
    {
      items: [ITEM_A, ITEM_B],
      questionRefs: [ITEM_A, ITEM_B],
    },
  ]);
  assert.equal(answers.length, 1);
  assert.deepEqual(answers[0].answer, { choice: "not-now" });

  // Rechecking without an explicit re-add stays silent.
  assert.deepEqual(await harness.coordinator.check(), {
    status: "skipped",
    reason: "already-asked",
  });
  assert.equal(recorded.length, 1);

  // Explicitly re-adding ITEM_C makes the enlarged set eligible once.
  await harness.coordinator.record({
    type: "load",
    item: ITEM_C,
    cause: "user",
  });
  assert.deepEqual(addedItems(harness.events.list(), [BELT_ITEM]), [
    ITEM_A,
    ITEM_B,
    ITEM_C,
  ]);
  assert.deepEqual(await harness.coordinator.check(), {
    status: "presented",
    items: [ITEM_A, ITEM_B, ITEM_C],
    optedOut: false,
  });
  assert.deepEqual(recorded, [
    {
      items: [ITEM_A, ITEM_B],
      questionRefs: [ITEM_A, ITEM_B],
    },
    {
      items: [ITEM_A, ITEM_B, ITEM_C],
      questionRefs: [ITEM_A, ITEM_B, ITEM_C],
    },
  ]);
  assert.equal(answers.length, 2);

  // Completing another round does not repeat the enlarged prompt.
  await harness.coordinator.record({ type: "round-end" });
  assert.equal(recorded.length, 2);

  // Reopening memory and replaying the same history remembers the enlarged set.
  const reopenedRecorded = [];
  const reopened = await openHarness({
    root,
    sessionId: "auto-reload-three-items",
    project,
    candidates: STANDARD_CANDIDATES,
    recorded: reopenedRecorded,
  });
  assert.deepEqual(await reopened.coordinator.check(), {
    status: "skipped",
    reason: "already-asked",
  });
  assert.deepEqual(reopenedRecorded, []);
  assert.deepEqual(
    await reopened.memory.shouldAsk({
      project,
      events: harness.events.list(),
      beltItems: [BELT_ITEM],
    }),
    {
      ask: false,
      items: [ITEM_A, ITEM_B, ITEM_C],
      reason: "already-asked",
    },
  );
});

test("unloading one of two manual items and reloading automatically leaves too few until explicitly re-added", async (t) => {
  const root = await createRoot(t, "save-auto-reload-pair-");
  const project = "project-auto-reload-pair";
  const recorded = [];

  const harness = await openHarness({
    root,
    sessionId: "auto-reload-pair",
    project,
    candidates: STANDARD_CANDIDATES,
    recorded,
  });

  await harness.coordinator.record({
    type: "load",
    item: BELT_ITEM,
    cause: "automatic",
  });
  await harness.coordinator.record({
    type: "load",
    item: ITEM_A,
    cause: "user",
  });
  await harness.coordinator.record({
    type: "load",
    item: ITEM_C,
    cause: "user",
  });
  await harness.coordinator.record({ type: "round-end" });

  await harness.coordinator.record({ type: "unload", item: ITEM_C });
  await harness.coordinator.record({
    type: "load",
    item: ITEM_C,
    cause: "automatic",
  });
  await harness.coordinator.record({ type: "round-end" });

  assert.deepEqual(recorded, []);
  assert.deepEqual(await harness.coordinator.check(), {
    status: "skipped",
    reason: "too-few",
  });

  await harness.coordinator.record({
    type: "load",
    item: ITEM_C,
    cause: "user",
  });
  assert.deepEqual(await harness.coordinator.check(), {
    status: "presented",
    items: [ITEM_A, ITEM_C],
    optedOut: false,
  });
  assert.deepEqual(recorded, [
    {
      items: [ITEM_A, ITEM_C],
      questionRefs: [ITEM_A, ITEM_C],
    },
  ]);

  assert.deepEqual(await harness.coordinator.check(), {
    status: "skipped",
    reason: "already-asked",
  });
  assert.equal(recorded.length, 1);
});

test("shared identifier across skill and tool keeps automatic reload isolated by kind across memory reopen", async (t) => {
  const root = await createRoot(t, "save-auto-reload-shared-id-");
  const project = "project-shared-id";
  const recorded = [];

  const harness = await openHarness({
    root,
    sessionId: "shared-id-history",
    project,
    candidates: SHARED_CANDIDATES,
    recorded,
  });

  // Load belt item and three manual additions where skill and tool share SHARED_ID.
  await harness.coordinator.record({
    type: "load",
    item: BELT_ITEM,
    cause: "user",
  });
  await harness.coordinator.record({
    type: "load",
    item: SHARED_SKILL,
    cause: "user",
  });
  await harness.coordinator.record({
    type: "load",
    item: SHARED_TOOL,
    cause: "user",
  });
  await harness.coordinator.record({
    type: "load",
    item: SHARED_HELPER,
    cause: "user",
  });
  await harness.coordinator.record({ type: "round-end" });

  // Unload only the tool with SHARED_ID and restore it automatically.
  await harness.coordinator.record({ type: "unload", item: SHARED_TOOL });
  await harness.coordinator.record({
    type: "load",
    item: SHARED_TOOL,
    cause: "automatic",
  });
  assert.deepEqual(addedItems(harness.events.list(), [BELT_ITEM]), [
    SHARED_SKILL,
    SHARED_HELPER,
  ]);

  await harness.coordinator.record({ type: "round-end" });
  assert.deepEqual(recorded, [
    {
      items: [SHARED_SKILL, SHARED_HELPER],
      questionRefs: [SHARED_SKILL, SHARED_HELPER],
    },
  ]);

  // Explicitly re-add only the tool with SHARED_ID; enlarged set is eligible once.
  await harness.coordinator.record({
    type: "load",
    item: SHARED_TOOL,
    cause: "user",
  });
  assert.deepEqual(await harness.coordinator.check(), {
    status: "presented",
    items: [SHARED_SKILL, SHARED_HELPER, SHARED_TOOL],
    optedOut: false,
  });
  assert.deepEqual(recorded, [
    {
      items: [SHARED_SKILL, SHARED_HELPER],
      questionRefs: [SHARED_SKILL, SHARED_HELPER],
    },
    {
      items: [SHARED_SKILL, SHARED_HELPER, SHARED_TOOL],
      questionRefs: [SHARED_SKILL, SHARED_HELPER, SHARED_TOOL],
    },
  ]);

  // Reopen memory and replay the exact history before and after explicit re-add.
  const history = harness.events.list();
  const automaticReloadPrefix = history.slice(0, -1);
  const reopenedRecorded = [];
  const reopened = await openHarness({
    root,
    sessionId: "shared-id-history",
    project,
    candidates: SHARED_CANDIDATES,
    recorded: reopenedRecorded,
  });

  assert.deepEqual(
    await reopened.memory.shouldAsk({
      project,
      events: automaticReloadPrefix,
      beltItems: [BELT_ITEM],
    }),
    {
      ask: false,
      items: [SHARED_SKILL, SHARED_HELPER],
      reason: "already-asked",
    },
  );
  assert.deepEqual(
    await reopened.memory.shouldAsk({
      project,
      events: history,
      beltItems: [BELT_ITEM],
    }),
    {
      ask: false,
      items: [SHARED_SKILL, SHARED_HELPER, SHARED_TOOL],
      reason: "already-asked",
    },
  );
  assert.deepEqual(await reopened.coordinator.check(), {
    status: "skipped",
    reason: "already-asked",
  });
  assert.deepEqual(reopenedRecorded, []);

  // Replaying the same history into a fresh memory reproduces both eligibility decisions.
  const replayMemory = openSaveMemory(
    nodeCacheFile(path.join(root, "replay-memory.json")),
  );
  const beforeReadd = await replayMemory.shouldAsk({
    project,
    events: automaticReloadPrefix,
    beltItems: [BELT_ITEM],
  });
  assert.deepEqual(beforeReadd, {
    ask: true,
    items: [SHARED_SKILL, SHARED_HELPER],
    reason: "ask",
  });
  await replayMemory.markAsked(project, beforeReadd.items);

  assert.deepEqual(
    await replayMemory.shouldAsk({
      project,
      events: automaticReloadPrefix,
      beltItems: [BELT_ITEM],
    }),
    {
      ask: false,
      items: [SHARED_SKILL, SHARED_HELPER],
      reason: "already-asked",
    },
  );

  const afterReadd = await replayMemory.shouldAsk({
    project,
    events: history,
    beltItems: [BELT_ITEM],
  });
  assert.deepEqual(afterReadd, {
    ask: true,
    items: [SHARED_SKILL, SHARED_HELPER, SHARED_TOOL],
    reason: "ask",
  });
  await replayMemory.markAsked(project, afterReadd.items);

  const reopenedReplayMemory = openSaveMemory(
    nodeCacheFile(path.join(root, "replay-memory.json")),
  );
  assert.deepEqual(
    await reopenedReplayMemory.shouldAsk({
      project,
      events: history,
      beltItems: [BELT_ITEM],
    }),
    {
      ask: false,
      items: [SHARED_SKILL, SHARED_HELPER, SHARED_TOOL],
      reason: "already-asked",
    },
  );
});
