import assert from "node:assert/strict";
import test from "node:test";
import { prepareIndividualSaveCandidates } from "../packages/core/src/individual-save-candidates.ts";
import { createRoundSaveCoordinator } from "../packages/core/src/round-save-coordinator.ts";
import {
  addedItems,
  openSaveMemory,
  setKey,
} from "../packages/core/src/save-question-timing.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const TOOL_CHECK = { kind: "tool", id: "tool:site-tools/check_links" };
const TOOL_META = { kind: "tool", id: "tool:site-tools/read_meta" };
const TOOL_FETCH = { kind: "tool", id: "tool:site-tools/fetch_page" };
const TOOL_AUTO = { kind: "tool", id: "tool:site-tools/auto_probe" };
const TOOL_OTHER = { kind: "tool", id: "tool:other-tools/check_links" };

const FP_CHECK = `sha256:${"1".repeat(64)}`;
const FP_META = `sha256:${"2".repeat(64)}`;
const FP_FETCH = `sha256:${"3".repeat(64)}`;
const FP_AUTO = `sha256:${"4".repeat(64)}`;
const FP_OTHER = `sha256:${"5".repeat(64)}`;

const SITE_PACKAGE = "npm:@example/site-tools@1.2.3";
const OTHER_URL = "https://other.example/mcp";

function groupedMetadata() {
  return [
    {
      ref: { kind: "tool", id: "site-tools" },
      item: {
        kind: "tool",
        server: "site-tools",
        package: SITE_PACKAGE,
        tools: [
          { name: "check_links", fingerprint: FP_CHECK },
          { name: "read_meta", fingerprint: FP_META },
          { name: "fetch_page", fingerprint: FP_FETCH },
          { name: "auto_probe", fingerprint: FP_AUTO },
        ],
      },
    },
    {
      ref: { kind: "tool", id: "other-tools" },
      item: {
        kind: "tool",
        server: "other-tools",
        url: OTHER_URL,
        tools: [{ name: "check_links", fingerprint: FP_OTHER }],
      },
    },
  ];
}

function splitReversedMetadata() {
  return [
    {
      ref: { kind: "tool", id: "other-tools/check_links" },
      item: {
        kind: "tool",
        server: "other-tools",
        url: OTHER_URL,
        tools: [{ name: "check_links", fingerprint: FP_OTHER }],
      },
    },
    {
      ref: { kind: "tool", id: "site-tools/auto_probe" },
      item: {
        kind: "tool",
        server: "site-tools",
        package: SITE_PACKAGE,
        tools: [{ name: "auto_probe", fingerprint: FP_AUTO }],
      },
    },
    {
      ref: { kind: "tool", id: "site-tools/fetch_page" },
      item: {
        kind: "tool",
        server: "site-tools",
        package: SITE_PACKAGE,
        tools: [{ name: "fetch_page", fingerprint: FP_FETCH }],
      },
    },
    {
      ref: { kind: "tool", id: "site-tools/read_meta" },
      item: {
        kind: "tool",
        server: "site-tools",
        package: SITE_PACKAGE,
        tools: [{ name: "read_meta", fingerprint: FP_META }],
      },
    },
    {
      ref: { kind: "tool", id: "site-tools/check_links" },
      item: {
        kind: "tool",
        server: "site-tools",
        package: SITE_PACKAGE,
        tools: [{ name: "check_links", fingerprint: FP_CHECK }],
      },
    },
  ];
}

function createMemoryEventFiles() {
  const dirs = new Set();
  const files = new Map();
  let queue = Promise.resolve();

  return {
    async mkdir(dir) {
      dirs.add(dir);
    },
    async read(filePath) {
      return files.has(filePath) ? files.get(filePath) : null;
    },
    async append(filePath, text) {
      const current = files.get(filePath) ?? "";
      files.set(filePath, current + text);
    },
    async truncate(filePath, byteLength) {
      const current = Buffer.from(files.get(filePath) ?? "", "utf8");
      files.set(filePath, current.subarray(0, byteLength).toString("utf8"));
    },
    async withLock(_filePath, action) {
      const run = queue.then(action);
      queue = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
  };
}

function createMemoryCacheFile() {
  let text = undefined;
  let queue = Promise.resolve();

  return {
    async withLock(operation) {
      const run = queue.then(operation);
      queue = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
    async read() {
      return text;
    },
    async replace(next) {
      text = next;
    },
  };
}

function fixedClock() {
  let step = 0;
  const start = Date.parse("2026-12-30T12:00:00.000Z");
  return () => new Date(start + step++ * 1000);
}

async function replayTwoRounds(events) {
  await events.record({ type: "load", item: TOOL_CHECK, cause: "user" });
  await events.record({ type: "load", item: TOOL_META, cause: "user" });
  await events.record({ type: "use", item: TOOL_CHECK });
  await events.record({ type: "round-end" });

  // Automatic reload of an unloaded tool and an extra automatic-only tool must
  // not enter addedItems or alter the save set.
  await events.record({ type: "unload", item: TOOL_META });
  await events.record({ type: "load", item: TOOL_META, cause: "automatic" });
  await events.record({ type: "load", item: TOOL_AUTO, cause: "automatic" });
  // User adds TOOL_META back during round two.
  await events.record({ type: "load", item: TOOL_META, cause: "user" });
  await events.record({ type: "use", item: TOOL_META });
  await events.record({ type: "round-end" });
}

test("grouped and split reversed server metadata resolve the same save set and never re-ask after reopen", async () => {
  const eventFiles = createMemoryEventFiles();
  const memoryFile = createMemoryCacheFile();
  const clock = fixedClock();
  const project = "project-regrouping";
  const beltItems = [TOOL_OTHER];

  const events = await openSessionEvents({
    root: "/virtual/events",
    sessionId: "regrouping-session",
    files: eventFiles,
    now: clock,
  });

  await replayTwoRounds(events);

  const eligible = addedItems(events.list(), beltItems);
  assert.deepEqual(eligible, [TOOL_CHECK, TOOL_META]);

  const grouped = prepareIndividualSaveCandidates(eligible, groupedMetadata());
  const splitReversed = prepareIndividualSaveCandidates(
    eligible,
    splitReversedMetadata(),
  );

  assert.deepEqual(grouped.missing, []);
  assert.deepEqual(grouped.ambiguous, []);
  assert.deepEqual(splitReversed.missing, []);
  assert.deepEqual(splitReversed.ambiguous, []);
  assert.deepEqual(splitReversed.candidates, grouped.candidates);
  assert.equal(grouped.candidates.length, 2);
  assert.equal(grouped.candidates[0].item.tools.length, 1);
  assert.equal(grouped.candidates[1].item.tools.length, 1);

  const eligibleKey = setKey(eligible);
  assert.equal(setKey(grouped.candidates.map((c) => c.ref)), eligibleKey);
  assert.equal(setKey(splitReversed.candidates.map((c) => c.ref)), eligibleKey);

  // First question presented using grouped metadata.
  let memory = openSaveMemory(memoryFile);
  const presented = [];
  let activeMetadata = groupedMetadata();

  const firstCoordinator = createRoundSaveCoordinator({
    project,
    events,
    memory,
    beltItems: () => beltItems,
    candidates: () =>
      prepareIndividualSaveCandidates(
        addedItems(events.list(), beltItems),
        activeMetadata,
      ).candidates,
    present(question, items) {
      presented.push({
        items: items.map((ref) => ({ kind: ref.kind, id: ref.id })),
        refs: question.items.map((entry) => ({
          kind: entry.ref.kind,
          id: entry.ref.id,
        })),
      });
      return { choice: "not-now" };
    },
  });

  const firstOutcome = await firstCoordinator.check();
  assert.equal(firstOutcome.status, "presented");
  assert.deepEqual(firstOutcome.items, [TOOL_CHECK, TOOL_META]);
  assert.equal(presented.length, 1);
  assert.deepEqual(presented[0].refs, [TOOL_CHECK, TOOL_META]);

  // Reopen memory and events over the same in-memory stores and switch to
  // split reversed metadata. Regrouping alone must not trigger a second ask.
  memory = openSaveMemory(memoryFile);
  const reopenedEvents = await openSessionEvents({
    root: "/virtual/events",
    sessionId: "regrouping-session",
    files: eventFiles,
    now: clock,
  });
  activeMetadata = splitReversedMetadata();

  const decision = await memory.shouldAsk({
    project,
    events: reopenedEvents.list(),
    beltItems,
  });
  assert.deepEqual(decision, {
    ask: false,
    items: [TOOL_CHECK, TOOL_META],
    reason: "already-asked",
  });

  const secondCoordinator = createRoundSaveCoordinator({
    project,
    events: reopenedEvents,
    memory,
    beltItems: () => beltItems,
    candidates: () =>
      prepareIndividualSaveCandidates(
        addedItems(reopenedEvents.list(), beltItems),
        activeMetadata,
      ).candidates,
    present(question, items) {
      presented.push({
        items: items.map((ref) => ({ kind: ref.kind, id: ref.id })),
        refs: question.items.map((entry) => ({
          kind: entry.ref.kind,
          id: entry.ref.id,
        })),
      });
      return { choice: "not-now" };
    },
  });

  const secondOutcome = await secondCoordinator.check();
  assert.deepEqual(secondOutcome, {
    status: "skipped",
    reason: "already-asked",
  });
  assert.equal(presented.length, 1);

  // Replace one eligible tool with another from the same server and verify both
  // metadata representations agree on the new eligible set.
  await reopenedEvents.record({ type: "unload", item: TOOL_META });
  await reopenedEvents.record({
    type: "load",
    item: TOOL_FETCH,
    cause: "user",
  });
  await reopenedEvents.record({ type: "use", item: TOOL_FETCH });
  await reopenedEvents.record({ type: "round-end" });

  const replacedEligible = addedItems(reopenedEvents.list(), beltItems);
  assert.deepEqual(replacedEligible, [TOOL_CHECK, TOOL_FETCH]);
  assert.notEqual(setKey(replacedEligible), eligibleKey);

  const replacedGrouped = prepareIndividualSaveCandidates(
    replacedEligible,
    groupedMetadata(),
  );
  const replacedSplit = prepareIndividualSaveCandidates(
    replacedEligible,
    splitReversedMetadata(),
  );
  assert.deepEqual(replacedGrouped.missing, []);
  assert.deepEqual(replacedGrouped.ambiguous, []);
  assert.deepEqual(replacedSplit.missing, []);
  assert.deepEqual(replacedSplit.ambiguous, []);
  assert.deepEqual(replacedSplit.candidates, replacedGrouped.candidates);
  assert.equal(
    setKey(replacedSplit.candidates.map((c) => c.ref)),
    setKey(replacedEligible),
  );

  // The replaced set is eligible to ask again.
  const replacedDecision = await memory.shouldAsk({
    project,
    events: reopenedEvents.list(),
    beltItems,
  });
  assert.deepEqual(replacedDecision, {
    ask: true,
    items: [TOOL_CHECK, TOOL_FETCH],
    reason: "ask",
  });

  const thirdOutcome = await secondCoordinator.check();
  assert.equal(thirdOutcome.status, "presented");
  assert.deepEqual(thirdOutcome.items, [TOOL_CHECK, TOOL_FETCH]);
  assert.equal(presented.length, 2);
  assert.deepEqual(presented[1].refs, [TOOL_CHECK, TOOL_FETCH]);
});

test("project opt-out blocks asking after tool replacement and metadata regrouping", async () => {
  const eventFiles = createMemoryEventFiles();
  const memoryFile = createMemoryCacheFile();
  const clock = fixedClock();
  const project = "project-opt-out";
  const beltItems = [TOOL_OTHER];

  const events = await openSessionEvents({
    root: "/virtual/events",
    sessionId: "opt-out-regrouping-session",
    files: eventFiles,
    now: clock,
  });

  await replayTwoRounds(events);

  let memory = openSaveMemory(memoryFile);
  let presentedCount = 0;

  const coordinator = createRoundSaveCoordinator({
    project,
    events,
    memory,
    beltItems: () => beltItems,
    candidates: () =>
      prepareIndividualSaveCandidates(
        addedItems(events.list(), beltItems),
        groupedMetadata(),
      ).candidates,
    present() {
      presentedCount++;
      return { choice: "never-in-project" };
    },
  });

  const firstOutcome = await coordinator.check();
  assert.deepEqual(firstOutcome, {
    status: "presented",
    items: [TOOL_CHECK, TOOL_META],
    optedOut: true,
  });
  assert.equal(presentedCount, 1);

  // Replace one tool from the same server, reopen memory, and regroup metadata.
  await events.record({ type: "unload", item: TOOL_META });
  await events.record({ type: "load", item: TOOL_FETCH, cause: "user" });
  await events.record({ type: "use", item: TOOL_FETCH });
  await events.record({ type: "round-end" });

  const replacedEligible = addedItems(events.list(), beltItems);
  assert.deepEqual(replacedEligible, [TOOL_CHECK, TOOL_FETCH]);

  const regrouped = prepareIndividualSaveCandidates(
    replacedEligible,
    splitReversedMetadata(),
  );
  assert.deepEqual(regrouped.missing, []);
  assert.deepEqual(regrouped.ambiguous, []);
  assert.equal(
    setKey(regrouped.candidates.map((c) => c.ref)),
    setKey(replacedEligible),
  );

  memory = openSaveMemory(memoryFile);
  const decision = await memory.shouldAsk({
    project,
    events: events.list(),
    beltItems,
  });
  assert.deepEqual(decision, {
    ask: false,
    items: [TOOL_CHECK, TOOL_FETCH],
    reason: "opted-out",
  });

  const optedOutCoordinator = createRoundSaveCoordinator({
    project,
    events,
    memory,
    beltItems: () => beltItems,
    candidates: () => regrouped.candidates,
    present() {
      presentedCount++;
      return { choice: "not-now" };
    },
  });

  const secondOutcome = await optedOutCoordinator.check();
  assert.deepEqual(secondOutcome, { status: "skipped", reason: "opted-out" });
  assert.equal(presentedCount, 1);
});
