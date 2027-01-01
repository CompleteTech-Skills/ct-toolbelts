import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  appendFile,
  mkdir,
  mkdtemp,
  open,
  readFile,
  realpath,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { joinRoundUseAndRemoval } from "../packages/core/src/event-round-use-removal-join.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const fixedTime = "2026-12-30T12:00:00.000Z";
const fixedNow = () => new Date(fixedTime);
const sessionId = "synthetic-reopen-tied-lifetimes";
const sharedId = "shared-entry";
const skill = { kind: "skill", id: sharedId };
const tool = { kind: "tool", id: sharedId };

function sessionFilePath(root, id) {
  return join(root, `${createHash("sha256").update(id).digest("hex")}.jsonl`);
}

function createTempEventFiles() {
  const locks = new Map();
  return {
    async mkdir(dir) {
      await mkdir(dir, { recursive: true });
    },
    async read(file) {
      try {
        return await readFile(file, "utf8");
      } catch (error) {
        if (error && error.code === "ENOENT") return null;
        throw error;
      }
    },
    async append(file, text) {
      await appendFile(file, text, "utf8");
    },
    async truncate(file, byteLength) {
      const handle = await open(file, "r+");
      try {
        await handle.truncate(byteLength);
      } finally {
        await handle.close();
      }
    },
    async withLock(file, action) {
      const previous = locks.get(file) ?? Promise.resolve();
      let release;
      const current = new Promise((resolve) => {
        release = resolve;
      });
      locks.set(file, current);
      await previous;
      try {
        return await action();
      } finally {
        if (locks.get(file) === current) locks.delete(file);
        release();
      }
    },
  };
}

async function createTempRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "event-reopen-tied-lifetimes-")),
  );
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

async function readJournal(root, id) {
  const raw = await readFile(sessionFilePath(root, id), "utf8");
  assert.equal(raw.endsWith("\n"), true);
  const lines = raw.replace(/\r\n/gu, "\n").slice(0, -1).split("\n");
  const records = lines.map((line) => {
    assert.notEqual(line.length, 0);
    return JSON.parse(line);
  });
  return { raw, records };
}

function assertAllowedEventFields(records) {
  const allowedCauses = new Set(["user", "automatic"]);
  const allowedKinds = new Set(["skill", "tool", "belt"]);
  for (const record of records) {
    assert.equal(typeof record, "object");
    assert.notEqual(record, null);
    assert.equal(Array.isArray(record), false);

    if (record.type === "round-end") {
      assert.deepEqual(Object.keys(record).sort(), ["round", "time", "type"]);
    } else if (record.type === "load") {
      assert.deepEqual(Object.keys(record).sort(), [
        "cause",
        "item",
        "round",
        "time",
        "type",
      ]);
      assert.equal(allowedCauses.has(record.cause), true);
    } else if (record.type === "use" || record.type === "unload") {
      assert.deepEqual(Object.keys(record).sort(), [
        "item",
        "round",
        "time",
        "type",
      ]);
    } else {
      assert.fail(`unexpected event type: ${String(record.type)}`);
    }

    if ("item" in record) {
      assert.deepEqual(Object.keys(record.item).sort(), ["id", "kind"]);
      assert.equal(allowedKinds.has(record.item.kind), true);
      assert.equal(record.item.id, sharedId);
    }

    assert.equal(record.time, fixedTime);
    assert.equal(record.round, 1);
  }
}

// One round with tied timestamps:
// - skill: user load -> first use -> duplicate use (suppressed) -> unload
//   -> automatic reload -> use attempt (suppressed) -> unload
// - tool (same ID): automatic load -> unload (unused) -> user load -> first use
//   -> duplicate use (suppressed) -> unload
// Refused use while unloaded verifies no side effects.
const roundSteps = [
  { event: { type: "load", item: skill, cause: "user" }, expect: "record" },
  { event: { type: "load", item: tool, cause: "automatic" }, expect: "record" },
  { event: { type: "use", item: skill }, expect: "record" },
  { event: { type: "use", item: skill }, expect: "suppress" },
  { event: { type: "unload", item: skill }, expect: "record" },
  { event: { type: "use", item: skill }, expect: "reject" },
  { event: { type: "unload", item: tool }, expect: "record" },
  {
    event: { type: "load", item: skill, cause: "automatic" },
    expect: "record",
  },
  { event: { type: "load", item: tool, cause: "user" }, expect: "record" },
  { event: { type: "use", item: skill }, expect: "suppress" },
  { event: { type: "use", item: tool }, expect: "record" },
  { event: { type: "use", item: tool }, expect: "suppress" },
  { event: { type: "unload", item: skill }, expect: "record" },
  { event: { type: "unload", item: tool }, expect: "record" },
];

const expectedPersistedBeforeClose = [
  {
    type: "load",
    item: skill,
    cause: "user",
    time: fixedTime,
    round: 1,
  },
  {
    type: "load",
    item: tool,
    cause: "automatic",
    time: fixedTime,
    round: 1,
  },
  { type: "use", item: skill, time: fixedTime, round: 1 },
  { type: "unload", item: skill, time: fixedTime, round: 1 },
  { type: "unload", item: tool, time: fixedTime, round: 1 },
  {
    type: "load",
    item: skill,
    cause: "automatic",
    time: fixedTime,
    round: 1,
  },
  {
    type: "load",
    item: tool,
    cause: "user",
    time: fixedTime,
    round: 1,
  },
  { type: "use", item: tool, time: fixedTime, round: 1 },
  { type: "unload", item: skill, time: fixedTime, round: 1 },
  { type: "unload", item: tool, time: fixedTime, round: 1 },
];

const expectedPersistedAfterClose = [
  ...expectedPersistedBeforeClose,
  { type: "round-end", time: fixedTime, round: 1 },
];

// Hand-written interval table in departure (unload) order.
const expectedIntervals = [
  {
    item: skill,
    qualifiedId: `skill:${sharedId}`,
    lifetime: 1,
    cause: "user",
    loadedRound: 1,
    loadedTime: fixedTime,
    removedRound: 1,
    removedTime: fixedTime,
    loadedAndRemovedInSameRound: true,
    carriedFromPreviousRound: false,
    repeatedLoadCount: 0,
    usedInInterval: true,
    firstUseInIntervalRound: 1,
    firstUseInIntervalTime: fixedTime,
    useCountInInterval: 1,
    priorLifetimeUseRound: null,
    priorLifetimeUseOnly: false,
    usedInSession: true,
  },
  {
    item: tool,
    qualifiedId: `tool:${sharedId}`,
    lifetime: 1,
    cause: "automatic",
    loadedRound: 1,
    loadedTime: fixedTime,
    removedRound: 1,
    removedTime: fixedTime,
    loadedAndRemovedInSameRound: true,
    carriedFromPreviousRound: false,
    repeatedLoadCount: 0,
    usedInInterval: false,
    firstUseInIntervalRound: null,
    firstUseInIntervalTime: null,
    useCountInInterval: 0,
    priorLifetimeUseRound: null,
    priorLifetimeUseOnly: false,
    usedInSession: true,
  },
  {
    item: skill,
    qualifiedId: `skill:${sharedId}`,
    lifetime: 2,
    cause: "automatic",
    loadedRound: 1,
    loadedTime: fixedTime,
    removedRound: 1,
    removedTime: fixedTime,
    loadedAndRemovedInSameRound: true,
    carriedFromPreviousRound: false,
    repeatedLoadCount: 0,
    usedInInterval: false,
    firstUseInIntervalRound: null,
    firstUseInIntervalTime: null,
    useCountInInterval: 0,
    priorLifetimeUseRound: 1,
    priorLifetimeUseOnly: true,
    usedInSession: true,
  },
  {
    item: tool,
    qualifiedId: `tool:${sharedId}`,
    lifetime: 2,
    cause: "user",
    loadedRound: 1,
    loadedTime: fixedTime,
    removedRound: 1,
    removedTime: fixedTime,
    loadedAndRemovedInSameRound: true,
    carriedFromPreviousRound: false,
    repeatedLoadCount: 0,
    usedInInterval: true,
    firstUseInIntervalRound: 1,
    firstUseInIntervalTime: fixedTime,
    useCountInInterval: 1,
    priorLifetimeUseRound: null,
    priorLifetimeUseOnly: false,
    usedInSession: true,
  },
];

const expectedCounts = {
  removedItems: 4,
  usedInInterval: 2,
  unusedInInterval: 2,
  priorLifetimeUseOnly: 1,
  neverUsedInSession: 0,
  userLoaded: 2,
  automaticLoaded: 2,
  removedBelts: 0,
};

function assertReportMatchesTable(report, { completed }) {
  assert.equal(report.completedRounds, completed ? 1 : 0);
  assert.equal(report.currentRound, completed ? 2 : 1);
  assert.deepEqual(report.totals, expectedCounts);

  const slice = completed ? report.rounds[0] : report.unfinished;
  if (completed) {
    assert.equal(report.rounds.length, 1);
    assert.equal(report.unfinished, null);
  } else {
    assert.equal(report.rounds.length, 0);
    assert.notEqual(report.unfinished, null);
  }

  assert.equal(slice.round, 1);
  assert.equal(slice.completed, completed);
  assert.deepEqual(slice.removals, expectedIntervals);
  assert.deepEqual(slice.usedInInterval, [
    expectedIntervals[0],
    expectedIntervals[3],
  ]);
  assert.deepEqual(slice.unusedInInterval, [
    expectedIntervals[1],
    expectedIntervals[2],
  ]);
  assert.deepEqual(slice.priorLifetimeUseOnly, [expectedIntervals[2]]);
  assert.deepEqual(slice.beltRemovals, []);
  assert.deepEqual(slice.counts, expectedCounts);
}

async function runWithReopenBreaks({ root, breakIndices }) {
  const files = createTempEventFiles();
  let store = await openSessionEvents({
    root,
    sessionId,
    files,
    now: fixedNow,
  });

  for (let index = 0; index < roundSteps.length; index++) {
    if (breakIndices.has(index)) {
      store = await openSessionEvents({
        root,
        sessionId,
        files,
        now: fixedNow,
      });
    }
    const step = roundSteps[index];
    const beforeCount = store.list().length;
    if (step.expect === "reject") {
      await assert.rejects(
        store.record(step.event),
        /Cannot use an item that is not loaded/u,
      );
      assert.equal(store.list().length, beforeCount);
      continue;
    }

    const recorded = await store.record(step.event);
    if (step.expect === "suppress") {
      assert.equal(recorded, null);
      assert.equal(store.list().length, beforeCount);
    } else {
      assert.notEqual(recorded, null);
      assert.equal(recorded.time, fixedTime);
      assert.equal(recorded.round, 1);
      assert.equal(store.list().length, beforeCount + 1);
    }
  }

  // Reopen before inspecting pre-close persisted state when requested.
  if (breakIndices.has(roundSteps.length)) {
    store = await openSessionEvents({
      root,
      sessionId,
      files,
      now: fixedNow,
    });
  }

  const beforeCloseJournal = await readJournal(root, sessionId);
  assertAllowedEventFields(beforeCloseJournal.records);
  assert.deepEqual(beforeCloseJournal.records, expectedPersistedBeforeClose);
  assert.deepEqual(store.list(), expectedPersistedBeforeClose);

  const beforeCloseReport = joinRoundUseAndRemoval(beforeCloseJournal.records);
  assertReportMatchesTable(beforeCloseReport, { completed: false });

  // Verify no extra first use is recorded for either item before close.
  const usesBeforeClose = beforeCloseJournal.records.filter(
    (entry) => entry.type === "use",
  );
  assert.deepEqual(usesBeforeClose, [
    { type: "use", item: skill, time: fixedTime, round: 1 },
    { type: "use", item: tool, time: fixedTime, round: 1 },
  ]);

  const roundEnd = await store.record({ type: "round-end" });
  assert.deepEqual(roundEnd, { type: "round-end", time: fixedTime, round: 1 });

  // Reopen after round close and re-read recovered records from disk.
  const reopenedAfterClose = await openSessionEvents({
    root,
    sessionId,
    files,
    now: fixedNow,
  });
  const afterCloseJournal = await readJournal(root, sessionId);
  assertAllowedEventFields(afterCloseJournal.records);
  assert.deepEqual(afterCloseJournal.records, expectedPersistedAfterClose);
  assert.deepEqual(reopenedAfterClose.list(), expectedPersistedAfterClose);

  const afterCloseReport = joinRoundUseAndRemoval(afterCloseJournal.records);
  assertReportMatchesTable(afterCloseReport, { completed: true });

  return {
    beforeCloseRaw: beforeCloseJournal.raw,
    afterCloseRaw: afterCloseJournal.raw,
  };
}

test("tied timestamps preserve load intervals and first-use attribution across every single reopen break", async (t) => {
  const temp = await createTempRoot(t);
  const baseline = await runWithReopenBreaks({
    root: join(temp, "uninterrupted"),
    breakIndices: new Set(),
  });

  // Reopen at every single possible break point in the round sequence.
  for (let breakAt = 0; breakAt <= roundSteps.length; breakAt++) {
    const result = await runWithReopenBreaks({
      root: join(temp, `break-${breakAt}`),
      breakIndices: new Set([breakAt]),
    });
    assert.equal(result.beforeCloseRaw, baseline.beforeCloseRaw);
    assert.equal(result.afterCloseRaw, baseline.afterCloseRaw);
  }
});

test("tied timestamps preserve load intervals when reopening before every step", async (t) => {
  const temp = await createTempRoot(t);
  const allBreaks = new Set(
    Array.from({ length: roundSteps.length + 1 }, (_, index) => index),
  );
  const uninterrupted = await runWithReopenBreaks({
    root: join(temp, "uninterrupted"),
    breakIndices: new Set(),
  });
  const everyBreak = await runWithReopenBreaks({
    root: join(temp, "every-break"),
    breakIndices: allBreaks,
  });
  assert.equal(everyBreak.beforeCloseRaw, uninterrupted.beforeCloseRaw);
  assert.equal(everyBreak.afterCloseRaw, uninterrupted.afterCloseRaw);
});
