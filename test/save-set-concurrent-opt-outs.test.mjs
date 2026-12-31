import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createRoundSaveCoordinator } from "../packages/core/src/round-save-coordinator.ts";
import {
  openSaveMemory,
  setKey,
} from "../packages/core/src/save-question-timing.ts";
import { nodeCacheFile } from "../packages/core/src/search-cache.ts";
import {
  nodeEventFiles,
  openSessionEvents,
} from "../packages/core/src/session-events.ts";

const COMMIT_SHARED_SKILL = "1".repeat(40);
const COMMIT_EXTRA_SKILL = "2".repeat(40);
const FP_SHARED_TOOL = `sha256:${"a".repeat(64)}`;

const CANDIDATES = Object.freeze([
  {
    ref: { kind: "skill", id: "shared-notes" },
    item: {
      kind: "skill",
      name: "shared-notes",
      repo: "github.com/example-org/shared-notes",
      path: "skills/shared-notes",
      commit: COMMIT_SHARED_SKILL,
    },
  },
  {
    ref: { kind: "tool", id: "shared-docs" },
    item: {
      kind: "tool",
      server: "shared-docs",
      package: "npm:@example-org/shared-docs@1.0.0",
      tools: [{ name: "read_page", fingerprint: FP_SHARED_TOOL }],
    },
  },
  {
    ref: { kind: "skill", id: "extra-review" },
    item: {
      kind: "skill",
      name: "extra-review",
      repo: "github.com/example-org/extra-review",
      path: "skills/extra-review",
      commit: COMMIT_EXTRA_SKILL,
    },
  },
]);

const SHARED_SKILL_REF = CANDIDATES[0].ref;
const SHARED_TOOL_REF = CANDIDATES[1].ref;
const EXTRA_SKILL_REF = CANDIDATES[2].ref;

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function fixedClock(startIso) {
  let step = 0;
  const start = Date.parse(startIso);
  return () => new Date(start + step++ * 1000);
}

function projectHash(project) {
  return createHash("sha256").update(project).digest("hex");
}

function cloneCandidates() {
  return CANDIDATES.map((entry) => ({
    ref: { kind: entry.ref.kind, id: entry.ref.id },
    item: structuredClone(entry.item),
  }));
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

async function createTempRoot(t) {
  const raw = await mkdtemp(path.join(tmpdir(), "ct-save-concurrent-optout-"));
  const root = await realpath(raw);
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

async function readMemoryState(memoryPath) {
  return JSON.parse(await readFile(memoryPath, "utf8"));
}

/**
 * Controlled CacheFile coordinator backed by a real file in the disposable
 * test directory. Uses an in-memory FIFO lock queue instead of lock-file
 * polling so overlapping writes are ordered deterministically without
 * wall-clock delays.
 */
function createControlledStorage(memoryPath) {
  const backing = nodeCacheFile(memoryPath);
  const writes = [];
  let tail = Promise.resolve();

  function classifyWrite(previousRaw, nextRaw) {
    const prev = previousRaw ? JSON.parse(previousRaw).projects : {};
    const next = JSON.parse(nextRaw).projects;
    const changes = [];
    for (const [hash, entry] of Object.entries(next)) {
      const before = Object.hasOwn(prev, hash) ? prev[hash] : undefined;
      if (!before) {
        changes.push(entry.optedOut ? `opt-out:${hash}` : `claim:${hash}`);
      } else if (!before.optedOut && entry.optedOut) {
        changes.push(`opt-out:${hash}`);
      } else if (before.asked.length !== entry.asked.length) {
        changes.push(`claim:${hash}`);
      }
    }
    return changes;
  }

  function handle(label, hooks = {}) {
    return {
      withLock(operation) {
        const task = tail.then(async () => {
          if (hooks.beforeLock) await hooks.beforeLock();
          return operation();
        });
        tail = task.then(
          () => undefined,
          () => undefined,
        );
        return task;
      },
      async read() {
        const text = await backing.read();
        if (hooks.onRead) await hooks.onRead(text);
        return text;
      },
      async replace(text) {
        const previous = await backing.read();
        if (hooks.beforeReplace) await hooks.beforeReplace(previous, text);
        await backing.replace(text);
        writes.push({
          label,
          changes: classifyWrite(previous, text),
          snapshot: JSON.parse(text),
        });
        if (hooks.afterReplace) await hooks.afterReplace(text);
      },
    };
  }

  return { handle, writes };
}

async function openProject({
  eventsRoot,
  sessionId,
  project,
  job,
  now,
  memoryFile,
  present,
  onAnswer,
}) {
  const events = await openSessionEvents({
    root: eventsRoot,
    sessionId,
    files: eventFilesForPlatform(),
    now,
  });
  const memory = openSaveMemory(memoryFile);
  const coordinator = createRoundSaveCoordinator({
    project,
    events,
    memory,
    beltItems: () => [],
    candidates: cloneCandidates,
    takenNames: () => [],
    job: () => job,
    present,
    onAnswer,
  });
  return { events, memory, coordinator };
}

async function runConcurrentOptOutScenario(t, order) {
  const root = await createTempRoot(t);
  const memoryPath = path.join(root, "shared-save-memory.json");
  const eventsOptOutRoot = path.join(root, "events-opt-out");
  const eventsClaimRoot = path.join(root, "events-claim");
  const eventsControlRoot = path.join(root, "events-control");

  const projectOptOut = path.join(root, "project-opt-out");
  const projectClaim = path.join(root, "project-claim");
  const projectControl = path.join(root, "project-control");

  const hashOptOut = projectHash(projectOptOut);
  const hashClaim = projectHash(projectClaim);
  const hashControl = projectHash(projectControl);

  const initialSetKey = setKey([SHARED_SKILL_REF, SHARED_TOOL_REF]);
  const expandedSetKey = setKey([
    SHARED_SKILL_REF,
    SHARED_TOOL_REF,
    EXTRA_SKILL_REF,
  ]);

  const storage = createControlledStorage(memoryPath);

  const optOutOpened = deferred();
  const optOutAnswer = deferred();
  const optOutWriteStarted = deferred();
  const releaseOptOutWrite = deferred();
  const claimWriteStarted = deferred();
  const releaseClaimWrite = deferred();

  const optOutCaptured = [];
  const claimCaptured = [];
  const controlCaptured = [];

  // Gate the second writer until the first writer is actively inside replace().
  let optOutWriteCount = 0;
  const optOutHooks = {
    async beforeReplace() {
      optOutWriteCount++;
      // Write #1 is the initial claim before presenting; write #2 is optOut().
      if (optOutWriteCount !== 2) return;
      optOutWriteStarted.resolve();
      if (order === "opt-out-first") {
        await releaseOptOutWrite.promise;
      } else {
        await claimWriteStarted.promise;
        await releaseOptOutWrite.promise;
      }
    },
  };

  const claimHooks = {
    async beforeReplace() {
      claimWriteStarted.resolve();
      if (order === "claim-first") {
        await releaseClaimWrite.promise;
      } else {
        await optOutWriteStarted.promise;
        await releaseClaimWrite.promise;
      }
    },
  };

  const optOutProject = await openProject({
    eventsRoot: eventsOptOutRoot,
    sessionId: "opt-out-1",
    project: projectOptOut,
    job: "Opt-out project",
    now: fixedClock("2026-12-30T09:00:00.000Z"),
    memoryFile: storage.handle("opt-out-project", optOutHooks),
    async present(question, eligibleItems) {
      optOutCaptured.push({
        question,
        eligibleItems: eligibleItems.map((item) => ({ ...item })),
      });
      optOutOpened.resolve();
      return optOutAnswer.promise;
    },
  });

  const claimProject = await openProject({
    eventsRoot: eventsClaimRoot,
    sessionId: "claim-1",
    project: projectClaim,
    job: "Claim project",
    now: fixedClock("2026-12-30T09:10:00.000Z"),
    memoryFile: storage.handle("claim-project", claimHooks),
    present(question, eligibleItems) {
      claimCaptured.push({
        question,
        eligibleItems: eligibleItems.map((item) => ({ ...item })),
      });
      return { choice: "not-now" };
    },
  });

  const controlProject = await openProject({
    eventsRoot: eventsControlRoot,
    sessionId: "control-1",
    project: projectControl,
    job: "Single-item control",
    now: fixedClock("2026-12-30T09:20:00.000Z"),
    memoryFile: storage.handle("control-project"),
    present(question, eligibleItems) {
      controlCaptured.push({ question, eligibleItems });
      return { choice: "not-now" };
    },
  });

  // Load identical item IDs in both active projects; single item in control.
  for (const target of [optOutProject, claimProject]) {
    await target.coordinator.record({
      type: "load",
      item: SHARED_SKILL_REF,
      cause: "user",
    });
    await target.coordinator.record({
      type: "load",
      item: SHARED_TOOL_REF,
      cause: "user",
    });
    await target.coordinator.record({ type: "round-end" });
  }
  await controlProject.coordinator.record({
    type: "load",
    item: SHARED_SKILL_REF,
    cause: "user",
  });
  await controlProject.coordinator.record({ type: "round-end" });

  // Confirm round 1 stays silent and has not created the shared memory file.
  assert.equal(optOutCaptured.length, 0);
  assert.equal(claimCaptured.length, 0);
  assert.equal(controlCaptured.length, 0);
  await assert.rejects(() => readFile(memoryPath, "utf8"), { code: "ENOENT" });

  // Single-item control reaches round 2 and stays silent with no memory entry.
  await controlProject.coordinator.record({ type: "round-end" });
  assert.deepEqual(await controlProject.coordinator.check(), {
    status: "skipped",
    reason: "too-few",
  });
  assert.equal(controlCaptured.length, 0);
  assert.equal(storage.writes.length, 0);

  // Project A enters round 2 and holds its question open.
  const optOutRound2 = optOutProject.coordinator.record({ type: "round-end" });
  await optOutOpened.promise;
  assert.equal(storage.writes.length, 1);
  assert.deepEqual(storage.writes[0].changes, [`claim:${hashOptOut}`]);

  // Now race Project A's opt-out against Project B's first round-2 claim in
  // the requested write order.
  let claimRound2;
  if (order === "opt-out-first") {
    optOutAnswer.resolve({ choice: "never-in-project" });
    await optOutWriteStarted.promise;
    claimRound2 = claimProject.coordinator.record({ type: "round-end" });
    releaseOptOutWrite.resolve();
    await claimWriteStarted.promise;
    releaseClaimWrite.resolve();
  } else {
    claimRound2 = claimProject.coordinator.record({ type: "round-end" });
    await claimWriteStarted.promise;
    optOutAnswer.resolve({ choice: "never-in-project" });
    releaseClaimWrite.resolve();
    await optOutWriteStarted.promise;
    releaseOptOutWrite.resolve();
  }

  await Promise.all([optOutRound2, claimRound2]);

  // Verify the exact write order on the shared memory file.
  const observedOrder = storage.writes
    .slice(1)
    .flatMap((entry) => entry.changes);
  const expectedOrder =
    order === "opt-out-first"
      ? [`opt-out:${hashOptOut}`, `claim:${hashClaim}`]
      : [`claim:${hashClaim}`, `opt-out:${hashOptOut}`];
  assert.deepEqual(observedOrder, expectedOrder);

  // Verify independent event histories and identical presented item IDs.
  assert.equal(optOutProject.events.list().length, 4);
  assert.equal(claimProject.events.list().length, 4);
  assert.equal(controlProject.events.list().length, 3);
  assert.deepEqual(optOutCaptured[0].eligibleItems, [
    SHARED_SKILL_REF,
    SHARED_TOOL_REF,
  ]);
  assert.deepEqual(claimCaptured[0].eligibleItems, [
    SHARED_SKILL_REF,
    SHARED_TOOL_REF,
  ]);

  // Reopen the shared memory file from disk with brand-new handles and verify
  // that opt-out survives, claim remembers the exact set, and control is absent.
  const afterConcurrent = await readMemoryState(memoryPath);
  assert.equal(afterConcurrent.format, 1);
  assert.deepEqual(afterConcurrent.projects[hashOptOut], {
    optedOut: true,
    asked: [initialSetKey],
  });
  assert.deepEqual(afterConcurrent.projects[hashClaim], {
    optedOut: false,
    asked: [initialSetKey],
  });
  assert.equal(Object.hasOwn(afterConcurrent.projects, hashControl), false);

  const reopenedOptOutCaptured = [];
  const reopenedClaimCaptured = [];
  const reopenedControlCaptured = [];

  const optOutReopened = await openProject({
    eventsRoot: eventsOptOutRoot,
    sessionId: "opt-out-2",
    project: projectOptOut,
    job: "Opt-out reopened",
    now: fixedClock("2026-12-30T10:00:00.000Z"),
    memoryFile: nodeCacheFile(memoryPath),
    present(question, eligibleItems) {
      reopenedOptOutCaptured.push({ question, eligibleItems });
      return { choice: "not-now" };
    },
  });

  const claimReopened = await openProject({
    eventsRoot: eventsClaimRoot,
    sessionId: "claim-2",
    project: projectClaim,
    job: "Claim reopened",
    now: fixedClock("2026-12-30T10:10:00.000Z"),
    memoryFile: nodeCacheFile(memoryPath),
    present(question, eligibleItems) {
      reopenedClaimCaptured.push({ question, eligibleItems });
      return { choice: "not-now" };
    },
  });

  const controlReopened = await openProject({
    eventsRoot: eventsControlRoot,
    sessionId: "control-2",
    project: projectControl,
    job: "Control reopened",
    now: fixedClock("2026-12-30T10:20:00.000Z"),
    memoryFile: nodeCacheFile(memoryPath),
    present(question, eligibleItems) {
      reopenedControlCaptured.push({ question, eligibleItems });
      return { choice: "not-now" };
    },
  });

  // Reload the exact same items in reversed order across both active projects.
  for (const target of [optOutReopened, claimReopened]) {
    await target.coordinator.record({
      type: "load",
      item: SHARED_TOOL_REF,
      cause: "user",
    });
    await target.coordinator.record({
      type: "load",
      item: SHARED_SKILL_REF,
      cause: "user",
    });
    await target.coordinator.record({ type: "round-end" });
    await target.coordinator.record({ type: "round-end" });
  }
  await controlReopened.coordinator.record({
    type: "load",
    item: SHARED_SKILL_REF,
    cause: "user",
  });
  await controlReopened.coordinator.record({ type: "round-end" });
  await controlReopened.coordinator.record({ type: "round-end" });

  assert.deepEqual(await optOutReopened.coordinator.check(), {
    status: "skipped",
    reason: "opted-out",
  });
  assert.deepEqual(await claimReopened.coordinator.check(), {
    status: "skipped",
    reason: "already-asked",
  });
  assert.deepEqual(await controlReopened.coordinator.check(), {
    status: "skipped",
    reason: "too-few",
  });
  assert.equal(reopenedOptOutCaptured.length, 0);
  assert.equal(reopenedClaimCaptured.length, 0);
  assert.equal(reopenedControlCaptured.length, 0);

  // Add a genuinely new item to both active projects; only the non-opted-out
  // project becomes eligible again.
  await optOutReopened.coordinator.record({
    type: "load",
    item: EXTRA_SKILL_REF,
    cause: "user",
  });
  await claimReopened.coordinator.record({
    type: "load",
    item: EXTRA_SKILL_REF,
    cause: "user",
  });

  assert.deepEqual(await optOutReopened.coordinator.check(), {
    status: "skipped",
    reason: "opted-out",
  });
  assert.deepEqual(await claimReopened.coordinator.check(), {
    status: "presented",
    items: [EXTRA_SKILL_REF, SHARED_SKILL_REF, SHARED_TOOL_REF],
    optedOut: false,
  });

  assert.equal(reopenedOptOutCaptured.length, 0);
  assert.equal(reopenedClaimCaptured.length, 1);
  assert.deepEqual(reopenedClaimCaptured[0].eligibleItems, [
    EXTRA_SKILL_REF,
    SHARED_SKILL_REF,
    SHARED_TOOL_REF,
  ]);

  // Repeating the check after presentation stays silent for the expanded set.
  assert.deepEqual(await claimReopened.coordinator.check(), {
    status: "skipped",
    reason: "already-asked",
  });

  const finalState = await readMemoryState(memoryPath);
  assert.deepEqual(finalState.projects[hashOptOut], {
    optedOut: true,
    asked: [initialSetKey],
  });
  assert.deepEqual(finalState.projects[hashClaim], {
    optedOut: false,
    asked: [initialSetKey, expandedSetKey],
  });
  assert.equal(Object.hasOwn(finalState.projects, hashControl), false);
}

test("simultaneous opt-out and claim preserve both when opt-out writes first", async (t) => {
  await runConcurrentOptOutScenario(t, "opt-out-first");
});

test("simultaneous opt-out and claim preserve both when claim writes first", async (t) => {
  await runConcurrentOptOutScenario(t, "claim-first");
});
