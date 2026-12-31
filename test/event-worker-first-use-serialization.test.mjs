import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  Worker,
  isMainThread,
  parentPort,
  workerData,
} from "node:worker_threads";
import { catchUpSessionEvents } from "../packages/core/src/event-consumer-catchup.ts";
import { projectRoundActivity } from "../packages/core/src/round-activity.ts";
import {
  nodeEventFiles,
  openSessionEvents,
} from "../packages/core/src/session-events.ts";

const BARRIER_TIMEOUT_MS = 10_000;
const WORKER_TIMEOUT_MS = 10_000;
const SHARED_ID = "shared-worker-item";
const SKILL = Object.freeze({ kind: "skill", id: SHARED_ID });
const TOOL = Object.freeze({ kind: "tool", id: SHARED_ID });
const SESSION_ID = "worker-first-use-serialization";
const BASE_TIME_MS = Date.UTC(2026, 0, 1, 0, 0, 0);

function createEventFiles() {
  const baseFiles = nodeEventFiles();
  return process.platform === "win32"
    ? {
        ...baseFiles,
        // POSIX mode bits cannot verify private directories on Windows.
        async mkdir(dir) {
          await mkdir(dir, { recursive: true });
        },
      }
    : baseFiles;
}

function sessionFilePath(root, sessionId) {
  return join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
}

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`Timed out after ${ms}ms: ${label}`)),
      ms,
    );
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function runWorker() {
  if (!parentPort) throw new Error("Worker missing parentPort");
  const { root, sessionId, workerId, clockBuffer } = workerData;
  const clock = new Int32Array(clockBuffer);
  const files = createEventFiles();
  const session = await openSessionEvents({
    root,
    sessionId,
    files,
    now: () => new Date(BASE_TIME_MS + Atomics.add(clock, 0, 1) * 1000),
  });

  parentPort.on("message", async (message) => {
    try {
      if (message.type === "record") {
        const event = await session.record(message.event);
        parentPort.postMessage({
          type: "result",
          id: message.id,
          workerId,
          event,
        });
        return;
      }

      if (message.type === "race-use") {
        const barrier = new Int32Array(message.barrierBuffer);
        parentPort.postMessage({
          type: "barrier-ready",
          id: message.id,
          workerId,
        });
        const waitStatus = Atomics.wait(
          barrier,
          0,
          message.generation,
          BARRIER_TIMEOUT_MS,
        );
        if (waitStatus === "timed-out") {
          throw new Error(
            `Worker ${workerId} barrier timed out for race ${message.id}`,
          );
        }
        const event = await session.record({ type: "use", item: message.item });
        parentPort.postMessage({
          type: "result",
          id: message.id,
          workerId,
          event,
        });
        return;
      }

      if (message.type === "shutdown") {
        parentPort.postMessage({
          type: "shutdown-ack",
          id: message.id,
          workerId,
        });
        parentPort.close();
      }
    } catch (error) {
      parentPort.postMessage({
        type: "error",
        id: message.id,
        workerId,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  });

  parentPort.postMessage({ type: "started", workerId });
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createWorkerClient({ root, sessionId, workerId, clockBuffer }) {
  const worker = new Worker(new URL(import.meta.url), {
    workerData: { root, sessionId, workerId, clockBuffer },
  });

  let nextId = 1;
  let closed = false;
  let workerError = null;
  const started = createDeferred();
  const pending = new Map();
  const readyWaiters = new Map();
  const exited = createDeferred();

  const failAll = (error) => {
    workerError = workerError ?? error;
    started.reject(error);
    for (const waiter of pending.values()) waiter.reject(error);
    pending.clear();
    for (const waiter of readyWaiters.values()) waiter.reject(error);
    readyWaiters.clear();
  };

  worker.on("message", (message) => {
    if (message.type === "started") {
      started.resolve();
      return;
    }
    if (message.type === "barrier-ready") {
      const waiter = readyWaiters.get(message.id);
      if (waiter) {
        readyWaiters.delete(message.id);
        waiter.resolve();
      }
      return;
    }
    if (message.type === "result" || message.type === "shutdown-ack") {
      const waiter = pending.get(message.id);
      if (waiter) {
        pending.delete(message.id);
        waiter.resolve(message);
      }
      return;
    }
    if (message.type === "error") {
      const error = new Error(
        `Worker ${workerId} error (id=${message.id}): ${message.message}`,
      );
      const waiter = pending.get(message.id);
      if (waiter) {
        pending.delete(message.id);
        waiter.reject(error);
      }
      const ready = readyWaiters.get(message.id);
      if (ready) {
        readyWaiters.delete(message.id);
        ready.reject(error);
      }
      if (!waiter && !ready) failAll(error);
    }
  });

  worker.on("error", (error) => {
    failAll(error);
  });

  worker.on("exit", (code) => {
    closed = true;
    if (code !== 0 && !workerError) {
      failAll(new Error(`Worker ${workerId} exited with code ${code}`));
    }
    exited.resolve(code);
  });

  async function waitStarted() {
    await withTimeout(
      started.promise,
      WORKER_TIMEOUT_MS,
      `worker ${workerId} startup`,
    );
  }

  async function record(event) {
    const id = nextId++;
    const deferred = createDeferred();
    pending.set(id, deferred);
    worker.postMessage({ type: "record", id, event });
    const response = await withTimeout(
      deferred.promise,
      WORKER_TIMEOUT_MS,
      `worker ${workerId} record ${event.type}`,
    );
    return response.event;
  }

  function startRaceUse(item, barrierBuffer, generation) {
    const id = nextId++;
    const ready = createDeferred();
    const result = createDeferred();
    readyWaiters.set(id, ready);
    pending.set(id, result);
    worker.postMessage({
      type: "race-use",
      id,
      item,
      barrierBuffer,
      generation,
    });
    return {
      ready: withTimeout(
        ready.promise,
        BARRIER_TIMEOUT_MS,
        `worker ${workerId} barrier ready`,
      ),
      result: withTimeout(
        result.promise.then((response) => response.event),
        WORKER_TIMEOUT_MS,
        `worker ${workerId} race-use result`,
      ),
    };
  }

  async function stop() {
    if (closed) return;
    const id = nextId++;
    const deferred = createDeferred();
    pending.set(id, deferred);
    try {
      worker.postMessage({ type: "shutdown", id });
      await withTimeout(
        deferred.promise,
        WORKER_TIMEOUT_MS,
        `worker ${workerId} shutdown ack`,
      );
      await withTimeout(
        exited.promise,
        WORKER_TIMEOUT_MS,
        `worker ${workerId} exit`,
      );
    } catch {
      pending.delete(id);
      await worker.terminate();
    }
  }

  return { workerId, waitStarted, record, startRaceUse, stop };
}

async function raceBothWorkersForUse(workerA, workerB, item) {
  const barrierBuffer = new SharedArrayBuffer(4);
  const barrier = new Int32Array(barrierBuffer);
  const generation = 0;

  const raceA = workerA.startRaceUse(item, barrierBuffer, generation);
  const raceB = workerB.startRaceUse(item, barrierBuffer, generation);

  await Promise.all([raceA.ready, raceB.ready]);

  // Release both workers together only after both reached the barrier.
  Atomics.store(barrier, 0, generation + 1);
  Atomics.notify(barrier, 0, 2);

  const [eventA, eventB] = await Promise.all([raceA.result, raceB.result]);
  return [eventA, eventB];
}

async function readPersistedEvents(root, sessionId) {
  const raw = await readFile(sessionFilePath(root, sessionId), "utf8");
  assert.equal(raw.endsWith("\n") || raw.endsWith("\r\n"), true);
  const events = raw
    .split(/\r?\n/u)
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line));
  return { raw, events };
}

function assertCleanPersistedEvents(raw, events) {
  assert.equal(
    /conversation|message|prompt|transcript|content|body/iu.test(raw),
    false,
  );
  for (const event of events) {
    assert.equal(typeof event.time, "string");
    assert.equal(new Date(event.time).toISOString(), event.time);
    assert.equal(Number.isSafeInteger(event.round) && event.round >= 1, true);
    if (event.type === "round-end") {
      assert.deepEqual(Object.keys(event).sort(), ["round", "time", "type"]);
    } else if (event.type === "load") {
      assert.deepEqual(Object.keys(event).sort(), [
        "cause",
        "item",
        "round",
        "time",
        "type",
      ]);
    } else if (event.type === "use" || event.type === "unload") {
      assert.deepEqual(Object.keys(event).sort(), [
        "item",
        "round",
        "time",
        "type",
      ]);
    } else {
      assert.fail(`Unexpected event type: ${String(event.type)}`);
    }
  }
}

function registerTests() {
  test("separate Node workers serialize first use across shared IDs and automatic reloads", async (t) => {
    const temp = await realpath(
      await mkdtemp(join(tmpdir(), "event-worker-first-use-")),
    );
    const root = join(temp, "events");
    t.after(() => rm(temp, { recursive: true, force: true }));

    const files = createEventFiles();
    const clockBuffer = new SharedArrayBuffer(4);
    const clock = new Int32Array(clockBuffer);
    const acceptedRecords = [];

    let workerA;
    let workerB;
    let catchup1;
    const consumerA = await openSessionEvents({
      root,
      sessionId: SESSION_ID,
      files,
      now: () => new Date(BASE_TIME_MS + Atomics.add(clock, 0, 1) * 1000),
    });
    try {
      // Start both workers and confirm readiness before either records anything.
      workerA = createWorkerClient({
        root,
        sessionId: SESSION_ID,
        workerId: "A",
        clockBuffer,
      });
      workerB = createWorkerClient({
        root,
        sessionId: SESSION_ID,
        workerId: "B",
        clockBuffer,
      });
      await Promise.all([workerA.waitStarted(), workerB.waitStarted()]);

      // Worker A loads a skill (user) and a tool (automatic) sharing the same ID.
      const loadSkill = await workerA.record({
        type: "load",
        item: SKILL,
        cause: "user",
      });
      assert.notEqual(loadSkill, null);
      assert.equal(loadSkill.round, 1);
      acceptedRecords.push(loadSkill);

      const loadTool = await workerA.record({
        type: "load",
        item: TOOL,
        cause: "automatic",
      });
      assert.notEqual(loadTool, null);
      assert.equal(loadTool.round, 1);
      acceptedRecords.push(loadTool);

      // Race both workers to record first use of the skill.
      const skillResults = await raceBothWorkersForUse(workerA, workerB, SKILL);
      const skillAccepted = skillResults.filter((event) => event !== null);
      assert.equal(skillAccepted.length, 1);
      assert.equal(skillAccepted[0].type, "use");
      assert.deepEqual(skillAccepted[0].item, SKILL);
      assert.equal(skillAccepted[0].round, 1);
      acceptedRecords.push(skillAccepted[0]);

      // Race both workers to record first use of the tool sharing the same ID.
      const toolResults = await raceBothWorkersForUse(workerA, workerB, TOOL);
      const toolAccepted = toolResults.filter((event) => event !== null);
      assert.equal(toolAccepted.length, 1);
      assert.equal(toolAccepted[0].type, "use");
      assert.deepEqual(toolAccepted[0].item, TOOL);
      assert.equal(toolAccepted[0].round, 1);
      acceptedRecords.push(toolAccepted[0]);

      // Close round 1 only after all round 1 acknowledgements.
      const round1End = await workerA.record({ type: "round-end" });
      assert.notEqual(round1End, null);
      assert.equal(round1End.round, 1);
      acceptedRecords.push(round1End);

      // Consumer A catches up after round 1 with no duplicates.
      catchup1 = await catchUpSessionEvents({
        events: consumerA,
        checkpoint: [],
      });
      assert.equal(catchup1.rebuildRequired, false);
      assert.deepEqual(catchup1.newEvents, acceptedRecords);
      assert.deepEqual(catchup1.checkpoint, acceptedRecords);

      // Round 2: unload and automatically reload both items.
      const unloadSkill = await workerB.record({
        type: "unload",
        item: SKILL,
      });
      assert.notEqual(unloadSkill, null);
      assert.equal(unloadSkill.round, 2);
      acceptedRecords.push(unloadSkill);

      const reloadSkill = await workerB.record({
        type: "load",
        item: SKILL,
        cause: "automatic",
      });
      assert.notEqual(reloadSkill, null);
      assert.equal(reloadSkill.round, 2);
      acceptedRecords.push(reloadSkill);

      const unloadTool = await workerB.record({
        type: "unload",
        item: TOOL,
      });
      assert.notEqual(unloadTool, null);
      assert.equal(unloadTool.round, 2);
      acceptedRecords.push(unloadTool);

      const reloadTool = await workerB.record({
        type: "load",
        item: TOOL,
        cause: "automatic",
      });
      assert.notEqual(reloadTool, null);
      assert.equal(reloadTool.round, 2);
      acceptedRecords.push(reloadTool);

      // Repeat the concurrent race after unload and automatic reload.
      // Existing lifetime rules keep first use unique across the session.
      const repeatSkillResults = await raceBothWorkersForUse(
        workerA,
        workerB,
        SKILL,
      );
      assert.deepEqual(repeatSkillResults, [null, null]);

      const repeatToolResults = await raceBothWorkersForUse(
        workerA,
        workerB,
        TOOL,
      );
      assert.deepEqual(repeatToolResults, [null, null]);

      // Close round 2 only after all round 2 acknowledgements.
      const round2End = await workerA.record({ type: "round-end" });
      assert.notEqual(round2End, null);
      assert.equal(round2End.round, 2);
      acceptedRecords.push(round2End);
    } finally {
      await Promise.allSettled([workerA?.stop(), workerB?.stop()]);
    }

    // Reopen independently and check persisted order, round numbers, and projection.
    const reopened = await openSessionEvents({
      root,
      sessionId: SESSION_ID,
      files,
      now: () => new Date(BASE_TIME_MS + Atomics.add(clock, 0, 1) * 1000),
    });
    const persisted = await readPersistedEvents(root, SESSION_ID);
    assertCleanPersistedEvents(persisted.raw, persisted.events);
    assert.deepEqual(reopened.list(), persisted.events);
    assert.deepEqual(persisted.events, acceptedRecords);

    const activity = projectRoundActivity(reopened.list());
    assert.deepEqual(activity, [
      {
        round: 1,
        completed: true,
        userLoads: [SKILL],
        automaticLoads: [TOOL],
        unloads: [],
        firstUses: [SKILL, TOOL],
      },
      {
        round: 2,
        completed: true,
        userLoads: [],
        automaticLoads: [SKILL, TOOL],
        unloads: [SKILL, TOOL],
        firstUses: [],
      },
      {
        round: 3,
        completed: false,
        userLoads: [],
        automaticLoads: [],
        unloads: [],
        firstUses: [],
      },
    ]);

    // Verify live incremental and fresh consumers catch up without duplicates.
    const incremental = await catchUpSessionEvents({
      events: consumerA,
      checkpoint: catchup1.checkpoint,
    });
    assert.equal(incremental.rebuildRequired, false);
    assert.deepEqual(incremental.newEvents, persisted.events.slice(5));
    assert.deepEqual(
      [...catchup1.checkpoint, ...incremental.newEvents],
      persisted.events,
    );
    assert.deepEqual(incremental.checkpoint, persisted.events);
    assert.deepEqual(projectRoundActivity(incremental.checkpoint), activity);

    const settled = await catchUpSessionEvents({
      events: consumerA,
      checkpoint: incremental.checkpoint,
    });
    assert.equal(settled.rebuildRequired, false);
    assert.deepEqual(settled.newEvents, []);
    assert.deepEqual(settled.checkpoint, persisted.events);

    const freshConsumer = await openSessionEvents({
      root,
      sessionId: SESSION_ID,
      files,
      now: () => new Date(BASE_TIME_MS + Atomics.add(clock, 0, 1) * 1000),
    });
    const fullCatchup = await catchUpSessionEvents({
      events: freshConsumer,
    });
    assert.equal(fullCatchup.rebuildRequired, false);
    assert.deepEqual(fullCatchup.newEvents, persisted.events);
    assert.deepEqual(fullCatchup.checkpoint, persisted.events);
  });
}

if (isMainThread) {
  registerTests();
} else {
  await runWorker();
}
