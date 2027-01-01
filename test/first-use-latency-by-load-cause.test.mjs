import assert from "node:assert/strict";
import test from "node:test";
import {
  appendFile,
  mkdir,
  mkdtemp,
  open as openFile,
  readFile,
  realpath,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { summarizeRoundFirstUseCohorts } from "../packages/core/src/round-first-use-cohorts.ts";
import { summarizeRoundFirstUseLatency } from "../packages/core/src/round-first-use-latency.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";

function createFiles() {
  const locks = new Map();
  return {
    async mkdir(path) {
      await mkdir(path, { recursive: true });
    },
    async read(path) {
      try {
        return await readFile(path, "utf8");
      } catch (error) {
        if (error?.code === "ENOENT") return null;
        throw error;
      }
    },
    async append(path, text) {
      await appendFile(path, text, "utf8");
    },
    async truncate(path, byteLength) {
      const handle = await openFile(path, "r+");
      try {
        await handle.truncate(byteLength);
      } finally {
        await handle.close();
      }
    },
    async withLock(path, action) {
      const previous = locks.get(path) ?? Promise.resolve();
      let release;
      const current = new Promise((resolve) => {
        release = resolve;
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

test("first-use latency and load-cause cohorts reconcile after each reopened round", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "first-use-latency-by-load-cause-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const files = createFiles();
  const sessionId = "synthetic-first-use-reconciliation";
  const item = {
    alpha: { kind: "skill", id: "shared" },
    beta: { kind: "tool", id: "shared" },
    gamma: { kind: "skill", id: "late-use" },
  };
  const now = () => new Date("2026-12-30T12:00:00.000Z");
  const reopen = () => openSessionEvents({ root, sessionId, files, now });

  // Hand-labelled expected outcomes: alpha's first lifetime is used in round 1;
  // its later load is used-before-load. Beta is unloaded unused, then reloaded
  // and used in round 3. Gamma stays open until its first use in round 3.
  const checkpoints = [
    {
      label: "initial paired loads",
      do: async (session) => {
        await session.record({ type: "load", item: item.alpha, cause: "user" });
        await session.record({
          type: "load",
          item: item.beta,
          cause: "automatic",
        });
        await session.record({ type: "load", item: item.gamma, cause: "user" });
      },
      states: [
        "awaiting-first-use",
        "awaiting-first-use",
        "awaiting-first-use",
      ],
      cohortCounts: [
        [1, 0, 0, 0, 0, 1],
        [2, 0, 0, 0, 0, 2],
      ],
    },
    {
      label: "first use and unused unload",
      do: async (session) => {
        await session.record({ type: "use", item: item.alpha });
        await session.record({ type: "unload", item: item.beta });
      },
      states: ["used", "unloaded-unused", "awaiting-first-use"],
      cohortCounts: [
        [1, 0, 0, 0, 1, 0],
        [2, 1, 0, 0, 0, 1],
      ],
    },
    {
      label: "round 1 closes",
      do: (session) => session.record({ type: "round-end" }),
      states: ["used", "unloaded-unused", "awaiting-first-use"],
      cohortCounts: [
        [1, 0, 0, 0, 1, 0],
        [2, 1, 0, 0, 0, 1],
      ],
    },
    {
      label: "reload beta and reload previously used alpha",
      do: async (session) => {
        await session.record({ type: "load", item: item.beta, cause: "user" });
        await session.record({ type: "unload", item: item.alpha });
        await session.record({
          type: "load",
          item: item.alpha,
          cause: "automatic",
        });
      },
      states: [
        "used",
        "unloaded-unused",
        "awaiting-first-use",
        "awaiting-first-use",
        "awaiting-first-use",
      ],
      cohortCounts: [
        [1, 0, 0, 0, 1, 0],
        [2, 1, 0, 0, 0, 1],
        [1, 0, 0, 1, 0, 0],
        [1, 0, 0, 0, 0, 1],
      ],
    },
    {
      label: "round 2 closes",
      do: (session) => session.record({ type: "round-end" }),
      states: [
        "used",
        "unloaded-unused",
        "awaiting-first-use",
        "awaiting-first-use",
        "awaiting-first-use",
      ],
      cohortCounts: [
        [1, 0, 0, 0, 1, 0],
        [2, 1, 0, 0, 0, 1],
        [1, 0, 0, 1, 0, 0],
        [1, 0, 0, 0, 0, 1],
      ],
    },
    {
      label: "late use, reload use and unused unload",
      do: async (session) => {
        await session.record({ type: "use", item: item.gamma });
        await session.record({ type: "use", item: item.beta });
        await session.record({ type: "use", item: item.alpha });
        await session.record({ type: "unload", item: item.alpha });
      },
      states: ["used", "unloaded-unused", "used", "used", "unloaded-unused"],
      cohortCounts: [
        [1, 0, 0, 0, 1, 0],
        [2, 1, 1, 0, 0, 0],
        [1, 0, 0, 1, 0, 0],
        [1, 0, 1, 0, 0, 0],
      ],
    },
  ];

  let session = await reopen();
  for (const checkpoint of checkpoints) {
    await checkpoint.do(session);
    session = await reopen();
    const events = session.list();
    const latency = summarizeRoundFirstUseLatency(events);
    const cohorts = summarizeRoundFirstUseCohorts(events);

    assert.deepEqual(
      latency.map(({ state }) => state),
      checkpoint.states,
      checkpoint.label,
    );
    assert.deepEqual(
      cohorts.map((cohort) => [
        cohort.loaded,
        cohort.usedInLoadRound,
        cohort.usedLater,
        cohort.usedBeforeLoad,
        cohort.unloadedWithoutUse,
        cohort.awaitingUse,
      ]),
      checkpoint.cohortCounts,
      checkpoint.label,
    );

    for (const cohort of cohorts) {
      assert.equal(
        cohort.loaded,
        cohort.usedInLoadRound +
          cohort.usedLater +
          cohort.usedBeforeLoad +
          cohort.unloadedWithoutUse +
          cohort.awaitingUse,
        checkpoint.label,
      );
    }
  }

  const finalEvents = session.list();
  const finalLatency = summarizeRoundFirstUseLatency(finalEvents);
  assert.deepEqual(
    finalLatency.map((entry) => [
      entry.item.kind,
      entry.item.id,
      entry.cause,
      entry.loadedRound,
      entry.firstUseRound,
      entry.completedRoundsToFirstUse,
      entry.state,
    ]),
    [
      ["skill", "shared", "user", 1, 1, 0, "used"],
      ["tool", "shared", "automatic", 1, null, null, "unloaded-unused"],
      ["skill", "late-use", "user", 1, 3, 2, "used"],
      ["tool", "shared", "user", 2, 3, 1, "used"],
      ["skill", "shared", "automatic", 2, null, null, "unloaded-unused"],
    ],
  );
  assert.equal(new Set(finalEvents.map(({ time }) => time)).size, 1);
  assert.equal(
    finalEvents.filter(
      (event) => event.type === "use" && event.item.id === "shared",
    ).length,
    2,
    "reopening and summarizing must not append duplicate first-use events",
  );
});
