import assert from "node:assert/strict";
import {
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
import { explainSaveQuestionRound } from "../packages/core/src/save-question-round-explanation.ts";
import {
  openSaveMemory,
  setKey,
} from "../packages/core/src/save-question-timing.ts";
import { nodeCacheFile } from "../packages/core/src/search-cache.ts";
import {
  nodeEventFiles,
  openSessionEvents,
} from "../packages/core/src/session-events.ts";

const COMMIT_ALPHA = "1".repeat(40);
const COMMIT_BELT = "2".repeat(40);
const COMMIT_AUTO = "3".repeat(40);
const COMMIT_ALT = "4".repeat(40);
const FP_DOCS = `sha256:${"a".repeat(64)}`;

const FIXTURE_METADATA = Object.freeze({
  candidates: [
    {
      ref: { kind: "skill", id: "alpha-notes" },
      item: {
        kind: "skill",
        name: "alpha-notes",
        repo: "github.com/example-org/alpha-skill",
        path: "skills/alpha-notes",
        commit: COMMIT_ALPHA,
      },
    },
    {
      ref: { kind: "skill", id: "alpha-notes-belt" },
      item: {
        kind: "skill",
        name: "alpha-notes-belt",
        repo: "github.com/example-org/alpha-belt-skill",
        path: "skills/alpha-notes-belt",
        commit: COMMIT_BELT,
      },
    },
    {
      ref: { kind: "skill", id: "auto-helper" },
      item: {
        kind: "skill",
        name: "auto-helper",
        repo: "github.com/example-org/auto-skill",
        path: "skills/auto-helper",
        commit: COMMIT_AUTO,
      },
    },
    {
      ref: { kind: "skill", id: "gamma-check" },
      item: {
        kind: "skill",
        name: "gamma-check",
        repo: "github.com/example-org/gamma-skill",
        path: "skills/gamma-check",
        commit: COMMIT_ALT,
      },
    },
    {
      ref: { kind: "tool", id: "docs-server" },
      item: {
        kind: "tool",
        server: "docs-server",
        package: "npm:@example-org/docs-mcp@1.0.0",
        tools: [{ name: "create_page", fingerprint: FP_DOCS }],
      },
    },
  ],
});

const ALPHA_REF = FIXTURE_METADATA.candidates[0].ref;
const BELT_SIMILAR_REF = FIXTURE_METADATA.candidates[1].ref;
const AUTO_REF = FIXTURE_METADATA.candidates[2].ref;
const ALT_REF = FIXTURE_METADATA.candidates[3].ref;
const DOCS_TOOL_REF = FIXTURE_METADATA.candidates[4].ref;

function fixedClock(startIso = "2026-12-30T12:00:00.000Z") {
  let step = 0;
  const start = Date.parse(startIso);
  return () => new Date(start + step++ * 1000);
}

function eventFilesForPlatform() {
  const base = nodeEventFiles();
  if (process.platform !== "win32") return base;
  // nodeEventFiles().mkdir refuses Windows because POSIX mode bits cannot be
  // verified there; reuse the real file and lock methods after creating dir.
  return {
    ...base,
    async mkdir(dir) {
      await mkdir(dir, { recursive: true });
    },
  };
}

function trackedCacheFile(filePath) {
  const inner = nodeCacheFile(filePath);
  let reads = 0;
  let writes = 0;
  return {
    async read() {
      reads++;
      return inner.read();
    },
    async replace(text) {
      writes++;
      return inner.replace(text);
    },
    ...(inner.withLock
      ? {
          withLock(fn) {
            return inner.withLock(fn);
          },
        }
      : {}),
    reads: () => reads,
    writes: () => writes,
  };
}

async function createTempRoot(t) {
  const raw = await mkdtemp(
    path.join(tmpdir(), "ct-save-explanation-round-resume-"),
  );
  const root = await realpath(raw);
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

async function loadCandidatesFromFixture(metadataPath) {
  const text = await readFile(metadataPath, "utf8");
  const parsed = JSON.parse(text);
  return parsed.candidates.map((entry) => ({
    ref: { kind: entry.ref.kind, id: entry.ref.id },
    item: structuredClone(entry.item),
  }));
}

async function openFreshHandles({
  eventsRoot,
  memoryPath,
  metadataPath,
  sessionId,
  project,
  now,
  presented,
  beltItems = [BELT_SIMILAR_REF],
}) {
  const events = await openSessionEvents({
    root: eventsRoot,
    sessionId,
    files: eventFilesForPlatform(),
    now,
  });
  const file = trackedCacheFile(memoryPath);
  const memory = openSaveMemory(file);
  const candidates = await loadCandidatesFromFixture(metadataPath);
  const coordinator = createRoundSaveCoordinator({
    project,
    events,
    memory,
    beltItems: () => beltItems,
    candidates: () => candidates,
    takenNames: () => [],
    job: () => "Resume explanation check",
    present: async (question, eligibleItems) => {
      presented.push({
        question,
        eligibleItems: eligibleItems.map((item) => ({ ...item })),
      });
      return { choice: "not-now" };
    },
  });
  return { events, file, memory, coordinator };
}

test("compares explanation with coordinator across resume, reverse restore, and substitution", async (t) => {
  const root = await createTempRoot(t);
  const eventsRoot = path.join(root, "events");
  const memoryPath = path.join(root, "save-memory.json");
  const metadataPath = path.join(root, "fixture-metadata.json");
  const project = path.join(root, "project-resume-explain");
  const sessionId = "session-explain-resume";
  const beltItems = [BELT_SIMILAR_REF];
  const now = fixedClock();

  await writeFile(
    metadataPath,
    JSON.stringify(FIXTURE_METADATA, null, 2),
    "utf8",
  );

  const presented = [];

  await t.test(
    "round one reports too-early in both paths without writing memory",
    async () => {
      const { events, file, memory, coordinator } = await openFreshHandles({
        eventsRoot,
        memoryPath,
        metadataPath,
        sessionId,
        project,
        now,
        presented,
        beltItems,
      });

      await coordinator.record({
        type: "load",
        item: ALPHA_REF,
        cause: "user",
      });
      await coordinator.record({
        type: "load",
        item: DOCS_TOOL_REF,
        cause: "user",
      });
      await coordinator.record({
        type: "load",
        item: AUTO_REF,
        cause: "automatic",
      });
      await coordinator.record({
        type: "load",
        item: BELT_SIMILAR_REF,
        cause: "user",
      });
      await coordinator.record({ type: "use", item: ALPHA_REF });
      await coordinator.record({ type: "round-end" });

      const explanation = await explainSaveQuestionRound({
        memory,
        project,
        events: events.list(),
        beltItems,
      });
      assert.deepEqual(explanation, {
        decision: {
          ask: false,
          reason: "too-early",
          items: [ALPHA_REF, DOCS_TOOL_REF],
        },
        promptStatus: "not-recorded",
        completedRounds: 1,
        breakdown: {
          candidates: [ALPHA_REF, DOCS_TOOL_REF],
          automatic: [AUTO_REF],
          belt: [BELT_SIMILAR_REF],
          unloaded: [],
        },
      });
      assert.deepEqual(await coordinator.check(), {
        status: "skipped",
        reason: "too-early",
      });
      assert.equal(presented.length, 0);
      assert.equal(file.writes(), 0);
      await assert.rejects(() => readFile(memoryPath, "utf8"), {
        code: "ENOENT",
      });
    },
  );

  await t.test(
    "resuming after round two explains read-only on completed prefix before coordinator records prompt",
    async () => {
      const { events, file, memory, coordinator } = await openFreshHandles({
        eventsRoot,
        memoryPath,
        metadataPath,
        sessionId,
        project,
        now,
        presented,
        beltItems,
      });

      // Reach round-two eligibility directly in the event log without
      // invoking the coordinator's presenter yet.
      await events.record({ type: "round-end" });
      const completedPrefix = events.list();
      const eventsWithUnfinishedRound = [
        ...completedPrefix,
        {
          type: "load",
          round: 3,
          time: "2026-12-30T12:10:00.000Z",
          item: ALT_REF,
          cause: "user",
        },
      ];

      const first = await explainSaveQuestionRound({
        memory,
        project,
        events: eventsWithUnfinishedRound,
        beltItems,
      });
      const second = await explainSaveQuestionRound({
        memory,
        project,
        events: eventsWithUnfinishedRound,
        beltItems,
      });

      assert.deepEqual(second, first);
      assert.deepEqual(first, {
        decision: {
          ask: true,
          reason: "ask",
          items: [ALPHA_REF, DOCS_TOOL_REF],
        },
        promptStatus: "not-recorded",
        completedRounds: 2,
        breakdown: {
          candidates: [ALPHA_REF, DOCS_TOOL_REF],
          automatic: [AUTO_REF],
          belt: [BELT_SIMILAR_REF],
          unloaded: [],
        },
      });
      assert.equal(file.writes(), 0);
      await assert.rejects(() => readFile(memoryPath, "utf8"), {
        code: "ENOENT",
      });

      // Record the actual prompt through the existing coordinator interface.
      const outcome = await coordinator.check();
      assert.deepEqual(outcome, {
        status: "presented",
        items: [ALPHA_REF, DOCS_TOOL_REF],
        optedOut: false,
      });
      assert.equal(presented.length, 1);
      assert.deepEqual(presented[0].eligibleItems, [ALPHA_REF, DOCS_TOOL_REF]);
      assert.deepEqual(
        presented[0].question.items.map((entry) => entry.ref),
        [ALPHA_REF, DOCS_TOOL_REF],
      );
      assert.equal(file.writes(), 1);

      const savedMemory = JSON.parse(await readFile(memoryPath, "utf8"));
      assert.equal(savedMemory.format, 1);
      const projectEntries = Object.values(savedMemory.projects);
      assert.equal(projectEntries.length, 1);
      assert.deepEqual(projectEntries[0].asked, [
        setKey([ALPHA_REF, DOCS_TOOL_REF]),
      ]);

      const afterPrompt = await explainSaveQuestionRound({
        memory,
        project,
        events: eventsWithUnfinishedRound,
        beltItems,
      });
      assert.deepEqual(afterPrompt.decision, {
        ask: false,
        reason: "already-asked",
        items: [ALPHA_REF, DOCS_TOOL_REF],
      });
      assert.equal(afterPrompt.promptStatus, "not-recorded");
      assert.equal(file.writes(), 1);
    },
  );

  await t.test(
    "reopening memory, removing, and restoring the same set in reverse order stays already-asked in both paths",
    async () => {
      const { events, file, memory, coordinator } = await openFreshHandles({
        eventsRoot,
        memoryPath,
        metadataPath,
        sessionId,
        project,
        now,
        presented,
        beltItems,
      });

      // Remove both user additions and verify both paths report too-few.
      await coordinator.record({ type: "unload", item: ALPHA_REF });
      await coordinator.record({ type: "unload", item: DOCS_TOOL_REF });
      await coordinator.record({ type: "round-end" });

      const afterRemoval = await explainSaveQuestionRound({
        memory,
        project,
        events: events.list(),
        beltItems,
      });
      assert.deepEqual(afterRemoval.decision, {
        ask: false,
        reason: "too-few",
        items: [],
      });
      assert.equal(afterRemoval.completedRounds, 3);
      assert.deepEqual(afterRemoval.breakdown, {
        candidates: [],
        automatic: [AUTO_REF],
        belt: [BELT_SIMILAR_REF],
        unloaded: [ALPHA_REF, DOCS_TOOL_REF],
      });
      assert.deepEqual(await coordinator.check(), {
        status: "skipped",
        reason: "too-few",
      });
      assert.equal(presented.length, 1);
      assert.equal(file.writes(), 0);

      // Restore the exact same set in reverse order.
      await coordinator.record({
        type: "load",
        item: DOCS_TOOL_REF,
        cause: "user",
      });
      await coordinator.record({
        type: "load",
        item: ALPHA_REF,
        cause: "user",
      });
      await events.record({ type: "round-end" });

      const afterRestore = await explainSaveQuestionRound({
        memory,
        project,
        events: events.list(),
        beltItems,
      });
      assert.deepEqual(afterRestore.decision, {
        ask: false,
        reason: "already-asked",
        items: [ALPHA_REF, DOCS_TOOL_REF],
      });
      assert.equal(afterRestore.promptStatus, "not-recorded");
      assert.equal(afterRestore.completedRounds, 4);
      assert.deepEqual(afterRestore.breakdown, {
        candidates: [ALPHA_REF, DOCS_TOOL_REF],
        automatic: [AUTO_REF],
        belt: [BELT_SIMILAR_REF],
        unloaded: [],
      });
      assert.deepEqual(await coordinator.check(), {
        status: "skipped",
        reason: "already-asked",
      });
      assert.equal(presented.length, 1);
      assert.equal(file.writes(), 0);
    },
  );

  await t.test(
    "substituting one genuinely different item becomes eligible again in both paths",
    async () => {
      const { events, file, memory, coordinator } = await openFreshHandles({
        eventsRoot,
        memoryPath,
        metadataPath,
        sessionId,
        project,
        now,
        presented,
        beltItems,
      });

      await coordinator.record({ type: "unload", item: DOCS_TOOL_REF });
      await coordinator.record({
        type: "load",
        item: ALT_REF,
        cause: "user",
      });
      await events.record({ type: "round-end" });

      const beforePrompt = await explainSaveQuestionRound({
        memory,
        project,
        events: events.list(),
        beltItems,
      });
      assert.deepEqual(beforePrompt, {
        decision: {
          ask: true,
          reason: "ask",
          items: [ALPHA_REF, ALT_REF],
        },
        promptStatus: "not-recorded",
        completedRounds: 5,
        breakdown: {
          candidates: [ALPHA_REF, ALT_REF],
          automatic: [AUTO_REF],
          belt: [BELT_SIMILAR_REF],
          unloaded: [DOCS_TOOL_REF],
        },
      });
      assert.equal(file.writes(), 0);

      const outcome = await coordinator.check();
      assert.deepEqual(outcome, {
        status: "presented",
        items: [ALPHA_REF, ALT_REF],
        optedOut: false,
      });
      assert.equal(presented.length, 2);
      assert.deepEqual(presented[1].eligibleItems, [ALPHA_REF, ALT_REF]);
      assert.equal(file.writes(), 1);

      const afterPrompt = await explainSaveQuestionRound({
        memory,
        project,
        events: events.list(),
        beltItems,
      });
      assert.deepEqual(afterPrompt.decision, {
        ask: false,
        reason: "already-asked",
        items: [ALPHA_REF, ALT_REF],
      });
      assert.deepEqual(await coordinator.check(), {
        status: "skipped",
        reason: "already-asked",
      });
      assert.equal(presented.length, 2);
      assert.equal(file.writes(), 1);
    },
  );
});

test("project opt-out control suppresses both explanation and coordinator after resume and substitution", async (t) => {
  const root = await createTempRoot(t);
  const eventsRoot = path.join(root, "events");
  const memoryPath = path.join(root, "save-memory.json");
  const metadataPath = path.join(root, "fixture-metadata.json");
  const project = path.join(root, "project-opt-out");
  const sessionId = "session-opt-out-control";
  const beltItems = [BELT_SIMILAR_REF];
  const now = fixedClock();

  await writeFile(
    metadataPath,
    JSON.stringify(FIXTURE_METADATA, null, 2),
    "utf8",
  );

  const presented = [];
  const initial = await openFreshHandles({
    eventsRoot,
    memoryPath,
    metadataPath,
    sessionId,
    project,
    now,
    presented,
    beltItems,
  });

  await initial.memory.optOut(project);
  await initial.events.record({
    type: "load",
    item: ALPHA_REF,
    cause: "user",
  });
  await initial.events.record({
    type: "load",
    item: DOCS_TOOL_REF,
    cause: "user",
  });
  await initial.events.record({
    type: "load",
    item: AUTO_REF,
    cause: "automatic",
  });
  await initial.events.record({
    type: "load",
    item: BELT_SIMILAR_REF,
    cause: "user",
  });
  await initial.events.record({ type: "round-end" });
  await initial.events.record({ type: "round-end" });

  // Reopen handles to verify persisted opt-out across resume.
  const resumed = await openFreshHandles({
    eventsRoot,
    memoryPath,
    metadataPath,
    sessionId,
    project,
    now,
    presented,
    beltItems,
  });

  const beforeSub = await explainSaveQuestionRound({
    memory: resumed.memory,
    project,
    events: [
      ...resumed.events.list(),
      {
        type: "load",
        round: 3,
        time: "2026-12-30T12:15:00.000Z",
        item: ALT_REF,
        cause: "user",
      },
    ],
    beltItems,
  });
  assert.deepEqual(beforeSub.decision, {
    ask: false,
    reason: "opted-out",
    items: [ALPHA_REF, DOCS_TOOL_REF],
  });
  assert.equal(beforeSub.promptStatus, "not-recorded");
  assert.deepEqual(await resumed.coordinator.check(), {
    status: "skipped",
    reason: "opted-out",
  });
  assert.equal(resumed.file.writes(), 0);
  assert.equal(presented.length, 0);

  // Substitute one genuinely different item; opt-out still suppresses both paths.
  await resumed.events.record({ type: "unload", item: DOCS_TOOL_REF });
  await resumed.events.record({
    type: "load",
    item: ALT_REF,
    cause: "user",
  });
  await resumed.events.record({ type: "round-end" });

  const afterSub = await explainSaveQuestionRound({
    memory: resumed.memory,
    project,
    events: resumed.events.list(),
    beltItems,
  });
  assert.deepEqual(afterSub.decision, {
    ask: false,
    reason: "opted-out",
    items: [ALPHA_REF, ALT_REF],
  });
  assert.equal(afterSub.promptStatus, "not-recorded");
  assert.deepEqual(await resumed.coordinator.check(), {
    status: "skipped",
    reason: "opted-out",
  });
  assert.equal(resumed.file.writes(), 0);
  assert.equal(presented.length, 0);
});
