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
import {
  addedItems,
  openSaveMemory,
  setKey,
} from "../packages/core/src/save-question-timing.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const COMMIT_A = "a".repeat(40);
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;
const FP_3 = `sha256:${"3".repeat(64)}`;

const REF_ALPHA = Object.freeze({ kind: "skill", id: "skill:alpha" });
const REF_BETA = Object.freeze({ kind: "skill", id: "skill:beta" });
const REF_CHECK = Object.freeze({
  kind: "tool",
  id: "tool:site-tools/check_links",
});
const REF_META = Object.freeze({
  kind: "tool",
  id: "tool:site-tools/read_meta",
});
const REF_BELT = Object.freeze({ kind: "belt", id: "belt:web-belt" });
const REF_BELT_SKILL = Object.freeze({
  kind: "skill",
  id: "skill:belt-member",
});
const REF_BELT_TOOL = Object.freeze({
  kind: "tool",
  id: "tool:site-tools/belt_tool",
});

const ALL_CANDIDATES = Object.freeze([
  {
    ref: REF_ALPHA,
    item: {
      kind: "skill",
      name: "site-check",
      repo: "github.com/example/skills",
      path: "skills/site-check",
      commit: COMMIT_A,
    },
  },
  {
    ref: REF_BETA,
    item: {
      kind: "skill",
      name: "link-audit",
      repo: "github.com/example/skills",
      path: "skills/link-audit",
      commit: COMMIT_A,
    },
  },
  {
    ref: REF_CHECK,
    item: {
      kind: "tool",
      server: "site-tools",
      package: "npm:@example/site-tools@1.2.3",
      tools: [{ name: "check_links", fingerprint: FP_1 }],
    },
  },
  {
    ref: REF_META,
    item: {
      kind: "tool",
      server: "site-tools",
      package: "npm:@example/site-tools@1.2.3",
      tools: [{ name: "read_meta", fingerprint: FP_2 }],
    },
  },
  {
    ref: REF_BELT_SKILL,
    item: {
      kind: "skill",
      name: "belt-member",
      repo: "github.com/example/skills",
      path: "skills/belt-member",
      commit: COMMIT_A,
    },
  },
  {
    ref: REF_BELT_TOOL,
    item: {
      kind: "tool",
      server: "site-tools",
      package: "npm:@example/site-tools@1.2.3",
      tools: [{ name: "belt_tool", fingerprint: FP_3 }],
    },
  },
]);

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

function createRecordingPresenter(responseFor = () => ({ choice: "not-now" })) {
  const offers = [];
  return {
    offers,
    present(question, eligibleItems) {
      const record = { question, eligibleItems };
      offers.push(record);
      return responseFor(question, eligibleItems, offers.length);
    },
  };
}

async function createTempHarness(t) {
  const rawRoot = await mkdtemp(path.join(tmpdir(), "ct-save-turnover-"));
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
  const readRawMemory = async () => {
    try {
      return await readFile(memoryPath, "utf8");
    } catch (error) {
      if (error?.code === "ENOENT") return undefined;
      throw error;
    }
  };
  return { root, memoryPath, openEvents, openMemory, readRawMemory };
}

test("offers only the surviving set after turnover and never marks transient sets as asked", async (t) => {
  const harness = await createTempHarness(t);
  const project = "project-turnover";
  const sessionId = "sess-turnover";
  const beltItems = [REF_BELT_SKILL, REF_BELT_TOOL];
  const events = await harness.openEvents(sessionId);
  const memory = harness.openMemory();
  const presenter = createRecordingPresenter();

  const coordinator = createRoundSaveCoordinator({
    project,
    events,
    memory,
    beltItems: () => beltItems,
    candidates: () => ALL_CANDIDATES,
    job: () => "Check site metadata",
    present: presenter.present,
  });

  // Round 1: individual addition, automatic belt reload (and belt members),
  // then a second individual addition forming a transient pair.
  assert.notEqual(
    await coordinator.record({ type: "load", item: REF_ALPHA, cause: "user" }),
    null,
  );
  assert.notEqual(
    await coordinator.record({
      type: "load",
      item: REF_BELT,
      cause: "automatic",
    }),
    null,
  );
  assert.notEqual(
    await coordinator.record({
      type: "load",
      item: REF_BELT_SKILL,
      cause: "automatic",
    }),
    null,
  );
  // Even a user-attributed load of an existing belt member must stay excluded.
  assert.notEqual(
    await coordinator.record({
      type: "load",
      item: REF_BELT_TOOL,
      cause: "user",
    }),
    null,
  );
  assert.notEqual(
    await coordinator.record({ type: "load", item: REF_BETA, cause: "user" }),
    null,
  );
  assert.notEqual(
    await coordinator.record({ type: "use", item: REF_ALPHA }),
    null,
  );

  const transientPairOne = [REF_ALPHA, REF_BETA];
  assert.deepEqual(addedItems(events.list(), beltItems), transientPairOne);

  // Round 1 ends silently (too early).
  await coordinator.record({ type: "round-end" });
  assert.equal(presenter.offers.length, 0);

  // Round 2: addition -> removal -> replacement before round 2 ends.
  assert.notEqual(
    await coordinator.record({ type: "load", item: REF_CHECK, cause: "user" }),
    null,
  );
  const transientTriple = [REF_ALPHA, REF_BETA, REF_CHECK];
  assert.deepEqual(addedItems(events.list(), beltItems), transientTriple);

  // Removal of beta leaves transient pair [alpha, check_links].
  assert.notEqual(
    await coordinator.record({ type: "unload", item: REF_BETA }),
    null,
  );
  const transientPairTwo = [REF_ALPHA, REF_CHECK];
  assert.deepEqual(addedItems(events.list(), beltItems), transientPairTwo);

  // Another automatic belt reload between changes must remain excluded.
  assert.notEqual(
    await coordinator.record({
      type: "load",
      item: REF_BELT,
      cause: "automatic",
    }),
    null,
  );

  // Replacement: unload check_links and load read_meta.
  assert.notEqual(
    await coordinator.record({ type: "unload", item: REF_CHECK }),
    null,
  );
  assert.notEqual(
    await coordinator.record({ type: "load", item: REF_META, cause: "user" }),
    null,
  );
  assert.notEqual(
    await coordinator.record({ type: "use", item: REF_META }),
    null,
  );

  const survivingSet = [REF_ALPHA, REF_META];
  assert.deepEqual(addedItems(events.list(), beltItems), survivingSet);

  // The surviving set differs from every intermediate set.
  const intermediateSets = [
    [REF_ALPHA],
    transientPairOne,
    transientTriple,
    transientPairTwo,
  ];
  const survivingKey = setKey(survivingSet);
  for (const intermediate of intermediateSets) {
    assert.notEqual(survivingKey, setKey(intermediate));
  }

  // Round 2 ends: only the surviving set is offered once.
  await coordinator.record({ type: "round-end" });
  assert.equal(presenter.offers.length, 1);
  assert.deepEqual(presenter.offers[0].eligibleItems, survivingSet);
  assert.deepEqual(
    presenter.offers[0].question.items.map((item) => ({
      ref: item.ref,
      checked: item.checked,
    })),
    [
      { ref: REF_ALPHA, checked: true },
      { ref: REF_META, checked: true },
    ],
  );

  // Round 3 without changes does not re-offer the surviving set.
  await coordinator.record({ type: "round-end" });
  assert.equal(presenter.offers.length, 1);

  // Verify save memory only recorded the surviving set hash.
  const rawAfterRound2 = await harness.readRawMemory();
  assert.ok(rawAfterRound2);
  const parsedAfterRound2 = JSON.parse(rawAfterRound2);
  const askedAfterRound2 = Object.values(parsedAfterRound2.projects)[0].asked;
  assert.deepEqual(askedAfterRound2, [survivingKey]);
  assert.equal(askedAfterRound2.includes(setKey(transientPairOne)), false);
  assert.equal(askedAfterRound2.includes(setKey(transientTriple)), false);
  assert.equal(askedAfterRound2.includes(setKey(transientPairTwo)), false);

  // Reintroduce the first transient pair [alpha, beta] later: it was never marked asked.
  await coordinator.record({ type: "unload", item: REF_META });
  await coordinator.record({ type: "load", item: REF_BETA, cause: "user" });
  const reintroducedDecision = await memory.shouldAsk({
    project,
    events: events.list(),
    beltItems,
  });
  assert.deepEqual(reintroducedDecision, {
    ask: true,
    items: transientPairOne,
    reason: "ask",
  });

  await coordinator.record({ type: "round-end" });
  assert.equal(presenter.offers.length, 2);
  assert.deepEqual(presenter.offers[1].eligibleItems, transientPairOne);

  // Reintroduce the second transient pair [alpha, check_links] as well.
  await coordinator.record({ type: "unload", item: REF_BETA });
  await coordinator.record({ type: "load", item: REF_CHECK, cause: "user" });
  const secondReintroduced = await memory.shouldAsk({
    project,
    events: events.list(),
    beltItems,
  });
  assert.deepEqual(secondReintroduced, {
    ask: true,
    items: transientPairTwo,
    reason: "ask",
  });

  await coordinator.record({ type: "round-end" });
  assert.equal(presenter.offers.length, 3);
  assert.deepEqual(presenter.offers[2].eligibleItems, transientPairTwo);
});

test("preparation failure does not claim a save set before retry", async (t) => {
  const harness = await createTempHarness(t);
  const events = await harness.openEvents("prep-retry");
  const memory = harness.openMemory();
  const offers = [];
  let failJob = true;
  const coordinator = createRoundSaveCoordinator({
    project: "project-prep-retry",
    events,
    memory,
    beltItems: () => [],
    candidates: () => ALL_CANDIDATES,
    takenNames: () => [],
    job() {
      if (failJob) {
        failJob = false;
        throw new Error("job description unavailable");
      }
      return "Check the site";
    },
    present(question, eligibleItems) {
      offers.push({ question, eligibleItems });
      return { choice: "not-now" };
    },
  });

  await coordinator.record({ type: "load", item: REF_ALPHA, cause: "user" });
  await coordinator.record({ type: "use", item: REF_ALPHA });
  await coordinator.record({ type: "load", item: REF_CHECK, cause: "user" });
  await coordinator.record({ type: "round-end" });
  await assert.rejects(
    () => coordinator.record({ type: "round-end" }),
    /job description unavailable/,
  );
  assert.equal(offers.length, 0);

  await coordinator.record({ type: "load", item: REF_BETA, cause: "user" });
  assert.equal((await coordinator.check()).status, "presented");
  assert.equal(offers.length, 1);
  await coordinator.record({ type: "unload", item: REF_BETA });

  const decision = await harness.openMemory().shouldAsk({
    project: "project-prep-retry",
    events: events.list(),
    beltItems: [],
  });
  assert.deepEqual(decision, {
    ask: true,
    reason: "ask",
    items: [REF_ALPHA, REF_CHECK],
  });
});

test("reopening with one surviving item stays silent and records nothing as asked", async (t) => {
  const harness = await createTempHarness(t);
  const project = "project-single-survivor";
  const sessionId = "sess-single-survivor";
  const beltItems = [REF_BELT_SKILL];
  const presenter = createRecordingPresenter();

  const events = await harness.openEvents(sessionId);
  const memory = harness.openMemory();
  const coordinator = createRoundSaveCoordinator({
    project,
    events,
    memory,
    beltItems: () => beltItems,
    candidates: () => ALL_CANDIDATES,
    present: presenter.present,
  });

  // Round 1: build a transient pair with an automatic belt reload in between.
  await coordinator.record({ type: "load", item: REF_ALPHA, cause: "user" });
  await coordinator.record({
    type: "load",
    item: REF_BELT,
    cause: "automatic",
  });
  await coordinator.record({
    type: "load",
    item: REF_BELT_SKILL,
    cause: "automatic",
  });
  await coordinator.record({ type: "load", item: REF_BETA, cause: "user" });
  await coordinator.record({ type: "round-end" });

  // Round 2: add check_links, remove beta, then unload check_links so only alpha survives.
  await coordinator.record({ type: "load", item: REF_CHECK, cause: "user" });
  await coordinator.record({ type: "unload", item: REF_BETA });
  await coordinator.record({ type: "unload", item: REF_CHECK });
  await coordinator.record({ type: "round-end" });

  assert.equal(presenter.offers.length, 0);
  assert.equal(await harness.readRawMemory(), undefined);

  // Reopen both event store and save memory from disk.
  const reopenedEvents = await harness.openEvents(sessionId);
  const reopenedMemory = harness.openMemory();
  const reopenedPresenter = createRecordingPresenter();
  const reopenedCoordinator = createRoundSaveCoordinator({
    project,
    events: reopenedEvents,
    memory: reopenedMemory,
    beltItems: () => beltItems,
    candidates: () => ALL_CANDIDATES,
    present: reopenedPresenter.present,
  });

  assert.deepEqual(addedItems(reopenedEvents.list(), beltItems), [REF_ALPHA]);
  assert.deepEqual(await reopenedCoordinator.check(), {
    status: "skipped",
    reason: "too-few",
  });
  assert.equal(reopenedPresenter.offers.length, 0);
  assert.equal(await harness.readRawMemory(), undefined);

  // Reintroducing the transient pair after reopening prompts because it was never asked.
  await reopenedCoordinator.record({
    type: "load",
    item: REF_BETA,
    cause: "user",
  });
  await reopenedCoordinator.record({ type: "round-end" });
  assert.equal(reopenedPresenter.offers.length, 1);
  assert.deepEqual(reopenedPresenter.offers[0].eligibleItems, [
    REF_ALPHA,
    REF_BETA,
  ]);
});

test("reopening with an opted-out project suppresses turnover and reintroduced pairs", async (t) => {
  const harness = await createTempHarness(t);
  const optedOutProject = "project-opted-out";
  const otherProject = "project-active";
  const sessionId = "sess-opted-out";
  const beltItems = [REF_BELT_SKILL];
  const initialPresenter = createRecordingPresenter(() => ({
    choice: "never-in-project",
  }));

  const events = await harness.openEvents(sessionId);
  const memory = harness.openMemory();
  const coordinator = createRoundSaveCoordinator({
    project: optedOutProject,
    events,
    memory,
    beltItems: () => beltItems,
    candidates: () => ALL_CANDIDATES,
    present: initialPresenter.present,
  });

  // First offer in round 2 records an explicit opt-out for optedOutProject.
  await coordinator.record({ type: "load", item: REF_ALPHA, cause: "user" });
  await coordinator.record({
    type: "load",
    item: REF_BELT,
    cause: "automatic",
  });
  await coordinator.record({ type: "load", item: REF_BETA, cause: "user" });
  await coordinator.record({ type: "round-end" });
  await coordinator.record({ type: "round-end" });

  assert.equal(initialPresenter.offers.length, 1);

  // Reopen both event store and save memory from disk.
  const reopenedEvents = await harness.openEvents(sessionId);
  const reopenedMemory = harness.openMemory();
  const reopenedPresenter = createRecordingPresenter();
  const reopenedCoordinator = createRoundSaveCoordinator({
    project: optedOutProject,
    events: reopenedEvents,
    memory: reopenedMemory,
    beltItems: () => beltItems,
    candidates: () => ALL_CANDIDATES,
    present: reopenedPresenter.present,
  });

  // Perform addition, automatic belt reload, removal, and replacement after reopening.
  await reopenedCoordinator.record({
    type: "load",
    item: REF_CHECK,
    cause: "user",
  });
  await reopenedCoordinator.record({
    type: "load",
    item: REF_BELT,
    cause: "automatic",
  });
  await reopenedCoordinator.record({ type: "unload", item: REF_BETA });
  await reopenedCoordinator.record({ type: "unload", item: REF_CHECK });
  await reopenedCoordinator.record({
    type: "load",
    item: REF_META,
    cause: "user",
  });
  const outcome = await reopenedCoordinator.check();
  assert.deepEqual(outcome, { status: "skipped", reason: "opted-out" });

  await reopenedCoordinator.record({ type: "round-end" });
  assert.equal(reopenedPresenter.offers.length, 0);

  // Confirm raw project identifiers are not persisted in save memory.
  const rawMemory = await harness.readRawMemory();
  assert.ok(rawMemory);
  assert.equal(rawMemory.includes(optedOutProject), false);
  assert.equal(rawMemory.includes(otherProject), false);

  // Another project sharing the same memory store still receives its offer.
  const otherEvents = await harness.openEvents("sess-other-project");
  const otherPresenter = createRecordingPresenter();
  const otherCoordinator = createRoundSaveCoordinator({
    project: otherProject,
    events: otherEvents,
    memory: reopenedMemory,
    beltItems: () => beltItems,
    candidates: () => ALL_CANDIDATES,
    present: otherPresenter.present,
  });
  await otherCoordinator.record({
    type: "load",
    item: REF_ALPHA,
    cause: "user",
  });
  await otherCoordinator.record({
    type: "load",
    item: REF_META,
    cause: "user",
  });
  await otherCoordinator.record({ type: "round-end" });
  await otherCoordinator.record({ type: "round-end" });
  assert.equal(otherPresenter.offers.length, 1);
  assert.deepEqual(otherPresenter.offers[0].eligibleItems, [
    REF_ALPHA,
    REF_META,
  ]);
});
