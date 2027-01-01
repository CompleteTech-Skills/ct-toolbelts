import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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
import { openCommandReminderCount } from "../packages/core/src/command-reminder-count.ts";
import { createRoundSaveCoordinator } from "../packages/core/src/round-save-coordinator.ts";
import { openSaveMemory } from "../packages/core/src/save-question-timing.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";
import { createCommandEventRecorder } from "../packages/server/src/command-event-records.ts";

const itemA = { kind: "skill", id: "skill:alpha" };
const itemB = { kind: "tool", id: "tool:beta/check" };
const itemC = { kind: "skill", id: "skill:gamma" };
const belt = { kind: "belt", id: "belt:starter" };

function fixedClock() {
  let tick = 0;
  return () => new Date(Date.UTC(2027, 0, 1, 0, 0, tick++));
}

function diskEventFiles() {
  const locks = new Map();
  return {
    async mkdir(directory) {
      await mkdir(directory, { recursive: true });
    },
    async read(file) {
      try {
        return await readFile(file, "utf8");
      } catch (error) {
        if (error?.code === "ENOENT") return null;
        throw error;
      }
    },
    async append(file, text) {
      await appendFile(file, text, "utf8");
    },
    async truncate(file, bytes) {
      const current = await readFile(file);
      await writeFile(file, current.subarray(0, bytes));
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

function cacheFile(file, missingValue = undefined) {
  let lock = Promise.resolve();
  return {
    async read() {
      try {
        return await readFile(file, "utf8");
      } catch (error) {
        if (error?.code === "ENOENT") return missingValue;
        throw error;
      }
    },
    async replace(text) {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, text, "utf8");
    },
    async withLock(action) {
      const previous = lock;
      let release;
      lock = new Promise((resolve) => {
        release = resolve;
      });
      await previous;
      try {
        return await action();
      } finally {
        release();
      }
    },
  };
}

function skill(name) {
  return { kind: "skill", name };
}

function tool(server, name) {
  return { kind: "tool", server, name };
}

const commands = [
  // Automatic startup reloads do not count as user commands for reminders.
  {
    command: "load",
    status: "loaded",
    name: "startup",
    cause: "automatic",
    items: [skill("alpha")],
  },
  { command: "read_skill", status: "ok", name: "alpha" },
  {
    command: "load",
    status: "loaded",
    name: "site-belt",
    isBelt: true,
    items: [skill("gamma"), tool("beta", "check")],
  },
  { command: "run_tool", status: "ok", server: "beta", name: "check" },
  {
    command: "unload",
    status: "unloaded",
    belts: ["site-belt"],
    removed: [skill("gamma"), tool("beta", "check")],
  },
  { command: "load", status: "loaded", name: "gamma", items: [skill("gamma")] },
  { command: "read_skill", status: "ok", name: "gamma" },
  {
    command: "unload",
    status: "unloaded",
    removed: [skill("alpha"), skill("gamma")],
    belts: ["startup"],
  },
  {
    command: "load",
    status: "loaded",
    name: "alpha-again",
    items: [skill("alpha")],
  },
  { command: "run_tool", status: "error" },
  { command: "round-end" },
  // Round 2 has no changes and still completes.
  { command: "round-end" },
  {
    command: "load",
    status: "loaded",
    name: "final-pair",
    items: [skill("alpha"), skill("gamma")],
  },
  { command: "read_skill", status: "ok", name: "alpha" },
  { command: "unload", status: "unloaded", removed: [skill("gamma")] },
  {
    command: "load",
    status: "loaded",
    name: "gamma-again",
    items: [skill("gamma")],
  },
  { command: "round-end" },
];

function candidate(ref, item) {
  return { ref, item };
}

const candidates = [
  candidate(itemA, {
    kind: "skill",
    name: "alpha",
    repo: "github.com/example/skills",
    path: "skills/alpha",
    commit: "a".repeat(40),
  }),
  candidate(itemB, {
    kind: "tool",
    server: "beta",
    package: "npm:beta@1.0.0",
    tools: [{ name: "check", fingerprint: `sha256:${"1".repeat(64)}` }],
  }),
  candidate(itemC, {
    kind: "skill",
    name: "gamma",
    repo: "github.com/example/skills",
    path: "skills/gamma",
    commit: "b".repeat(40),
  }),
];

async function createHarness(t, name) {
  const root = await realpath(
    await mkdtemp(path.join(tmpdir(), "event-replay-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const eventOptions = {
    root: path.join(root, "events"),
    sessionId: name,
    files: diskEventFiles(),
    now: fixedClock(),
  };
  const eventStore = await openSessionEvents(eventOptions);
  const memory = openSaveMemory(cacheFile(path.join(root, "save.json")));
  const reminderFile = cacheFile(path.join(root, "reminder.json"), null);
  const offers = [];
  const openCoordinator = (events, saveMemory) =>
    createRoundSaveCoordinator({
      project: "synthetic-project",
      events,
      memory: saveMemory,
      beltItems: () => [belt],
      candidates: () => candidates,
      present(_question, items) {
        offers.push(items);
        return { choice: "not-now" };
      },
    });
  return {
    eventOptions,
    reminderFile,
    memory,
    eventStore,
    offers,
    openCoordinator,
    openReminder: () => openCommandReminderCount(reminderFile),
  };
}

test("reopening completed rounds preserves save candidates and command use counts", async (t) => {
  const baseline = await createHarness(t, "baseline-session");
  const replay = await createHarness(t, "replay-session");
  const baselineCoordinator = baseline.openCoordinator(
    baseline.eventStore,
    baseline.memory,
  );
  let replayCoordinator = replay.openCoordinator(
    replay.eventStore,
    replay.memory,
  );
  let baselineReminder = baseline.openReminder();
  let replayReminder = replay.openReminder();
  const baselineRecorder = createCommandEventRecorder(baselineCoordinator);
  let replayRecorder = createCommandEventRecorder(replayCoordinator);

  const completed = [];
  for (const outcome of commands) {
    const baseBatch =
      outcome.command === "round-end"
        ? [await baselineCoordinator.record({ type: "round-end" })]
        : await baselineRecorder.recordOutcome(outcome);
    const baseCount = await baselineReminder.recordCommandBatch(baseBatch);
    const replayBatch =
      outcome.command === "round-end"
        ? [await replayCoordinator.record({ type: "round-end" })]
        : await replayRecorder.recordOutcome(outcome);
    const replayCount = await replayReminder.recordCommandBatch(replayBatch);
    assert.deepEqual(replayBatch, baseBatch);
    assert.deepEqual(replayCount, baseCount);

    if (outcome.command === "round-end") {
      const round = completed.length + 1;
      const expectedOffers = baseline.offers.map((items) =>
        items.map((ref) => `${ref.kind}:${ref.id}`),
      );
      assert.deepEqual(
        replay.offers.map((items) =>
          items.map((ref) => `${ref.kind}:${ref.id}`),
        ),
        expectedOffers,
        `candidate sets differ after completed round ${round}`,
      );
      assert.deepEqual(
        await replayReminder.read(),
        await baselineReminder.read(),
      );
      completed.push({
        round,
        uses: baseCount.state.uses,
        offers: expectedOffers,
      });

      if (completed.length < 3) {
        replay.eventStore = await openSessionEvents(replay.eventOptions);
        replay.memory = openSaveMemory(
          cacheFile(
            path.join(path.dirname(replay.eventOptions.root), "save.json"),
          ),
        );
        replayReminder = replay.openReminder();
        replayCoordinator = replay.openCoordinator(
          replay.eventStore,
          replay.memory,
        );
        replayRecorder = createCommandEventRecorder(replayCoordinator);
      }
    }
  }

  assert.equal(completed.length, 3);
  assert.deepEqual(
    completed.map(({ uses }) => uses),
    [3, 3, 5],
  );
  assert.deepEqual(completed[0].offers, []);
  assert.deepEqual(
    completed[1].offers,
    [],
    "empty round must not change candidates",
  );
  assert.deepEqual(completed[2].offers, [
    ["skill:skill:alpha", "skill:skill:gamma"],
  ]);

  const raw = await readFile(
    path.join(
      path.dirname(replay.eventOptions.root),
      "events",
      `${createHash("sha256").update("replay-session").digest("hex")}.jsonl`,
    ),
    "utf8",
  );
  const stored = raw
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line));
  for (const event of stored) {
    assert.deepEqual(
      Object.keys(event).sort(),
      (event.type === "round-end"
        ? ["round", "time", "type"]
        : event.type === "load"
          ? ["cause", "item", "round", "time", "type"]
          : ["item", "round", "time", "type"]
      ).sort(),
    );
  }
  assert.equal(
    stored.some(
      (event) =>
        JSON.stringify(event).includes("status") ||
        JSON.stringify(event).includes("output"),
    ),
    false,
  );
});
