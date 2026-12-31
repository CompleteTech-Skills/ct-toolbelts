import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import {
  countRecordedCommand,
  openCommandReminderCount,
} from "../packages/core/src/command-reminder-count.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";
import {
  newStarState,
  readStarState,
  writeStarState,
} from "../packages/core/src/star-message.ts";
import { createCommandEventRecorder } from "../packages/server/src/command-event-records.ts";

function createMemoryEventFiles() {
  const files = new Map();
  const locks = new Map();

  return {
    async mkdir() {},
    async read(path) {
      return files.has(path) ? files.get(path) : null;
    },
    async append(path, text) {
      files.set(path, (files.get(path) ?? "") + text);
    },
    async truncate(path, byteLength) {
      const current = files.get(path) ?? "";
      const truncated = Buffer.from(current, "utf8")
        .subarray(0, byteLength)
        .toString("utf8");
      files.set(path, truncated);
    },
    async withLock(path, action) {
      const previous = locks.get(path) ?? Promise.resolve();
      let release;
      const current = new Promise((done) => {
        release = done;
      });
      locks.set(path, current);
      await previous;
      try {
        return await action();
      } finally {
        if (locks.get(path) === current) locks.delete(path);
        release();
      }
    },
  };
}

function createMemoryStarFile(initialState = newStarState) {
  let stored = writeStarState(initialState);
  let tail = Promise.resolve();
  let reads = 0;
  let replaces = 0;

  const file = {
    async read() {
      reads += 1;
      return stored;
    },
    async replace(text) {
      replaces += 1;
      stored = text;
    },
    async withLock(action) {
      const previous = tail;
      let release;
      tail = new Promise((done) => {
        release = done;
      });
      await previous;
      try {
        return await action();
      } finally {
        release();
      }
    },
  };

  return {
    file,
    get state() {
      return readStarState(stored);
    },
    get counts() {
      return { reads, replaces };
    },
  };
}

function createClock() {
  let tick = 0;
  return () => new Date(Date.UTC(2026, 11, 30, 12, 0, tick++));
}

const sharedSkills = [
  { kind: "skill", name: "audit-links" },
  { kind: "skill", name: "check-docs" },
  { kind: "skill", name: "plan-release" },
  { kind: "skill", name: "review-diff" },
];

const sharedTools = [
  { kind: "tool", server: "browser", name: "snapshot" },
  { kind: "tool", server: "repo", name: "status" },
  { kind: "tool", server: "docs", name: "validate" },
];

function buildIndividualLoadOutcome(use) {
  if (use % 2 === 0) {
    return {
      command: "load",
      status: "loaded",
      name: `single-tool-${use}`,
      cause: "user",
      isBelt: false,
      items: [{ kind: "tool", server: "solo", name: `tool-${use}` }],
    };
  }
  return {
    command: "load",
    status: "loaded",
    name: `single-skill-${use}`,
    cause: "user",
    isBelt: false,
    items: [{ kind: "skill", name: `skill-${use}` }],
  };
}

function buildMixedBeltLoadOutcome(use) {
  // Alternate large mixed belts with overlapping membership and small belts.
  if (use % 2 === 1) {
    const uniqueSkill = { kind: "skill", name: `belt-skill-${use}` };
    const uniqueTool = {
      kind: "tool",
      server: "workspace",
      name: `belt-tool-${use}`,
    };
    const overlapping =
      use % 4 === 1
        ? [
            sharedSkills[0],
            sharedSkills[1],
            sharedTools[0],
            sharedTools[1],
            sharedSkills[2],
            // Duplicate within the same outcome verifies recorder deduplication.
            sharedSkills[0],
          ]
        : [
            sharedSkills[1],
            sharedSkills[2],
            sharedSkills[3],
            sharedTools[1],
            sharedTools[2],
            sharedTools[0],
          ];
    return {
      command: "load",
      status: "loaded",
      name: `large-mixed-belt-${use}`,
      cause: "user",
      isBelt: true,
      items: [uniqueSkill, uniqueTool, ...overlapping],
    };
  }

  return {
    command: "load",
    status: "loaded",
    name: `small-belt-${use}`,
    cause: "user",
    isBelt: true,
    items: [
      sharedSkills[use % sharedSkills.length],
      { kind: "skill", name: `small-extra-${use}` },
    ],
  };
}

const reopenPoints = new Set([1, 5, 9, 10, 12, 15, 20, 24, 25, 29, 30]);
const milestoneSet = new Set([5, 10, 15, 20, 25, 30]);

async function runHistory({
  sessionId,
  buildLoadOutcome,
  starObservation = null,
}) {
  const events = await openSessionEvents({
    root: resolve(`memory-events-${sessionId}`),
    sessionId,
    files: createMemoryEventFiles(),
    now: createClock(),
  });
  const recorder = createCommandEventRecorder(events);
  const store = createMemoryStarFile(newStarState);
  let counter = openCommandReminderCount(store.file);

  const schedule = [];
  const manualBatchSizes = [];
  const noiseResults = [];
  let noticeResult = null;
  let totalManualCommands = 0;

  for (let use = 1; use <= 30; use++) {
    // Interleave automatic reloads and unloads around milestones and normal steps.
    if (use % 3 === 0 || milestoneSet.has(use) || milestoneSet.has(use - 1)) {
      const replacesBeforeAuto = store.counts.replaces;
      let autoBatchSize = 0;
      const autoResult = await countRecordedCommand(counter, async () => {
        const batch = await recorder.recordOutcome({
          command: "load",
          status: "loaded",
          name: `auto-pin-${use}`,
          cause: "automatic",
          isBelt: true,
          items: [sharedSkills[0], sharedTools[0]],
        });
        autoBatchSize = batch.length;
        return batch;
      });
      assert.ok(autoBatchSize > 0);
      assert.equal(autoResult.counted, false);
      assert.equal(autoResult.message, null);
      assert.equal(autoResult.state.uses, use - 1);
      assert.equal(store.counts.replaces, replacesBeforeAuto);
      noiseResults.push({ kind: "automatic-reload", use, autoBatchSize });
    }

    if (use % 2 === 0 || milestoneSet.has(use)) {
      const replacesBeforeUnload = store.counts.replaces;
      let unloadBatchSize = 0;
      const unloadResult = await countRecordedCommand(counter, async () => {
        const batch = await recorder.recordOutcome({
          command: "unload",
          status: "unloaded",
          belts: [`auto-pin-${use}`],
          removed: [sharedSkills[0]],
        });
        unloadBatchSize = batch.length;
        return batch;
      });
      assert.ok(unloadBatchSize > 0);
      assert.equal(unloadResult.counted, false);
      assert.equal(unloadResult.message, null);
      assert.equal(unloadResult.state.uses, use - 1);
      assert.equal(store.counts.replaces, replacesBeforeUnload);
      noiseResults.push({ kind: "unload", use, unloadBatchSize });
    }

    const replacesBeforeManual = store.counts.replaces;
    let manualBatchSize = 0;
    const outcome = buildLoadOutcome(use);
    const result = await countRecordedCommand(counter, async () => {
      const batch = await recorder.recordOutcome(outcome);
      manualBatchSize = batch.length;
      return batch;
    });

    totalManualCommands += 1;
    manualBatchSizes.push(manualBatchSize);
    assert.ok(manualBatchSize >= 1);
    assert.equal(result.counted, true);
    assert.equal(result.state.uses, use);
    assert.equal(store.counts.replaces, replacesBeforeManual + 1);
    schedule.push({ use: result.state.uses, message: result.message });

    if (starObservation !== null && use === starObservation.afterUse) {
      noticeResult = await counter.recordStar(starObservation.timing);
      assert.equal(noticeResult.state.toolBeltsStarred, true);
      assert.equal(noticeResult.state.uses, use);

      // Reopen and confirm repeating the observation does not re-thank or write.
      counter = openCommandReminderCount(store.file);
      const replacesBeforeRepeat = store.counts.replaces;
      const repeated = await counter.recordStar(starObservation.timing);
      assert.equal(repeated.message, null);
      assert.equal(store.counts.replaces, replacesBeforeRepeat);
    }

    if (reopenPoints.has(use)) {
      const replacesBeforeReopen = store.counts.replaces;
      counter = openCommandReminderCount(store.file);
      const persisted = await counter.read();
      assert.equal(persisted.uses, use);
      assert.deepEqual(persisted, store.state);
      assert.equal(store.counts.replaces, replacesBeforeReopen);
    }
  }

  return {
    schedule,
    finalState: store.state,
    noticeMessage: noticeResult === null ? null : noticeResult.message,
    totalManualCommands,
    manualBatchSizes,
    totalManualEvents: manualBatchSizes.reduce((sum, n) => sum + n, 0),
    totalLoggedEvents: events.list().length,
    noiseCount: noiseResults.length,
  };
}

function expectedSchedule(entries) {
  const byUse = new Map(entries);
  return Array.from({ length: 30 }, (_, index) => {
    const use = index + 1;
    return { use, message: byUse.get(use) ?? null };
  });
}

test("unstarred reminder schedule is invariant across individual loads and mixed overlapping belts through use 30", async () => {
  const individual = await runHistory({
    sessionId: "unstarred-individual",
    buildLoadOutcome: buildIndividualLoadOutcome,
  });
  const mixed = await runHistory({
    sessionId: "unstarred-mixed",
    buildLoadOutcome: buildMixedBeltLoadOutcome,
  });

  assert.equal(individual.totalManualCommands, 30);
  assert.equal(mixed.totalManualCommands, 30);
  assert.ok(individual.manualBatchSizes.every((size) => size === 1));
  assert.ok(mixed.manualBatchSizes.every((size) => size >= 3));
  assert.ok(mixed.totalManualEvents > individual.totalManualEvents * 4);
  assert.ok(mixed.totalLoggedEvents > individual.totalLoggedEvents * 2);

  const expected = expectedSchedule([
    [5, "ask-tool-belts"],
    [10, "ask-author"],
    [15, "ask-tool-belts"],
    [20, "ask-author"],
    [25, "ask-tool-belts"],
    [30, "ask-author"],
  ]);

  assert.deepEqual(individual.schedule, expected);
  assert.deepEqual(mixed.schedule, expected);
  assert.deepEqual(individual.finalState, mixed.finalState);
  assert.deepEqual(mixed.finalState, {
    version: 1,
    uses: 30,
    toolBeltsStarred: false,
    thanked: false,
    dontAskAgain: false,
  });
});

test("starred reminder schedules stay invariant for both existing thanks timings through use 30", async (t) => {
  await t.test("straight-away observation after use 12", async () => {
    const starObservation = { afterUse: 12, timing: "straight-away" };
    const individual = await runHistory({
      sessionId: "starred-immediate-individual",
      buildLoadOutcome: buildIndividualLoadOutcome,
      starObservation,
    });
    const mixed = await runHistory({
      sessionId: "starred-immediate-mixed",
      buildLoadOutcome: buildMixedBeltLoadOutcome,
      starObservation,
    });

    assert.equal(individual.totalManualCommands, 30);
    assert.equal(mixed.totalManualCommands, 30);
    assert.ok(individual.manualBatchSizes.every((size) => size === 1));
    assert.ok(mixed.manualBatchSizes.every((size) => size >= 3));
    assert.ok(mixed.totalManualEvents > individual.totalManualEvents * 4);

    assert.equal(individual.noticeMessage, "thank");
    assert.equal(mixed.noticeMessage, "thank");

    const expected = expectedSchedule([
      [5, "ask-tool-belts"],
      [10, "ask-author"],
      [15, "credit-author"],
      [20, "credit-author"],
      [25, "credit-author"],
      [30, "credit-author"],
    ]);

    assert.deepEqual(individual.schedule, expected);
    assert.deepEqual(mixed.schedule, expected);
    assert.deepEqual(individual.finalState, mixed.finalState);
    assert.deepEqual(mixed.finalState, {
      version: 1,
      uses: 30,
      toolBeltsStarred: true,
      thanked: true,
      dontAskAgain: false,
    });
  });

  await t.test("next-fifth-use observation after use 12", async () => {
    const starObservation = { afterUse: 12, timing: "next-fifth-use" };
    const individual = await runHistory({
      sessionId: "starred-deferred-individual",
      buildLoadOutcome: buildIndividualLoadOutcome,
      starObservation,
    });
    const mixed = await runHistory({
      sessionId: "starred-deferred-mixed",
      buildLoadOutcome: buildMixedBeltLoadOutcome,
      starObservation,
    });

    assert.equal(individual.totalManualCommands, 30);
    assert.equal(mixed.totalManualCommands, 30);
    assert.ok(individual.manualBatchSizes.every((size) => size === 1));
    assert.ok(mixed.manualBatchSizes.every((size) => size >= 3));
    assert.ok(mixed.totalManualEvents > individual.totalManualEvents * 4);

    assert.equal(individual.noticeMessage, null);
    assert.equal(mixed.noticeMessage, null);

    const expected = expectedSchedule([
      [5, "ask-tool-belts"],
      [10, "ask-author"],
      [15, "thank"],
      [20, "credit-author"],
      [25, "credit-author"],
      [30, "credit-author"],
    ]);

    assert.deepEqual(individual.schedule, expected);
    assert.deepEqual(mixed.schedule, expected);
    assert.deepEqual(individual.finalState, mixed.finalState);
    assert.deepEqual(mixed.finalState, {
      version: 1,
      uses: 30,
      toolBeltsStarred: true,
      thanked: true,
      dontAskAgain: false,
    });
  });
});
