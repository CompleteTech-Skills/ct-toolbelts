import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
} from "node:fs/promises";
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

const COMMIT_A = "a".repeat(40);
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;

const CANDIDATES = Object.freeze([
  {
    ref: { kind: "skill", id: "skill:site-check" },
    item: {
      kind: "skill",
      name: "site-check",
      repo: "github.com/example-org/sample-skills",
      path: "skills/site-check",
      commit: COMMIT_A,
    },
  },
  {
    ref: { kind: "tool", id: "tool:check_links" },
    item: {
      kind: "tool",
      server: "site-tools",
      package: "npm:@example-org/site-tools@1.2.3",
      tools: [{ name: "check_links", fingerprint: FP_1 }],
    },
  },
  {
    ref: { kind: "tool", id: "tool:read_meta" },
    item: {
      kind: "tool",
      server: "site-tools",
      package: "npm:@example-org/site-tools@1.2.3",
      tools: [{ name: "read_meta", fingerprint: FP_2 }],
    },
  },
]);

const SKILL_REF = CANDIDATES[0].ref;
const TOOL_LINKS_REF = CANDIDATES[1].ref;
const TOOL_META_REF = CANDIDATES[2].ref;
const TWO_ITEM_SET_KEY = setKey([SKILL_REF, TOOL_LINKS_REF]);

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
  const raw = await mkdtemp(path.join(tmpdir(), "ct-save-multi-session-"));
  const root = await realpath(raw);
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

async function pathExists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch (error) {
    if (error && error.code === "ENOENT") return false;
    throw error;
  }
}

async function readMemoryState(memoryPath) {
  const text = await readFile(memoryPath, "utf8");
  return JSON.parse(text);
}

function countCompletedRounds(events) {
  return events.filter((event) => event.type === "round-end").length;
}

function usedRefIds(events) {
  return events
    .filter((event) => event.type === "use")
    .map((event) => `${event.item.kind}:${event.item.id}`);
}

function checkedByRefId(question) {
  return Object.fromEntries(
    question.items.map((item) => [
      `${item.ref.kind}:${item.ref.id}`,
      item.checked,
    ]),
  );
}

async function openCoordinator({
  eventsRoot,
  memoryPath,
  sessionId,
  project,
  job,
  now,
  present,
  onAnswer,
}) {
  const events = await openSessionEvents({
    root: eventsRoot,
    sessionId,
    files: eventFilesForPlatform(),
    now,
  });
  const memory = openSaveMemory(nodeCacheFile(memoryPath));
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

test("two sessions in one project stay silent on partial alternating rounds, then share once-per-set memory after reopening", async (t) => {
  const root = await createTempRoot(t);
  const projectAlpha = path.join(root, "project-alpha");
  const eventsARoot = path.join(root, "events-session-a");
  const eventsBRoot = path.join(root, "events-session-b");
  const memoryPath = path.join(root, "shared-save-memory.json");
  const beltsDir = path.join(root, "belts");

  const presentedA = [];
  const answersA = [];
  const presentedB = [];
  const answersB = [];

  const sessionA = await openCoordinator({
    eventsRoot: eventsARoot,
    memoryPath,
    sessionId: "project-alpha-session-a",
    project: projectAlpha,
    job: "Audit site links",
    now: fixedClock("2026-12-31T10:00:00.000Z"),
    present(question, eligibleItems) {
      presentedA.push({ question, eligibleItems });
      return { choice: "not-now" };
    },
    onAnswer(question, answer) {
      answersA.push({ question, answer });
    },
  });

  const sessionB = await openCoordinator({
    eventsRoot: eventsBRoot,
    memoryPath,
    sessionId: "project-alpha-session-b",
    project: projectAlpha,
    job: "Verify release pages",
    now: fixedClock("2026-12-31T10:05:00.000Z"),
    present(question, eligibleItems) {
      presentedB.push({ question, eligibleItems });
      return { choice: "not-now" };
    },
    onAnswer(question, answer) {
      answersB.push({ question, answer });
    },
  });

  // Each session loads only one different item from the potential two-item set.
  await sessionA.coordinator.record({
    type: "load",
    item: SKILL_REF,
    cause: "user",
  });
  await sessionB.coordinator.record({
    type: "load",
    item: TOOL_LINKS_REF,
    cause: "user",
  });

  // Alternate round completions: neither session prompts because the other loaded a different item.
  await sessionA.coordinator.record({ type: "round-end" });
  assert.deepEqual(await sessionA.coordinator.check(), {
    status: "skipped",
    reason: "too-early",
  });

  await sessionB.coordinator.record({ type: "round-end" });
  assert.deepEqual(await sessionB.coordinator.check(), {
    status: "skipped",
    reason: "too-early",
  });

  await sessionA.coordinator.record({ type: "round-end" });
  assert.deepEqual(await sessionA.coordinator.check(), {
    status: "skipped",
    reason: "too-few",
  });

  await sessionB.coordinator.record({ type: "round-end" });
  assert.deepEqual(await sessionB.coordinator.check(), {
    status: "skipped",
    reason: "too-few",
  });

  // Give session B an extra partial round so the sessions reach eligibility with different round counts.
  await sessionB.coordinator.record({ type: "round-end" });
  assert.deepEqual(await sessionB.coordinator.check(), {
    status: "skipped",
    reason: "too-few",
  });

  assert.equal(presentedA.length, 0);
  assert.equal(presentedB.length, 0);
  assert.equal(answersA.length, 0);
  assert.equal(answersB.length, 0);
  assert.equal(await pathExists(memoryPath), false);
  assert.equal(await pathExists(beltsDir), false);

  // Confirm each session has its own independent real event history on disk.
  const eventFileA = path.join(
    eventsARoot,
    `${createHash("sha256").update("project-alpha-session-a").digest("hex")}.jsonl`,
  );
  const eventFileB = path.join(
    eventsBRoot,
    `${createHash("sha256").update("project-alpha-session-b").digest("hex")}.jsonl`,
  );
  assert.equal(await pathExists(eventFileA), true);
  assert.equal(await pathExists(eventFileB), true);
  assert.notEqual(eventFileA, eventFileB);

  // Complete the same two-item set independently with different usage patterns.
  // Session A uses only the skill; session B uses only the tool.
  await sessionA.coordinator.record({
    type: "load",
    item: TOOL_LINKS_REF,
    cause: "user",
  });
  await sessionA.coordinator.record({
    type: "use",
    item: SKILL_REF,
  });

  await sessionB.coordinator.record({
    type: "load",
    item: SKILL_REF,
    cause: "user",
  });
  await sessionB.coordinator.record({
    type: "use",
    item: TOOL_LINKS_REF,
  });

  // Session A ends round 3 first and receives the only prompt.
  await sessionA.coordinator.record({ type: "round-end" });

  assert.equal(countCompletedRounds(sessionA.events.list()), 3);
  assert.deepEqual(usedRefIds(sessionA.events.list()), [
    `${SKILL_REF.kind}:${SKILL_REF.id}`,
  ]);
  assert.equal(presentedA.length, 1);
  assert.equal(presentedA[0].question.suggestedName, "audit-site-links");
  assert.deepEqual(checkedByRefId(presentedA[0].question), {
    [`${SKILL_REF.kind}:${SKILL_REF.id}`]: true,
    [`${TOOL_LINKS_REF.kind}:${TOOL_LINKS_REF.id}`]: false,
  });
  assert.deepEqual(presentedA[0].eligibleItems, [SKILL_REF, TOOL_LINKS_REF]);
  assert.equal(answersA.length, 1);
  assert.deepEqual(answersA[0].answer, { choice: "not-now" });

  // Reopen both the shared save memory and session B's real event history.
  const presentedBReopened = [];
  const answersBReopened = [];
  const sessionBReopened = await openCoordinator({
    eventsRoot: eventsBRoot,
    memoryPath,
    sessionId: "project-alpha-session-b",
    project: projectAlpha,
    job: "Verify release pages",
    now: fixedClock("2026-12-31T10:10:00.000Z"),
    present(question, eligibleItems) {
      presentedBReopened.push({ question, eligibleItems });
      return { choice: "not-now" };
    },
    onAnswer(question, answer) {
      answersBReopened.push({ question, answer });
    },
  });

  // Session B completes round 4 (different round count than session A's 3).
  await sessionBReopened.coordinator.record({ type: "round-end" });
  const outcomeB = await sessionBReopened.coordinator.check();

  assert.equal(countCompletedRounds(sessionBReopened.events.list()), 4);
  assert.deepEqual(usedRefIds(sessionBReopened.events.list()), [
    `${TOOL_LINKS_REF.kind}:${TOOL_LINKS_REF.id}`,
  ]);
  assert.deepEqual(outcomeB, { status: "skipped", reason: "already-asked" });
  assert.equal(presentedB.length, 0);
  assert.equal(presentedBReopened.length, 0);
  assert.equal(answersB.length, 0);
  assert.equal(answersBReopened.length, 0);

  // Shared memory records only the asked two-item set for projectAlpha, with no opt-out.
  const memoryState = await readMemoryState(memoryPath);
  const alphaEntry = memoryState.projects[projectHash(projectAlpha)];
  assert.ok(alphaEntry);
  assert.equal(alphaEntry.optedOut, false);
  assert.deepEqual(alphaEntry.asked, [TWO_ITEM_SET_KEY]);

  // No belt was saved anywhere.
  assert.equal(await pathExists(beltsDir), false);
});

test("repeat in another project with explicit opt-out silences reopened second session without affecting the first project", async (t) => {
  const root = await createTempRoot(t);
  const projectAlpha = path.join(root, "project-alpha");
  const projectBeta = path.join(root, "project-beta");
  const eventsAlphaRoot = path.join(root, "events-alpha");
  const eventsCRoot = path.join(root, "events-session-c");
  const eventsDRoot = path.join(root, "events-session-d");
  const memoryPath = path.join(root, "shared-save-memory.json");
  const beltsDir = path.join(root, "belts");

  // Seed projectAlpha with an asked set (not opted out) in the shared memory.
  const presentedAlpha = [];
  const sessionAlpha = await openCoordinator({
    eventsRoot: eventsAlphaRoot,
    memoryPath,
    sessionId: "project-alpha-seed",
    project: projectAlpha,
    job: "Audit site links",
    now: fixedClock("2026-12-31T11:00:00.000Z"),
    present(question) {
      presentedAlpha.push(question);
      return { choice: "not-now" };
    },
  });
  await sessionAlpha.coordinator.record({
    type: "load",
    item: SKILL_REF,
    cause: "user",
  });
  await sessionAlpha.coordinator.record({
    type: "load",
    item: TOOL_LINKS_REF,
    cause: "user",
  });
  await sessionAlpha.coordinator.record({ type: "round-end" });
  await sessionAlpha.coordinator.record({ type: "round-end" });
  assert.equal(presentedAlpha.length, 1);

  // Project beta starts with two independent sessions sharing the same memory file.
  const presentedC = [];
  const answersC = [];
  const presentedD = [];
  const sessionC = await openCoordinator({
    eventsRoot: eventsCRoot,
    memoryPath,
    sessionId: "project-beta-session-c",
    project: projectBeta,
    job: "Check beta links",
    now: fixedClock("2026-12-31T11:05:00.000Z"),
    present(question, eligibleItems) {
      presentedC.push({ question, eligibleItems });
      return { choice: "never-in-project" };
    },
    onAnswer(question, answer) {
      answersC.push({ question, answer });
    },
  });

  const sessionD = await openCoordinator({
    eventsRoot: eventsDRoot,
    memoryPath,
    sessionId: "project-beta-session-d",
    project: projectBeta,
    job: "Review beta pages",
    now: fixedClock("2026-12-31T11:10:00.000Z"),
    present(question, eligibleItems) {
      presentedD.push({ question, eligibleItems });
      return { choice: "not-now" };
    },
  });

  // Partial loads and alternating round completions stay silent.
  await sessionC.coordinator.record({
    type: "load",
    item: SKILL_REF,
    cause: "user",
  });
  await sessionD.coordinator.record({
    type: "load",
    item: TOOL_LINKS_REF,
    cause: "user",
  });

  await sessionC.coordinator.record({ type: "round-end" });
  assert.deepEqual(await sessionC.coordinator.check(), {
    status: "skipped",
    reason: "too-early",
  });
  await sessionD.coordinator.record({ type: "round-end" });
  assert.deepEqual(await sessionD.coordinator.check(), {
    status: "skipped",
    reason: "too-early",
  });
  await sessionC.coordinator.record({ type: "round-end" });
  assert.deepEqual(await sessionC.coordinator.check(), {
    status: "skipped",
    reason: "too-few",
  });
  await sessionD.coordinator.record({ type: "round-end" });
  assert.deepEqual(await sessionD.coordinator.check(), {
    status: "skipped",
    reason: "too-few",
  });
  await sessionD.coordinator.record({ type: "round-end" });
  assert.deepEqual(await sessionD.coordinator.check(), {
    status: "skipped",
    reason: "too-few",
  });

  assert.equal(presentedC.length, 0);
  assert.equal(presentedD.length, 0);

  // Complete the same two-item set independently with different usage.
  // Session C uses only the tool; session D uses only the skill.
  await sessionC.coordinator.record({
    type: "load",
    item: TOOL_LINKS_REF,
    cause: "user",
  });
  await sessionC.coordinator.record({
    type: "use",
    item: TOOL_LINKS_REF,
  });

  await sessionD.coordinator.record({
    type: "load",
    item: SKILL_REF,
    cause: "user",
  });
  await sessionD.coordinator.record({
    type: "use",
    item: SKILL_REF,
  });

  // Session C completes round 3 first and explicitly opts out for projectBeta.
  await sessionC.coordinator.record({ type: "round-end" });

  assert.equal(countCompletedRounds(sessionC.events.list()), 3);
  assert.equal(presentedC.length, 1);
  assert.deepEqual(checkedByRefId(presentedC[0].question), {
    [`${SKILL_REF.kind}:${SKILL_REF.id}`]: false,
    [`${TOOL_LINKS_REF.kind}:${TOOL_LINKS_REF.id}`]: true,
  });
  assert.equal(answersC.length, 1);
  assert.deepEqual(answersC[0].answer, { choice: "never-in-project" });

  // Reopen shared memory and session D's real event history.
  const presentedDReopened = [];
  const sessionDReopened = await openCoordinator({
    eventsRoot: eventsDRoot,
    memoryPath,
    sessionId: "project-beta-session-d",
    project: projectBeta,
    job: "Review beta pages",
    now: fixedClock("2026-12-31T11:15:00.000Z"),
    present(question, eligibleItems) {
      presentedDReopened.push({ question, eligibleItems });
      return { choice: "not-now" };
    },
  });

  // Session D completes round 4 (different round count than session C's 3).
  await sessionDReopened.coordinator.record({ type: "round-end" });
  const outcomeD = await sessionDReopened.coordinator.check();

  assert.equal(countCompletedRounds(sessionDReopened.events.list()), 4);
  assert.deepEqual(outcomeD, { status: "skipped", reason: "opted-out" });
  assert.equal(presentedD.length, 0);
  assert.equal(presentedDReopened.length, 0);

  // Even adding a third item in opted-out projectBeta must stay silent.
  await sessionDReopened.coordinator.record({
    type: "load",
    item: TOOL_META_REF,
    cause: "user",
  });
  assert.deepEqual(await sessionDReopened.coordinator.check(), {
    status: "skipped",
    reason: "opted-out",
  });
  assert.equal(presentedDReopened.length, 0);

  // Verify per-project isolation in shared memory and no saved belts.
  const memoryState = await readMemoryState(memoryPath);
  assert.equal(memoryState.projects[projectHash(projectAlpha)].optedOut, false);
  assert.deepEqual(memoryState.projects[projectHash(projectAlpha)].asked, [
    TWO_ITEM_SET_KEY,
  ]);
  assert.equal(memoryState.projects[projectHash(projectBeta)].optedOut, true);
  assert.deepEqual(memoryState.projects[projectHash(projectBeta)].asked, [
    TWO_ITEM_SET_KEY,
  ]);
  assert.equal(await pathExists(beltsDir), false);
});
