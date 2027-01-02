import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  Worker,
  isMainThread,
  parentPort,
  workerData,
} from "node:worker_threads";
import { openCommandReminderCount } from "../packages/core/src/command-reminder-count.ts";
import { openLocalStarStateFile } from "../packages/core/src/local-star-state-file.ts";
import { readStarState } from "../packages/core/src/star-message.ts";

const WORKER_TIMEOUT_MS = 10_000;

const EXPECTED_UNSTARRED_SCHEDULE = [
  [5, "ask-tool-belts"],
  [10, "ask-author"],
  [15, "ask-tool-belts"],
  [20, "ask-author"],
  [25, "ask-tool-belts"],
  [30, "ask-author"],
];

const EXPECTED_STARRED_SCHEDULES = {
  "straight-away": [
    [5, "ask-tool-belts"],
    [10, "ask-author"],
    [12, "thank"],
    [15, "credit-author"],
    [20, "credit-author"],
    [25, "credit-author"],
    [30, "credit-author"],
  ],
  "next-fifth-use": [
    [5, "ask-tool-belts"],
    [10, "ask-author"],
    [15, "thank"],
    [20, "credit-author"],
    [25, "credit-author"],
    [30, "credit-author"],
  ],
};

function isoTime(minute, second = 0) {
  return new Date(Date.UTC(2026, 11, 30, 12, minute, second)).toISOString();
}

function singleUserLoad(use) {
  return [
    {
      type: "load",
      item: { kind: "skill", id: `private-skill-${use}` },
      cause: "user",
      time: isoTime(use, 1),
      round: use,
    },
  ];
}

function multiItemUserLoad(use) {
  const time = isoTime(use, 2);
  return [
    {
      type: "load",
      item: { kind: "belt", id: `private-belt-${use}` },
      cause: "user",
      time,
      round: use,
    },
    {
      type: "load",
      item: { kind: "skill", id: `private-belt-skill-${use}` },
      cause: "user",
      time,
      round: use,
    },
    {
      type: "load",
      item: { kind: "tool", id: `private-belt-tool-${use}` },
      cause: "user",
      time,
      round: use,
    },
  ];
}

function automaticReloadBatch(use) {
  return [
    {
      type: "load",
      item: { kind: "belt", id: `automatic-belt-${use}` },
      cause: "automatic",
      time: isoTime(use, 10),
      round: use,
    },
    {
      type: "load",
      item: { kind: "skill", id: `automatic-skill-${use}` },
      cause: "automatic",
      time: isoTime(use, 10),
      round: use,
    },
  ];
}

function searchBatch(use) {
  return [
    {
      type: "search",
      time: isoTime(use, 11),
      round: use,
    },
  ];
}

function unloadBatch(use) {
  return [
    {
      type: "unload",
      item: { kind: "belt", id: `private-belt-${use}` },
      time: isoTime(use, 12),
      round: use,
    },
  ];
}

function runWorker() {
  if (!parentPort) {
    throw new Error("Worker missing parentPort");
  }
  const { statePath, workerId } = workerData;
  const counter = openCommandReminderCount(openLocalStarStateFile(statePath));

  parentPort.on("message", async (command) => {
    try {
      if (command.type === "read") {
        const state = await counter.read();
        parentPort.postMessage({
          type: "done",
          id: command.id,
          workerId,
          state,
        });
        return;
      }

      if (command.type === "record-batch") {
        const result = await counter.recordCommandBatch(command.events);
        parentPort.postMessage({
          type: "done",
          id: command.id,
          workerId,
          result,
        });
        return;
      }

      if (command.type === "record-star") {
        const result = await counter.recordStar(command.timing);
        parentPort.postMessage({
          type: "done",
          id: command.id,
          workerId,
          result,
        });
        return;
      }

      if (command.type === "shutdown") {
        parentPort.postMessage({
          type: "shutdown-ack",
          id: command.id,
          workerId,
        });
        parentPort.close();
        return;
      }

      throw new Error(`Unknown worker command: ${String(command.type)}`);
    } catch (error) {
      parentPort.postMessage({
        type: "error",
        id: command.id,
        workerId,
        name: error instanceof Error ? error.name : "Error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  });
}

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`Timed out after ${ms}ms: ${label}`));
    }, ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function spawnReminderWorker(statePath, workerId) {
  const worker = new Worker(new URL(import.meta.url), {
    workerData: { statePath, workerId },
  });
  let nextId = 1;
  let closed = false;
  const pending = new Map();

  function rejectAll(error) {
    for (const entry of pending.values()) {
      entry.reject(error);
    }
    pending.clear();
  }

  worker.on("message", (msg) => {
    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    if (msg.type === "error") {
      const error = new Error(msg.message);
      error.name = msg.name;
      entry.reject(error);
      return;
    }
    entry.resolve(msg);
  });

  worker.on("error", (error) => {
    rejectAll(error);
  });

  worker.on("exit", (code) => {
    closed = true;
    if (pending.size > 0) {
      rejectAll(new Error(`Worker ${workerId} exited early with code ${code}`));
    }
  });

  function send(payload) {
    const id = nextId++;
    const response = new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
    });
    worker.postMessage({ ...payload, id });
    return withTimeout(
      response,
      WORKER_TIMEOUT_MS,
      `${workerId}:${payload.type}#${id}`,
    );
  }

  return {
    workerId,
    async read() {
      const msg = await send({ type: "read" });
      return msg.state;
    },
    async recordBatch(events) {
      const msg = await send({ type: "record-batch", events });
      return msg.result;
    },
    async recordStar(timing) {
      const msg = await send({ type: "record-star", timing });
      return msg.result;
    },
    async close() {
      if (closed) return;
      const exitPromise = new Promise((resolve) => {
        worker.once("exit", resolve);
      });
      await send({ type: "shutdown" });
      await withTimeout(exitPromise, WORKER_TIMEOUT_MS, `${workerId}:exit`);
    },
  };
}

async function createStatePath(t) {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "reminder-worker-handoff-")),
  );
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  return join(dir, "star-state.json");
}

function assertOnlyCountFieldsPersisted(rawText) {
  const parsed = JSON.parse(rawText);
  assert.deepEqual(Object.keys(parsed), [
    "version",
    "uses",
    "toolBeltsStarred",
    "thanked",
    "dontAskAgain",
  ]);
  assert.equal(rawText.includes("private-"), false);
  assert.equal(rawText.includes("automatic-"), false);
  assert.equal(rawText.includes("2026-12-30"), false);
  return readStarState(rawText);
}

async function runAlternatingWorkerSession(statePath, options = {}) {
  const { starTiming = null, observeAfterUse = null } = options;
  let generation = 1;
  let workers = [
    spawnReminderWorker(statePath, `worker-a-gen-${generation}`),
    spawnReminderWorker(statePath, `worker-b-gen-${generation}`),
  ];

  const schedule = [];
  const thankEvents = [];
  const reopenedAtUses = [];
  const handoffLog = [];

  try {
    for (let use = 1; use <= 30; use += 1) {
      // Reopen a fresh worker before each fifth qualifying command (5, 10, ..., 30).
      if (use % 5 === 0) {
        const slot = (use - 1) % 2;
        const previousWorker = workers[slot];
        await previousWorker.close();
        generation += 1;
        workers[slot] = spawnReminderWorker(
          statePath,
          `worker-${slot === 0 ? "a" : "b"}-gen-${generation}`,
        );
        const reopenedState = await workers[slot].read();
        assert.equal(reopenedState.uses, use - 1);
        reopenedAtUses.push(use);
      }

      const active = workers[(use - 1) % 2];
      const other = workers[use % 2];

      // Interleave non-qualifying commands across both workers.
      const reloadResult = await other.recordBatch(automaticReloadBatch(use));
      assert.equal(reloadResult.counted, false);
      assert.equal(reloadResult.message, null);
      assert.equal(reloadResult.state.uses, use - 1);

      const searchResult = await active.recordBatch(searchBatch(use));
      assert.equal(searchResult.counted, false);
      assert.equal(searchResult.message, null);
      assert.equal(searchResult.state.uses, use - 1);

      const unloadResult = await other.recordBatch(unloadBatch(use));
      assert.equal(unloadResult.counted, false);
      assert.equal(unloadResult.message, null);
      assert.equal(unloadResult.state.uses, use - 1);

      // Alternate between multi-item user loads and single-item user loads.
      const batch =
        use % 2 === 0 ? multiItemUserLoad(use) : singleUserLoad(use);
      const result = await active.recordBatch(batch);
      assert.equal(result.counted, true);
      assert.equal(result.state.uses, use);
      handoffLog.push({ use, workerId: active.workerId });

      if (result.message !== null) {
        schedule.push([use, result.message]);
        if (result.message === "thank") {
          thankEvents.push({ use, workerId: active.workerId });
        }
      }

      // Inject the first star observation between worker handoffs.
      if (starTiming !== null && use === observeAfterUse) {
        const starWorker = spawnReminderWorker(
          statePath,
          `worker-star-observe-${starTiming}`,
        );
        try {
          const observed = await starWorker.recordStar(starTiming);
          assert.equal(observed.state.uses, use);
          assert.equal(observed.state.toolBeltsStarred, true);
          assert.equal(observed.state.thanked, starTiming === "straight-away");
          if (observed.message !== null) {
            schedule.push([use, observed.message]);
            if (observed.message === "thank") {
              thankEvents.push({ use, workerId: starWorker.workerId });
            }
          }

          // A repeated observation from another fresh worker must not thank again.
          const repeatWorker = spawnReminderWorker(
            statePath,
            `worker-star-repeat-${starTiming}`,
          );
          try {
            const repeated = await repeatWorker.recordStar(starTiming);
            assert.equal(repeated.message, null);
            assert.equal(repeated.state.uses, use);
            assert.equal(repeated.state.toolBeltsStarred, true);
          } finally {
            await repeatWorker.close();
          }
        } finally {
          await starWorker.close();
        }
      }
    }

    // Confirm a fresh worker after use 30 reads the persisted final state.
    const verifier = spawnReminderWorker(statePath, "worker-verifier");
    let verifiedState;
    try {
      verifiedState = await verifier.read();
      if (starTiming !== null) {
        const lateRepeat = await verifier.recordStar(starTiming);
        assert.equal(lateRepeat.message, null);
        assert.equal(lateRepeat.state.uses, 30);
      }
    } finally {
      await verifier.close();
    }

    return {
      schedule,
      thankEvents,
      reopenedAtUses,
      handoffLog,
      verifiedState,
    };
  } finally {
    await Promise.all(workers.map((worker) => worker.close()));
  }
}

if (!isMainThread) {
  runWorker();
} else {
  test("alternating independent workers persist use count and unstarred schedule through use 30", async (t) => {
    const statePath = await createStatePath(t);
    const run = await runAlternatingWorkerSession(statePath);

    assert.deepEqual(run.reopenedAtUses, [5, 10, 15, 20, 25, 30]);
    assert.equal(run.handoffLog.length, 30);
    for (let i = 1; i < run.handoffLog.length; i += 1) {
      assert.notEqual(
        run.handoffLog[i].workerId.slice(0, 8),
        run.handoffLog[i - 1].workerId.slice(0, 8),
      );
    }

    assert.deepEqual(run.schedule, EXPECTED_UNSTARRED_SCHEDULE);
    assert.equal(run.thankEvents.length, 0);
    assert.deepEqual(run.verifiedState, {
      version: 1,
      uses: 30,
      toolBeltsStarred: false,
      thanked: false,
      dontAskAgain: false,
    });

    const persisted = assertOnlyCountFieldsPersisted(
      await readFile(statePath, "utf8"),
    );
    assert.deepEqual(persisted, run.verifiedState);
  });

  test("star observation between worker handoffs thanks once under each supported timing choice", async (t) => {
    for (const timing of ["straight-away", "next-fifth-use"]) {
      await t.test(timing, async () => {
        const statePath = await createStatePath(t);
        const run = await runAlternatingWorkerSession(statePath, {
          starTiming: timing,
          observeAfterUse: 12,
        });

        assert.deepEqual(run.reopenedAtUses, [5, 10, 15, 20, 25, 30]);
        assert.deepEqual(run.schedule, EXPECTED_STARRED_SCHEDULES[timing]);
        assert.equal(run.thankEvents.length, 1);
        assert.equal(
          run.thankEvents[0].use,
          timing === "straight-away" ? 12 : 15,
        );
        assert.deepEqual(run.verifiedState, {
          version: 1,
          uses: 30,
          toolBeltsStarred: true,
          thanked: true,
          dontAskAgain: false,
        });

        const persisted = assertOnlyCountFieldsPersisted(
          await readFile(statePath, "utf8"),
        );
        assert.deepEqual(persisted, run.verifiedState);
      });
    }
  });

  test("worker rejects invalid timing choice without changing persisted state", async (t) => {
    const statePath = await createStatePath(t);
    const worker = spawnReminderWorker(statePath, "worker-invalid-timing");
    try {
      const seeded = await worker.recordBatch(singleUserLoad(1));
      assert.equal(seeded.state.uses, 1);

      const beforeText = await readFile(statePath, "utf8");
      await assert.rejects(() => worker.recordStar("later"), {
        name: "TypeError",
        message: "Invalid thanks timing",
      });
      await assert.rejects(() => worker.recordStar(undefined), {
        name: "TypeError",
        message: "Invalid thanks timing",
      });
      assert.equal(await readFile(statePath, "utf8"), beforeText);
    } finally {
      await worker.close();
    }
  });
}
