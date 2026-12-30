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
import { openSessionEvents } from "../packages/core/src/session-events.ts";

const skillAlpha = { kind: "skill", id: "skill-alpha" };
const skillBeta = { kind: "skill", id: "skill-beta" };
const skillGamma = { kind: "skill", id: "skill-gamma" };
const toolAlpha = { kind: "tool", id: "tool-alpha" };
const toolBeta = { kind: "tool", id: "tool-beta" };

const baseTimeMs = Date.UTC(2026, 0, 1, 0, 0, 0);
const at = (seconds) => new Date(baseTimeMs + seconds * 1000).toISOString();

function fixedClock() {
  let tick = 0;
  return () => new Date(baseTimeMs + tick++ * 1000);
}

function sessionFilePath(root, sessionId) {
  return join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
}

function tempEventFiles() {
  const locks = new Map();
  return {
    async mkdir(dir) {
      await mkdir(dir, { recursive: true });
    },
    async read(file) {
      try {
        return await readFile(file, "utf8");
      } catch (error) {
        if (error.code === "ENOENT") return null;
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

async function removeTempRoot(root) {
  for (let attempt = 0; ; attempt++) {
    try {
      await rm(root, { recursive: true, force: true });
      return;
    } catch (error) {
      if (error.code !== "ENOTEMPTY" || attempt === 4) throw error;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
}

async function readPersistedEvents(root, sessionId) {
  const raw = await readFile(sessionFilePath(root, sessionId), "utf8");
  return {
    raw,
    events: raw
      .split(/\r?\n/)
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line)),
  };
}

function assertEventSchema(events) {
  const validKinds = new Set(["skill", "tool"]);
  const validCauses = new Set(["user", "automatic"]);

  for (const event of events) {
    assert.equal(typeof event, "object");
    assert.notEqual(event, null);
    assert.equal(Array.isArray(event), false);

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
      assert.equal(validCauses.has(event.cause), true);
    } else if (event.type === "use" || event.type === "unload") {
      assert.deepEqual(Object.keys(event).sort(), [
        "item",
        "round",
        "time",
        "type",
      ]);
    } else {
      assert.fail(`unexpected event type: ${String(event.type)}`);
    }

    if ("item" in event) {
      assert.deepEqual(Object.keys(event.item).sort(), ["id", "kind"]);
      assert.equal(validKinds.has(event.item.kind), true);
      assert.equal(typeof event.item.id, "string");
      assert.ok(event.item.id.length > 0);
    }

    assert.equal(new Date(event.time).toISOString(), event.time);
    assert.equal(Number.isSafeInteger(event.round) && event.round >= 1, true);
  }
}

const traceByRound = [
  // Round 1: idle round (no loads)
  {
    round: 1,
    completed: true,
    steps: [{ kind: "record", event: { type: "round-end" } }],
  },
  // Round 2: consecutive idle round (no loads)
  {
    round: 2,
    completed: true,
    steps: [{ kind: "record", event: { type: "round-end" } }],
  },
  // Round 3: automatic and manual loads across skills and tools, first uses, duplicate use
  {
    round: 3,
    completed: true,
    steps: [
      {
        kind: "record",
        event: { type: "load", item: skillAlpha, cause: "automatic" },
      },
      {
        kind: "record",
        event: { type: "load", item: toolAlpha, cause: "user" },
      },
      {
        kind: "record",
        event: { type: "load", item: skillBeta, cause: "user" },
      },
      { kind: "record", event: { type: "use", item: skillAlpha } },
      { kind: "duplicate-use", event: { type: "use", item: skillAlpha } },
      { kind: "record", event: { type: "use", item: toolAlpha } },
      { kind: "record", event: { type: "round-end" } },
    ],
  },
  // Round 4: no loads; duplicate use, first use of skill-beta, unload tool-alpha
  {
    round: 4,
    completed: true,
    steps: [
      { kind: "duplicate-use", event: { type: "use", item: toolAlpha } },
      { kind: "record", event: { type: "use", item: skillBeta } },
      { kind: "record", event: { type: "unload", item: toolAlpha } },
      { kind: "record", event: { type: "round-end" } },
    ],
  },
  // Round 5: consecutive round with no loads; unload skill-alpha
  {
    round: 5,
    completed: true,
    steps: [
      { kind: "record", event: { type: "unload", item: skillAlpha } },
      { kind: "record", event: { type: "round-end" } },
    ],
  },
  // Round 6: manual reload of already-used skill, automatic tool load, first use
  {
    round: 6,
    completed: true,
    steps: [
      {
        kind: "record",
        event: { type: "load", item: skillAlpha, cause: "user" },
      },
      {
        kind: "record",
        event: { type: "load", item: toolBeta, cause: "automatic" },
      },
      { kind: "duplicate-use", event: { type: "use", item: skillAlpha } },
      { kind: "record", event: { type: "use", item: toolBeta } },
      { kind: "record", event: { type: "round-end" } },
    ],
  },
  // Round 7: automatic reload of tool-alpha, unload tool-beta
  {
    round: 7,
    completed: true,
    steps: [
      {
        kind: "record",
        event: { type: "load", item: toolAlpha, cause: "automatic" },
      },
      { kind: "record", event: { type: "unload", item: toolBeta } },
      { kind: "record", event: { type: "round-end" } },
    ],
  },
  // Round 8: final unfinished round (no round-end)
  {
    round: 8,
    completed: false,
    steps: [
      { kind: "record", event: { type: "unload", item: skillBeta } },
      { kind: "rejected-use", event: { type: "use", item: skillBeta } },
      {
        kind: "record",
        event: { type: "load", item: skillGamma, cause: "user" },
      },
      { kind: "record", event: { type: "use", item: skillGamma } },
      { kind: "duplicate-use", event: { type: "use", item: skillGamma } },
    ],
  },
];

const expectedHistory = [
  // Round 1
  { type: "round-end", time: at(0), round: 1 },
  // Round 2
  { type: "round-end", time: at(1), round: 2 },
  // Round 3
  {
    type: "load",
    item: skillAlpha,
    cause: "automatic",
    time: at(2),
    round: 3,
  },
  { type: "load", item: toolAlpha, cause: "user", time: at(3), round: 3 },
  { type: "load", item: skillBeta, cause: "user", time: at(4), round: 3 },
  { type: "use", item: skillAlpha, time: at(5), round: 3 },
  { type: "use", item: toolAlpha, time: at(6), round: 3 },
  { type: "round-end", time: at(7), round: 3 },
  // Round 4
  { type: "use", item: skillBeta, time: at(8), round: 4 },
  { type: "unload", item: toolAlpha, time: at(9), round: 4 },
  { type: "round-end", time: at(10), round: 4 },
  // Round 5
  { type: "unload", item: skillAlpha, time: at(11), round: 5 },
  { type: "round-end", time: at(12), round: 5 },
  // Round 6
  { type: "load", item: skillAlpha, cause: "user", time: at(13), round: 6 },
  {
    type: "load",
    item: toolBeta,
    cause: "automatic",
    time: at(14),
    round: 6,
  },
  { type: "use", item: toolBeta, time: at(15), round: 6 },
  { type: "round-end", time: at(16), round: 6 },
  // Round 7
  {
    type: "load",
    item: toolAlpha,
    cause: "automatic",
    time: at(17),
    round: 7,
  },
  { type: "unload", item: toolBeta, time: at(18), round: 7 },
  { type: "round-end", time: at(19), round: 7 },
  // Round 8 (unfinished)
  { type: "unload", item: skillBeta, time: at(20), round: 8 },
  { type: "load", item: skillGamma, cause: "user", time: at(21), round: 8 },
  { type: "use", item: skillGamma, time: at(22), round: 8 },
];

async function runRoundSteps(handle, steps) {
  for (const step of steps) {
    if (step.kind === "record") {
      const saved = await handle.record(step.event);
      assert.notEqual(saved, null);
    } else if (step.kind === "duplicate-use") {
      const saved = await handle.record(step.event);
      assert.equal(saved, null);
    } else if (step.kind === "rejected-use") {
      await assert.rejects(
        handle.record(step.event),
        /Cannot use an item that is not loaded/,
      );
    } else {
      assert.fail(`unexpected step kind: ${String(step.kind)}`);
    }
  }
}

test("long mixed session reconstructs identically at every round boundary", async (t) => {
  const temp = await realpath(
    await mkdtemp(join(tmpdir(), "session-history-roundtrip-")),
  );
  t.after(() => removeTempRoot(temp));

  const continuousRoot = join(temp, "continuous");
  const reopenedRoot = join(temp, "reopened");
  const continuousId = "synthetic-session-continuous";
  const reopenedId = "synthetic-session-reopened";
  const files = tempEventFiles();
  const continuousClock = fixedClock();
  const reopenedClock = fixedClock();

  const continuous = await openSessionEvents({
    root: continuousRoot,
    sessionId: continuousId,
    files,
    now: continuousClock,
  });

  let reopened = await openSessionEvents({
    root: reopenedRoot,
    sessionId: reopenedId,
    files,
    now: reopenedClock,
  });

  let expectedCount = 0;

  for (const roundPlan of traceByRound) {
    await runRoundSteps(continuous, roundPlan.steps);
    await runRoundSteps(reopened, roundPlan.steps);

    expectedCount += roundPlan.steps.filter(
      (step) => step.kind === "record",
    ).length;
    const expectedPrefix = expectedHistory.slice(0, expectedCount);

    assert.deepEqual(continuous.list(), expectedPrefix);
    assert.deepEqual(reopened.list(), expectedPrefix);

    if (roundPlan.completed) {
      reopened = await openSessionEvents({
        root: reopenedRoot,
        sessionId: reopenedId,
        files,
        now: reopenedClock,
      });

      assert.deepEqual(reopened.list(), expectedPrefix);
      const snapshot = await readPersistedEvents(reopenedRoot, reopenedId);
      assertEventSchema(snapshot.events);
      assert.deepEqual(snapshot.events, expectedPrefix);
    }
  }

  const continuousDisk = await readPersistedEvents(
    continuousRoot,
    continuousId,
  );
  const reopenedDisk = await readPersistedEvents(reopenedRoot, reopenedId);

  assertEventSchema(continuousDisk.events);
  assertEventSchema(reopenedDisk.events);

  assert.deepEqual(continuous.list(), expectedHistory);
  assert.deepEqual(reopened.list(), expectedHistory);
  assert.deepEqual(continuousDisk.events, expectedHistory);
  assert.deepEqual(reopenedDisk.events, expectedHistory);
  assert.equal(continuousDisk.raw, reopenedDisk.raw);

  // Reopening after the final unfinished round preserves exact history and state.
  const finalReopened = await openSessionEvents({
    root: reopenedRoot,
    sessionId: reopenedId,
    files,
    now: reopenedClock,
  });
  assert.deepEqual(finalReopened.list(), expectedHistory);
  await assert.rejects(
    finalReopened.record({ type: "use", item: skillBeta }),
    /Cannot use an item that is not loaded/,
  );
  assert.equal(
    await finalReopened.record({ type: "use", item: skillGamma }),
    null,
  );
  assert.deepEqual(finalReopened.list(), expectedHistory);
  assert.equal(
    (await readPersistedEvents(reopenedRoot, reopenedId)).raw,
    continuousDisk.raw,
  );
});
