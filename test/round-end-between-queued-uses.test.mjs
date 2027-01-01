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
import test from "node:test";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const BASE_TIME_MS = Date.UTC(2026, 11, 30, 12, 0, 0);

const MANUAL_SKILL = { kind: "skill", id: "skill:synthetic-alpha" };
const AUTO_TOOL = { kind: "tool", id: "tool:synthetic-server/beta" };

const SENTINEL_TERMS = [
  "conversation",
  "message",
  "prompt",
  "transcript",
  "fixture",
  "description",
  "notes",
  "body",
];

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createClock(startTick = 0) {
  let tick = startTick;
  return () => new Date(BASE_TIME_MS + tick++ * 1000);
}

function sessionFilePath(root, sessionId) {
  return join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
}

async function createTempRoot(t, prefix) {
  const raw = await mkdtemp(join(tmpdir(), prefix));
  const root = await realpath(raw);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function createControlledEventFiles() {
  const locks = new Map();
  const gates = [];
  const faults = [];
  const attempts = [];
  let appendCount = 0;

  return {
    attempts,
    getAppendCount() {
      return appendCount;
    },
    resetAppendCount() {
      appendCount = 0;
    },
    pauseAppendWhen(predicate) {
      const entered = createDeferred();
      const release = createDeferred();
      gates.push({ predicate, entered, release, used: false });
      return {
        entered: entered.promise,
        release: () => release.resolve(),
        reject: (error) => release.reject(error),
      };
    },
    armFaultWhen(predicate, mode, message) {
      if (mode !== "before-write" && mode !== "after-write") {
        throw new Error(`Unknown fault mode: ${mode}`);
      }
      faults.push({ predicate, mode, message, used: false });
    },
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
      const parsed = JSON.parse(text.trim());
      const gate = gates.find(
        (entry) => !entry.used && entry.predicate(parsed),
      );
      if (gate) {
        gate.used = true;
        gate.entered.resolve(parsed);
        await gate.release.promise;
      }

      const fault = faults.find(
        (entry) => !entry.used && entry.predicate(parsed),
      );
      if (fault) {
        fault.used = true;
        if (fault.mode === "before-write") {
          attempts.push({
            type: parsed.type,
            round: parsed.round,
            mode: "before-write",
            bytesWritten: 0,
          });
          throw new Error(fault.message);
        }
      }

      await appendFile(file, text, "utf8");
      appendCount++;
      attempts.push({
        type: parsed.type,
        round: parsed.round,
        mode: fault ? fault.mode : "ok",
        bytesWritten: Buffer.byteLength(text, "utf8"),
      });

      if (fault && fault.mode === "after-write") {
        throw new Error(fault.message);
      }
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

async function readPersistedEvents(root, sessionId) {
  const file = sessionFilePath(root, sessionId);
  const raw = await readFile(file, "utf8");
  assert.equal(raw.endsWith("\n") || raw.endsWith("\r\n"), true);
  const events = raw
    .split(/\r?\n/u)
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line));
  return { raw, events };
}

function summarize(events) {
  return events.map((event) => [
    event.type,
    event.item?.kind ?? null,
    event.item?.id ?? null,
    event.cause ?? null,
    event.round,
  ]);
}

function assertEventSchemaAndPrivacy(raw, events) {
  const allowedIds = new Set([MANUAL_SKILL.id, AUTO_TOOL.id]);
  for (const event of events) {
    const keys = Object.keys(event).sort();
    const expected =
      event.type === "load"
        ? ["cause", "item", "round", "time", "type"]
        : event.type === "round-end"
          ? ["round", "time", "type"]
          : ["item", "round", "time", "type"];
    assert.deepEqual(keys, expected);
    if ("item" in event) {
      assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
      assert.equal(allowedIds.has(event.item.id), true);
    }
    if (event.type === "load") {
      assert.equal(event.cause === "user" || event.cause === "automatic", true);
    }
    assert.equal(typeof event.time, "string");
    assert.equal(new Date(event.time).toISOString(), event.time);
    assert.equal(Number.isSafeInteger(event.round) && event.round >= 1, true);
  }
  const lowered = raw.toLowerCase();
  for (const term of SENTINEL_TERMS) {
    assert.equal(
      lowered.includes(term),
      false,
      `event file unexpectedly contains ${term}`,
    );
  }
}

async function seedLoads(store) {
  const manual = await store.record({
    type: "load",
    item: MANUAL_SKILL,
    cause: "user",
  });
  const automatic = await store.record({
    type: "load",
    item: AUTO_TOOL,
    cause: "automatic",
  });
  assert.equal(manual.cause, "user");
  assert.equal(manual.round, 1);
  assert.equal(automatic.cause, "automatic");
  assert.equal(automatic.round, 1);
}

test("round-end queued between two first uses matches sequential reference history", async (t) => {
  const queuedRoot = await createTempRoot(t, "round-end-queued-ok-");
  const refRoot = await createTempRoot(t, "round-end-ref-ok-");
  const queuedFiles = createControlledEventFiles();
  const refFiles = createControlledEventFiles();
  const queuedSession = "synthetic-queued-ok";
  const refSession = "synthetic-ref-ok";

  const refStore = await openSessionEvents({
    root: refRoot,
    sessionId: refSession,
    files: refFiles,
    now: createClock(0),
  });
  await seedLoads(refStore);
  const refFirstUse = await refStore.record({
    type: "use",
    item: MANUAL_SKILL,
  });
  const refRoundEnd = await refStore.record({ type: "round-end" });
  const refSecondUse = await refStore.record({ type: "use", item: AUTO_TOOL });
  const refReopened = await openSessionEvents({
    root: refRoot,
    sessionId: refSession,
    files: refFiles,
    now: createClock(100),
  });
  const refSuppressed = [
    await refReopened.record({ type: "use", item: MANUAL_SKILL }),
    await refReopened.record({ type: "use", item: AUTO_TOOL }),
  ];
  const refNextRound = await refReopened.record({ type: "round-end" });
  const refPersisted = await readPersistedEvents(refRoot, refSession);

  const queuedStore = await openSessionEvents({
    root: queuedRoot,
    sessionId: queuedSession,
    files: queuedFiles,
    now: createClock(0),
  });
  await seedLoads(queuedStore);

  const firstUseGate = queuedFiles.pauseAppendWhen(
    (event) => event.type === "use" && event.item.id === MANUAL_SKILL.id,
  );
  const settled = [];
  const track = (label, promise) =>
    promise.then(
      (value) => {
        settled.push(label);
        return value;
      },
      (error) => {
        settled.push(label);
        throw error;
      },
    );

  const firstUsePromise = track(
    "first-use",
    queuedStore.record({ type: "use", item: MANUAL_SKILL }),
  );
  await firstUseGate.entered;

  const roundEndPromise = track(
    "round-end",
    queuedStore.record({ type: "round-end" }),
  );
  const secondUsePromise = track(
    "second-use",
    queuedStore.record({ type: "use", item: AUTO_TOOL }),
  );

  // Confirm all three queued operations remain pending while the first append is suspended.
  assert.deepEqual(settled, []);
  firstUseGate.release();

  const [firstUse, roundEnd, secondUse] = await Promise.all([
    firstUsePromise,
    roundEndPromise,
    secondUsePromise,
  ]);
  assert.deepEqual(settled, ["first-use", "round-end", "second-use"]);
  assert.deepEqual(
    [firstUse.round, roundEnd.round, secondUse.round],
    [refFirstUse.round, refRoundEnd.round, refSecondUse.round],
  );
  assert.deepEqual(
    [firstUse.round, roundEnd.round, secondUse.round],
    [1, 1, 2],
  );

  const queuedReopened = await openSessionEvents({
    root: queuedRoot,
    sessionId: queuedSession,
    files: queuedFiles,
    now: createClock(100),
  });
  queuedFiles.resetAppendCount();
  const queuedSuppressed = [
    await queuedReopened.record({ type: "use", item: MANUAL_SKILL }),
    await queuedReopened.record({ type: "use", item: AUTO_TOOL }),
  ];
  assert.deepEqual(queuedSuppressed, refSuppressed);
  assert.deepEqual(queuedSuppressed, [null, null]);
  assert.equal(queuedFiles.getAppendCount(), 0);

  const queuedNextRound = await queuedReopened.record({ type: "round-end" });
  assert.equal(queuedNextRound.round, refNextRound.round);
  assert.equal(queuedNextRound.round, 2);

  const queuedPersisted = await readPersistedEvents(queuedRoot, queuedSession);
  assertEventSchemaAndPrivacy(queuedPersisted.raw, queuedPersisted.events);
  assertEventSchemaAndPrivacy(refPersisted.raw, refPersisted.events);
  assert.deepEqual(queuedReopened.list(), queuedPersisted.events);
  assert.deepEqual(
    summarize(queuedPersisted.events),
    summarize(refPersisted.events),
  );
  assert.deepEqual(summarize(queuedPersisted.events), [
    ["load", "skill", MANUAL_SKILL.id, "user", 1],
    ["load", "tool", AUTO_TOOL.id, "automatic", 1],
    ["use", "skill", MANUAL_SKILL.id, null, 1],
    ["round-end", null, null, null, 1],
    ["use", "tool", AUTO_TOOL.id, null, 2],
    ["round-end", null, null, null, 2],
  ]);
});

test("failed boundary append before write keeps second use in round 1 until retry succeeds", async (t) => {
  const queuedRoot = await createTempRoot(t, "round-end-queued-fail-");
  const refRoot = await createTempRoot(t, "round-end-ref-fail-");
  const queuedFiles = createControlledEventFiles();
  const refFiles = createControlledEventFiles();
  const queuedSession = "synthetic-queued-before-write";
  const refSession = "synthetic-ref-before-write";

  // Reference history mirrors the recorder's before-write failure contract:
  // the rejected round-end writes nothing, so the second use stays in round 1.
  const refStore = await openSessionEvents({
    root: refRoot,
    sessionId: refSession,
    files: refFiles,
    now: createClock(0),
  });
  await seedLoads(refStore);
  const refFirstUse = await refStore.record({
    type: "use",
    item: MANUAL_SKILL,
  });
  const refSecondUse = await refStore.record({ type: "use", item: AUTO_TOOL });
  const refRetriedBoundary = await refStore.record({ type: "round-end" });
  const refReopened = await openSessionEvents({
    root: refRoot,
    sessionId: refSession,
    files: refFiles,
    now: createClock(100),
  });
  const refSuppressed = [
    await refReopened.record({ type: "use", item: MANUAL_SKILL }),
    await refReopened.record({ type: "use", item: AUTO_TOOL }),
  ];
  const refNextRound = await refReopened.record({ type: "round-end" });
  const refPersisted = await readPersistedEvents(refRoot, refSession);

  const queuedStore = await openSessionEvents({
    root: queuedRoot,
    sessionId: queuedSession,
    files: queuedFiles,
    now: createClock(0),
  });
  await seedLoads(queuedStore);

  const firstUseGate = queuedFiles.pauseAppendWhen(
    (event) => event.type === "use" && event.item.id === MANUAL_SKILL.id,
  );
  queuedFiles.armFaultWhen(
    (event) => event.type === "round-end",
    "before-write",
    "simulated boundary append failure before write",
  );

  const firstUsePromise = queuedStore.record({
    type: "use",
    item: MANUAL_SKILL,
  });
  await firstUseGate.entered;

  const failedBoundaryPromise = queuedStore.record({ type: "round-end" });
  const secondUsePromise = queuedStore.record({ type: "use", item: AUTO_TOOL });

  firstUseGate.release();
  const [firstUseResult, boundaryResult, secondUseResult] =
    await Promise.allSettled([
      firstUsePromise,
      failedBoundaryPromise,
      secondUsePromise,
    ]);

  assert.equal(firstUseResult.status, "fulfilled");
  assert.equal(firstUseResult.value.round, refFirstUse.round);
  assert.equal(firstUseResult.value.round, 1);
  assert.equal(boundaryResult.status, "rejected");
  assert.match(
    boundaryResult.reason.message,
    /boundary append failure before write/,
  );
  assert.equal(secondUseResult.status, "fulfilled");
  assert.equal(secondUseResult.value.round, refSecondUse.round);
  assert.equal(secondUseResult.value.round, 1);

  const afterFailure = await readPersistedEvents(queuedRoot, queuedSession);
  assert.deepEqual(summarize(afterFailure.events), [
    ["load", "skill", MANUAL_SKILL.id, "user", 1],
    ["load", "tool", AUTO_TOOL.id, "automatic", 1],
    ["use", "skill", MANUAL_SKILL.id, null, 1],
    ["use", "tool", AUTO_TOOL.id, null, 1],
  ]);

  // Retry the failed round-end; it now succeeds and closes round 1.
  const retriedBoundary = await queuedStore.record({ type: "round-end" });
  assert.equal(retriedBoundary.round, refRetriedBoundary.round);
  assert.equal(retriedBoundary.round, 1);

  const queuedReopened = await openSessionEvents({
    root: queuedRoot,
    sessionId: queuedSession,
    files: queuedFiles,
    now: createClock(100),
  });
  queuedFiles.resetAppendCount();
  const queuedSuppressed = [
    await queuedReopened.record({ type: "use", item: MANUAL_SKILL }),
    await queuedReopened.record({ type: "use", item: AUTO_TOOL }),
  ];
  assert.deepEqual(queuedSuppressed, refSuppressed);
  assert.deepEqual(queuedSuppressed, [null, null]);
  assert.equal(queuedFiles.getAppendCount(), 0);

  const queuedNextRound = await queuedReopened.record({ type: "round-end" });
  assert.equal(queuedNextRound.round, refNextRound.round);
  assert.equal(queuedNextRound.round, 2);

  const queuedPersisted = await readPersistedEvents(queuedRoot, queuedSession);
  assertEventSchemaAndPrivacy(queuedPersisted.raw, queuedPersisted.events);
  assert.deepEqual(queuedReopened.list(), queuedPersisted.events);
  assert.deepEqual(
    summarize(queuedPersisted.events),
    summarize(refPersisted.events),
  );
  assert.deepEqual(summarize(queuedPersisted.events), [
    ["load", "skill", MANUAL_SKILL.id, "user", 1],
    ["load", "tool", AUTO_TOOL.id, "automatic", 1],
    ["use", "skill", MANUAL_SKILL.id, null, 1],
    ["use", "tool", AUTO_TOOL.id, null, 1],
    ["round-end", null, null, null, 1],
    ["round-end", null, null, null, 2],
  ]);
});

test("after-write acknowledgement loss on queued boundary advances second use and retry records the next round", async (t) => {
  const queuedRoot = await createTempRoot(t, "round-end-queued-ack-");
  const refRoot = await createTempRoot(t, "round-end-ref-ack-");
  const queuedFiles = createControlledEventFiles();
  const refFiles = createControlledEventFiles();
  const queuedSession = "synthetic-queued-after-write";
  const refSession = "synthetic-ref-after-write";

  // Reference history mirrors the recorder's after-write failure contract:
  // replay sees the persisted round-end, so the second use is in round 2 and
  // a blind retry appends another round-end in round 2.
  const refStore = await openSessionEvents({
    root: refRoot,
    sessionId: refSession,
    files: refFiles,
    now: createClock(0),
  });
  await seedLoads(refStore);
  const refFirstUse = await refStore.record({
    type: "use",
    item: MANUAL_SKILL,
  });
  await refStore.record({ type: "round-end" });
  const refSecondUse = await refStore.record({ type: "use", item: AUTO_TOOL });
  const refRetriedBoundary = await refStore.record({ type: "round-end" });
  const refReopened = await openSessionEvents({
    root: refRoot,
    sessionId: refSession,
    files: refFiles,
    now: createClock(100),
  });
  const refSuppressed = [
    await refReopened.record({ type: "use", item: MANUAL_SKILL }),
    await refReopened.record({ type: "use", item: AUTO_TOOL }),
  ];
  const refNextRound = await refReopened.record({ type: "round-end" });
  const refPersisted = await readPersistedEvents(refRoot, refSession);

  const queuedStore = await openSessionEvents({
    root: queuedRoot,
    sessionId: queuedSession,
    files: queuedFiles,
    now: createClock(0),
  });
  await seedLoads(queuedStore);

  const firstUseGate = queuedFiles.pauseAppendWhen(
    (event) => event.type === "use" && event.item.id === MANUAL_SKILL.id,
  );
  queuedFiles.armFaultWhen(
    (event) => event.type === "round-end",
    "after-write",
    "simulated acknowledgement loss after write",
  );

  const firstUsePromise = queuedStore.record({
    type: "use",
    item: MANUAL_SKILL,
  });
  await firstUseGate.entered;

  const lostAckBoundaryPromise = queuedStore.record({ type: "round-end" });
  const secondUsePromise = queuedStore.record({ type: "use", item: AUTO_TOOL });

  firstUseGate.release();
  const [firstUseResult, boundaryResult, secondUseResult] =
    await Promise.allSettled([
      firstUsePromise,
      lostAckBoundaryPromise,
      secondUsePromise,
    ]);

  assert.equal(firstUseResult.status, "fulfilled");
  assert.equal(firstUseResult.value.round, refFirstUse.round);
  assert.equal(boundaryResult.status, "rejected");
  assert.match(
    boundaryResult.reason.message,
    /acknowledgement loss after write/,
  );
  assert.equal(secondUseResult.status, "fulfilled");
  assert.equal(secondUseResult.value.round, refSecondUse.round);
  assert.equal(secondUseResult.value.round, 2);

  const retriedBoundary = await queuedStore.record({ type: "round-end" });
  assert.equal(retriedBoundary.round, refRetriedBoundary.round);
  assert.equal(retriedBoundary.round, 2);

  const queuedReopened = await openSessionEvents({
    root: queuedRoot,
    sessionId: queuedSession,
    files: queuedFiles,
    now: createClock(100),
  });
  queuedFiles.resetAppendCount();
  const queuedSuppressed = [
    await queuedReopened.record({ type: "use", item: MANUAL_SKILL }),
    await queuedReopened.record({ type: "use", item: AUTO_TOOL }),
  ];
  assert.deepEqual(queuedSuppressed, refSuppressed);
  assert.deepEqual(queuedSuppressed, [null, null]);
  assert.equal(queuedFiles.getAppendCount(), 0);

  const queuedNextRound = await queuedReopened.record({ type: "round-end" });
  assert.equal(queuedNextRound.round, refNextRound.round);
  assert.equal(queuedNextRound.round, 3);

  const queuedPersisted = await readPersistedEvents(queuedRoot, queuedSession);
  assertEventSchemaAndPrivacy(queuedPersisted.raw, queuedPersisted.events);
  assert.deepEqual(queuedReopened.list(), queuedPersisted.events);
  assert.deepEqual(
    summarize(queuedPersisted.events),
    summarize(refPersisted.events),
  );
  assert.deepEqual(summarize(queuedPersisted.events), [
    ["load", "skill", MANUAL_SKILL.id, "user", 1],
    ["load", "tool", AUTO_TOOL.id, "automatic", 1],
    ["use", "skill", MANUAL_SKILL.id, null, 1],
    ["round-end", null, null, null, 1],
    ["use", "tool", AUTO_TOOL.id, null, 2],
    ["round-end", null, null, null, 2],
    ["round-end", null, null, null, 3],
  ]);
});
