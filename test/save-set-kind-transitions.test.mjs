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
import {
  addedItems,
  openSaveMemory,
  setKey,
} from "../packages/core/src/save-question-timing.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const SHARED_ID = "shared-docs";
const INDEPENDENT_ITEM = Object.freeze({ kind: "skill", id: "notes-helper" });
const SHARED_SKILL = Object.freeze({ kind: "skill", id: SHARED_ID });
const SHARED_TOOL = Object.freeze({ kind: "tool", id: SHARED_ID });
const PROJECT_A = "project-alpha";
const PROJECT_B = "project-beta";

function fixedClock(startIso = "2026-12-30T10:00:00.000Z") {
  let step = 0;
  const start = Date.parse(startIso);
  return () => new Date(start + step++ * 1000);
}

function createDiskEventFiles() {
  const locks = new Map();
  return {
    async mkdir(dir) {
      await mkdir(dir, { recursive: true });
    },
    async read(filePath) {
      try {
        return await readFile(filePath, "utf8");
      } catch (error) {
        if (error?.code === "ENOENT") return null;
        throw error;
      }
    },
    async append(filePath, text) {
      await appendFile(filePath, text, "utf8");
    },
    async truncate(filePath, byteLength) {
      const current = await readFile(filePath);
      await writeFile(filePath, current.subarray(0, byteLength));
    },
    async withLock(filePath, action) {
      const previous = locks.get(filePath) ?? Promise.resolve();
      let release;
      const current = new Promise((resolve) => {
        release = resolve;
      });
      locks.set(filePath, current);
      await previous;
      try {
        return await action();
      } finally {
        if (locks.get(filePath) === current) locks.delete(filePath);
        release();
      }
    },
  };
}

function createDiskCacheFile(filePath) {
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
      await mkdir(path.dirname(filePath), { recursive: true });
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

async function createFixture(t) {
  const rawRoot = await mkdtemp(path.join(tmpdir(), "ct-save-kind-trans-"));
  const root = await realpath(rawRoot);
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  const eventsRoot = path.join(root, "events");
  const memoryPath = path.join(root, "save-memory.json");
  const files = createDiskEventFiles();
  const now = fixedClock();
  const openEvents = (sessionId) =>
    openSessionEvents({ root: eventsRoot, sessionId, files, now });
  const openMemory = () => openSaveMemory(createDiskCacheFile(memoryPath));
  return { root, memoryPath, openEvents, openMemory };
}

test("same id across skill and tool transitions cleanly across rounds and save memory reopen", async (t) => {
  const fixture = await createFixture(t);
  const sessionId = "kind-transition-session";
  const events = await fixture.openEvents(sessionId);
  const memory = fixture.openMemory();

  const originalPair = [INDEPENDENT_ITEM, SHARED_SKILL];
  const swappedPair = [INDEPENDENT_ITEM, SHARED_TOOL];
  const allThree = [INDEPENDENT_ITEM, SHARED_SKILL, SHARED_TOOL];

  assert.notEqual(setKey(originalPair), setKey(swappedPair));
  assert.notEqual(setKey(originalPair), setKey(allThree));
  assert.notEqual(setKey(swappedPair), setKey(allThree));

  // Round 1: load the independent item and the skill sharing SHARED_ID.
  await events.record({ type: "load", item: INDEPENDENT_ITEM, cause: "user" });
  await events.record({ type: "load", item: SHARED_SKILL, cause: "user" });
  await events.record({ type: "use", item: SHARED_SKILL });
  await events.record({ type: "round-end" });

  const afterRound1 = await memory.shouldAsk({
    project: PROJECT_A,
    events: events.list(),
    beltItems: [],
  });
  assert.deepEqual(afterRound1, {
    ask: false,
    items: originalPair,
    reason: "too-early",
  });

  // Round 2: same pair becomes eligible and is claimed once.
  await events.record({ type: "round-end" });
  const firstEligible = await memory.shouldAsk({
    project: PROJECT_A,
    events: events.list(),
    beltItems: [],
  });
  assert.deepEqual(firstEligible, {
    ask: true,
    items: originalPair,
    reason: "ask",
  });

  const firstClaim = await memory.claimAsk(PROJECT_A, firstEligible.items);
  assert.deepEqual(firstClaim, { claimed: true });

  const afterFirstClaim = await memory.shouldAsk({
    project: PROJECT_A,
    events: events.list(),
    beltItems: [],
  });
  assert.deepEqual(afterFirstClaim, {
    ask: false,
    items: originalPair,
    reason: "already-asked",
  });
  assert.deepEqual(await memory.claimAsk(PROJECT_A, originalPair), {
    claimed: false,
    reason: "already-asked",
  });

  // Stage with both kinds loaded where belt membership excludes only one kind.
  await events.record({ type: "load", item: SHARED_TOOL, cause: "user" });
  await events.record({ type: "use", item: SHARED_TOOL });

  const allThreeDecision = await memory.shouldAsk({
    project: PROJECT_A,
    events: events.list(),
    beltItems: [],
  });
  assert.deepEqual(allThreeDecision, {
    ask: true,
    items: allThree,
    reason: "ask",
  });

  // Excluding only the skill keeps the tool with the same id eligible.
  const skillExcluded = await memory.shouldAsk({
    project: PROJECT_A,
    events: events.list(),
    beltItems: [SHARED_SKILL],
  });
  assert.deepEqual(skillExcluded, {
    ask: true,
    items: swappedPair,
    reason: "ask",
  });

  // Excluding only the tool collapses back to the already-claimed skill pair.
  const toolExcluded = await memory.shouldAsk({
    project: PROJECT_A,
    events: events.list(),
    beltItems: [SHARED_TOOL],
  });
  assert.deepEqual(toolExcluded, {
    ask: false,
    items: originalPair,
    reason: "already-asked",
  });

  // Swap just the kind of the shared member by unloading the skill.
  await events.record({ type: "unload", item: SHARED_SKILL });
  await events.record({ type: "round-end" });

  const swappedDecision = await memory.shouldAsk({
    project: PROJECT_A,
    events: events.list(),
    beltItems: [],
  });
  assert.deepEqual(swappedDecision, {
    ask: true,
    items: swappedPair,
    reason: "ask",
  });

  // Excluding the remaining shared tool leaves only the independent item.
  const tooFewAfterExclude = await memory.shouldAsk({
    project: PROJECT_A,
    events: events.list(),
    beltItems: [SHARED_TOOL],
  });
  assert.deepEqual(tooFewAfterExclude, {
    ask: false,
    items: [INDEPENDENT_ITEM],
    reason: "too-few",
  });

  // Restore the original pair in reverse order after unloading both members.
  await events.record({ type: "unload", item: SHARED_TOOL });
  await events.record({ type: "unload", item: INDEPENDENT_ITEM });
  await events.record({ type: "load", item: SHARED_SKILL, cause: "user" });
  await events.record({ type: "load", item: INDEPENDENT_ITEM, cause: "user" });
  await events.record({ type: "round-end" });

  // Reopen both event store and save memory from disk to verify persistence.
  const reopenedEvents = await fixture.openEvents(sessionId);
  const reopenedMemory = fixture.openMemory();

  assert.deepEqual(addedItems(reopenedEvents.list(), []), originalPair);

  const restoredDecision = await reopenedMemory.shouldAsk({
    project: PROJECT_A,
    events: reopenedEvents.list(),
    beltItems: [],
  });
  assert.deepEqual(restoredDecision, {
    ask: false,
    items: originalPair,
    reason: "already-asked",
  });
  assert.deepEqual(
    await reopenedMemory.claimAsk(PROJECT_A, [SHARED_SKILL, INDEPENDENT_ITEM]),
    { claimed: false, reason: "already-asked" },
  );

  // Confirm raw project identifiers are never written into save memory.
  const rawMemory = await readFile(fixture.memoryPath, "utf8");
  assert.equal(rawMemory.includes(PROJECT_A), false);
  assert.equal(rawMemory.includes(PROJECT_B), false);

  // Opt out project A and verify later distinct sets are suppressed while
  // project B remains unaffected.
  await reopenedMemory.optOut(PROJECT_A);
  const afterOptOutMemory = fixture.openMemory();

  await reopenedEvents.record({
    type: "load",
    item: SHARED_TOOL,
    cause: "user",
  });
  await reopenedEvents.record({ type: "round-end" });

  const projectASuppressedAll = await afterOptOutMemory.shouldAsk({
    project: PROJECT_A,
    events: reopenedEvents.list(),
    beltItems: [],
  });
  assert.deepEqual(projectASuppressedAll, {
    ask: false,
    items: allThree,
    reason: "opted-out",
  });
  assert.deepEqual(await afterOptOutMemory.claimAsk(PROJECT_A, allThree), {
    claimed: false,
    reason: "opted-out",
  });

  const projectASuppressedSwapped = await afterOptOutMemory.shouldAsk({
    project: PROJECT_A,
    events: reopenedEvents.list(),
    beltItems: [SHARED_SKILL],
  });
  assert.deepEqual(projectASuppressedSwapped, {
    ask: false,
    items: swappedPair,
    reason: "opted-out",
  });

  // Project B with the exact same events is still prompted for every distinct set.
  const projectBAll = await afterOptOutMemory.shouldAsk({
    project: PROJECT_B,
    events: reopenedEvents.list(),
    beltItems: [],
  });
  assert.deepEqual(projectBAll, {
    ask: true,
    items: allThree,
    reason: "ask",
  });

  const projectBSwapped = await afterOptOutMemory.shouldAsk({
    project: PROJECT_B,
    events: reopenedEvents.list(),
    beltItems: [SHARED_SKILL],
  });
  assert.deepEqual(projectBSwapped, {
    ask: true,
    items: swappedPair,
    reason: "ask",
  });

  const projectBOriginal = await afterOptOutMemory.shouldAsk({
    project: PROJECT_B,
    events: reopenedEvents.list(),
    beltItems: [SHARED_TOOL],
  });
  assert.deepEqual(projectBOriginal, {
    ask: true,
    items: originalPair,
    reason: "ask",
  });

  assert.deepEqual(await afterOptOutMemory.claimAsk(PROJECT_B, originalPair), {
    claimed: true,
  });

  // Claiming in project B must not clear project A's opt-out.
  const projectAStillOptedOut = await afterOptOutMemory.shouldAsk({
    project: PROJECT_A,
    events: reopenedEvents.list(),
    beltItems: [SHARED_TOOL],
  });
  assert.deepEqual(projectAStillOptedOut, {
    ask: false,
    items: originalPair,
    reason: "opted-out",
  });
});

test("replaying duplicate loads and unloads preserves per-kind membership across kind swaps", async (t) => {
  const fixture = await createFixture(t);
  const events = await fixture.openEvents("duplicate-kind-swap");
  const memory = fixture.openMemory();

  await events.record({ type: "load", item: SHARED_SKILL, cause: "user" });
  await events.record({ type: "load", item: SHARED_TOOL, cause: "user" });
  await events.record({ type: "round-end" });
  await events.record({ type: "round-end" });

  // A skill and tool sharing the same id count as two distinct items.
  const bothKinds = await memory.shouldAsk({
    project: PROJECT_A,
    events: events.list(),
    beltItems: [],
  });
  assert.deepEqual(bothKinds, {
    ask: true,
    items: [SHARED_SKILL, SHARED_TOOL],
    reason: "ask",
  });

  // Excluding only the skill leaves only the tool -> too-few.
  const onlyToolLeft = await memory.shouldAsk({
    project: PROJECT_A,
    events: events.list(),
    beltItems: [SHARED_SKILL],
  });
  assert.deepEqual(onlyToolLeft, {
    ask: false,
    items: [SHARED_TOOL],
    reason: "too-few",
  });

  // Excluding only the tool leaves only the skill -> too-few.
  const onlySkillLeft = await memory.shouldAsk({
    project: PROJECT_A,
    events: events.list(),
    beltItems: [SHARED_TOOL],
  });
  assert.deepEqual(onlySkillLeft, {
    ask: false,
    items: [SHARED_SKILL],
    reason: "too-few",
  });

  // Unloading one kind does not drop the other kind with the same id.
  await events.record({ type: "unload", item: SHARED_SKILL });
  await events.record({ type: "round-end" });
  const afterUnloadSkill = await memory.shouldAsk({
    project: PROJECT_A,
    events: events.list(),
    beltItems: [],
  });
  assert.deepEqual(afterUnloadSkill, {
    ask: false,
    items: [SHARED_TOOL],
    reason: "too-few",
  });

  // Automatic load of the skill must not restore it as a user-added candidate.
  await events.record({
    type: "load",
    item: SHARED_SKILL,
    cause: "automatic",
  });
  const afterAutoLoad = await memory.shouldAsk({
    project: PROJECT_A,
    events: events.list(),
    beltItems: [],
  });
  assert.deepEqual(afterAutoLoad, {
    ask: false,
    items: [SHARED_TOOL],
    reason: "too-few",
  });
});
